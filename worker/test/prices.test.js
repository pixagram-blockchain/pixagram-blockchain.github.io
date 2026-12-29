// The app's prices: src/js/utils/api/prices.js; what the screens are told of
// them: src/js/hooks/usePrices.js; and what a vote is worth when one is
// missing: src/js/utils/voteValue.js.
//
// The app's code, not the Worker's, tested here because this is the test run
// the deployment has. A price is one that was read, or 0 for "not known": the
// app once had figures of its own to fall back on, ten times too high, and
// nothing on screen told them from the real ones.
import test from "node:test";
import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import { copyFileSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";

// The app's package.json names no module type: the .mjs extension says it.
const dir = mkdtempSync(join(tmpdir(), "prices-"));
const load = (file) => {
    const copy = join(dir, file.split("/").pop().replace(/\.js$/, ".mjs"));
    copyFileSync(new URL("../../src/js/utils/" + file, import.meta.url), copy);
    return import(pathToFileURL(copy).href);
};
const { PricesAPI } = await load("api/prices.js");
const { getRewardSnapshot, rewardPxsPerPxa, valueOfRshares, fiatText } = await load("voteValue.js");
test.after(() => rmSync(dir, { recursive: true, force: true }));

// The hook's file next to stand-ins for what it imports: Preact, which the
// part tested here does not call, and the settings, with the currency in them.
await load("visibility.js");
writeFileSync(join(dir, "preact.mjs"), "export const h = 0, useState = 0, useEffect = 0, useCallback = 0, useRef = 0;");
writeFileSync(join(dir, "settings.mjs"), `
    let bag = { currency: "USD" };
    const readers = new Set();
    export const get_cached_settings = () => bag;
    export const subscribe = (fn) => { readers.add(fn); fn(bag); return () => readers.delete(fn); };
    export const choose = (currency) => { bag = { currency }; readers.forEach((fn) => fn(bag)); };
`);
writeFileSync(join(dir, "usePrices.mjs"), readFileSync(new URL("../../src/js/hooks/usePrices.js", import.meta.url), "utf8")
    .replace(/from '(?:preact|preact\/hooks)'/g, "from './preact.mjs'")
    .replace(/from '\.\.\/utils\/(\w+)'/g, "from './$1.mjs'"));
const { watchPrices } = await import(pathToFileURL(join(dir, "usePrices.mjs")).href);
const { choose } = await import(pathToFileURL(join(dir, "settings.mjs")).href);

const MARKET = PricesAPI.EXCHANGE.url;
const FEED = { base: "1.000 PXS", quote: "1296.000 PIXA" };
const traded = (usd) => ({ anchor: { market: { usd } }, usd: { PIXA: 0.0048 } });

/**
 * A PricesAPI whose market, chain and exchange rates answer what `world` says
 * (undefined: they fail), on a clock of its own. `asked` counts the requests.
 */
function setup(t, world) {
    const asked = { market: 0, feed: 0, rate: 0 };
    const events = [];
    t.mock.timers.enable({ apis: ["Date", "setInterval"], now: 1_800_000_000_000 });
    t.mock.method(console, "warn", () => {});
    t.mock.method(globalThis, "fetch", async (url) => {
        const market = url === MARKET;
        asked[market ? "market" : "rate"]++;
        const body = market ? world.market : world.rate;
        if (body === undefined) throw new Error("unreachable");
        if (typeof body === "number") return market ? new Response("", { status: body }) : Response.json({ rate: body });
        return Response.json(body);
    });
    const api = new PricesAPI({
        globals: {
            getCurrentMedianHistoryPrice: async () => {
                asked.feed++;
                if (world.feed === undefined) throw new Error("unreachable");
                return world.feed;
            },
        },
        eventEmitter: { emit: (name, prices) => events.push([name, prices]) },
    });
    return { api, asked, events, wait: (ms) => t.mock.timers.tick(ms) };
}

const near = (actual, expected) => assert.ok(Math.abs(actual - expected) < 1e-12, `${actual} is not ${expected}`);

test("nothing has a price before one is read", async (t) => {
    const { api } = setup(t, { market: traded(0.0023), feed: FEED });
    const seed = api.getSync();
    assert.equal(seed.pxaUsd, 0);
    assert.equal(seed.pxsUsd, 0);
    assert.equal(seed.ratio, 0);
    assert.equal(api.pxaToUsd("100.000 PIXA"), null);
    assert.equal(api.pxsToUsd(100), null);
    assert.equal(api.payoutToUsd(100), null);
    assert.equal(api.pxsToFiat(100, "USD"), null);
});

test("PXA is what it trades for, PXS follows by the witnesses' ratio", async (t) => {
    const { api, events } = setup(t, { market: traded(0.0023), feed: FEED });
    const prices = await api.get();
    assert.equal(prices.pxaUsd, 0.0023);
    near(prices.pxsUsd, 0.0023 * 1296);
    assert.equal(prices.ratio, 1296);
    assert.equal(prices.source, "feed");
    assert.equal(prices.exchange, "live");
    assert.equal(prices.pxaSource, "anchor.market.usd");
    near(api.pxsToUsd("2.000 PXS"), 2 * 0.0023 * 1296);
    near(api.pxaToFiat(1000, "USD"), 2.3);
    assert.deepEqual(events, [["prices_updated", prices]]);
});

test("a day without a trade is priced by the API's own figure", async (t) => {
    const { api } = setup(t, { market: { anchor: { market: { usd: null } }, usd: { PIXA: 0.0048 } }, feed: FEED });
    const prices = await api.get();
    assert.equal(prices.pxaUsd, 0.0048);
    assert.equal(prices.pxaSource, "usd.PIXA");
});

for (const [what, market] of [
    ["does not answer", undefined], ["answers with an error", 503], ["has no price", {}],
    ["has a price of 0", traded(0)], ["has a price that is no number", { usd: { PIXA: "soon" } }],
]) {
    test(`no amount of money when the market ${what}`, async (t) => {
        const world = { market, feed: FEED };
        if (market && market.anchor) market.usd.PIXA = 0;
        const { api } = setup(t, world);
        const prices = await api.get();
        assert.equal(prices.pxaUsd, 0);
        assert.equal(prices.pxsUsd, 0);
        assert.equal(prices.exchange, "none");
        assert.equal(prices.pxaSource, null);
        // The chain's ratio is known all the same: conversions go by it.
        assert.equal(prices.ratio, 1296);
        assert.equal(await api.getPXAUSDPrice({ forceRefresh: true }), 0);
    });
}

test("without the witnesses' feed PXA has a price, PXS has none", async (t) => {
    for (const feed of [undefined, null, {}, { base: "0.001 PXS", quote: "0.001 PIXA" }, { base: "0.000 PXS", quote: "1.000 PIXA" }, { base: "1.000 PXS", quote: "200000.000 PIXA" }]) {
        await t.test(JSON.stringify(feed) || "no answer", async (t) => {
            const { api } = setup(t, { market: traded(0.0023), feed });
            const prices = await api.get();
            assert.equal(prices.pxaUsd, 0.0023);
            assert.equal(prices.pxsUsd, 0);
            assert.equal(prices.ratio, 0);
            assert.equal(prices.source, "none");
        });
    }
});

test("the last prices read stay in use while the next readings fail", async (t) => {
    const world = { market: traded(0.0023), feed: FEED };
    const { api, events, wait } = setup(t, world);
    await api.get();

    world.market = undefined;
    world.feed = undefined;
    wait(PricesAPI.FRESHNESS_MS);
    const later = await api.get();
    assert.equal(later.pxaUsd, 0.0023);
    near(later.pxsUsd, 0.0023 * 1296);
    assert.equal(later.exchange, "stale");
    assert.equal(later.source, "stale");
    assert.equal(later.feedRatio, null);
    assert.equal(events.length, 2);

    // Still failing: nothing new to say.
    wait(PricesAPI.FRESHNESS_MS);
    await api.get();
    assert.equal(events.length, 2);

    world.market = traded(0.0031);
    world.feed = { base: "1.000 PXS", quote: "1000.000 PIXA" };
    wait(PricesAPI.FRESHNESS_MS);
    const back = await api.get();
    near(back.pxsUsd, 3.1);
    assert.equal(back.exchange, "live");
    assert.equal(back.source, "feed");
    assert.equal(events.length, 3);
});

test("a feed that is taken back on the chain takes the price of PXS with it", async (t) => {
    const world = { market: traded(0.0023), feed: FEED };
    const { api, wait } = setup(t, world);
    await api.get();
    world.feed = { base: "0.001 PXS", quote: "0.001 PIXA" };
    wait(PricesAPI.FRESHNESS_MS);
    const prices = await api.get();
    assert.equal(prices.pxsUsd, 0);
    assert.equal(prices.feedRatio, 1);
    assert.equal(prices.pxaUsd, 0.0023);
});

test("read once a minute, sooner after a failure, then less and less often", async (t) => {
    const world = { market: traded(0.0023), feed: FEED };
    const { api, asked, wait } = setup(t, world);
    await Promise.all([api.get(), api.get(), api.get()]);
    assert.deepEqual([asked.market, asked.feed], [1, 1]);
    wait(PricesAPI.FRESHNESS_MS - 1);
    await api.get();
    assert.equal(asked.market, 1);

    // Each reading fails.
    world.market = undefined;
    wait(1);
    await api.get();
    assert.equal(asked.market, 2);
    let count = 2;
    for (const seconds of [8, 16, 32, 60, 60]) {
        wait(seconds * 1000 - 1);
        await api.get();
        assert.equal(asked.market, count, `asked before ${seconds} s`);
        wait(1);
        await api.get();
        assert.equal(asked.market, ++count, `not asked after ${seconds} s`);
    }

    // Whoever cannot wait asks at once.
    await api.get({ forceRefresh: true });
    assert.equal(asked.market, ++count);

    world.market = traded(0.0023);
    wait(PricesAPI.FRESHNESS_MS);
    await api.get();
    world.market = undefined;
    wait(PricesAPI.FRESHNESS_MS);
    await api.get();
    count += 2;
    assert.equal(asked.market, count);
    wait(PricesAPI.RETRY_MS);
    await api.get();
    assert.equal(asked.market, count + 1);
});

test("with the market switched off nothing has a price, and nothing is asked", async (t) => {
    const { api, asked } = setup(t, { market: traded(0.0023), feed: FEED });
    await api.get();
    const off = await api.setExchangeEnabled(false);
    assert.equal(off.pxaUsd, 0);
    assert.equal(off.pxsUsd, 0);
    assert.equal(off.exchange, "off");
    assert.equal(off.pxaSource, null);
    assert.equal(asked.market, 1);
    const on = await api.setExchangeEnabled(true);
    assert.equal(on.pxaUsd, 0.0023);
    assert.equal(asked.market, 2);
});

test("a currency's rate is read, or not known: never 1", async (t) => {
    const world = { market: traded(0.0023), feed: FEED, rate: undefined };
    const { api, asked, wait } = setup(t, world);
    await api.get();
    assert.equal(await api.getFiatRate("USD"), 1);
    assert.equal(asked.rate, 0);
    assert.deepEqual(await Promise.all([api.getFiatRate("JPY"), api.getFiatRate("jpy"), api.getFiatRate("JPY")]), [0, 0, 0]);
    assert.equal(asked.rate, 1);
    assert.equal(api.usdToFiat(12, "JPY"), null);
    assert.equal(api.pxaToFiat(1000, "JPY"), null);
    assert.equal(api.usdToFiat(12, "USD"), 12);

    // Asked again, but not at once.
    world.rate = 150;
    assert.equal(await api.getFiatRate("JPY"), 0);
    assert.equal(asked.rate, 1);
    wait(PricesAPI.RETRY_MS);
    assert.equal(await api.getFiatRate("JPY"), 150);
    assert.equal(api.usdToFiat(12, "JPY"), 1800);
    near(api.pxaToFiat(1000, "JPY"), 345);

    // Known once: it stays in use while the next readings fail.
    world.rate = undefined;
    wait(PricesAPI.FIAT_FRESHNESS_MS);
    assert.equal(await api.getFiatRate("JPY"), 150);
    assert.equal(asked.rate, 3);
    assert.equal(await api.getFiatRate("JPY"), 150);
    assert.equal(asked.rate, 3);
    world.rate = 151;
    wait(PricesAPI.RETRY_MS);
    assert.equal(await api.getFiatRate("JPY"), 151);
});

// ── What the screens are told ───────────────────────────────────────────────

/** An app whose prices are watched. `told` is the last thing the watcher heard. */
function watch(t, world, currency = "USD") {
    choose(currency);
    const { api: prices, asked, wait } = setup(t, world);
    const app = { prices, eventEmitter: new EventEmitter() };
    prices.proxy.eventEmitter = app.eventEmitter;
    const screen = { told: null, times: 0 };
    const stop = watchPrices(app, (now) => { screen.told = now; screen.times++; });
    const settle = () => new Promise((done) => setImmediate(done));
    return { app, asked, screen, stop, settle, pass: async (ms) => { wait(ms); await settle(); } };
}
const picture = ({ pxaUsd, pxsUsd, pxaPerPxs, currency, fiatRate, missing }) =>
    [pxaUsd, Math.round(pxsUsd * 1e4) / 1e4, pxaPerPxs, currency, fiatRate, missing ? "missing" : ""];

test("a screen is told nothing before the first answer, then all of it", async (t) => {
    const { screen, stop, settle } = watch(t, { market: traded(0.0023), feed: FEED, rate: 0.8 }, "CHF");
    assert.deepEqual(picture(screen.told), [0, 0, 0, "CHF", 0, ""]);
    await settle();
    assert.deepEqual(picture(screen.told), [0.0023, 2.9808, 1296, "CHF", 0.8, ""]);
    stop();
});

test("a price that cannot be read is missing, asked for again, and there once read", async (t) => {
    const world = { market: undefined, feed: FEED };
    const { asked, screen, stop, settle, pass } = watch(t, world);
    await settle();
    assert.deepEqual(picture(screen.told), [0, 0, 1296, "USD", 1, "missing"]);
    await pass(5000);
    assert.equal(asked.market, 1);
    await pass(5000);
    assert.equal(asked.market, 2);
    world.market = traded(0.0023);
    for (let i = 0; i < 4; i++) await pass(5000);
    assert.deepEqual(picture(screen.told), [0.0023, 2.9808, 1296, "USD", 1, ""]);

    // From then on once a minute, and the price stays when a reading fails.
    const count = asked.market;
    world.market = undefined;
    for (let i = 0; i < 12; i++) await pass(5000);
    assert.equal(asked.market, count);
    await pass(5000);
    assert.equal(asked.market, count + 1);
    assert.deepEqual(picture(screen.told), [0.0023, 2.9808, 1296, "USD", 1, ""]);
    stop();
});

test("another currency comes with its own rate, or with none", async (t) => {
    const world = { market: traded(0.0023), feed: FEED, rate: 0.8 };
    const { asked, screen, stop, settle, pass } = watch(t, world, "CHF");
    await settle();
    world.rate = undefined;
    choose("JPY");
    assert.deepEqual(picture(screen.told).slice(3), ["JPY", 0, ""]);
    await settle();
    assert.deepEqual(picture(screen.told).slice(3), ["JPY", 0, "missing"]);
    world.rate = 150;
    await pass(5000);
    await pass(5000);
    assert.deepEqual(picture(screen.told).slice(3), ["JPY", 150, ""]);
    choose("CHF");
    assert.deepEqual(picture(screen.told).slice(3), ["CHF", 0.8, ""]);
    assert.equal(asked.rate, 3);
    stop();
});

test("a currency chosen while nobody watches does not get the last one's rate", async (t) => {
    const world = { market: traded(0.0023), feed: FEED, rate: 0.8 };
    const { app, stop, settle } = watch(t, world, "CHF");
    await settle();
    stop();
    world.rate = undefined;
    choose("JPY");
    let told = null;
    const stop_again = watchPrices(app, (now) => { told = now; });
    assert.deepEqual(picture(told), [0.0023, 2.9808, 1296, "JPY", 0, ""]);
    stop_again();
});

test("nobody watching: nothing is asked, and nothing listened to", async (t) => {
    const { app, asked, screen, stop, settle, pass } = watch(t, { market: traded(0.0023), feed: FEED });
    await settle();
    assert.equal(app.eventEmitter.listenerCount("prices_updated"), 1);
    const { times } = screen;
    stop();
    assert.equal(app.eventEmitter.listenerCount("prices_updated"), 0);
    for (let i = 0; i < 30; i++) await pass(5000);
    assert.equal(asked.market, 1);
    assert.equal(screen.times, times);
});

// ── Votes ───────────────────────────────────────────────────────────────────

const FUND = { reward_balance: "1000.000 PIXA", recent_claims: "1000000", author_reward_curve: "linear" };
const chain = (feed, prices) => ({
    globals: {
        getRewardFund: async () => FUND,
        getDynamicGlobalProperties: async () => ({}),
        getCurrentMedianHistoryPrice: async () => { if (!feed) throw new Error("unreachable"); return feed; },
    },
    prices: { getSync: () => prices },
});

test("a vote is worth its PXS without a market price, and no money", async () => {
    const snap = await getRewardSnapshot(chain(FEED, { ratio: 0 }));
    assert.equal(snap.ok, true);
    const none = { pxaUsdPrice: 0, pxsUsdPrice: 0, fiatRate: 0, currency: "CHF" };
    const value = valueOfRshares(1296, snap, none);
    near(value.pxa, 1.296);
    near(value.pxs, 0.001);
    assert.equal(value.usd, 0);
    assert.equal(fiatText(value.usd, none), "");
    assert.equal(fiatText(5, { ...none, pxaUsdPrice: 0.0023 }), "", "the rate to CHF is not known");
    assert.equal(fiatText(5, { ...none, fiatRate: 0.8 }), "", "PXA has no price");
    assert.equal(fiatText(5, { ...none, pxaUsdPrice: 0.0023, fiatRate: 0.8 }), "4.00 CHF");
    assert.equal(fiatText(-5, { pxaUsd: 0.0023, currency: "USD", fiatRate: 1 }), "-5.00 USD");
});

test("a vote is not counted at one PXS for one PXA when no feed can be read", async () => {
    const last = await getRewardSnapshot(chain(null, { ratio: 1296 }));
    assert.equal(last.ok, true);
    near(rewardPxsPerPxa(last, null), 1 / 1296);
    const never = await getRewardSnapshot(chain(null, { ratio: 0 }));
    assert.equal(never.ok, false);
    assert.equal(rewardPxsPerPxa(never, null), 0);
    assert.equal(rewardPxsPerPxa(null, null), 0);
    near(rewardPxsPerPxa(never, { pxaUsdPrice: 0.0023, pxsUsdPrice: 2.3 }), 0.001);
});
