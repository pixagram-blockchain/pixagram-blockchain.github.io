// Which public nodes still follow the chain.
//
// A node that isn't upgraded for a hardfork stops at that block, but it goes
// on answering: fast, without an error, with a chain that no longer moves. A
// ping doesn't show that; its head block does, by its time and next to the
// other nodes'.
//
// No import here: the Worker's test run copies this file and runs it.
//
// A "result" below is what probe_node_rpc (utils/settings) answers:
// { url, ok, latencyMs, headBlock, headTime }.

// Five minutes of blocks. Nodes that follow the chain differ by a few.
export const MAX_BLOCKS_BEHIND = 100;
// A head block this close to now is one of a chain that moves.
export const MAX_HEAD_AGE_MS = 3 * 60 * 1000;

/** The highest head block among the results, 0 without one. */
export const highestHead = (results) =>
    (results || []).reduce((top, r) => (r && r.ok && r.headBlock > top ? r.headBlock : top), 0);

/** True when `result` answered, but more than MAX_BLOCKS_BEHIND below `top`. */
export const isBehind = (result, top) =>
    !!(result && result.ok && Number.isFinite(result.headBlock)) && top - result.headBlock > MAX_BLOCKS_BEHIND;

/**
 * True when the head block's time is close to `now`. A wrong clock on the
 * device only makes this false.
 * @param {string} time - "2026-12-31T12:00:00", UTC without a zone, as nodes write it
 */
export const isRecent = (time, now = Date.now()) => {
    if (typeof time !== "string" || !time) return false;
    const at = Date.parse(/Z$|[+-]\d\d:?\d\d$/.test(time) ? time : `${time}Z`);
    return Number.isFinite(at) && Math.abs(now - at) <= MAX_HEAD_AGE_MS;
};

/** The results whose head block is recent, in the order given. */
export const recentNodes = (results, now = Date.now()) =>
    (results || []).filter((r) => r && r.ok && isRecent(r.headTime, now));

/**
 * The results that follow the chain, in the order given: those with a recent
 * head block. Without any (a wrong clock on the device, or a chain that
 * stands still), those that aren't behind the highest one. The time comes
 * first so that one node claiming an absurd height can't rule out the rest.
 */
export const followingNodes = (results, now = Date.now()) => {
    const recent = recentNodes(results, now);
    if (recent.length > 0) return recent;
    const top = highestHead(results);
    return (results || []).filter((r) => r && r.ok && !isBehind(r, top));
};

const fastest = (results) =>
    results.reduce((best, r) => (!best || r.latencyMs < best.latencyMs ? r : best), null);

/**
 * Where to go from the node `leaving`, given the results of ALL nodes, or null.
 * Nodes in `failed` stopped answering a moment ago.
 *
 * `answers` says why the app leaves. When the node still answers (it only
 * stopped following the chain), nothing but a node that does follow it is
 * worth a switch. When it doesn't, any answer is better than none: a failed
 * node that is back, then one that has stopped. But if `leaving` answers now
 * and follows the chain, it was the line that was down: `leaving` itself.
 */
export const chooseNode = (results, { leaving, failed = [], answers = false, now = Date.now() } = {}) => {
    const others = (list) => list.filter((r) => r.url !== leaving);
    const fresh = (list) => list.filter((r) => !failed.includes(r.url));
    const own = (results || []).find((r) => r && r.url === leaving);
    if (!answers && followingNodes(results, now).includes(own)) return own;
    const following = others(followingNodes(results, now));
    const first = fastest(fresh(following));
    if (first || answers) return first;
    const alive = others((results || []).filter((r) => r && r.ok));
    return fastest(following) || fastest(fresh(alive)) || fastest(alive);
};
