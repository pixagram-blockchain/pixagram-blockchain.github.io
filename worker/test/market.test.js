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
    printingStopped, supplyLimitOf, quoteCollateralized,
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
    assert.equal(supplyLimitOf(null), 20);
});

test("a collateralized conversion pays what the chain paid", () => {
    // Block 572,803: 230,769.130 PIXA locked, 2,120.079 PXS paid at once.
    assert.equal(quoteCollateralized(230769130, { base: "1.000 PXS", quote: "51.833 PIXA" }), 2120079);
    assert.equal(quoteCollateralized(1000, null), null);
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
