// ═════════════════════════════════════════════════════════════════════════════
// utils/promotion.js — promoted posts: amounts, the payout window, the label
// ═════════════════════════════════════════════════════════════════════════════
// Anyone can push a post up the Promoted listing by burning PXS for it: a
// transfer to `null` whose memo is the post's address, with the category it
// was posted in — "/pixelart/@alice/cat" (BroadcastAPI.promote in pixaproxyapi
// writes it). The indexer adds every such burn to the post's `promoted`
// total — "1.750 PXS" on each post it returns, "0.000 PXS" when nothing was
// burned — and ranks the promoted feed by it, highest first, for as long as
// the post awaits its payout. The rules, as Pixamind applies them:
//
//   asset    PXS only (PIXA sent to `null` burns without promoting)
//   amount   from 0.001 PXS; burns from any account add up
//   memo     the post's address, "/category/@author/permlink"; Steem's
//            "@author/permlink" counts too, and is the only memo a node on
//            Pixamind 1.0.0 or earlier counts — so the API writes that one
//            there (BroadcastAPI.promotionMemo)
//   target   a root post — a reply cannot be promoted
//   listed   until the post's payout, 7 days after it was published; the
//            post keeps its total afterwards but is listed nowhere
//   refund   none: the PXS is burned whatever happens to the post
//
// So the UI has two things to get right before it lets anyone burn: the
// amount (exact, three decimals, within the balance) and the target (a root
// post that still awaits its payout). Both are here, shared by the card menu
// (which only offers "Promote" on a post that can still be listed) and
// PromotePostDialog (which checks the post on chain before it enables the
// button). Amounts are counted in thousandths of a PXS — integers — from the
// digits themselves: nothing here goes through a float on its way to the
// chain.

import { accountNameOf } from "./reblog";

export const PROMOTION_SYMBOL = "PXS";
export const PROMOTION_DECIMALS = 3;
/** The smallest burn that counts, in thousandths of a PXS (0.001 PXS). */
export const PROMOTION_MIN_MILLIS = 1;
/** A post is paid out — and leaves the promoted listing — this long after it was published. */
export const PAYOUT_WINDOW_MS = 7 * 24 * 60 * 60 * 1000;

/**
 * Thousandths of a PXS from an amount written as text: "1.5", "1,5", "1.500",
 * "1.500 PXS". Digits past the third decimal are dropped, never rounded up
 * (an amount must not grow on its way to the chain). 0 for anything that is
 * not a plain non-negative amount.
 */
export const toMillis = (value) => {
    if (typeof value === "number") {
        // Only for figures already known to be amounts (a balance, a preset).
        return Number.isFinite(value) && value > 0 ? Math.floor(value * 1000 + 1e-6) : 0;
    }
    const text = String(value == null ? "" : value).trim().replace(/\s+[A-Z]{3,6}$/, "").replace(",", ".");
    const m = /^(\d{1,12})?(?:\.(\d*))?$/.exec(text);
    if (!m || (m[1] === undefined && !m[2])) return 0;
    const whole = parseInt(m[1] || "0", 10);
    const frac = parseInt(((m[2] || "") + "000").slice(0, PROMOTION_DECIMALS), 10);
    return whole * 1000 + frac;
};

/** "1.500 PXS" from 1500 — the amount as the chain writes it. */
export const millisToAsset = (millis) => {
    const n = Math.max(0, Math.floor(Number(millis) || 0));
    return `${Math.floor(n / 1000)}.${String(n % 1000).padStart(PROMOTION_DECIMALS, "0")} ${PROMOTION_SYMBOL}`;
};

/** 1.5 from 1500, for display (formatAmount) and fiat estimates. */
export const millisToNumber = (millis) => (Math.max(0, Math.floor(Number(millis) || 0)) / 1000);

// ── What a post's total is ─────────────────────────────────────────────────

// The total a post states: its `promoted` field ("1.750 PXS"). 0 when it
// carries none, or anything but PXS.
const statedMillisOf = (post) => {
    const raw = post && post.promoted;
    if (typeof raw !== "string") return 0;
    const m = /^(\d{1,12}\.\d{3}) ([A-Z]{3,6})$/.exec(raw.trim());
    return m && m[2] === PROMOTION_SYMBOL ? toMillis(m[1]) : 0;
};

// The indexer adds a burn to a post's total once it has indexed the block:
// a block or two after the transfer is in. Until then every listing and
// every read of the post still states the total from before — and someone
// who has just burned PXS must not be shown a total without it. So a
// promotion sent from this session is remembered here, as the total the post
// has AT LEAST (totals only ever grow), for long enough to outlast any lag.
const KNOWN_TTL_MS = 10 * 60 * 1000;
const known = new Map(); // "author/permlink" → { millis, at }

const refOf = (post) => {
    const author = accountNameOf(post && post.author);
    return author && post.permlink ? `${author}/${post.permlink}` : "";
};

const knownMillisOf = (post, now) => {
    if (known.size === 0) return 0;
    const key = refOf(post);
    const entry = key ? known.get(key) : null;
    if (!entry) return 0;
    if (now - entry.at > KNOWN_TTL_MS) { known.delete(key); return 0; }
    return entry.millis;
};

/**
 * Thousandths of a PXS burned for a post so far: what the post states
 * (`promoted`, "1.750 PXS"), or more when this session has burned for it
 * since (rememberPromotion). `post` is a post as the API returns it or a
 * card — anything with an author, a permlink and a `promoted`.
 */
export const promotedMillisOf = (post, now = Date.now()) => (
    Math.max(statedMillisOf(post), knownMillisOf(post, now))
);

/**
 * Record a promotion this session has just sent: `addedMillis` more burned
 * for `post`. Call it ONCE per burn (PromotePostDialog does, when the
 * transfer is in a block). Returns the post's total after it.
 */
export const rememberPromotion = (post, addedMillis, now = Date.now()) => {
    const key = refOf(post);
    const added = Math.max(0, Math.floor(Number(addedMillis) || 0));
    const before = promotedMillisOf(post, now);
    if (!key || added === 0) return before;
    known.set(key, { millis: before + added, at: now });
    return before + added;
};

/**
 * `post` stating the total this session knows: a new object when that is
 * more than it states (so a memoized card re-renders), the same one
 * otherwise.
 */
export const withKnownPromotion = (post, now = Date.now()) => {
    if (!post) return post;
    const total = promotedMillisOf(post, now);
    return total > statedMillisOf(post) ? { ...post, promoted: millisToAsset(total) } : post;
};

/** Tests only: forget every promotion remembered in this session. */
export const _resetPromotionMemory = () => { known.clear(); };

/** Whether anything was burned for the post. */
export const isPromoted = (post) => promotedMillisOf(post) > 0;

/**
 * When a post stops being listed under Promoted, in ms: its payout. From the
 * chain's own `cashout_time` when the post carries it (a post read with
 * getContent), else 7 days after `created` / `date`. 0 when neither is
 * known; a past value means the post has been paid out.
 */
export const promotionEndsAt = (post) => {
    if (!post) return 0;
    if (post.is_paidout === true) return 1;
    const cashout = Number(post.cashout_time);
    // A paid-out post answers the epoch's eve ("1969-12-31T23:59:59").
    if (Number.isFinite(cashout) && cashout !== 0) return Math.max(1, cashout);
    const created = Number(post.created != null ? post.created : post.date);
    return Number.isFinite(created) && created > 0 ? created + PAYOUT_WINDOW_MS : 0;
};

/**
 * Whether burning PXS for this post can still list it: a root post, not
 * deleted, that awaits its payout. A post whose age is unknown passes — the
 * dialog reads the post back from the chain before it lets anything be sent.
 */
export const isPromotable = (post, now = Date.now()) => {
    if (!post || !post.permlink || !accountNameOf(post.author)) return false;
    if (post.parent_author) return false;                       // a reply
    if (post.deleted === true || post._deleted === true) return false;
    const end = promotionEndsAt(post);
    return end === 0 || end > now;
};

/**
 * Why the amount typed cannot be sent, or null when it can:
 *   "empty"        nothing typed yet (nothing to complain about)
 *   "too_small"    under 0.001 PXS — "0", "0.0004", or not an amount at all
 *   "over_balance" more than the account holds (`balanceMillis` null: the
 *                  balance is not known, and the chain is left to refuse)
 */
export const promotionAmountError = (typed, balanceMillis) => {
    const text = String(typed == null ? "" : typed).trim();
    if (text === "") return "empty";
    const millis = toMillis(text);
    if (millis < PROMOTION_MIN_MILLIS) return "too_small";
    if (balanceMillis != null && millis > balanceMillis) return "over_balance";
    return null;
};

/**
 * What a card keeps of a post for all of the above — the total burned for it
 * and when it is paid out. One definition for every page's card: spread it
 * into the card (`...promotionFieldsOf(post)`), so the menu's "Promote" and
 * the "Promoted" line read the same three fields wherever the card was built.
 */
export const promotionFieldsOf = (post) => ({
    promoted: post && typeof post.promoted === "string" ? post.promoted : "",
    cashout_time: (post && Number(post.cashout_time)) || 0,
    is_paidout: !!post && post.is_paidout === true,
});
