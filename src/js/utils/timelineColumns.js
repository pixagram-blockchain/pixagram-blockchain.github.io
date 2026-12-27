// ═════════════════════════════════════════════════════════════════════════════
// utils/timelineColumns.js — the profile's History tab, in two columns
// ═════════════════════════════════════════════════════════════════════════════
// One column for what the account received (votes, transfers, replies,
// rewards), one for what it did itself, on either side of a shared line that
// runs from the newest event to the oldest.
//
// This file imports nothing and touches no DOM:
// worker/test/timeline-columns.test.js runs it as it is.

/** The column of an event others caused, or that brought the account something. */
export const RECEIVED = "received";
/** The column of an event the account caused itself. */
export const COMMITTED = "committed";

const RECEIVED_TYPES = new Set([
    "incoming_vote", "incoming_transfer", "incoming_delegation", "reply_received",
    "curation_reward", "author_reward", "payout_update", "new_follower", "lost_follower",
]);

// utils/nftHistory's kinds. A sale is received: the buyer signed it.
const RECEIVED_NFT_KINDS = new Set(["sold", "received", "royalty", "resold"]);

/**
 * The column a timeline event goes in, in the history of `me`.
 *
 * @param {object} event - an event as pages/Profile parses it
 * @param {string} me    - the account whose history it is in
 * @returns {string} RECEIVED or COMMITTED
 */
export function timelineSideOf(event, me) {
    const type = event && event.type;
    if (type === "nft") return RECEIVED_NFT_KINDS.has(event.nft && event.nft.kind) ? RECEIVED : COMMITTED;
    // In the history of the creator and of the new account alike.
    if (type === "account_create" || type === "account_created") return event.creator === me ? COMMITTED : RECEIVED;
    return RECEIVED_TYPES.has(type) ? RECEIVED : COMMITTED;
}

/**
 * Cell positioner of the two columns, for MasonryExtended. A cell is a row as
 * wide as the page, with its card in one half: every cell is at left 0, and
 * a cell may overlap the empty half of the ones before it. Each card goes as
 * high as its own column allows, but always `step` below the event before it,
 * so the dots on the line stay in chronological order and never touch.
 *
 * Cell 0 is the columns' heading, as wide as both.
 *
 * config: { cellMeasurerCache, sideOf(index), step, gap }
 */
export function createTimelinePositioner(config) {
    let current;
    let bottoms;
    let lastTop;
    const reset = (params) => {
        current = params;
        positioner.config = params; // MasonryExtended replays the layout with it
        bottoms = { [RECEIVED]: 0, [COMMITTED]: 0 };
        lastTop = -Infinity;
    };
    const positioner = (index) => {
        const height = current.cellMeasurerCache.getHeight(index);
        if (index === 0) {
            bottoms[RECEIVED] = bottoms[COMMITTED] = height;
            return { left: 0, top: 0 };
        }
        const side = current.sideOf(index);
        const top = Math.max(bottoms[side], lastTop + current.step);
        bottoms[side] = top + height + current.gap;
        lastTop = top;
        return { left: 0, top };
    };
    positioner.reset = reset;
    reset(config);
    return positioner;
}
