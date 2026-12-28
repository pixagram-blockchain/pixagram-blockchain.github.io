// ═════════════════════════════════════════════════════════════════════════════
// utils/market.js — PXA into PXS and back: by the chain, or on its market
// ═════════════════════════════════════════════════════════════════════════════
// The convert dialog (PixaWalletSwapDialog) offers two ways:
//
//   conversion  the chain itself, at the witnesses' price and over ~3.5 days:
//               `collateralized_convert` for PXA → PXS, `convert` for
//               PXS → PXA. The first one is refused while the chain prints no
//               PXS, that is while the PXS supply is above its limit
//               (printingStopped);
//   market      the orders other accounts left on the chain's own order book,
//               at their prices, at once and without a fee: a
//               `limit_order_create` that is filled whole or not at all
//               (fill_or_kill), so nothing is ever left waiting in the book.
//
// A price is PXS for one PXA. A bid buys PXA (its owner pays PXS), an ask
// sells some: PXA → PXS sells to the bids, PXS → PXA buys from the asks, the
// best price first.
//
// Amounts are integers, in thousandths, multiplied and rounded down the way
// the node does it (pixacore: asset.cpp, and match() in database_market.cpp):
// on the same book, an estimate is what the chain pays.
//
// This file imports nothing and touches no DOM: worker/test/market.test.js
// runs it as it is.

/** Orders read on each side of the book, and trades read for the list. */
export const BOOK_DEPTH = 200;
export const TRADES_SHOWN = 20;

// An order less than half as good as the leading one is no offer to somebody
// who converts (books collect "one day, maybe" orders): neither counted nor
// drawn. The leading order is the best one that is not dust, that is not a
// hundred times smaller than the largest: 0.001 PXS at a fancy price would
// otherwise hide every real offer behind it.
const REACH = 0.5;
const DUST = 100;

// How far below the last price it needs an order may still be filled, in basis
// points: the book can move between the estimate and the block.
const TOLERANCE_BPS = 100;
const BPS = 10000;

// collateralized_convert: half of the collateral is converted, less a 5% fee.
const FEE_BPS = 500;

/** a × b ÷ c on integers, rounded down, without passing 2^53 on the way. */
const mulDiv = (a, b, c) => Number((BigInt(a) * BigInt(b)) / BigInt(c));

/** Thousandths in an asset as the chain writes it ("2537.904 PIXA"), else 0. */
const millisOf = (asset) => {
    const m = /^(\d{1,15})\.(\d{3}) [A-Z]{3,6}$/.exec(typeof asset === "string" ? asset : "");
    const n = m ? Number(m[1] + m[2]) : 0;
    return Number.isSafeInteger(n) ? n : 0;
};

const isPxs = (asset) => / PXS$/.test(asset);

// ── The chain's own conversions ────────────────────────────────────────────

/**
 * True while the chain creates no PXS: the PXS supply is at or above its limit
 * (20% of the total value), and PXA → PXS is refused. The other direction
 * never is.
 */
export const printingStopped = (globalProps) => {
    const rate = globalProps && globalProps.pxs_print_rate;
    return rate != null && rate !== "" && Number(rate) === 0;
};

/** The limit on the PXS supply, in percent. */
export const supplyLimitOf = (globalProps) => (Number(globalProps && globalProps.pxs_stop_percent) || 2000) / 100;

/**
 * Thousandths of a PXS that `amount` thousandths of a PXA, locked as
 * collateral, are paid at once: half of it, less the fee, at the lowest price
 * of PXA in the feed's window (`current_min_history` of get_feed_history), not
 * at the median. null without that price.
 */
export const quoteCollateralized = (amount, lowestPrice) => {
    const pxs = millisOf(lowestPrice && lowestPrice.base);
    const pxa = millisOf(lowestPrice && lowestPrice.quote);
    if (!pxs || !pxa) return null;
    return mulDiv(Math.floor(amount / 2), pxs * BPS, pxa * (BPS + FEE_BPS));
};

// ── The order book ─────────────────────────────────────────────────────────

/** How much an order gives for one unit of what it takes: the higher, the better for the taker. */
const worth = (order) => order.base / order.quote;

const leading = (side) => {
    const largest = side.reduce((max, order) => Math.max(max, order.forSale), 0);
    return side.find((order) => order.forSale * DUST >= largest);
};

// One order: it gives `base` for each `quote`, and has `forSale` of the first
// left, for which it `wants` so much of the second.
const readSide = (orders, givesPxs) => {
    const side = [];
    for (const o of Array.isArray(orders) ? orders : []) {
        const p = o && o.order_price;
        if (!p || isPxs(p.base) !== givesPxs || isPxs(p.quote) === givesPxs) continue;
        const base = millisOf(p.base);
        const quote = millisOf(p.quote);
        const forSale = Number(givesPxs ? o.pxs : o.pixa);
        if (!base || !quote || !Number.isSafeInteger(forSale) || forSale <= 0) continue;
        const wants = mulDiv(forSale, quote, base);
        if (wants > 0) side.push({ base, quote, forSale, wants, price: givesPxs ? base / quote : quote / base });
    }
    side.sort((a, b) => worth(b) - worth(a));
    const lead = leading(side);
    return side.filter((order) => worth(order) >= worth(lead) * REACH);
};

/** The book of condenser_api.get_order_book, best prices first; null when it is not one. */
export const readBook = (raw) => (raw && Array.isArray(raw.bids) && Array.isArray(raw.asks)
    ? { bids: readSide(raw.bids, true), asks: readSide(raw.asks, false) }
    : null);

/** The orders that a conversion of `currency` ("PXA" or "PXS") trades with. */
export const ordersFor = (book, currency) => (!book ? [] : currency === "PXS" ? book.asks : book.bids);

/** The most those orders can take, in thousandths of the currency converted. */
export const capacityOf = (orders) => orders.reduce((sum, order) => sum + order.wants, 0);

/**
 * What `amount` thousandths get from `orders` right now: { received, minimum,
 * worst } or null when they cannot take it whole, or when it is worth less
 * than 0.001. `minimum` is what the order asks for: an order is matched up to
 * one price, so it is counted at the last price it needs, less the tolerance,
 * while `received` adds up what each order pays. `worst` is the last order.
 */
export const quoteMarket = (orders, amount) => {
    if (!Number.isSafeInteger(amount) || amount <= 0) return null;
    let left = amount;
    let received = 0;
    for (const order of orders) {
        if (left > order.wants) {
            received += order.forSale;
            left -= order.wants;
            continue;
        }
        received += mulDiv(left, order.base, order.quote);
        if (received < 1) return null;
        const atWorst = (BigInt(amount) * BigInt(order.base) * BigInt(BPS - TOLERANCE_BPS)) / (BigInt(order.quote) * BigInt(BPS));
        return { received, minimum: Math.max(1, Number(atWorst)), worst: order };
    }
    return null;
};

// ── Ticker and trades ──────────────────────────────────────────────────────

const positive = (value) => {
    const n = Number(value);
    return Number.isFinite(n) && n > 0 ? n : null;
};

/** The gap between the best bid and the best ask, as a share of their middle; null without both. */
export const spreadOf = (bid, ask) => (bid > 0 && ask > 0 ? (2 * (ask - bid)) / (ask + bid) : null);

/** condenser_api.get_ticker as numbers; a price nobody has set yet is null. */
export const readTicker = (raw) => {
    if (!raw) return null;
    const bid = positive(raw.highest_bid);
    const ask = positive(raw.lowest_ask);
    return { last: positive(raw.latest), bid, ask, spread: spreadOf(bid, ask), volume: millisOf(raw.pixa_volume) };
};

/**
 * condenser_api.get_recent_trades, newest first: { date, sold, pxa, pxs,
 * price }. `sold` is the side of whoever came to trade: true for PXA → PXS.
 */
export const readTrades = (raw) => (Array.isArray(raw) ? raw : []).filter(Boolean).map((trade) => {
    const sold = !isPxs(trade.current_pays);
    const pxa = millisOf(sold ? trade.current_pays : trade.open_pays);
    const pxs = millisOf(sold ? trade.open_pays : trade.current_pays);
    return { date: trade.date, sold, pxa, pxs, price: pxs / pxa };
}).filter((trade) => trade.pxa > 0 && trade.pxs > 0);

/** Decimals that show four significant digits of a price: 0.0007881, 0.1026, 12.35. */
export const priceDecimals = (price) => (price > 0 ? Math.min(12, Math.max(2, 3 - Math.floor(Math.log10(price)))) : 3);

// ── The two arms of the "V" ────────────────────────────────────────────────

// Half of the space between the arms; an arm and its half make 1.
const GAP = 0.025;

/**
 * The book as a depth chart, on a horizontal axis from -1 to 1: the bids go
 * down to the left of the middle, the asks up to the right, and the height is
 * how much PXA the orders from the best price to that one add up to. Each arm
 * starts at its own leading price, so a wide spread takes no room, and both
 * have the same scale: how far a price is from the leading one, as a ratio.
 *
 * points  { x, price, bid | ask, pxs } from left to right. A step reaches from
 *         its point back towards the middle on the left arm (stepBefore) and
 *         away from it on the right one (stepAfter). `edge`: an arm's foot.
 * ticks   { x, price }: where each arm starts and ends.
 * total   { bid, ask }, thousandths of a PXA.
 * place   (order) → its x.
 */
export const depthOf = (book) => {
    const sides = [
        { orders: book.bids, key: "bid", sign: -1, lead: leading(book.bids) },
        { orders: book.asks, key: "ask", sign: 1, lead: leading(book.asks) },
    ];
    const away = (order, lead) => Math.max(0, Math.log(worth(lead) / worth(order)));
    // A little more than the farthest order, so that the last step shows.
    const span = 1.08 * Math.max(0.01, ...sides.map(({ orders, lead }) => (lead ? away(orders[orders.length - 1], lead) : 0)));
    const xOf = (order, { sign, lead }) => sign * (GAP + (1 - GAP) * (away(order, lead) / span));

    const total = { bid: 0, ask: 0 };
    const arms = sides.map((side) => {
        const { orders, key, sign, lead } = side;
        if (!lead) return { points: [], ticks: [] };
        let pxs = 0;
        const points = orders.map((order) => {
            total[key] += key === "bid" ? order.wants : order.forSale;
            pxs += key === "bid" ? order.forSale : order.wants;
            return { x: xOf(order, side), price: order.price, [key]: total[key], pxs };
        });
        return {
            points: [
                { x: sign * (GAP - 1e-6), price: lead.price, [key]: 0, pxs: 0, edge: true },
                ...points,
                { ...points[points.length - 1], x: sign },
            ],
            ticks: [{ x: sign * GAP, price: lead.price }, { x: sign, price: lead.price * Math.exp(sign * span) }],
        };
    });
    const across = (part) => [...arms[0][part]].reverse().concat(arms[1][part]);
    return {
        points: across("points"),
        ticks: across("ticks"),
        total,
        place: (order) => xOf(order, sides[book.bids.includes(order) ? 0 : 1]),
    };
};
