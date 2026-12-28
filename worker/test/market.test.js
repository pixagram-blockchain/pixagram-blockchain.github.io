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
    assert.equal(place(book.bids[0]), -0.025);
    assert.equal(place(book.asks[0]), 0.025);
    assert.ok(place(book.asks[1]) > 0.025 && place(book.bids[9]) > -1);

    // One side, or none.
    assert.deepEqual(depthOf(readBook({ bids: [], asks: [ask(1000, 0.8)] })).ticks.map((tick) => tick.x), [0.025, 1]);
    assert.deepEqual(depthOf(readBook({ bids: [], asks: [] })).points, []);
});
