// ============================================================================
// portalSeen.js — when each portal was last opened, per account
// ----------------------------------------------------------------------------
// Shared between Community (the writer: it stamps a portal once its post list
// is on screen) and MenuContent (the reader: the badges of the drawer's
// Governance grid count the posts published in a portal since that stamp).
//
// One moment per portal: everything created at or before it is seen. That is
// the coarse model utils/feedSeen left behind for the personal feed, and it is
// the right one here for two reasons. A portal is read under four sorts, and
// only one of them is ordered by `created` — "what was in view" is not a
// stretch of that axis, so the ranges of feedSeen have nothing to describe.
// And the reader of this state never looks further than the ten newest posts
// of a portal (the badge stops at "9+"), all of which are on the first page
// the portal opens on.
//
// A stamp only ever moves forward. Persisted per account in localStorage
// (`portal_seen:<account>`), with a copy in memory so readers never parse
// JSON while re-deriving and the store keeps working for the session when
// storage is unavailable. A write notifies this tab's subscribers
// synchronously (subscribePortalSeen); the `storage` event relays writes made
// in other tabs.
// ============================================================================

const KEY_PREFIX = "portal_seen:";
const VERSION = 1;
// Stamps kept per account. Any portal the account opens is stamped, not only
// the ones the drawer badges today; past the cap the longest-unopened go.
const MAX_PORTALS = 256;
// A portal's chain name — the same shape as COMMUNITY_TAG_REGEX in
// utils/constants, repeated here so the store stays dependency-free.
const PORTAL_ID = /^portal-[0-9]+$/;

const storage = () => {
    try { return window.localStorage; } catch (e) { return null; }
};

const ms = (x) => (typeof x === "number" && Number.isFinite(x) && x > 0 ? Math.floor(x) : 0);

const EMPTY = Object.freeze({});

// Junk out, cap applied. Pure: always returns a new frozen state.
const normalize = (stamps) => {
    let entries = [];
    if (stamps && typeof stamps === "object") {
        for (const id of Object.keys(stamps)) {
            const at = ms(stamps[id]);
            if (at && PORTAL_ID.test(id)) entries.push([id, at]);
        }
    }
    if (entries.length > MAX_PORTALS) {
        entries = entries.sort((a, b) => b[1] - a[1]).slice(0, MAX_PORTALS);
    }
    const state = {};
    for (const [id, at] of entries) state[id] = at;
    return Object.freeze(state);
};

const cache = new Map();       // account → normalized state
const listeners = new Set();   // (account, state, meta) => void

const load = (account) => {
    const ls = storage();
    if (ls) {
        try {
            const raw = ls.getItem(KEY_PREFIX + account);
            if (raw) {
                const o = JSON.parse(raw);
                if (o && typeof o === "object") return normalize(o.at);
            }
        } catch (e) { /* corrupt entry: nothing seen */ }
    }
    return EMPTY;
};

const persist = (account, state) => {
    const ls = storage();
    if (!ls) return;
    try {
        ls.setItem(KEY_PREFIX + account, JSON.stringify({ v: VERSION, at: state }));
    } catch (e) { /* quota / private mode: the in-memory copy still serves this session */ }
};

const notify = (account, state, meta) => {
    for (const fn of Array.from(listeners)) {
        try { fn(account, state, meta); } catch (e) { console.log("[portalSeen] listener failed:", e && e.message); }
    }
};

// The stamps of an account — `{ [portalId]: ms }`. Treat it as immutable.
// An unknown / empty account reads as nothing seen.
export const readPortalSeen = (account) => {
    if (!account) return EMPTY;
    let state = cache.get(account);
    if (!state) { state = load(account); cache.set(account, state); }
    return state;
};

// Whether a post of `portal` created at `createdMs` is seen under `state`.
// A portal never opened has no stamp: nothing in it is seen. Unknown
// timestamps (0) are never seen either — better a spurious badge than a
// missed one, as in feedSeen.
export const isPortalPostSeen = (state, portal, createdMs) => {
    if (!createdMs || !state) return false;
    const at = state[portal];
    return !!at && createdMs <= at;
};

// Record that `portal` was open in front of the reader at `at` (ms; now by
// default). The writer passes the later of its clock and the `created` of the
// newest post it shows, so a device clock running behind the chain's cannot
// leave the posts on screen counted as unseen. An older `at` than the stamp
// already held changes nothing. Returns the resulting state.
export const markPortalSeen = (account, portal, at) => {
    if (!account || typeof portal !== "string" || !PORTAL_ID.test(portal)) return readPortalSeen(account);
    const when = ms(at) || Date.now();
    const prev = readPortalSeen(account);
    if ((prev[portal] || 0) >= when) return prev;
    const next = normalize({ ...prev, [portal]: when });
    cache.set(account, next);
    persist(account, next);
    notify(account, next, { portal });
    return next;
};

// Subscribe to writes: `(account, state, meta) => void`, meta being
// `{ portal }` — the portal that was stamped, or null when another tab wrote
// (its change is not itemized). Returns the unsubscribe function.
export const subscribePortalSeen = (fn) => {
    listeners.add(fn);
    return () => { listeners.delete(fn); };
};

// Writes from other tabs: drop the memory copy so the next read reloads it,
// and tell this tab's subscribers.
if (typeof window !== "undefined" && typeof window.addEventListener === "function") {
    window.addEventListener("storage", (e) => {
        if (!e || typeof e.key !== "string" || !e.key.startsWith(KEY_PREFIX)) return;
        const account = e.key.slice(KEY_PREFIX.length);
        if (!account) return;
        cache.delete(account);
        notify(account, readPortalSeen(account), { portal: null });
    });
}
