// Which public nodes still follow the chain.
//
// A node that isn't upgraded for a hardfork stops at that block, but it goes
// on answering: fast, without an error, with a chain that no longer moves. A
// ping doesn't show that; the block number does, next to the other nodes'.
//
// No import here: the Worker's test run copies this file and runs it.

// Five minutes of blocks. Nodes that follow the chain differ by a few.
export const MAX_BLOCKS_BEHIND = 100;
// A head block this close to now needs no second look.
export const MAX_HEAD_AGE_MS = 3 * 60 * 1000;

/** The highest head block among probe results ({ ok, headBlock }), 0 without one. */
export const highestHead = (results) =>
    (results || []).reduce((top, r) => (r && r.ok && r.headBlock > top ? r.headBlock : top), 0);

/** True when `result` answered, but more than MAX_BLOCKS_BEHIND below `top`. */
export const isBehind = (result, top) =>
    !!(result && result.ok && Number.isFinite(result.headBlock)) && top - result.headBlock > MAX_BLOCKS_BEHIND;

/** The results that answered and follow the chain, in the order given. */
export const followingNodes = (results) => {
    const top = highestHead(results);
    return (results || []).filter((r) => r && r.ok && !isBehind(r, top));
};

/**
 * True when the head block's time is close to `now`. A wrong clock on the
 * device only makes this false, and then the other nodes are asked.
 * @param {string} time - "2026-12-31T12:00:00", UTC without a zone, as nodes write it
 */
export const isRecent = (time, now = Date.now()) => {
    if (typeof time !== "string" || !time) return false;
    const at = Date.parse(/Z$|[+-]\d\d:?\d\d$/.test(time) ? time : `${time}Z`);
    return Number.isFinite(at) && Math.abs(now - at) <= MAX_HEAD_AGE_MS;
};
