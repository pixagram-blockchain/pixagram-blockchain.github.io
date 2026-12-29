// Converting PXA and PXS: src/js/utils/market.js.
//
// It is the app's code, not the Worker's. It is tested here because this is
// the test run the deployment has (like nft-history.test.js), and because what
// it computes is money: the amount the convert dialog announces, and the
// minimum it signs for.
import test from "node:test";
import assert from "node:assert/strict";
import { copyFileSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";

// The app's package.json names no module type: the .mjs extension says it.
const dir = mkdtempSync(join(tmpdir(), "market-"));
const copy = join(dir, "market.mjs");
copyFileSync(new URL("../../src/js/utils/market.js", import.meta.url), copy);
const {
    CONVERSION_LIMITS_TIME, comesBackUnpaid,
    printingStopped, supplyLimitOf, taperStartOf, quoteCollateralized, quoteConversion, conversionLimitsOf,
    readBook, ordersFor, capacityOf, quoteMarket,
    bestOf, readPrice, wantedAt, quoteOffer, withOffer, readOffers, OFFER_DAYS,
    readTicker, readTrades, spreadOf, priceDecimals, depthOf,
} = await import(pathToFileURL(copy).href);
test.after(() => rmSync(dir, { recursive: true, force: true }));

const bid = (pxs, pixa, left = pxs) => ({ order_price: { base: `${pxs.toFixed(3)} PXS`, quote: `${pixa.toFixed(3)} PIXA` }, pxs: Math.round(left * 1000), pixa: 0 });
const ask = (pixa, pxs, left = pixa) => ({ order_price: { base: `${pixa.toFixed(3)} PIXA`, quote: `${pxs.toFixed(3)} PXS` }, pixa: Math.round(left * 1000), pxs: 0 });

// The chain's book on 2026-12-28 at 10:25 UTC: ten bids, and one ask of a few
// PXA at a hundred times their price.
const LIVE = {
    bids: [
        bid(2, 2537.904), bid(2.5, 3206.128), bid(3, 3888.723), bid(3.5, 4586.157), bid(4, 5298.919),
        bid(5, 6697.245), bid(6, 8126.994), bid(7, 9589.237), bid(8, 11085.095), bid(9, 12615.740),
    ],
    asks: [ask(0.234, 0.024)],
};

test("PXA to PXS is refused by the chain while it prints no PXS", () => {
    assert.equal(printingStopped({ pxs_print_rate: 0 }), true);
    assert.equal(printingStopped({ pxs_print_rate: 10000 }), false);
    // Not read yet, or a node that does not say: not known to be refused.
    assert.equal(printingStopped(null), false);
    assert.equal(printingStopped({}), false);
    assert.equal(supplyLimitOf({ pxs_stop_percent: 2000 }), 20);
    assert.equal(supplyLimitOf({ pxs_stop_percent: 1500 }), 15);
    // No answer yet: the limit that goes with the date.
    assert.equal(supplyLimitOf(null), Date.now() < CONVERSION_LIMITS_TIME ? 20 : 15);
    assert.equal(taperStartOf({ pxs_start_percent: 2000, pxs_stop_percent: 2000 }), null);
    assert.equal(taperStartOf({ pxs_start_percent: 1000, pxs_stop_percent: 1500 }), 10);
    assert.equal(taperStartOf(null), null);
});

test("a collateralized conversion pays what the chain paid", () => {
    // Block 572,803: 230,769.130 PIXA locked, 2,120.079 PXS paid at once.
    assert.equal(quoteCollateralized(230769130, { base: "1.000 PXS", quote: "51.833 PIXA" }), 2120079);
    assert.equal(quoteCollateralized(1000, null), null);
});

// ── Hardfork 32: what an account may convert ───────────────────────────────

test("a conversion of PXS that still waits when hardfork 32 starts is not paid", () => {
    assert.equal(CONVERSION_LIMITS_TIME, Date.parse("2026-12-31T12:00:00Z"));
    // Before it, by the date it is set for.
    for (const [conversion_date, unpaid] of [
        ["2026-12-31T11:59:57", false],   // paid before it
        ["2026-12-31T12:00:00", false],   // paid in its first block, before it applies
        ["2026-12-31T12:00:03", true],
        ["2027-01-04T00:00:00", true],    // requested in the last moment
    ]) assert.equal(comesBackUnpaid({ conversion_date }, false), unpaid, conversion_date);
    assert.equal(comesBackUnpaid({}, false), false);
    // Once it is live, by what the node says, also when it started late.
    const conversion_date = "2027-01-04T12:00:00";
    assert.equal(comesBackUnpaid({ conversion_date }, true), true);
    assert.equal(comesBackUnpaid({ conversion_date, max_payout: pixa(25919460) }, true), false);
});

const pixa = (n) => ({ amount: String(n), precision: 3, nai: "@@000000021" });
const pxs = (n) => ({ amount: String(n), precision: 3, nai: "@@000000013" });
const vests = (n) => ({ amount: String(n), precision: 6, nai: "@@000000037" });

// The chain on 2026-12-28 at 23:08 UTC, with the limit of hardfork 32 and
// fewer PXS, so that some can be created.
const FEED = {
    current_median_history: { base: "1.000 PXS", quote: "1296.958 PIXA" },
    current_min_history: { base: "1.000 PXS", quote: "2209.144 PIXA" },
};
const GLOBALS = {
    pxs_print_rate: 10000, pxs_start_percent: 1000, pxs_stop_percent: 1500,
    current_supply: "115423144.573 PIXA", current_pxs_supply: "249000.000 PXS",
    total_vesting_fund_pixa: "105325707.124 PIXA", total_vesting_shares: "105325703.427736 VESTS",
};
const FUND = { pxs_balance: pxs(240493693) };

// 1,000,000 PXP, nothing leased, 10 PXS, 25,000 PXA of its power used.
const accountWith = (fields) => ({
    vesting_shares: vests(1000000000000), pxs_balance: pxs(10000), savings_pxs_balance: pxs(0), reward_pxs_balance: pxs(0),
    conversion_power_limit: pixa(100000003), conversion_power_used: pixa(25000000),
    conversion_power_returns: [{ time: "2026-12-31T00:00:00", amount: pixa(20000000) }, { time: "2027-01-03T00:00:00", amount: pixa(5000000) }],
    transfer_restricted: false, vote_restricted: false, ...fields,
});

// What the node does with a conversion (pixacore, hive_evaluator_transfer.cpp),
// written out once more: the first rule that refuses it, or null.
const nodeOf = ({ account, treasury = FUND, globalProps = GLOBALS, feed = FEED }) => {
    const digits = (a) => BigInt(typeof a === "string" ? a.replace(/[^0-9]/g, "") : a.amount);
    const [low, median] = [feed.current_min_history, feed.current_median_history];
    const worth = (n, price) => (n * digits(price.quote)) / digits(price.base);
    const free = digits(account.conversion_power_limit) - digits(account.conversion_power_used);
    return {
        convert: (amount) => {
            const value = worth(BigInt(amount), median);
            return value <= 0n ? "too little" : value * 2n > free ? "power" : null;
        },
        collateralized: (amount) => {
            const created = ((BigInt(amount) / 2n) * digits(low.base) * 10000n) / (digits(low.quote) * 10500n);
            if (created <= 0n) return "too little";
            const value = worth(digits(globalProps.current_pxs_supply) + created - digits(treasury.pxs_balance), median);
            const total = value + digits(globalProps.current_supply);
            if ((value * 10000n + total / 2n) / total >= BigInt(globalProps.pxs_stop_percent)) return "supply";
            if (worth(created, low) > free) return "power";
            const held = digits(account.pxs_balance) + digits(account.savings_pxs_balance) + digits(account.reward_pxs_balance) + created;
            const stake = (digits(account.vesting_shares) * digits(globalProps.total_vesting_fund_pixa)) / digits(globalProps.total_vesting_shares);
            return stake > worth(held, low) ? null : "stake";
        },
    };
};

// The dialog's maximum is taken, and the next amount that brings more is not.
const sameAsNode = (state, reason) => {
    const limits = conversionLimitsOf({ treasury: FUND, globalProps: GLOBALS, feed: FEED, ...state });
    const node = nodeOf(state);
    assert.equal(limits.PXA.reason, reason);
    if (limits.PXA.max) assert.equal(node.collateralized(limits.PXA.max), null);
    assert.equal(node.collateralized(limits.PXA.max + 10000), reason);
    if (limits.PXS.max) assert.equal(node.convert(limits.PXS.max), null);
    assert.ok(["power", "too little"].includes(node.convert(limits.PXS.max + 1)));
    return limits;
};

test("from hardfork 32 on the weekly limit is the node's, to the last digit", () => {
    const limits = sameAsNode({ account: accountWith() }, "power");
    assert.deepEqual([limits.limit, limits.used, limits.free], [100000003, 25000000, 75000003]);
    // 75,000.003 PXA free: PXS worth that much can be created, and PXS worth
    // half of it converted back.
    assert.equal(limits.PXS.max, 28913);
    assert.equal(quoteConversion(28913, FEED.current_median_history), 37498946);
    assert.ok(Math.abs(limits.PXA.max / 75000003 - 2.1) < 0.0001);
    // What comes back is what the same power is good for on its own.
    const worth = (power) => {
        const { PXA, PXS } = conversionLimitsOf({
            account: accountWith({ conversion_power_limit: pixa(power), conversion_power_used: pixa(0) }), globalProps: GLOBALS, feed: FEED,
        });
        return { PXA: PXA.max, PXS: PXS.max };
    };
    assert.deepEqual(limits.returns, [
        { time: Date.UTC(2026, 11, 31), ...worth(20000000) },
        { time: Date.UTC(2027, 0, 3), ...worth(5000000) },
    ]);
    assert.equal(limits.restricted, false);
});

test("nothing can be converted without PXP, or once the limit is used up", () => {
    const none = sameAsNode({ account: accountWith({ vesting_shares: vests(0), conversion_power_limit: pixa(0), conversion_power_used: pixa(0), conversion_power_returns: [] }) }, "power");
    assert.deepEqual([none.PXA.max, none.PXS.max, none.free, none.stake], [0, 0, 0, 0]);
    // The same limit with PXP of its own, all of it delegated: the dialog tells the two apart.
    const away = sameAsNode({ account: accountWith({ conversion_power_limit: pixa(0), conversion_power_used: pixa(0), conversion_power_returns: [] }) }, "power");
    assert.deepEqual([away.PXS.max, away.stake > 0], [0, true]);
    // Power that went with a lease can leave more used than the limit.
    const over = sameAsNode({ account: accountWith({ conversion_power_used: pixa(100000009) }) }, "power");
    assert.deepEqual([over.PXA.max, over.PXS.max, over.free], [0, 0, 0]);
    // Then only what brings it below the limit comes back: 20,000 less the 5,000 over it, and 5,000.
    const late = conversionLimitsOf({ account: accountWith({ conversion_power_used: pixa(105000003) }), globalProps: GLOBALS, feed: FEED });
    assert.deepEqual(late.returns.map((r) => r.PXS), [15000000, 5000000].map((power) => conversionLimitsOf({
        account: accountWith({ conversion_power_limit: pixa(power), conversion_power_used: pixa(0) }), globalProps: GLOBALS, feed: FEED,
    }).PXS.max));
    const far = conversionLimitsOf({ account: accountWith({ conversion_power_used: pixa(125000003) }), globalProps: GLOBALS, feed: FEED });
    assert.deepEqual(far.returns, []);
});

test("new PXS stay worth less than the account's own PXP", () => {
    // 440 PXS are worth 972,023 PXA at the lowest price: 28,000 are left.
    const limits = sameAsNode({ account: accountWith({ pxs_balance: pxs(400000), savings_pxs_balance: pxs(30000), reward_pxs_balance: pxs(10000) }) }, "stake");
    assert.ok(limits.PXA.max > 0);
    // Its limit for the way out is the same as with fewer PXS.
    assert.equal(limits.PXS.max, conversionLimitsOf({ account: accountWith(), treasury: FUND, globalProps: GLOBALS, feed: FEED }).PXS.max);
    // PXP leased to an account count for its weekly limit, not here.
    assert.equal(sameAsNode({ account: accountWith({ vesting_shares: vests(0) }) }, "stake").PXA.max, 0);
});

test("new PXS stay below the limit on the supply, without the fund's", () => {
    const tight = { ...GLOBALS, current_pxs_supply: "256190.000 PXS" };
    const limits = sameAsNode({ account: accountWith(), globalProps: tight }, "supply");
    assert.ok(limits.PXA.max > 0);
    assert.equal(sameAsNode({ account: accountWith(), globalProps: { ...GLOBALS, current_pxs_supply: "270668.106 PXS" } }, "supply").PXA.max, 0);
    // The fund's balance could not be read: the other rules only.
    assert.equal(conversionLimitsOf({ account: accountWith(), globalProps: tight, feed: FEED }).PXA.reason, "power");
});

test("the limits are the node's for any price, stake and use", () => {
    let seed = 32;
    const random = (n) => { seed = (seed * 1103515245 + 12345) % 2147483648; return Math.floor((seed / 2147483648) * n); };
    for (let i = 0; i < 400; i++) {
        const price = (n) => ({ base: "1.000 PXS", quote: `${n}.${String(random(1000)).padStart(3, "0")} PIXA` });
        const median = 1 + random(5000);
        const feed = { current_median_history: price(median), current_min_history: price(median + 1 + random(3000)) };
        const stake = random(2000000);
        const limit = random(stake * 100 + 1);
        const account = accountWith({
            vesting_shares: vests(stake * 1000000), pxs_balance: pxs(random(2000000)),
            conversion_power_limit: pixa(limit), conversion_power_used: pixa(random(limit + 1)),
        });
        const node = nodeOf({ account, feed });
        const limits = conversionLimitsOf({ account, treasury: FUND, globalProps: GLOBALS, feed });
        if (limits.PXA.max) assert.equal(node.collateralized(limits.PXA.max), null);
        assert.notEqual(node.collateralized(limits.PXA.max + 10000), null);
        if (limits.PXS.max) assert.equal(node.convert(limits.PXS.max), null);
        assert.notEqual(node.convert(limits.PXS.max + 1), null);
    }
});

test("a restricted account, and nodes and answers without the limits", () => {
    assert.equal(conversionLimitsOf({ account: accountWith({ transfer_restricted: true }), treasury: FUND, globalProps: GLOBALS, feed: FEED }).restricted, true);
    const old = accountWith();
    delete old.conversion_power_limit;
    assert.equal(conversionLimitsOf({ account: old, treasury: FUND, globalProps: GLOBALS, feed: FEED }), null);
    assert.equal(conversionLimitsOf({ account: null, treasury: null, globalProps: null, feed: null }), null);
    assert.equal(conversionLimitsOf({ account: accountWith(), treasury: FUND, globalProps: GLOBALS, feed: null }), null);
    assert.equal(quoteConversion(1000, null), null);
});

test("PXA sells to the bids, PXS to the asks, the best price first", () => {
    const book = readBook(LIVE);
    assert.equal(ordersFor(book, "PXA"), book.bids);
    assert.equal(ordersFor(book, "PXS"), book.asks);
    // Within the first bid: 1000 × 2 / 2537.904, rounded down.
    assert.equal(quoteMarket(book.bids, 1000000).received, 788);
    // The first bid whole, the rest at the second one's price.
    const two = quoteMarket(book.bids, 3000000);
    assert.equal(two.received, 2000 + Math.floor((3000000 - 2537904) * 2500 / 3206128));
    assert.equal(two.worst, book.bids[1]);
});

test("the whole side is the most it takes", () => {
    const { bids, asks } = readBook(LIVE);
    assert.equal(capacityOf(bids), 67632142);
    assert.equal(quoteMarket(bids, 67632142).received, 50000);
    assert.equal(quoteMarket(bids, 67632143), null);
    assert.equal(capacityOf(asks), 24);
    assert.equal(quoteMarket(asks, 24).received, 234);
    assert.equal(quoteMarket([], 1000), null);
    // Worth less than 0.001 PXS.
    assert.equal(quoteMarket(bids, 1000), null);
});

test("the minimum lets every order the estimate counts on be matched", () => {
    const { bids } = readBook(LIVE);
    for (const amount of [2000, 1000000, 3000000, 25000000, 67632142]) {
        const { received, minimum, worst } = quoteMarket(bids, amount);
        assert.ok(minimum >= 1 && minimum <= received, `${amount}: ${minimum} of ${received}`);
        // The node matches while the order's own price is no better than the
        // resting one's: minimum / amount <= base / quote.
        assert.ok(BigInt(minimum) * BigInt(worst.quote) <= BigInt(amount) * BigInt(worst.base), String(amount));
    }
});

test("a partly filled order counts for what it has left", () => {
    const { bids } = readBook({ bids: [bid(2, 2000, 0.5)], asks: [] });
    assert.equal(capacityOf(bids), 500000);
    assert.equal(quoteMarket(bids, 500000).received, 500);
});

test("orders far from the market are no offers, and dust sets no price", () => {
    const far = readBook({ bids: [bid(2, 2000), bid(1, 1900), bid(1, 100000)], asks: [] });
    assert.equal(far.bids.length, 2);
    // 0.001 PXS at a fancy price stays first in line, and hides nobody.
    const dust = readBook({ bids: [bid(0.001, 0.001), bid(2, 2000)], asks: [] });
    assert.equal(dust.bids.length, 2);
    assert.equal(quoteMarket(dust.bids, 1000001).received, 1001);
    assert.equal(readBook(null), null);
    assert.equal(readBook({ bids: [{}, null, { order_price: { base: "x", quote: "y" } }], asks: [] }).bids.length, 0);
});

test("a price is read as it was typed, to the last digit", () => {
    const ratio = (text) => { const p = readPrice(text); return p && [p.pxs, p.pxa]; };
    assert.deepEqual(ratio("0.0007965"), [7965n, 10000000n]);
    assert.deepEqual(ratio("12."), [12n, 1n]);
    assert.deepEqual(ratio(".5"), [5n, 10n]);
    assert.deepEqual(ratio("0.000000000001"), [1n, 1000000000000n]);
    for (const none of ["", "0", "0.000", ".", "-1", "1e3", "1,5", "0.0000000000001", null, undefined, 1]) assert.equal(ratio(none), null, String(none));
});

test("an offer asks for its price, rounded up", () => {
    const at = (text, currency, amount) => wantedAt(readPrice(text), currency, amount);
    // 1,000 PXA at 0.0007903 are 0.7903 PXS, and 10 PXS at 0.0008295 are 12,055.4550... PXA.
    assert.equal(at("0.0007903", "PXA", 1000000), 791);
    assert.equal(at("0.0008295", "PXS", 10000), 12055456);
    assert.equal(at("0.00075", "PXA", 50000000), 37500);
    // The smallest amount asks for something, and nothing asks for nothing.
    assert.equal(at("0.0007903", "PXA", 1), 1);
    for (const amount of [0, -1, 1.5, NaN, undefined]) assert.equal(at("0.0007903", "PXA", amount), null);
    assert.equal(at("", "PXA", 1000), null);
    assert.equal(at("0.000000000001", "PXS", 1000000000), null, "more than an amount can be");
});

test("an offer takes the orders at its price or better, and the rest waits", () => {
    const { all } = readBook(LIVE);
    // Nobody pays that much: all of it waits.
    assert.deepEqual(quoteOffer(all.bids, 50000000, 41500), { received: 0, sold: 0, waits: 50000000, asks: 41500, worst: null });
    // 0.00075: the five best bids, 15 PXS for 19,517.831 PXA. The rest asks
    // for its share of 37.5 PXS.
    const part = quoteOffer(all.bids, 50000000, 37500);
    assert.equal(part.worst, all.bids[4]);
    assert.deepEqual([part.received, part.sold, part.waits, part.asks], [15000, 19517831, 30482169, 22861]);
    // 0.0004: all of it is sold, at the prices of the bids and not at 0.0004.
    const whole = quoteOffer(all.bids, 50000000, 20000);
    assert.deepEqual([whole.received, whole.sold, whole.waits, whole.asks], [quoteMarket(all.bids, 50000000).received, 50000000, 0, 0]);
    // No market yet.
    assert.equal(quoteOffer([], 1000, 1).waits, 1000);
});

test("an offer at exactly the price of an order takes it", () => {
    const { all } = readBook({ bids: [bid(2, 2000)], asks: [] });
    assert.equal(quoteOffer(all.bids, 1000000, 1000).sold, 1000000);
    assert.equal(quoteOffer(all.bids, 1000000, 1001).sold, 0);
});

test("a rest that is worth nothing does not wait: it goes back", () => {
    const { all } = readBook({ bids: [bid(1, 1000)], asks: [] });
    const { received, sold, waits, asks } = quoteOffer(all.bids, 1000400, 991);
    assert.deepEqual({ received, sold, waits, asks }, { received: 1000, sold: 1000000, waits: 0, asks: 0 });
});

test("an offer counts the orders that a conversion leaves aside", () => {
    // The ask at a hundred times the price is what "at any price" would take.
    const book = readBook({ bids: [], asks: [ask(1000, 0.8), ask(0.234, 0.024)] });
    assert.equal(book.asks.length, 1);
    assert.equal(book.all.asks.length, 2);
    assert.equal(bestOf(book.asks), book.all.asks[0]);
    assert.equal(bestOf([]), undefined);
    assert.equal(quoteOffer(book.all.asks, 1000, wantedAt(readPrice("0.2"), "PXS", 1000)).received, 1000234);
});

test("the chart shows an offer where it waits", () => {
    const book = readBook(LIVE);
    // PXA waits among the asks. The only one there was is far from it now.
    const sell = quoteOffer(book.all.bids, 50000000, 41500);
    const sold = withOffer(book, "PXA", 50000000, 41500, sell);
    assert.deepEqual(sold.book.asks, [sold.order]);
    assert.equal(sold.order.price, 0.00083);
    assert.deepEqual(depthOf(sold.book).place(sold.order), { x: 0.025, height: 50000000 });
    // PXS among the bids: the best one, then in the middle of them.
    const best = withOffer(book, "PXS", 10000, 12055456, quoteOffer(book.all.asks, 10000, 12055456));
    assert.equal(best.book.bids[0], best.order);
    assert.equal(best.book.bids.length, 11);
    const middle = withOffer(book, "PXS", 10000, 13000000, quoteOffer(book.all.asks, 10000, 13000000));
    assert.equal(middle.book.bids.indexOf(middle.order), 3);
    assert.ok(depthOf(middle.book).place(middle.order).x < -0.025);
    // What is not drawn has no place.
    assert.equal(depthOf(sold.book).place(book.asks[0]), undefined);
});

test("an account's offers, the newest first", () => {
    const offers = readOffers([
        { id: 61, created: "2026-12-09T11:43:12", expiration: "2027-01-06T11:40:36", seller: "yecier", orderid: 1796816437, for_sale: 215, sell_price: { base: "0.234 PIXA", quote: "0.024 PXS" }, real_price: "0.10256410256410256", rewarded: false },
        { id: 1738, created: "2026-12-28T12:29:42", expiration: "2026-12-28T13:29:42", seller: "pixtopia", orderid: 4066362078, for_sale: 2000, sell_price: { base: "2.000 PXS", quote: "2663.788 PIXA" }, rewarded: false },
        { sell_price: null }, null,
    ]);
    assert.deepEqual(offers.map((offer) => [offer.orderId, offer.currency, offer.amount, offer.asks]), [[4066362078, "PXS", 2000, 2663788], [1796816437, "PXA", 215, 22]]);
    assert.equal(offers[1].price, 24 / 234);
    assert.equal(offers[0].price, 2000 / 2663788);
    assert.deepEqual(readOffers(null), []);
    // The chain takes 28 days at most.
    assert.ok(OFFER_DAYS < 28);
});

test("ticker, spread and trades", () => {
    const ticker = readTicker({ latest: "0.00084344696531999", lowest_ask: "0.10256410256410256", highest_bid: "0.00078805187272647", pixa_volume: "1543.549 PIXA", pxs_volume: "1.301 PXS" });
    assert.equal(ticker.volume, 1543549);
    assert.ok(Math.abs(ticker.spread - 1.9695) < 1e-3);
    const empty = readTicker({ latest: "0.00000000000000000", lowest_ask: "0", highest_bid: "0", pixa_volume: "0.000 PIXA" });
    assert.deepEqual(empty, { last: null, bid: null, ask: null, spread: null, volume: 0 });
    assert.equal(readTicker(null), null);
    assert.equal(spreadOf(null, 1), null);

    const trades = readTrades([
        { date: "2026-12-25T23:47:36", current_pays: "1185.611 PIXA", open_pays: "1.000 PXS", taker: "a", maker: "b" },
        { date: "2026-12-01T23:04:57", current_pays: "3.000 PXS", open_pays: "100.000 PIXA", taker: "a", maker: "b" },
        null,
    ]);
    assert.deepEqual(trades.map((trade) => [trade.sold, trade.pxa, trade.pxs]), [[true, 1185611, 1000], [false, 100000, 3000]]);
    assert.equal(trades[1].price, 0.03);
    assert.deepEqual(readTrades(null), []);
});

test("a price keeps four significant digits", () => {
    assert.equal((0.00078805187).toFixed(priceDecimals(0.00078805187)), "0.0007881");
    assert.equal((0.1025641).toFixed(priceDecimals(0.1025641)), "0.1026");
    assert.equal((12.3456).toFixed(priceDecimals(12.3456)), "12.35");
});

test("the chart's two arms start at the middle and rise outwards", () => {
    const book = readBook({ bids: LIVE.bids, asks: [ask(1000, 0.8), ask(2000, 1.7)] });
    const { points, ticks, total, place } = depthOf(book);
    assert.deepEqual(total, { bid: 67632142, ask: 3000000 });
    for (let i = 1; i < points.length; i++) assert.ok(points[i].x >= points[i - 1].x);
    assert.equal(points[0].x, -1);
    assert.equal(points[points.length - 1].x, 1);
    assert.equal(points[0].bid, total.bid);
    assert.equal(points[points.length - 1].ask, total.ask);
    assert.deepEqual(ticks.map((tick) => tick.x), [-1, -0.025, 0.025, 1]);
    for (let i = 1; i < ticks.length; i++) assert.ok(ticks[i].price > ticks[i - 1].price);
    assert.deepEqual(place(book.bids[0]), { x: -0.025, height: 2537904 });
    assert.deepEqual(place(book.asks[0]), { x: 0.025, height: 1000000 });
    assert.ok(place(book.asks[1]).x > 0.025 && place(book.bids[9]).x > -1);
    assert.equal(place(book.bids[9]).height, total.bid);

    // One side, or none.
    assert.deepEqual(depthOf(readBook({ bids: [], asks: [ask(1000, 0.8)] })).ticks.map((tick) => tick.x), [0.025, 1]);
    assert.deepEqual(depthOf(readBook({ bids: [], asks: [] })).points, []);
});
