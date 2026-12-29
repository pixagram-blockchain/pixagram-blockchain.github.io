// ═════════════════════════════════════════════════════════════════════════════
// utils/market.js — PXA into PXS and back: by the chain, or on its market
// ═════════════════════════════════════════════════════════════════════════════
// The convert dialog (PixaWalletSwapDialog) offers two ways:
//
//   conversion  the chain itself, at the witnesses' price and over ~3.5 days:
//               `collateralized_convert` for PXA → PXS, `convert` for
//               PXS → PXA. The first one is refused while the chain prints no
//               PXS, that is while the PXS supply is above its limit
//               (printingStopped). From hardfork 32 on both are limited by the
//               account's PXP (conversionLimitsOf);
//   market      the chain's own order book, without a fee, by a
//               `limit_order_create`. Either at once, for the orders other
//               accounts left there and at their prices: filled whole or not
//               at all (fill_or_kill). Or as an offer, at a price of one's
//               own: what nobody takes yet waits in the book until somebody
//               does, for OFFER_DAYS at most, or until it is cancelled.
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

// How long an offer waits. The chain takes 28 days at most, counted from its
// head block, whose time is a little behind the browser's.
export const OFFER_DAYS = 27;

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
 * (supplyLimitOf), and PXA → PXS is refused. The other direction does not
 * depend on it.
 */
export const printingStopped = (globalProps) => {
    const rate = globalProps && globalProps.pxs_print_rate;
    return rate != null && rate !== "" && Number(rate) === 0;
};

/** The hardfork that limits conversions, and when it is set for: 31 December 2026, 12:00 UTC. It can start later, never earlier. */
export const CONVERSION_LIMITS_HARDFORK = 32;
export const CONVERSION_LIMITS_TIME = Date.UTC(2026, 11, 31, 12);

/**
 * The limit on the PXS supply, in percent of the total value: 20, and 15 from
 * hardfork 32 on. Until the node has answered, the one that goes with the date.
 */
export const supplyLimitOf = (globalProps) =>
    (Number(globalProps && globalProps.pxs_stop_percent) || (Date.now() < CONVERSION_LIMITS_TIME ? 2000 : 1500)) / 100;

/**
 * From this supply on, in percent as well, the part of the content rewards that
 * is paid in PXS shrinks, down to nothing at the limit: 10 from hardfork 32
 * on. null without such a range, as before it.
 */
export const taperStartOf = (globalProps) => {
    const start = Number(globalProps && globalProps.pxs_start_percent) / 100;
    return start > 0 && start < supplyLimitOf(globalProps) ? start : null;
};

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

/**
 * Thousandths of a PXA that `amount` thousandths of a PXS are worth at the
 * witnesses' median (`current_median_history`). From hardfork 32 on a conversion
 * never pays more than this, measured when it starts. null without that price.
 */
export const quoteConversion = (amount, medianPrice) => {
    const pxs = millisOf(medianPrice && medianPrice.base);
    const pxa = millisOf(medianPrice && medianPrice.quote);
    return pxs && pxa ? mulDiv(amount, pxa, pxs) : null;
};

/**
 * Whether a waiting conversion of PXS is one that hardfork 32 leaves unpaid: it
 * was requested before the hardfork and still waits when that starts. Its PXS
 * come back on the same date, `conversion_date` (UTC, as the node writes it).
 * `request`: a row of database_api.find_pxs_conversion_requests. Once the
 * hardfork has started (`live`), those requested after it have a `max_payout`,
 * whenever that was; until then, the date it is set for has to do.
 */
export const comesBackUnpaid = (request, live) => (live
    ? !request.max_payout
    : Date.parse(`${request.conversion_date}Z`) > CONVERSION_LIMITS_TIME);

// ── What an account may convert, from hardfork 32 on ───────────────────────
//
// A conversion is measured in PXA, and an account has a limit on what its
// conversions of seven days add up to: 10% of the value of its PXP, the PXP
// leased to it included, what it leased out not. Creating PXS uses their value,
// PXS → PXA twice its value. What was used comes back after seven to eight
// days. Creating PXS has two more conditions: the account's own PXP stays worth
// more than all the PXS it holds, the new ones included, and the PXS supply
// stays below its limit. (pixacore: database_conversion_power.cpp and
// hive_evaluator_transfer.cpp)

/** What an account can convert in seven days, in percent of the value of its PXP: new PXS, and PXS into PXA. */
export const WEEKLY_PERCENT = Object.freeze({ PXA: 10, PXS: 5 });
const OUT_COST = 2;

const ZERO = BigInt(0);
const ONE = BigInt(1);

/** The smallest units in an asset, "1.234 PIXA" or { amount: "1234", precision, nai }, as a BigInt; 0 when it is none. */
const unitsOf = (asset) => {
    const digits = asset && typeof asset === "object"
        ? String(asset.amount)
        : String(asset).replace(/^(\d+)\.(\d+) [A-Z]{3,6}$/, "$1$2");
    return /^\d{1,24}$/.test(digits) ? BigInt(digits) : ZERO;
};

/** A price of the feed: so many `pxs` for so many `pxa`, or null. */
const feedPrice = (price) => {
    const pxs = unitsOf(price && price.base);
    const pxa = unitsOf(price && price.quote);
    return pxs > ZERO && pxa > ZERO ? { pxs, pxa } : null;
};

/** The largest n for which n × times ÷ over, rounded down, is not above `most`. */
const largestFor = (most, times, over) => (most < ZERO ? ZERO : ((most + ONE) * over - ONE) / times);

// How many PXS can still be created below the limit on the supply. The node
// (calculate_PXS_percent) leaves the PXS of the Decentralized Pixa Fund out, and
// rounds the percentage to the nearest hundredth.
const roomInSupply = (globalProps, treasury, median) => {
    const stop = BigInt(Math.round(Number(globalProps.pxs_stop_percent) || 0));
    const others = unitsOf(globalProps.current_supply);
    const supply = unitsOf(globalProps.current_pxs_supply) - unitsOf(treasury.pxs_balance);
    const two = BigInt(2);
    const value = ((two * stop - ONE) * others - ONE) / (BigInt(2 * BPS + 1) - two * stop);
    return largestFor(value, median.pxa, median.pxs) - (supply > ZERO ? supply : ZERO);
};

/**
 * What the chain lets an account convert right now, in thousandths:
 *
 *   restricted  no value leaves the account, conversions included: it is on
 *               the transfer blacklist of the witnesses
 *   limit, used, free   what it can use in seven days, in PXA. Its own PXP
 *               count for that without those it delegated and the next step of
 *               its power down, with those delegated to it
 *   stake       what all of its own PXP is worth, in PXA
 *   returns     [{ time, PXA, PXS }]: when used power comes back, the oldest
 *               first (time in ms), and how much of each currency it is good
 *               for at today's prices
 *   PXA, PXS    { max, reason } for a conversion of that currency. `reason`
 *               is what keeps it from being more: "power", its weekly limit;
 *               "stake", the PXS it would hold; "supply", the PXS there are.
 *
 * `account` and `treasury` (the Decentralized Pixa Fund) are rows of
 * database_api.find_accounts; without the second, the room in the supply is
 * not counted. null when the node does not say, or without a price.
 */
export const conversionLimitsOf = ({ account, treasury, globalProps, feed }) => {
    const low = feedPrice(feed && feed.current_min_history);
    const median = feedPrice(feed && feed.current_median_history);
    if (!account || account.conversion_power_limit == null || !globalProps || !low || !median) return null;

    const limit = unitsOf(account.conversion_power_limit);
    const used = unitsOf(account.conversion_power_used);
    const left = (spent) => (limit > spent ? limit - spent : ZERO);
    const free = left(used);

    const shares = unitsOf(globalProps.total_vesting_shares);
    const stake = shares > ZERO ? (unitsOf(account.vesting_shares) * unitsOf(globalProps.total_vesting_fund_pixa)) / shares : ZERO;
    const held = unitsOf(account.pxs_balance) + unitsOf(account.savings_pxs_balance) + unitsOf(account.reward_pxs_balance);

    // What a weekly limit of so much PXA lets it create, and convert.
    const createdFor = (power) => largestFor(power, low.pxa, low.pxs);
    const convertedFor = (power) => largestFor(power / BigInt(OUT_COST), median.pxa, median.pxs);
    // The PXA that new PXS take: half of it is converted, less the fee (quoteCollateralized).
    const collateralFor = (pxs) => (pxs > ZERO ? largestFor(pxs, low.pxs * BigInt(BPS), low.pxa * BigInt(BPS + FEE_BPS)) * BigInt(2) : ZERO);

    // New PXS, by each of the three rules; the smallest one counts.
    let [reason, created] = ["power", createdFor(free)];
    for (const [rule, most] of [
        ["stake", stake > ZERO ? largestFor(stake - ONE, low.pxa, low.pxs) - held : ZERO],
        treasury ? ["supply", roomInSupply(globalProps, treasury, median)] : null,
    ].filter(Boolean)) {
        if (most < created) [reason, created] = [rule, most];
    }

    // Used power that comes back. An account whose PXP went away may have used
    // more than its limit: it can convert again once it is below it.
    const returns = [];
    let spent = used;
    for (const r of Array.isArray(account.conversion_power_returns) ? account.conversion_power_returns : []) {
        const time = Date.parse(`${r && r.time}Z`);
        const before = left(spent);
        spent -= unitsOf(r && r.amount);
        const power = left(spent) - before;
        if (time > 0 && power > ZERO) returns.push({ time, PXA: Number(collateralFor(createdFor(power))), PXS: Number(convertedFor(power)) });
    }

    return {
        restricted: account.transfer_restricted === true,
        limit: Number(limit),
        used: Number(used),
        free: Number(free),
        stake: Number(stake),
        returns,
        PXA: { max: Number(collateralFor(created)), reason },
        PXS: { max: Number(convertedFor(free)), reason: "power" },
    };
};

// ── The order book ─────────────────────────────────────────────────────────

/** How much an order gives for one unit of what it takes: the higher, the better for the taker. */
const worth = (order) => order.base / order.quote;

/** The leading order of one side, the one that sets its price; undefined without any. */
export const bestOf = (side) => {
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
    return side.sort((a, b) => worth(b) - worth(a));
};

const inReach = (side) => {
    const lead = bestOf(side);
    return side.filter((order) => worth(order) >= worth(lead) * REACH);
};

const bookOf = (all) => ({ bids: inReach(all.bids), asks: inReach(all.asks), all });

/**
 * The book of condenser_api.get_order_book, best prices first: the orders in
 * reach, and `all` of them; null when it is not one.
 */
export const readBook = (raw) => (raw && Array.isArray(raw.bids) && Array.isArray(raw.asks)
    ? bookOf({ bids: readSide(raw.bids, true), asks: readSide(raw.asks, false) })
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

// ── Offers: a price of one's own ───────────────────────────────────────────

/** A price typed as "0.0007965", exactly: { pxs, pxa } for "so many PXS for so many PXA"; null for none, and for 0. */
export const readPrice = (text) => {
    const m = /^(\d{0,9})(?:\.(\d{0,12}))?$/.exec(typeof text === "string" ? text : "");
    const digits = m ? m[1] + (m[2] || "") : "";
    return /[1-9]/.test(digits) ? { pxs: BigInt(digits), pxa: BigInt("1" + "0".repeat((m[2] || "").length)) } : null;
};

/** What `amount` thousandths of `currency` ask for at that price: rounded up, so never less than the price; null when it is no amount. */
export const wantedAt = (price, currency, amount) => {
    if (!price || !Number.isSafeInteger(amount) || amount <= 0) return null;
    const [times, over] = currency === "PXS" ? [price.pxa, price.pxs] : [price.pxs, price.pxa];
    const wanted = Number((BigInt(amount) * times + over - BigInt(1)) / over);
    return Number.isSafeInteger(wanted) ? wanted : null;
};

/**
 * An order that sells `amount` for at least `wanted`, against `all` the orders
 * of the other side: { received, sold, waits, asks, worst }, in thousandths.
 * `sold` finds a taker right now and brings `received`, the best order first
 * and at that order's price, down to the price asked (`worst` is the last one,
 * null without any). `waits` stays in the book, and brings `asks` once it is
 * taken. A rest that is not worth 0.001 goes back to the balance (fill_order in
 * database_market.cpp).
 */
export const quoteOffer = (all, amount, wanted) => {
    let left = amount;
    let asks = wanted;
    let received = 0;
    let worst = null;
    for (const order of all) {
        if (BigInt(order.base) * BigInt(amount) < BigInt(order.quote) * BigInt(wanted)) break;
        worst = order;
        const usesItUp = left > order.wants;
        received += usesItUp ? order.forSale : mulDiv(left, order.base, order.quote);
        left -= usesItUp ? order.wants : left;
        asks = mulDiv(left, wanted, amount);
        if (!asks) break;
    }
    return { received, sold: amount - left, waits: asks ? left : 0, asks, worst };
};

/**
 * The book with that order's rest in it, on the side where it waits, for the
 * chart: { book, order }.
 */
export const withOffer = (book, currency, amount, wanted, { waits, asks }) => {
    const sellsPxs = currency === "PXS";
    const order = { base: amount, quote: wanted, forSale: waits, wants: asks, price: sellsPxs ? amount / wanted : wanted / amount };
    const side = sellsPxs ? "bids" : "asks";
    const orders = [...book.all[side], order].sort((a, b) => worth(b) - worth(a));
    return { book: bookOf({ ...book.all, [side]: orders }), order };
};

/** condenser_api.get_open_orders: an account's offers still waiting, the newest first. */
export const readOffers = (rows) => (Array.isArray(rows) ? rows : []).map((row) => {
    const p = (row && row.sell_price) || {};
    const base = millisOf(p.base);
    const quote = millisOf(p.quote);
    const amount = Number(row && row.for_sale);
    if (!base || !quote || !Number.isSafeInteger(amount) || amount <= 0) return null;
    const currency = isPxs(p.base) ? "PXS" : "PXA";
    return {
        orderId: row.orderid,
        currency,
        amount,
        asks: mulDiv(amount, quote, base),
        price: currency === "PXS" ? base / quote : quote / base,
        created: row.created,
        expiration: row.expiration,
    };
}).filter(Boolean).sort((a, b) => (a.created < b.created ? 1 : a.created > b.created ? -1 : 0));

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
 * place   (order) → { x, height }, the end of its step; undefined when it is
 *         not drawn.
 */
export const depthOf = (book) => {
    const sides = [
        { orders: book.bids, key: "bid", sign: -1, lead: bestOf(book.bids) },
        { orders: book.asks, key: "ask", sign: 1, lead: bestOf(book.asks) },
    ];
    const away = (order, lead) => Math.max(0, Math.log(worth(lead) / worth(order)));
    // A little more than the farthest order, so that the last step shows.
    const span = 1.08 * Math.max(0.01, ...sides.map(({ orders, lead }) => (lead ? away(orders[orders.length - 1], lead) : 0)));
    const xOf = (order, { sign, lead }) => sign * (GAP + (1 - GAP) * (away(order, lead) / span));

    const total = { bid: 0, ask: 0 };
    const places = new Map();
    const arms = sides.map((side) => {
        const { orders, key, sign, lead } = side;
        if (!lead) return { points: [], ticks: [] };
        let pxs = 0;
        const points = orders.map((order) => {
            total[key] += key === "bid" ? order.wants : order.forSale;
            pxs += key === "bid" ? order.forSale : order.wants;
            const x = xOf(order, side);
            places.set(order, { x, height: total[key] });
            return { x, price: order.price, [key]: total[key], pxs };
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
        place: (order) => places.get(order),
    };
};
