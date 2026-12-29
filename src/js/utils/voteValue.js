"use strict";

/**
 * voteValue — what a vote is worth on the Pixa chain.
 *
 * Port of the HIVE recipe
 *   https://developers.hive.io/tutorials-recipes/estimate_upvote.html
 * adapted to Pixa:
 *
 *   effective_vests = vesting_shares + received − delegated (− next weekly power-down)
 *   max_mana        = effective_vests × 1e6
 *   used_mana       = ceil(max_mana × |weight| × 86 400 / 10 000 / (vote_power_reserve_rate × regen_seconds))
 *   rshares         = used_mana − dust                   (0 when the bar holds less than used_mana)
 *   claims          = author_reward_curve(net rshares of the post)
 *   PXA             = claims / reward_fund.recent_claims × reward_fund.reward_balance
 *   USD             = PXA × pxaUsd                       (PricesAPI / usePrices)
 *   PXS             = USD / pxsUsd  =  PXA × pxaUsd / pxsUsd
 *
 * A vote is sized on the FULL bar (hardfork 28): what is left of the bar only
 * decides whether the vote can be cast. regen_seconds and the reserve rate are
 * global properties (5 days and 10 = 2% a vote; 576 000 s and 5 = 3% a vote
 * from hardfork 31); dust is 50 000 since hardfork 30.
 *
 * Everything up to PXA is chain arithmetic and exact. Pricing PXA is NOT the
 * chain's job: PricesAPI anchors PXA in USD and derives PXS from it through
 * its plausibility-checked PXS/PXA ratio (see hooks/usePrices), so every PXS
 * and fiat figure here goes through those two prices. The raw witness feed
 * (feed.base PXS / feed.quote PXA — 1:1 while the chain bootstraps) is only
 * the fallback when no price is available at all; pricing rewards through
 * the raw feed and then multiplying by PricesAPI's pxsUsd counted every PXA
 * as a full PXS, ~50× too much.
 *
 * What a vote is worth depends on the post it lands on. The chain applies the
 * reward fund's `author_reward_curve` to the post's net rshares, and from
 * hardfork 31 that curve is `capped_quadratic`:
 *
 *   claims = r × min(r + f × c, c) / c       c = reward_fund.author_reward_ceiling
 *                                            f = PIXA_REWARD_FLOOR (get_config), 30%
 *
 * A vote on a post with next to no votes counts for 30% of a vote on a post at
 * the ceiling, and for more with every vote the post has. So:
 *
 *   · payoutPxsForRshares()       what a post holding r net rshares is paid;
 *   · estimatePayoutDeltaPxs()    what rshares landing on a post change;
 *   · estimateVoteValue(…, post)  the same for a vote about to be cast;
 *   · valueOfRshares(…, postNet)  a vote's share of its post's payout (the
 *                                 shares of all votes add up to the payout);
 *   · rsharesToPxa() / rsharesToPxs() / valueOfRshares() without a post are
 *     the recipe's linear figure — after hardfork 31 the MOST the rshares can
 *     be worth (on a post at the ceiling), up to 3.3× too much for a small post.
 *
 * Nothing here touches the network on its own: getRewardSnapshot() and
 * getVoterAccount() are the only fetchers, both RAM-cached per api instance
 * with a short TTL and in-flight dedup. Every other export is pure math and
 * safe to call from a render.
 *
 * Doubles are used throughout. recent_claims is ~1e18 on a mature chain, above
 * 2^53, but every consumer only needs ratios for display, so the relative
 * error (≤ 1e-16) is irrelevant.
 */

const HUNDRED_PERCENT = 10000;
const SECONDS_PER_DAY = 86400;
const VESTS_PRECISION = 1e6;

export const VOTE_DEFAULTS = Object.freeze({
    regenSeconds: 432000,      // dgp.voting_mana_regeneration_seconds / *_VOTING_MANA_REGENERATION_SECONDS (5 days)
    dustThreshold: 50000,      // PIXA_HF30_VOTE_DUST_THRESHOLD (50 000 000 before hardfork 30)
    reserveRate: 10,           // dgp.vote_power_reserve_rate
    rewardFloorBp: 3000,       // PIXA_REWARD_FLOOR: a vote on the smallest post, in 1/10000 of a vote at the ceiling
});

const SNAPSHOT_TTL_MS = 60_000;
const ACCOUNT_TTL_MS = 20_000;

// ── Asset parsing ─────────────────────────────────────────────────────

/**
 * Numeric amount of an asset in any of the shapes the API layer hands out:
 * "12.345 PIXA" (condenser string), dpixa Asset { amount: 12.345, symbol },
 * NAI { amount: "12345", precision: 3, nai } or a plain number.
 */
export function assetAmount(x) {
    if (x == null) return 0;
    if (typeof x === 'number') return Number.isFinite(x) ? x : 0;
    if (typeof x === 'string') {
        const n = parseFloat(x);
        return Number.isFinite(n) ? n : 0;
    }
    if (typeof x === 'object') {
        if (typeof x.amount === 'number' && typeof x.symbol === 'string') {
            return Number.isFinite(x.amount) ? x.amount : 0;
        }
        if (x.amount != null && x.precision != null) {
            const raw = Number(x.amount);
            const p = Number(x.precision);
            return Number.isFinite(raw) && Number.isFinite(p) ? raw / Math.pow(10, p) : 0;
        }
        if (typeof x.toString === 'function') {
            const n = parseFloat(x.toString());
            return Number.isFinite(n) ? n : 0;
        }
    }
    return 0;
}

/** PXS per 1 PXA from a witness feed { base: "x PXS", quote: "y PXA" }; null when unusable. */
export function feedPxsPerPxa(feed) {
    const base = assetAmount(feed && feed.base);
    const quote = assetAmount(feed && feed.quote);
    return base > 0 && quote > 0 ? base / quote : null;
}

// ── Vote helpers (shared by cards, lists and the sync layer) ──────────

/**
 * Direction of a vote: +1 up, −1 down, 0 for a withdrawn vote (hivemind keeps
 * listing the zeroed row after an unvote).
 *
 * rshares decide first — the `weight` field of a chain row is not reliably
 * the percent: bridge rows omit it and condenser rows may carry the curation
 * weight, which is never negative. With rshares at 0 the row is either an
 * unvote or the upvote of an account below the dust threshold; only
 * `percent` (kept by pixaproxyapi's safe_active_vote for condenser rows)
 * tells them apart. When neither rshares nor percent nor weight says
 * anything, presence is read as an upvote — the app's historical reading and
 * the right one for zero-PXP accounts — never as an unvote.
 */
export function voteSign(vote) {
    if (!vote) return 0;
    const rs = Number(vote.rshares);
    if (rs < 0) return -1;
    if (rs > 0) return 1;
    if (vote.percent != null) {
        const p = Number(vote.percent);
        if (Number.isFinite(p)) return p < 0 ? -1 : (p > 0 ? 1 : 0);
    }
    const w = Number(vote.weight);
    if (w < 0) return -1;
    if (w > 0) return 1;
    return 1;
}

/** Vote percent in basis points when the row knows it (|value| ≤ 10 000), else null. */
export function votePercentBp(vote) {
    if (!vote) return null;
    const candidates = [vote.percent, vote.weight];
    for (const c of candidates) {
        const n = Number(c);
        if (Number.isFinite(n) && n !== 0 && Math.abs(n) <= HUNDRED_PERCENT) return n;
    }
    return null;
}

export const countUpvotes = (votes) => (Array.isArray(votes) ? votes : []).reduce((n, v) => n + (voteSign(v) > 0 ? 1 : 0), 0);
export const countDownvotes = (votes) => (Array.isArray(votes) ? votes : []).reduce((n, v) => n + (voteSign(v) < 0 ? 1 : 0), 0);

// ── Chain constants (get_config, fetched once per api) ────────────────

const CONFIG_CACHE = new WeakMap(); // api → Promise<{ regenSeconds, dustThreshold, rewardFloorBp }>

// The hardfork Pixa's mainnet had applied when this was written: what is
// assumed when the node cannot be asked for its hardfork version.
const KNOWN_HARDFORK = 30;

/** "1.30.0" → 30; null when the version cannot be read. */
export function hardforkNumber(version) {
    const m = /^\s*\d+\.(\d+)(\.|$)/.exec(version == null ? '' : String(version));
    return m ? Number(m[1]) : null;
}

/**
 * The value in force of a constant get_config lists more than once.
 *
 * A constant a hardfork changed is listed under its original name and again
 * under a name carrying the hardfork: HIVE_VOTE_DUST_THRESHOLD (50 000 000)
 * and PIXA_HF30_VOTE_DUST_THRESHOLD (50 000). The value in force is the one
 * of the latest hardfork the chain has applied — not the first key that
 * matches, which is the original. Keys are matched on their suffix (the fork
 * may rename the HIVE_ prefix); a key without _HF<n>_ counts as hardfork 0.
 */
export function pickConstant(cfg, suffix, def, hardfork = KNOWN_HARDFORK) {
    if (!cfg || typeof cfg !== 'object') return def;
    let best = null;
    for (const k of Object.keys(cfg)) {
        if (!k.endsWith(suffix)) continue;
        const n = Number(cfg[k]);
        if (!(Number.isFinite(n) && n > 0)) continue;
        const m = /_HF(\d+)_/.exec(k);
        const fork = m ? Number(m[1]) : 0;
        if (fork > hardfork) continue; // a hardfork the chain has not applied
        if (!best || fork > best.fork) best = { fork, value: n };
    }
    return best ? best.value : def;
}

function getChainConstants(api) {
    if (!api) return Promise.resolve({ ...VOTE_DEFAULTS });
    let p = CONFIG_CACHE.get(api);
    if (p) return p;
    p = (async () => {
        const g = api.globals;
        const [cfg, version] = await Promise.all([
            g && typeof g.getConfig === 'function' ? Promise.resolve().then(() => g.getConfig()).catch(() => null) : null,
            g && typeof g.getHardforkVersion === 'function' ? Promise.resolve().then(() => g.getHardforkVersion()).catch(() => null) : null,
        ]);
        const hardfork = Math.max(KNOWN_HARDFORK, hardforkNumber(version) || 0);
        const pick = (suffix, def) => pickConstant(cfg, suffix, def, hardfork);
        return {
            regenSeconds: pick('_VOTING_MANA_REGENERATION_SECONDS', VOTE_DEFAULTS.regenSeconds),
            dustThreshold: pick('_VOTE_DUST_THRESHOLD', VOTE_DEFAULTS.dustThreshold),
            rewardFloorBp: pick('_REWARD_FLOOR', VOTE_DEFAULTS.rewardFloorBp),
        };
    })();
    CONFIG_CACHE.set(api, p);
    return p;
}

// ── Reward snapshot: fund + dgp + feed, 60 s RAM cache per api ────────

const SNAP_CACHE = new WeakMap(); // api → { value, inflight }

/** Last fetched snapshot for this api, or null. Never fetches. */
export function getRewardSnapshotSync(api) {
    const c = api ? SNAP_CACHE.get(api) : null;
    return c && c.value ? c.value : null;
}

/**
 * Reward fund + dynamic global properties + median feed, reduced to the few
 * numbers the estimators need. Resolves to the last good snapshot when a
 * refresh partially fails, and to a non-`ok` snapshot only when nothing was
 * ever read (consumers then render no estimate rather than a wrong one).
 */
export async function getRewardSnapshot(api, { maxAge = SNAPSHOT_TTL_MS, force = false } = {}) {
    if (!api || !api.globals) return null;
    let c = SNAP_CACHE.get(api);
    if (!c) { c = { value: null, inflight: null }; SNAP_CACHE.set(api, c); }
    if (!force && c.value && Date.now() - c.value.fetchedAt < maxAge) return c.value;
    if (c.inflight) return c.inflight;

    c.inflight = (async () => {
        const g = api.globals;
        const [fund, dgp, feed, consts] = await Promise.all([
            typeof g.getRewardFund === 'function' ? g.getRewardFund('post').catch(() => null) : null,
            typeof g.getDynamicGlobalProperties === 'function' ? g.getDynamicGlobalProperties().catch(() => null) : null,
            typeof g.getCurrentMedianHistoryPrice === 'function' ? g.getCurrentMedianHistoryPrice().catch(() => null) : null,
            getChainConstants(api),
        ]);

        // Raw witness feed, kept on the snapshot as the LAST-RESORT PXS/PXA
        // ratio. It reads 1:1 while the chain bootstraps, which is why the
        // consumers pass their usePrices() result and rewardPxsPerPxa()
        // prefers PricesAPI's pxaUsd / pxsUsd whenever both prices are known.
        // Without an answer: the last ratio PricesAPI read, else 0, not known.
        let pxsPerPxa = feedPxsPerPxa(feed);
        if (pxsPerPxa == null) {
            const p = api.prices && typeof api.prices.getSync === 'function' ? api.prices.getSync() : null;
            pxsPerPxa = p && p.ratio > 0 ? 1 / p.ratio : 0;
        }

        let headTimeMs = Date.now();
        if (dgp && dgp.time) {
            const t = String(dgp.time);
            const parsed = Date.parse(/[zZ]|[+-]\d\d:?\d\d$/.test(t) ? t : t + 'Z');
            if (Number.isFinite(parsed)) headTimeMs = parsed;
        }

        const snap = {
            rewardBalance: assetAmount(fund && fund.reward_balance),          // PXA in the fund
            recentClaims: Number(fund && fund.recent_claims) || 0,
            curve: String((fund && fund.author_reward_curve) || 'linear'),
            contentConstant: Number(fund && fund.content_constant) || 0,
            // Hardfork 31: the ceiling of the capped_quadratic curve, in net
            // rshares of a post. Absent before the hardfork and 0 until a
            // post has been paid under the curve; both read as "no ceiling".
            rewardCeiling: Number(fund && fund.author_reward_ceiling) || 0,
            rewardFloorBp: consts.rewardFloorBp,
            pxsPerPxa,
            reserveRate: Number(dgp && dgp.vote_power_reserve_rate) || VOTE_DEFAULTS.reserveRate,
            downvotePoolPercent: Number(dgp && dgp.downvote_pool_percent) || 0,
            totalVestingFund: assetAmount(dgp && (dgp.total_vesting_fund_pixa ?? dgp.total_vesting_fund_hive
                ?? dgp.total_vesting_fund_steem ?? dgp.total_vesting_fund)),
            totalVestingShares: assetAmount(dgp && dgp.total_vesting_shares),
            // The refill time of the voting bar is a global property from
            // hardfork 31 on (5 days before it, 6 days 16 hours after);
            // nodes older than that only have the constant.
            regenSeconds: Number(dgp && dgp.voting_mana_regeneration_seconds) > 0
                ? Number(dgp.voting_mana_regeneration_seconds)
                : consts.regenSeconds,
            dustThreshold: consts.dustThreshold,
            headTimeMs,
            fetchedAt: Date.now(),
            ok: false,
        };
        snap.ok = snap.recentClaims > 0 && snap.rewardBalance > 0 && snap.pxsPerPxa > 0;
        if (snap.ok || !c.value) c.value = snap;
        return c.value;
    })().finally(() => { c.inflight = null; });

    return c.inflight;
}

/** Chain-clock "now" in ms, extrapolated from the snapshot's head block time. */
export function chainNowMs(snap) {
    if (!snap || !Number.isFinite(snap.headTimeMs)) return Date.now();
    return snap.headTimeMs + (Date.now() - snap.fetchedAt);
}

// ── Price bridge (PricesAPI / usePrices) ──────────────────────────────

/**
 * USD per PXA and per PXS out of whatever price object the caller holds —
 * a usePrices() result ({ pxaUsdPrice, pxsUsdPrice, fiatRate, currency })
 * or api.prices.getSync() ({ pxaUsd, pxsUsd }). Each field is null when it
 * is not a positive finite number, so callers can degrade one token at a time.
 */
export function usdPrices(prices) {
    if (!prices || typeof prices !== 'object') return { pxaUsd: null, pxsUsd: null };
    const pos = (v) => { const n = Number(v); return Number.isFinite(n) && n > 0 ? n : null; };
    return {
        pxaUsd: pos(prices.pxaUsdPrice != null ? prices.pxaUsdPrice : prices.pxaUsd),
        pxsUsd: pos(prices.pxsUsdPrice != null ? prices.pxsUsdPrice : prices.pxsUsd),
    };
}

/**
 * PXS per 1 PXA used to price rewards. PricesAPI is the source of truth for
 * both tokens (PXA anchored in USD, PXS derived from it through the
 * plausibility-checked ratio), so with both prices known the ratio is
 * pxaUsd / pxsUsd. Without them, the snapshot's raw witness feed; 0 when that
 * is not known either (the snapshot is not `ok` then).
 */
export function rewardPxsPerPxa(snap, prices) {
    const { pxaUsd, pxsUsd } = usdPrices(prices);
    if (pxaUsd && pxsUsd) return pxaUsd / pxsUsd;
    return snap && snap.pxsPerPxa > 0 ? snap.pxsPerPxa : 0;
}

/**
 * A USD figure in the user's display currency, "12.34 CHF" — or "" while PXA
 * has no price or the currency no rate (0 in a usePrices() result): there is
 * no amount of money to show then.
 */
export function fiatText(usd, prices) {
    const rate = Number(prices && prices.fiatRate);
    if (!usdPrices(prices).pxaUsd || !(rate > 0)) return '';
    return ((Number(usd) || 0) * rate).toFixed(2) + ' ' + (prices.currency || 'USD');
}

/**
 * { pxa, pxs, usd } of an amount of PXA from the reward fund, sign preserved.
 * `pxs` and `usd` go through `prices` (usd is 0 when neither token has a
 * price — never a made-up number).
 */
export function priceOfPxa(pxa, snap, prices) {
    const amount = Number(pxa) || 0;
    const pxs = amount * rewardPxsPerPxa(snap, prices);
    const { pxaUsd, pxsUsd } = usdPrices(prices);
    const usd = pxaUsd ? amount * pxaUsd : (pxsUsd ? pxs * pxsUsd : 0);
    return { pxa: amount, pxs, usd };
}

/**
 * { pxa, pxs, usd } of a bag of rshares, sign preserved.
 *
 * With `postNetRshares` (the net rshares of the post the rshares sit on):
 * their share of that post's payout — the post's payout split between its
 * votes in proportion to their rshares, so the upvotes minus the downvotes of
 * a post add up to what the post is paid. Without it: the linear figure, which
 * from hardfork 31 is what the rshares are worth on a post at the ceiling.
 */
export function valueOfRshares(rshares, snap, prices, postNetRshares) {
    let pxa = rsharesToPxa(rshares, snap);
    if (postNetRshares != null && postNetRshares !== '') pxa *= curveWeight(postNetRshares, snap);
    return priceOfPxa(pxa, snap, prices);
}

/**
 * { netRshares, ownRshares } of a post from its vote rows (get_active_votes,
 * a card's active_votes): what estimateVoteValue() needs to price a vote on
 * that post. A post's net rshares are the sum of its votes' rshares;
 * `ownRshares` are those `voter` already has on it (0 without a vote).
 */
export function postRsharesFromVotes(votes, voter) {
    let netRshares = 0;
    let ownRshares = 0;
    for (const v of Array.isArray(votes) ? votes : []) {
        const rs = Number(v && v.rshares);
        if (!Number.isFinite(rs)) continue;
        netRshares += rs;
        if (voter && v.voter === voter) ownRshares += rs;
    }
    return { netRshares, ownRshares };
}

/**
 * What a vote at `weight` cast now by `account` is worth, plus the rshares it
 * would carry → { rshares, pxa, pxs, usd }.
 *
 * With `post` = { netRshares, ownRshares } (see postRsharesFromVotes): the
 * change in that post's payout when the vote lands, replacing the voter's
 * previous vote if there is one. Without it: the linear figure (see
 * valueOfRshares).
 */
export function estimateVoteValue(account, weight, snap, prices, nowMs, post) {
    const rshares = estimateVoteRshares(account, weight, snap, nowMs);
    if (!post) return { rshares, ...valueOfRshares(rshares, snap, prices) };
    const own = Number(post.ownRshares) || 0;
    const pxa = estimatePayoutDeltaPxa({ baseNetRshares: Number(post.netRshares) || 0, deltaRshares: rshares - own }, snap);
    return { rshares, ...priceOfPxa(pxa, snap, prices) };
}

// ── Reward curve (whole-post math) ────────────────────────────────────

/**
 * evaluate_reward_curve(): claims for a post's net rshares under the fund's
 * author curve. `linear` is the identity; `convergent_linear` (HF21 Hive)
 * halves tiny posts and converges to linear for large ones;
 * `capped_quadratic` (Pixa hardfork 31) is Steem's first curve between a
 * floor and a ceiling: r × min(r + floor, c) / c, with c the fund's
 * author_reward_ceiling and floor 30% of it (PIXA_REWARD_FLOOR, read from
 * get_config). A vote counts for 30% on the smallest post, for more with
 * every vote the post has, and in full from 70% of the ceiling on. Without a
 * ceiling yet (c = 0) the curve is linear.
 */
export function claimsForRshares(rshares, snap) {
    const r = Math.max(0, Number(rshares) || 0);
    const curve = snap && snap.curve;
    const s = snap && snap.contentConstant > 0 ? snap.contentConstant : 0;
    switch (curve) {
        case 'capped_quadratic': {
            const c = snap && snap.rewardCeiling > 0 ? snap.rewardCeiling : 0;
            if (!(c > 0)) return r;
            const floorBp = snap.rewardFloorBp > 0 ? snap.rewardFloorBp : VOTE_DEFAULTS.rewardFloorBp;
            // The node works in whole numbers: floor(c × floorBp / 10000).
            return r * Math.min(r + Math.floor(c * floorBp / HUNDRED_PERCENT), c) / c;
        }
        case 'convergent_linear':
            return s > 0 ? ((r + s) * (r + s) - s * s) / (r + 4 * s) : r;
        case 'convergent_square_root':
            return s > 0 ? r / Math.sqrt(r + 2 * s) : Math.sqrt(r);
        case 'square_root':
            return Math.sqrt(r);
        case 'quadratic':
            return s > 0 ? (r + s) * (r + s) - s * s : r * r;
        default:
            return r;
    }
}

/**
 * What one rshare of a post holding `netRshares` counts for, next to the
 * linear figure: claims / rshares. 1 on a linear fund; 0.3 … 1 under
 * `capped_quadratic` (the floor on a post without votes, 1 from 70% of the
 * ceiling on). A post without positive net rshares reads as the smallest post.
 */
export function curveWeight(netRshares, snap) {
    const r = Math.max(1, Number(netRshares) || 0);
    return claimsForRshares(r, snap) / r;
}

/** Payout (PXA) for a post holding `netRshares` — chain arithmetic, before pricing. */
export function payoutPxaForRshares(netRshares, snap) {
    if (!snap || !snap.ok) return 0;
    return snap.rewardBalance * claimsForRshares(netRshares, snap) / snap.recentClaims;
}

/**
 * Payout (PXS) for a post holding `netRshares`, priced through `prices`
 * (usePrices() result) — the raw feed only when no price is known.
 */
export function payoutPxsForRshares(netRshares, snap, prices) {
    return payoutPxaForRshares(netRshares, snap) * rewardPxsPerPxa(snap, prices);
}

/**
 * Linear value of a bag of rshares (sign preserved), in PXA / PXS — the
 * recipe's formula. From hardfork 31 this is what the rshares are worth on a
 * post at the ceiling of the curve, the most they can be worth; for a given
 * post use valueOfRshares(…, postNetRshares) or estimatePayoutDeltaPxs().
 */
export function rsharesToPxa(rshares, snap) {
    if (!snap || !snap.ok) return 0;
    return (Number(rshares) || 0) / snap.recentClaims * snap.rewardBalance;
}
export function rsharesToPxs(rshares, snap, prices) {
    return rsharesToPxa(rshares, snap) * rewardPxsPerPxa(snap, prices);
}

/**
 * Change in a post's payout (PXA) when `deltaRshares` land on it, by the
 * fund's curve: payout(base + delta) − payout(base). When the post's current
 * net rshares are not known, the rshares are valued as a post of their own —
 * the least they can be worth under `capped_quadratic`, and the linear vote
 * value on a `linear` fund.
 */
export function estimatePayoutDeltaPxa({ baseNetRshares, deltaRshares }, snap) {
    const delta = Number(deltaRshares) || 0;
    if (!snap || !snap.ok || delta === 0) return 0;
    const base = baseNetRshares == null || baseNetRshares === '' ? null : Number(baseNetRshares);
    if (base == null || !Number.isFinite(base)) {
        return (delta < 0 ? -1 : 1) * payoutPxaForRshares(Math.abs(delta), snap);
    }
    return payoutPxaForRshares(base + delta, snap) - payoutPxaForRshares(base, snap);
}

/** estimatePayoutDeltaPxa() priced in PXS through `prices`. */
export function estimatePayoutDeltaPxs(args, snap, prices) {
    return estimatePayoutDeltaPxa(args, snap) * rewardPxsPerPxa(snap, prices);
}

// ── Account-side math ─────────────────────────────────────────────────

/**
 * Vesting shares that count for voting (get_effective_vesting_shares): own +
 * received − delegated, minus the next weekly power-down instalment while a
 * withdrawal is running.
 */
export function effectiveVests(account) {
    if (!account) return 0;
    let v = assetAmount(account.vesting_shares)
        + assetAmount(account.received_vesting_shares)
        - assetAmount(account.delegated_vesting_shares);
    const rate = assetAmount(account.vesting_withdraw_rate);
    const remaining = ((Number(account.to_withdraw) || 0) - (Number(account.withdrawn) || 0)) / VESTS_PRECISION;
    if (rate > 0 && remaining > 0) v -= Math.min(rate, remaining);
    return Math.max(0, v);
}

/** Display conversion VESTS → PXP using the snapshot's vesting fund ratio. */
export function vestsToPxp(vests, snap) {
    if (!snap || !(snap.totalVestingShares > 0)) return 0;
    return (Number(vests) || 0) * snap.totalVestingFund / snap.totalVestingShares;
}

export function maxVotingMana(account) {
    return Math.round(effectiveVests(account) * VESTS_PRECISION);
}

function regenerate(mana, max, lastUpdateSec, nowSec, regenSeconds) {
    if (!(max > 0)) return 0;
    const elapsed = Math.max(0, nowSec - (Number(lastUpdateSec) || 0));
    if (elapsed >= regenSeconds) return max;
    return Math.max(0, Math.min(max, (Number(mana) || 0) + max * elapsed / regenSeconds));
}

/**
 * Voting mana regenerated to now → { mana, max, percent (basis points) }.
 * Uses voting_manabar when present; falls back to the legacy voting_power
 * field regenerated from last_vote_time.
 */
export function currentVotingMana(account, snap, nowMs) {
    const max = maxVotingMana(account);
    const regen = (snap && snap.regenSeconds) || VOTE_DEFAULTS.regenSeconds;
    const nowSec = Math.floor((nowMs != null ? nowMs : chainNowMs(snap)) / 1000);
    const mb = account && account.voting_manabar;
    let mana;
    if (mb && mb.current_mana != null) {
        mana = regenerate(mb.current_mana, max, mb.last_update_time, nowSec, regen);
    } else {
        const vp = Number(account && account.voting_power);
        const lastMs = Number(account && account.last_vote_time);
        const lastSec = Number.isFinite(lastMs) ? Math.floor(lastMs / 1000) : 0;
        const elapsed = Math.max(0, nowSec - lastSec);
        const pct = Math.min(HUNDRED_PERCENT,
            (Number.isFinite(vp) ? vp : HUNDRED_PERCENT) + HUNDRED_PERCENT * elapsed / regen);
        mana = max * pct / HUNDRED_PERCENT;
    }
    return { mana, max, percent: max > 0 ? Math.round(mana / max * HUNDRED_PERCENT) : 0 };
}

/** Downvote pool mana (HF21+), or null when the chain runs without a pool. */
export function currentDownvoteMana(account, snap, nowMs) {
    const pool = snap ? snap.downvotePoolPercent : 0;
    if (!(pool > 0)) return null;
    const max = Math.round(maxVotingMana(account) * pool / HUNDRED_PERCENT);
    const regen = (snap && snap.regenSeconds) || VOTE_DEFAULTS.regenSeconds;
    const nowSec = Math.floor((nowMs != null ? nowMs : chainNowMs(snap)) / 1000);
    const mb = account && account.downvote_manabar;
    if (!mb || mb.current_mana == null) return { mana: max, max };
    return { mana: regenerate(mb.current_mana, max, mb.last_update_time, nowSec, regen), max };
}

/**
 * Both bars of an account as the profile shows them, regenerated to now with
 * the chain's refill time (5 days until hardfork 31, 6 days 16 hours after):
 * { current_mana, max_mana, percentage (basis points), regen_seconds,
 *   downvote: { current_mana, max_mana, percentage } | null }.
 * The first three fields have the shape of dpixa's rc.calculateVPMana(),
 * which regenerates over 5 days whatever the chain says.
 */
export function votingBars(account, snap, nowMs) {
    // Without a time, both read the chain's clock (head block time of the
    // snapshot, extrapolated), or the local clock when there is no snapshot.
    const vm = currentVotingMana(account, snap, nowMs);
    const dv = currentDownvoteMana(account, snap, nowMs);
    return {
        current_mana: vm.mana,
        max_mana: vm.max,
        percentage: vm.percent,
        regen_seconds: (snap && snap.regenSeconds) || VOTE_DEFAULTS.regenSeconds,
        downvote: dv ? {
            current_mana: dv.mana,
            max_mana: dv.max,
            percentage: dv.max > 0 ? Math.round(dv.mana / dv.max * HUNDRED_PERCENT) : 0,
        } : null,
    };
}

/**
 * rshares a vote of `weight` (−10 000…10 000) would carry right now — the
 * vote evaluator since hardfork 28 ("stable vote"): the vote is sized on the
 * account's FULL bar, used_mana = max_mana × |w| × 86 400 / 10 000 divided by
 * vote_power_reserve_rate × regen_seconds (rounded up), and carries used_mana
 * minus the dust threshold. What is left of the bar does not make the vote
 * weaker; it only has to cover used_mana, or the chain refuses the vote. A
 * downvote draws on the downvote pool first, then on voting mana, and needs
 * the two together to hold more than used_mana.
 * Returns a signed number (negative for downvotes), 0 when nothing would land.
 */
export function estimateVoteRshares(account, weight, snap, nowMs) {
    const w = Math.max(-HUNDRED_PERCENT, Math.min(HUNDRED_PERCENT, Math.trunc(Number(weight) || 0)));
    if (!account || w === 0) return 0;
    const absW = Math.abs(w);
    const vm = currentVotingMana(account, snap, nowMs);
    const reserve = (snap && snap.reserveRate) || VOTE_DEFAULTS.reserveRate;
    const regen = (snap && snap.regenSeconds) || VOTE_DEFAULTS.regenSeconds;
    const dust = snap && Number.isFinite(snap.dustThreshold) ? snap.dustThreshold : VOTE_DEFAULTS.dustThreshold;

    // Mana the vote consumes, in vesting-satoshi units: the chain multiplies
    // by 86 400 before dividing by max_vote_denom = reserve × regen.
    const usedMana = Math.ceil(vm.max * absW / HUNDRED_PERCENT * SECONDS_PER_DAY / (reserve * regen));

    // Can the bar pay for it? (voting_manabar.has_mana for an upvote; voting
    // mana + downvote pool for a downvote on a chain with a pool.)
    const dv = w < 0 ? currentDownvoteMana(account, snap, nowMs) : null;
    if (dv) {
        if (!(vm.mana + dv.mana > usedMana)) return 0;
    } else if (vm.mana < usedMana) {
        return 0;
    }

    const rshares = usedMana - dust;
    if (!(rshares > 0)) return 0;
    return w < 0 ? -rshares : rshares;
}

/**
 * Linear value in PXS of a vote at `weight` cast now — the recipe's headline
 * figure; from hardfork 31 the most the vote can be worth (see rsharesToPxa).
 */
export function estimateVotePxs(account, weight, snap, nowMs, prices) {
    return rsharesToPxs(estimateVoteRshares(account, weight, snap, nowMs), snap, prices);
}

// ── Voter account cache (vesting + manabar), 20 s TTL per api ─────────

const ACCT_CACHE = new WeakMap(); // api → Map(name → { value, at, inflight })

function acctMap(api) {
    let m = ACCT_CACHE.get(api);
    if (!m) { m = new Map(); ACCT_CACHE.set(api, m); }
    return m;
}

export function getVoterAccountSync(api, name) {
    if (!api || !name) return null;
    const e = acctMap(api).get(name);
    return e && e.value ? e.value : null;
}

/** Drop a cached account — call after the account voted (its manabar moved). */
export function invalidateVoterAccount(api, name) {
    if (!api || !name) return;
    const m = ACCT_CACHE.get(api);
    if (m) m.delete(name);
}

export async function getVoterAccount(api, name, { maxAge = ACCOUNT_TTL_MS, force = false } = {}) {
    if (!api || !api.accounts || typeof api.accounts.getAccounts !== 'function' || !name) return null;
    const m = acctMap(api);
    let e = m.get(name);
    if (!e) { e = { value: null, at: 0, inflight: null }; m.set(name, e); }
    if (!force && e.value && Date.now() - e.at < maxAge) return e.value;
    if (e.inflight) return e.inflight;
    e.inflight = (async () => {
        try {
            const accs = await api.accounts.getAccounts([name]);
            const acc = Array.isArray(accs) ? (accs.find(a => a && (a.name === name || a._entity_id === name)) || accs[0] || null) : null;
            if (acc) { e.value = acc; e.at = Date.now(); }
        } catch (_) { /* keep the last value */ }
        return e.value;
    })().finally(() => { e.inflight = null; });
    return e.inflight;
}

// ── Formatting ────────────────────────────────────────────────────────

/** "0.123" style PXS figure; sub-precision non-zero values show as "<0.001". */
export function formatPxs(v, decimals = 3) {
    const n = Number(v) || 0;
    const abs = Math.abs(n);
    const min = Math.pow(10, -decimals);
    if (abs > 0 && abs < min) return (n < 0 ? '>-' : '<') + min.toFixed(decimals);
    return n.toFixed(decimals);
}