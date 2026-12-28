import { h } from 'preact';
import { useState, useEffect, useCallback, useRef } from 'preact/hooks';
import { get_cached_settings, subscribe as subscribe_settings } from '../utils/settings';
import { gatedInterval } from '../utils/visibility';

// ── shared price store ──────────────────────────────────────────────────────
//
// Nothing usePrices() tracks is per-component: token prices, display currency
// and fiat rate are the same for every caller. Each mounted caller used to
// track them on its own anyway, which put one 'prices_updated' listener per
// component on api.eventEmitter. Eleven mounted callers (any feed of cards)
// is enough for the emitter's leak warning (MaxListenersExceededWarning), and
// every one of them also kicked its own prices.get() and getFiatRate().
//
// The state now lives in one store per api. While at least one component is
// mounted the store holds exactly ONE emitter listener and ONE settings
// subscription and fans changes out to every hook instance; when the last
// component unmounts it releases both.

// How often the store asks PricesAPI for fresh prices while anything is
// mounted. PXA is read from the market (pixa.markets) and PXS follows it, so
// both move during a session; PricesAPI's own freshness window is 60 s, hence
// a touch more. Ticks are skipped while the tab is hidden and one fires on
// return.
const POLL_MS = 65_000;

// The same while something is not known: no amount of money is on screen then,
// and it is to appear soon after the market, the chain or the rates answer.
// PricesAPI spaces the requests themselves (RETRY_MS).
const RETRY_MS = 5_000;

const NO_API = {};             // store key for callers that have no api yet
const stores = new WeakMap();  // api → store (dies with the api)

const has_fn = (obj, name) => !!obj && typeof obj[name] === 'function';

/** A usable USD→currency rate, or 0 if `rate` is not one. */
const valid_rate = (rate) => {
    const r = Number(rate);
    return Number.isFinite(r) && r > 0 ? r : 0;
};

/** Run `call` — which may return a promise or a plain value, or throw — as a promise. */
const as_promise = (call) => {
    try { return Promise.resolve(call()); } catch (error) { return Promise.reject(error); }
};

function read_currency() {
    const settings = get_cached_settings();
    return (settings && settings.currency) || 'USD';
}

function create_store(prices, emitter) {
    const live = !!(prices && emitter);  // live price events need both
    const subscribers = new Set();       // one re-render callback per mounted hook
    let state = null;      // { pxaUsd, pxsUsd, pxaPerPxs, currency, fiatRate, missing } — replaced, never mutated
    let detach = null;     // set while at least one component is subscribed
    let refreshed = false; // refresh() already ran in this tick
    let prices_asked = false; // the prices have been asked for, and the answer is in
    let rate_asked = false;   // the same for the rate of state.currency

    // The prices of a PricesAPI snapshot (event payload or getSync()): 0 for
    // each that is not known, as all are without a PricesAPI.
    const usd_of = (snap) => ({
        pxaUsd: Number(snap && snap.pxaUsd) || 0,
        pxsUsd: Number(snap && snap.pxsUsd) || 0,
        pxaPerPxs: Number(snap && snap.ratio) || 0,
    });
    const read_usd = () => usd_of(has_fn(prices, 'getSync') ? prices.getSync() : null);

    // The rate PricesAPI already holds for `currency`, else 0 — no network
    // involved.
    const cached_rate = (currency) => {
        if (currency === 'USD') return 1;
        return has_fn(prices, 'usdToFiat') ? valid_rate(prices.usdToFiat(1, currency)) : 0;
    };

    // Swap in a new state object only when a value really changed, so a
    // 'prices_updated' that carries the same numbers re-renders nothing.
    // `missing`: something is not known although it has been asked for. Until
    // the answer is in, there is nothing to tell the user.
    const commit = (values) => {
        const next = { ...state, ...values };
        next.missing = (prices_asked && !(next.pxaUsd > 0 && next.pxsUsd > 0))
            || (rate_asked && !(next.fiatRate > 0));
        if (state && Object.keys(next).every((key) => Object.is(state[key], next[key]))) return false;
        state = next;
        return true;
    };
    const publish = (next) => {
        if (commit(next)) subscribers.forEach((notify) => notify());
    };

    // Re-read the synchronous sources without notifying anyone. The store hears
    // no events while nothing is mounted, so reads go through here until then.
    // Rate: what PricesAPI has cached if it has anything, else the last rate
    // seen for this currency, else 0: not known.
    const resync = () => {
        const currency = read_currency();
        const same = !!state && state.currency === currency;
        if (!same) rate_asked = false;
        commit({ ...read_usd(), currency, fiatRate: cached_rate(currency) || (same ? state.fiatRate : 0) });
    };

    // Refresh the prices from the market and the chain (PricesAPI caches them).
    // They arrive as 'prices_updated', if they changed.
    const request_prices = () => {
        if (!live || !has_fn(prices, 'get')) return;
        as_promise(() => prices.get()).catch(() => {}).then(() => {
            if (prices_asked) return;
            prices_asked = true;
            publish({});
        });
    };

    // Refresh the USD→currency rate from the network (PricesAPI caches it).
    const request_rate = () => {
        const { currency } = state;
        if (currency === 'USD' || !has_fn(prices, 'getFiatRate')) return;
        as_promise(() => prices.getFiatRate(currency)).catch(() => 0).then((rate) => {
            // Drop an answer for a currency the user has since left. A failed
            // or unusable refresh keeps the rate already on screen.
            if (state.currency !== currency) return;
            rate_asked = true;
            publish({ fiatRate: valid_rate(rate) || state.fiatRate });
        });
    };

    const on_prices = (next) => publish(next ? usd_of(next) : read_usd());

    const on_settings = (settings) => {
        const currency = (settings && settings.currency) || 'USD';
        if (currency === state.currency) return;
        // Code and rate change in one step: no render ever pairs the new
        // currency code with the previous currency's rate.
        rate_asked = false;
        publish({ currency, fiatRate: cached_rate(currency) });
        request_rate();
    };

    const attach = () => {
        // Catch up BEFORE subscribing: nothing was listening until now, and
        // settings.subscribe() replays the current bag to a new subscriber as
        // soon as its cache is warm. If init() landed between the first paint
        // and this call, that replay would carry a currency this store has not
        // seen yet and trigger its own rate request, on top of refresh()'s.
        // After the resync the replay finds nothing changed.
        resync();
        if (live) emitter.on('prices_updated', on_prices);
        const unsubscribe_settings = subscribe_settings(on_settings);
        // Keep prices moving for as long as something is on screen. The answer
        // arrives as 'prices_updated' (only when a number changed), which every
        // other listener on the emitter — wallet, dashboard — hears as well.
        let asked = Date.now();
        const poll = () => {
            const known = state.pxaUsd > 0 && state.pxsUsd > 0 && state.fiatRate > 0;
            if (known && Date.now() - asked < POLL_MS) return;
            asked = Date.now();
            request_prices();
            request_rate();
        };
        const stop_poll = live && has_fn(prices, 'get')
            ? gatedInterval(poll, RETRY_MS, { fireOnResume: true })
            : null;
        return () => {
            if (typeof stop_poll === 'function') stop_poll();
            if (live) emitter.off('prices_updated', on_prices);
            if (typeof unsubscribe_settings === 'function') unsubscribe_settings();
        };
    };

    resync();

    return {
        prices,
        emitter,

        /** Current snapshot. Its identity changes only when a value changes. */
        get_state() {
            if (!detach) resync();
            return state;
        },

        /** Register a re-render callback; returns its unsubscribe. */
        subscribe(notify) {
            subscribers.add(notify);
            if (!detach) detach = attach();
            return () => {
                subscribers.delete(notify);
                if (subscribers.size === 0 && detach) {
                    detach();
                    detach = null;
                }
            };
        },

        /**
         * Ask PricesAPI for fresh prices and a fresh rate. Every mounting
         * component calls this; a whole batch of mounts (one effects flush)
         * collapses into a single request.
         */
        refresh() {
            if (refreshed) return;
            refreshed = true;
            Promise.resolve().then(() => { refreshed = false; });
            request_prices();
            request_rate();
        },
    };
}

function get_store(api) {
    const key = api || NO_API;
    const prices = (api && api.prices) || null;
    const emitter = (api && api.eventEmitter) || null;
    let store = stores.get(key);
    // Rebuild if the api swapped its PricesAPI or emitter. The old store lets
    // go of its listener as its components move over to the new one.
    if (!store || store.prices !== prices || store.emitter !== emitter) {
        store = create_store(prices, emitter);
        stores.set(key, store);
    }
    return store;
}

/**
 * Live token prices + the user's display currency, in one hook.
 *
 * Token values are anchored in USD by PricesAPI (utils/api/prices.js): PXA is
 * the one anchored token — its traded price read from pixa.markets
 * (PricesAPI.EXCHANGE) — and PXS is always derived from it through the
 * on-chain PXS/PXA witness feed: PXS = PXA × ratio. Either way
 * this hook only sees pxaUsd / pxsUsd. The *display* currency is a pure
 * front-end concern: we read the user's selected currency from settings and a
 * USD→currency rate from Frankfurter (cached on api.prices), then expose
 * helpers to convert/format any USD figure.
 *
 * A price, the ratio or the rate is 0 for as long as it has not been read:
 * NOT KNOWN. A caller shows no amount of money then — neither 0.00 nor one
 * from a price of its own (utils/numberFormat, formatWorth, does that).
 *
 * Returns:
 *   - pxsUsdPrice / pxaUsdPrice : USD per 1 PXS / PXA   (unchanged field names —
 *                                 existing callers depend on these); 0: not known
 *   - pxaPerPxs                : PXA per 1 PXS by the witnesses' feed; 0: not known
 *   - currency                 : ISO 4217 code, e.g. "CHF"
 *   - fiatRate                 : units of `currency` per 1 USD (1 for USD); 0: not known
 *   - toFiat(usd)              : number, usd converted to `currency`; 0 without a rate
 *   - formatFiat(usd, d=2)     : string, e.g. "12.34 CHF"; "" without a rate
 *
 * Everything re-renders live: price changes arrive via the 'prices_updated'
 * event, currency changes via the settings subscription, and the fiat rate is
 * (re)fetched whenever the currency changes.
 *
 * All callers share one store per api (see above), so mounting this hook in
 * any number of components costs the api's emitter a single listener.
 */
export function usePrices(api) {
    const store = get_store(api);

    // Read the store during render: the first paint — and a switch to another
    // api — shows its current values straight away. The counter below holds no
    // data; bumping it is just how the store asks this component to re-render.
    const state = store.get_state();
    const rendered = useRef(state);
    rendered.current = state;
    const [, set_tick] = useState(0);

    useEffect(() => {
        const rerender = () => set_tick((tick) => tick + 1);
        const unsubscribe = store.subscribe(rerender);
        // Catch a change that landed between this render and the subscribe.
        if (store.get_state() !== rendered.current) rerender();
        store.refresh();
        return unsubscribe;
    }, [store]);

    const { pxaUsd, pxsUsd, pxaPerPxs, currency, fiatRate } = state;

    const toFiat = useCallback((usd) => (Number(usd) || 0) * fiatRate, [fiatRate]);
    const formatFiat = useCallback(
        (usd, decimals = 2) => (fiatRate > 0
            ? `${((Number(usd) || 0) * fiatRate).toFixed(decimals)} ${currency}`
            : ''),
        [fiatRate, currency]
    );

    return { pxsUsdPrice: pxsUsd, pxaUsdPrice: pxaUsd, pxaPerPxs, currency, fiatRate, toFiat, formatFiat };
}

/**
 * Class-component bridge: injects the live usePrices() result as a `prices`
 * prop ({ pxsUsdPrice, pxaUsdPrice, pxaPerPxs, currency, fiatRate, toFiat,
 * formatFiat }), reading the api from `props.api`. Used by VotingListModal and
 * VoteWeightDialog, which are class components and can't call the hook.
 */
export function withPrices(Component) {
    const WithPrices = (props) => h(Component, { ...props, prices: usePrices(props.api) });
    WithPrices.displayName = `withPrices(${Component.displayName || Component.name || 'Component'})`;
    return WithPrices;
}

/**
 * The same for a component that can neither call the hook nor be wrapped (the
 * wallet): calls `on_change` with { pxaUsd, pxsUsd, pxaPerPxs, currency,
 * fiatRate, missing } — at once, then whenever one of them changes — until the
 * function it returns is called. `missing` tells a price or a rate that could
 * not be read from one that has yet to come.
 */
export function watchPrices(api, on_change) {
    const store = get_store(api);
    const notify = () => on_change(store.get_state());
    const stop = store.subscribe(notify);
    notify();
    store.refresh();
    return stop;
}

export default usePrices;