/**
 * What PXA, PXS and PXP are worth, and the exchange rates to show it in.
 *
 * In a file of its own and without imports, so that it can be tested outside
 * the browser (worker/test/prices.test.js). PixaProxyAPI holds the one
 * instance, `api.prices`.
 */

/** An amount at a price; null while the price is not known. */
const worth = (amount, price) => (price > 0 ? (parseFloat(amount) || 0) * price : null);

/**
 * Pricing logic for PXS/PXA/PXP.
 *
 * Economic model
 * --------------
 * There is no fiat on chain. Witnesses publish a median price feed via
 * feed_publish ops, shaped
 *   { base: "X PXS", quote: "Y PIXA" }
 * and expressing ONLY the PXS↔PXA ratio:
 *
 *   ratio = quote_PIXA / base_PXS              // PXA per 1 PXS (the chain "base/quote")
 *
 * Plausible means MIN_PLAUSIBLE_RATIO–MAX_PLAUSIBLE_RATIO PXA per PXS. Outside
 * that window — including the bootstrap placeholder `{0.001 PXS, 0.001 PIXA}`,
 * which reads as 1:1 — the feed is treated as unset.
 *
 * PXA is the ONLY token priced in USD; PXS is always derived from it:
 *
 *     PXA/USD = market price of PXA        (getPXAUSDPrice)
 *     PXS/USD = PXA/USD × ratio
 *
 * PXS cannot be known without PXA: the ratio witnesses publish is a median of
 * Big Mac prices expressed in PXA, and turning it into a dollar figure needs
 * exactly one external input — what a PXA trades for (EXCHANGE.url, first
 * usable of EXCHANGE.path). PXS is a median of value, NOT a peg to the US Big
 * Mac: when PXA moves on the market, PXS/USD moves with it until the witness
 * feed re-prices the ratio.
 *
 * PXP is PXA-denominated staked influence, so it follows PXA/USD.
 *
 * Read, or not known
 * ------------------
 * Every figure here was read somewhere, or is 0, which stands for "not known".
 * There is no stand-in for either of the two: a wrong price looks like a right
 * one, on a balance as in a tax report. Whoever prints an amount of money
 * prints none while a price is 0 (utils/numberFormat, formatWorth).
 *
 *   market   not read yet, or the switch is off → pxaUsd and pxsUsd are 0
 *   feed     not read yet, or unset on the chain → pxsUsd and ratio are 0
 *
 * When a later reading fails, the last one of the session stays in use, for
 * the market ('stale') as for the feed ('stale').
 *
 * Consumer API
 * ------------
 *   const { pxaUsd, pxsUsd, anchor, source, ratio, feedRatio, exchange }
 *       = await api.prices.get();
 *
 *   pxaUsd     USD for 1 PXA                             (0: not known)
 *   pxsUsd     USD for 1 PXS                             (0: not known)
 *   anchor     'pxa'                                     PXA is the side priced in USD (always)
 *   source     'feed' | 'stale' | 'none'                 state of the ratio
 *   ratio      PXA per PXS, by the witnesses             (0: not known)
 *   feedRatio  raw chain ratio, even when rejected       (null when the feed could not be read)
 *   exchange   'live' | 'stale' | 'none' | 'off'         state of the market price:
 *              'none' = no reading has succeeded yet (or no EXCHANGE.url),
 *              'off' = the market switch is false
 *   pxaSource  which EXCHANGE.path entry the PXA price came from
 *              (null unless exchange is 'live' or 'stale')
 *
 * Or sync (everything at 0 until the first reading, then the last one):
 *   const { pxaUsd, pxsUsd } = api.prices.getSync();
 *
 * Reactive consumers:
 *   api.eventEmitter.on('prices_updated', ({ pxaUsd, pxsUsd, ... }) => { ... });
 *
 * Values are kept in memory only — refreshed on demand, never written to
 * LacertaDB.
 */
export class PricesAPI {
    /**
     * Market switch: whether PXA/USD is read from EXCHANGE. Off, PXA has no
     * price and neither has PXS, without a network call — the app as it is
     * while no price can be read.
     * Per-instance runtime override: api.prices.setExchangeEnabled(bool).
     */
    static EXCHANGE_ENABLED = true;

    // The feed is ~230 PXA per PXS with PXA at 2.7 cents and passes 1000
    // below 0.6 cents, so the ceiling leaves room for a much cheaper PXA.
    static MIN_PLAUSIBLE_RATIO = 10;    // PXA per PXS
    static MAX_PLAUSIBLE_RATIO = 100000;

    /**
     * In-memory freshness window for price values. After this many ms,
     * the next get() reads them again instead of returning the last ones.
     * Pure RAM cache — nothing is persisted.
     */
    static FRESHNESS_MS = 60_000;

    /**
     * The same after a reading that failed in part, so that amounts come back
     * soon: this long at first, twice as long after each further failure, at
     * most FRESHNESS_MS. An exchange rate is asked for again after this long.
     */
    static RETRY_MS = 8_000;

    // ── Exchange ticker ─────────────────────────────────────────────────────

    /**
     * Where getPXAUSDPrice() reads the PXA market price: the price endpoint of
     * pixa.markets (same API as /api/market, which lists offers and trades but
     * carries no USD figure). CORS is open (`access-control-allow-origin: *`).
     *
     *   url          endpoint returning JSON
     *   path         dot-path to the price inside the response, or a list of
     *                dot-paths tried in order — the first finite value > 0
     *                wins (array indices are plain numbers in a path):
     *                  'anchor.market.usd'  USD actually paid per PXA over the
     *                                       last day of trading, all venues,
     *                                       volume-weighted. THE reference.
     *                  'usd.PIXA'           the API's headline figure. While it
     *                                       reports `anchor.from: "witnesses"`
     *                                       this is Big Mac USD ÷ feed ratio —
     *                                       i.e. PXS pegged to the US Big Mac,
     *                                       which is what PXS is not — so it is
     *                                       only the fallback for a day without
     *                                       a single trade.
     *   quote        currency the price is quoted in. USD/USDT/USDC are taken as
     *                1:1 to USD; any other ISO 4217 code is converted through the
     *                Frankfurter cache, fail-closed (no rate → the read fails).
     *                A crypto quote (BTC, ETH) is NOT handled — see
     *                _readExchangeTicker().
     *   timeoutMs    abort the read after this long
     *   freshnessMs  RAM cache window for a successful read
     *
     * `url: null` means that PXA is not listed anywhere: no price, no call.
     */
    static EXCHANGE = {
        url: 'https://pixa.markets/api/prices',
        path: ['anchor.market.usd', 'usd.PIXA'],
        quote: 'USD',
        timeoutMs: 6_000,
        freshnessMs: 60_000,
    };

    // ── FIAT ────────────────────────────────────────────────────────────────

    /** Frankfurter v2 — ECB-sourced FIAT reference rates, no API key. */
    static FRANKFURTER_BASE = 'https://api.frankfurter.dev/v2';
    /** FIAT rates move ~once/day (ECB ≈16:00 CET); a 6h RAM cache is plenty. */
    static FIAT_FRESHNESS_MS = 6 * 60 * 60 * 1000;
    /** Abort a rate request after this long: a tax report waits for it. */
    static FIAT_TIMEOUT_MS = 6_000;

    constructor(proxy) {
        this.proxy = proxy;
        this.exchangeEnabled = PricesAPI.EXCHANGE_ENABLED;
        // Nothing has been read: no price is known.
        this._current = {
            pxaUsd: 0,
            pxsUsd: 0,
            anchor: 'pxa',        // PXA is the USD-priced side — always
            source: 'none',       // 'feed' | 'stale' | 'none' — state of the ratio
            ratio: 0,             // PXA per PXS
            feedRatio: null,      // raw PXA-per-PXS from feed, even when rejected
            exchange: this.exchangeEnabled ? 'none' : 'off',
            pxaSource: null,      // EXCHANGE.path entry behind pxaUsd
            lastUpdated: 0,
        };
        this._freshFor = 0;                  // ms _current is good for after lastUpdated
        this._retryIn = PricesAPI.RETRY_MS;  // … after the next reading that fails in part
        this._inFlight = null;  // shared promise for concurrent get() calls
        this._ratio = 0;        // the last plausible ratio read
        // Last market read of PXA/USD: { price, ts, state, path }. RAM only.
        this._exchange = { price: 0, ts: 0, state: 'none', path: null };
        // FIAT rate cache: `${BASE}>${QUOTE}` -> { rate, ts }. RAM only.
        this._fiatCache = new Map();
        this._fiatInFlight = new Map();  // the same keys -> shared promise
    }

    /**
     * Get current prices. If a fetch is in flight, returns that promise.
     * If cached values are fresh enough, returns them. Otherwise reads both
     * the market and the chain again. Never throws.
     */
    async get({ forceRefresh = false } = {}) {
        if (!forceRefresh && Date.now() - this._current.lastUpdated < this._freshFor) {
            return { ...this._current };
        }
        if (this._inFlight) return this._inFlight;
        this._inFlight = this._refresh();
        try {
            return await this._inFlight;
        } finally {
            this._inFlight = null;
        }
    }

    /**
     * Synchronous read of last-known prices: 0 for each that is not known, as
     * all are before the first reading. Use this in hot paths (renders) where
     * waiting on a promise would cause jank; the async get() should be called
     * separately to keep values fresh.
     */
    getSync() {
        return { ...this._current };
    }

    /**
     * Runtime override of EXCHANGE_ENABLED for this instance. Flipping it
     * forces a refresh, so 'prices_updated' fires. Off, nothing has a price:
     * what the app shows then can be looked at from the console:
     *     await api.prices.setExchangeEnabled(false)
     *
     * @param {boolean} on
     * @returns {Promise<object>} the refreshed snapshot (same shape as get()).
     */
    setExchangeEnabled(on) {
        const next = !!on;
        if (next === this.exchangeEnabled) return this.get();
        this.exchangeEnabled = next;
        // Let a refresh that may already be running with the old mode settle,
        // then force a fresh one.
        const pending = this._inFlight ? this._inFlight.catch(() => {}) : Promise.resolve();
        return pending.then(() => this.get({ forceRefresh: true }));
    }

    /**
     * Price of 1 PXA in USD — the one price the token economy hangs off.
     *
     * There is NO fiat on chain. Witnesses publish only the PXS/PXA ratio via
     * feed_publish. To peg that ratio to real purchasing power, each witness
     * prices a Big Mac in its local currency X, converts PXA→X using the
     * market price of PXA, takes the cross-witness median, and trails it over
     * an 84h window. The on-chain result is a pure base/quote ratio — never a
     * dollar — but that computation needs exactly ONE external input: the
     * market price of PXA. This method is that input, and PXS/USD is derived
     * from it in _refresh() as PXA/USD × ratio.
     *
     * Resolution order:
     *   1. market switch off, or EXCHANGE.url unset (PXA not listed)  → 0
     *   2. fresh RAM cache (EXCHANGE.freshnessMs, unless forceRefresh) → 'live'
     *   3. network read via _readExchangeTicker()                     → 'live'
     *   4. read failed, an earlier live read exists                   → 'stale'
     *   5. read failed, nothing earlier                               → 'none', 0
     * Never throws. The state is surfaced as `exchange` in the next
     * _refresh() snapshot; the raw read lives in this._exchange.
     *
     * @param {{forceRefresh?: boolean}} [opts]
     * @returns {Promise<number>} USD per 1 PXA; 0 while it is not known.
     */
    async getPXAUSDPrice({ forceRefresh = false } = {}) {
        const cfg = PricesAPI.EXCHANGE || {};

        if (!this.exchangeEnabled || !cfg.url) {
            this._exchange = { price: 0, ts: 0, state: 'none', path: null };
            return 0;
        }

        const last = this._exchange;
        const fresh = Number(cfg.freshnessMs) > 0 ? Number(cfg.freshnessMs) : 60_000;
        if (!forceRefresh && last.state === 'live' && Date.now() - last.ts < fresh) {
            return last.price;
        }

        try {
            const { price, path } = await this._readExchangeTicker(cfg);
            this._exchange = { price, ts: Date.now(), state: 'live', path };
        } catch (e) {
            console.warn('[PricesAPI] exchange read failed:', e.message);
            if (last.price > 0) this._exchange = { ...last, state: 'stale' };
        }
        return this._exchange.price;
    }

    /**
     * One network read of the configured ticker → USD per 1 PXA. Throws on any
     * problem (HTTP error, timeout, missing/invalid price, unavailable quote
     * conversion); getPXAUSDPrice() decides what is used instead.
     *
     * Quote leg: USD/USDT/USDC pass through; another fiat (EUR, CHF, …) is
     * divided by the Frankfurter USD→quote rate. A crypto-quoted pair (PXA/BTC,
     * PXA/ETH) is deliberately not handled — Frankfurter has no such rate, so
     * the read fails closed. Add a BTC/USD leg here (or pick a dollar-quoted
     * pair) before pointing EXCHANGE at such a ticker.
     *
     * @param {typeof PricesAPI.EXCHANGE} cfg
     * @returns {Promise<{price: number, path: string}>} USD per 1 PXA and the
     *          cfg.path entry it was read from.
     */
    async _readExchangeTicker(cfg) {
        const body = await this._readJson(cfg.url, Number(cfg.timeoutMs) > 0 ? Number(cfg.timeoutMs) : 6_000);

        // Walk each dot-path ('data.0.last' → body.data[0].last) in order
        // and keep the first usable figure. null / '' / missing are skipped
        // before Number(), which would read the first two as 0 anyway.
        const paths = (Array.isArray(cfg.path) ? cfg.path : [cfg.path])
            .map((p) => String(p || '')).filter(Boolean);
        let price = NaN;
        let path = null;
        for (const candidate of paths) {
            const raw = candidate
                .split('.')
                .filter(Boolean)
                .reduce((node, key) => (node == null ? undefined : node[key]), body);
            if (raw == null || raw === '') continue;
            const n = Number(raw);
            if (Number.isFinite(n) && n > 0) { price = n; path = candidate; break; }
        }
        if (path === null) {
            throw new Error(`no usable price at "${paths.join('", "')}"`);
        }

        const q = String(cfg.quote || 'USD').toUpperCase();
        if (q === 'USD' || q === 'USDT' || q === 'USDC') return { price, path };   // dollar-quoted

        const rate = await this.getFiatRate(q);     // units of q per 1 USD
        if (!(rate > 0)) {
            throw new Error(`no USD>${q} rate to convert the ${q}-quoted price`);
        }
        return { price: price / rate, path };
    }

    /**
     * PXA per PXS from the witness median feed → { feedRatio, answered }:
     * the raw ratio, or null; and whether the node gave a feed at all.
     */
    async _readFeedRatio() {
        let feed = null;
        try {
            feed = await this.proxy.globals.getCurrentMedianHistoryPrice();
        } catch (e) {
            console.warn('[PricesAPI] feed read failed:', e.message);
        }
        if (!feed || !feed.base || !feed.quote) return { feedRatio: null, answered: false };
        const base  = parseFloat(feed.base)  || 0;  // PXS side
        const quote = parseFloat(feed.quote) || 0;  // PIXA side
        return { feedRatio: base > 0 && quote > 0 ? quote / base : null, answered: true };
    }

    async _refresh() {
        // The market and the chain, side by side: amounts wait for both.
        // get() already rate-limits _refresh(), so the ticker is read fresh
        // here — the exchange-level cache is for direct callers.
        const [{ feedRatio, answered }, pxaUsd] = await Promise.all([
            this._readFeedRatio(),
            this.getPXAUSDPrice({ forceRefresh: true }),
        ]);

        // A feed that is unset on the chain gives no ratio. A node that does
        // not answer says nothing about the feed: the last ratio stays.
        const plausible = feedRatio >= PricesAPI.MIN_PLAUSIBLE_RATIO
            && feedRatio <= PricesAPI.MAX_PLAUSIBLE_RATIO;
        if (answered) this._ratio = plausible ? feedRatio : 0;
        const ratio = this._ratio;

        const exchange = this.exchangeEnabled ? this._exchange.state : 'off';
        const next = {
            pxaUsd,
            pxsUsd: pxaUsd * ratio,
            anchor: 'pxa',
            source: !(ratio > 0) ? 'none' : answered ? 'feed' : 'stale',
            ratio,
            feedRatio,
            exchange,
            pxaSource: this._exchange.path,
            lastUpdated: Date.now(),
        };

        const last = this._current;
        const changed = Object.keys(next).some((key) => key !== 'lastUpdated' && next[key] !== last[key]);
        this._current = next;

        // All answered: good for a minute. Else try again sooner, then less
        // and less often while it goes on failing.
        const complete = answered && (exchange === 'live' || exchange === 'off');
        this._freshFor = complete ? PricesAPI.FRESHNESS_MS : this._retryIn;
        this._retryIn = complete
            ? PricesAPI.RETRY_MS
            : Math.min(this._retryIn * 2, PricesAPI.FRESHNESS_MS);

        if (changed && this.proxy.eventEmitter) {
            try { this.proxy.eventEmitter.emit('prices_updated', { ...next }); }
            catch (e) { /* listener error — don't propagate */ }
        }

        return { ...next };
    }

    /** A JSON document from `url`. Throws on an HTTP error and after `timeoutMs`. */
    async _readJson(url, timeoutMs) {
        const controller = typeof AbortController === 'function' ? new AbortController() : null;
        const timer = controller ? setTimeout(() => controller.abort(), timeoutMs) : null;
        try {
            const res = await fetch(url, {
                headers: { accept: 'application/json' },
                signal: controller ? controller.signal : undefined,
            });
            if (!res.ok) throw new Error(`HTTP ${res.status}`);
            return await res.json();
        } finally {
            if (timer) clearTimeout(timer);
        }
    }

    /** A PXA amount in USD at the last price; null while it is not known. */
    pxaToUsd(pxa) {
        return worth(pxa, this._current.pxaUsd);
    }

    /** A PXS amount in USD at the last price; null while it is not known. */
    pxsToUsd(pxs) {
        return worth(pxs, this._current.pxsUsd);
    }

    /**
     * A post's PXS-denominated pending payout in USD.
     * Equivalent to pxsToUsd — alias for intent clarity at call sites.
     */
    payoutToUsd(payout) {
        return this.pxsToUsd(payout);
    }

    // ── FIAT (frankfurter.dev) ──────────────────────────────────────────────
    // Tokens are valued in USD on chain-derived data; the display currency is a
    // pure front-end concern. We fetch ECB reference rates from Frankfurter and
    // convert USD → the user's selected currency at render time. No fiat ever
    // touches the chain.

    /**
     * USD → `quote` rate (units of `quote` per 1 `base`), cached in RAM.
     * Returns 1 for the identity pair. On network failure returns the last
     * rate read if there is one, else 0: not known, and a USD figure must not
     * be printed under another currency's code. Asked for again after RETRY_MS.
     *
     * @param {string} quote  ISO 4217 code, e.g. "CHF".
     * @param {string} [base] ISO 4217 base, defaults to "USD".
     * @returns {Promise<number>}
     */
    async getFiatRate(quote, base = 'USD') {
        const q = String(quote || '').toUpperCase();
        const b = String(base || 'USD').toUpperCase();
        if (!q || q === b) return 1;

        const key = `${b}>${q}`;
        const hit = this._fiatCache.get(key);
        if (hit && Date.now() - hit.ts < PricesAPI.FIAT_FRESHNESS_MS) return hit.rate;
        if (!this._fiatInFlight.has(key)) {
            this._fiatInFlight.set(key, this._readFiatRate(b, q, key, hit).finally(() => this._fiatInFlight.delete(key)));
        }
        return this._fiatInFlight.get(key);
    }

    /** One network read for getFiatRate(), into the cache. Never throws. */
    async _readFiatRate(b, q, key, hit) {
        try {
            const data = await this._readJson(`${PricesAPI.FRANKFURTER_BASE}/rate/${b}/${q}`, PricesAPI.FIAT_TIMEOUT_MS);
            const rate = Number(data && data.rate);  // { base, quote, rate, date }
            if (!Number.isFinite(rate) || rate <= 0) throw new Error('no rate');
            this._fiatCache.set(key, { rate, ts: Date.now() });
            return rate;
        } catch (e) {
            console.warn('[PricesAPI] fiat rate failed:', e.message);
            const rate = hit ? hit.rate : 0;
            this._fiatCache.set(key, { rate, ts: Date.now() - PricesAPI.FIAT_FRESHNESS_MS + PricesAPI.RETRY_MS });
            return rate;
        }
    }

    /**
     * Batch prefetch of USD → many quotes in a single Frankfurter call. Warms
     * the cache (so subsequent getFiatRate/usdToFiat are instant) and returns
     * a { CODE: rate } map including the base at 1. A currency whose rate was
     * not in the answer is not in the map.
     *
     * @param {string[]} quotes
     * @param {string} [base]
     * @returns {Promise<Object<string, number>>}
     */
    async getFiatRates(quotes, base = 'USD') {
        const b = String(base || 'USD').toUpperCase();
        const list = (quotes || [])
            .map(c => String(c || '').toUpperCase())
            .filter(c => c && c !== b);
        const out = { [b]: 1 };
        if (list.length === 0) return out;

        try {
            const rows = await this._readJson(
                `${PricesAPI.FRANKFURTER_BASE}/rates?base=${b}&quotes=${list.join(',')}`, PricesAPI.FIAT_TIMEOUT_MS);
            for (const row of (Array.isArray(rows) ? rows : [])) {   // [{ base, quote, rate, date }, ...]
                const rate = Number(row && row.rate);
                const code = String(row && row.quote || '').toUpperCase();
                if (code && Number.isFinite(rate) && rate > 0) {
                    out[code] = rate;
                    this._fiatCache.set(`${b}>${code}`, { rate, ts: Date.now() });
                }
            }
        } catch (e) {
            console.warn('[PricesAPI] fiat rates failed:', e.message);
        }
        return out;
    }

    /**
     * Synchronous USD → fiat using the RAM cache. Returns null while the rate
     * is not known (or the amount is null: not known either); call
     * getFiatRate()/getFiatRates() to warm the cache first.
     */
    usdToFiat(usd, currency, base = 'USD') {
        if (usd == null) return null;
        const q = String(currency || '').toUpperCase();
        const b = String(base || 'USD').toUpperCase();
        if (!q || q === b) return worth(usd, 1);
        const hit = this._fiatCache.get(`${b}>${q}`);
        return worth(usd, hit ? hit.rate : 0);
    }

    /** Convert a PXS amount straight to the selected fiat (USD cache must be warm). */
    pxsToFiat(pxs, currency) { return this.usdToFiat(this.pxsToUsd(pxs), currency); }

    /** Convert a PXA amount straight to the selected fiat (USD cache must be warm). */
    pxaToFiat(pxa, currency) { return this.usdToFiat(this.pxaToUsd(pxa), currency); }
}
