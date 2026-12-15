"use strict";

import { useEffect, useMemo, useRef, useState } from "preact/compat";
import { PROPOSALS_PORTAL, COMMUNITY_PORTALS, isDeletedPost } from "../utils/constants";
import { PORTAL_HANDLE_RE } from "../utils/portal";
import { safeCssImageUrl } from "../utils/safeUrl";
import { idle, cancelIdle } from "../utils/idle";

// ── useFeedDiscovery ───────────────────────────────────────────────────
// The feed's discovery cards: one special card threaded between the artworks
// of every block of DISCOVERY_EVERY posts, at a random place between the
// DISCOVERY_MIN_AT-th and the DISCOVERY_MAX_AT-th post of its block. A card
// is a short list (components/DiscoveryCard) of one of:
//
//   interacted   artists who recently interacted with the reader — voted,
//                replied, mentioned, followed, reblogged (their notifications)
//   recent       artists who recently posted an artwork
//   categories   random trending categories, each over its trending artwork
//   portals      random trending portals
//
// Feed only. The page asks this hook where the cards go and what is on them,
// and threads them in between the measured posts (withDiscovery in Feed.js),
// the way FeedPersonal and Profile thread their blog cards.
//
// ── Where a card goes ──────────────────────────────────────────────────
// Card k follows post number k × EVERY + (MIN_AT … MAX_AT) of the VISIBLE
// list: after the 5th–15th post, then the 20th–30th, the 35th–45th … so two
// cards are 5 to 25 posts apart. The place is drawn once per page load and
// per listing (a hash of a session seed, the listing's key and k), not per
// render: a card must not move while the list re-renders around it, and a
// return visit served from the view cache has to find the cards where the
// saved scroll offset left them.
//
// ── What a card shows ──────────────────────────────────────────────────
// The pools below are loaded once (kept at module scope for POOLS_TTL_MS, so
// a return visit deals from them at once) and dealt to the cards in slot
// order by a seeded shuffle: the recipes of DISCOVERY_DECK come up in a
// shuffled order, every recipe once before any comes up again, and a random
// pool is drawn without repeats until it runs out. Same pools, same listing,
// same reader → same cards, so a remount shows the cards it showed before.
//
// A recipe whose pool holds fewer than DISCOVERY_MIN_ROWS rows is left out
// (no notifications while logged out, a chain without portals). With no
// recipe left there are no cards at all.
//
// ── Loading ────────────────────────────────────────────────────────────
// The pools take four small reads, started on idle once the feed has posts.
// Until they land, the slots hold placeholder cards of the final height
// (every card is DISCOVERY_ROWS rows of one fixed height, whatever it shows),
// so the grid is laid out once: a card filling in moves nothing. What a row
// shows beyond its text — an avatar, a category's artwork — is read by the
// row itself, when its card comes near the viewport (useDiscoveryAccount,
// useCategoryCover below), so a card nobody scrolls to costs nothing more.

// One card per block of this many posts …
export const DISCOVERY_EVERY = 15;
// … placed after the MIN_AT-th to the MAX_AT-th post of its block.
export const DISCOVERY_MIN_AT = 5;
export const DISCOVERY_MAX_AT = 15;
// Rows on a card, and the fewest a recipe needs to be dealt at all.
export const DISCOVERY_ROWS = 5;
export const DISCOVERY_MIN_ROWS = 3;

// Row types (what DiscoveryCard renders a row as).
export const ROW_ARTIST = "artist";
export const ROW_CATEGORY = "category";
export const ROW_PORTAL = "portal";

// What a card is made of: [pool, rows] pairs. `mix` blends the pools on one
// card; it is not dealt unless listed in DISCOVERY_DECK.
export const DISCOVERY_RECIPES = Object.freeze({
    interacted: Object.freeze({ parts: [["interacted", DISCOVERY_ROWS]] }),
    recent: Object.freeze({ parts: [["recent", DISCOVERY_ROWS]] }),
    categories: Object.freeze({ parts: [["categories", DISCOVERY_ROWS]] }),
    portals: Object.freeze({ parts: [["portals", DISCOVERY_ROWS]] }),
    mix: Object.freeze({ parts: [["interacted", 1], ["recent", 1], ["categories", 2], ["portals", 1]], shuffle: true }),
});
// The recipes in play. Their order here does not matter (the deal shuffles).
export const DISCOVERY_DECK = Object.freeze(["interacted", "recent", "categories", "portals"]);

// Pools drawn at random; the others are dealt in the order they came in
// (most recent first).
const RANDOM_POOLS = Object.freeze({ categories: true, portals: true });

const POOLS_TTL_MS = 5 * 60 * 1000;
const POOLS_CACHE_MAX = 4;           // readers (accounts) kept
const FETCH_TIMEOUT_MS = 10000;
const VIEWER_WAIT_MS = 4000;         // how long to wait to learn who is logged in
const TRENDING_TAGS_LIMIT = 100;     // same read as the drawer's "Trending Categories"
const PORTALS_LIMIT = 40;
const RECENT_POSTS_LIMIT = 20;       // one feed page of the newest posts
const NOTIFICATIONS_LIMIT = 100;
const INTERACTED_MAX = 15;
const COVER_CANDIDATES = 5;          // trending posts read per category
const ROW_DATA_TTL_MS = 10 * 60 * 1000;
const ROW_MISS_TTL_MS = 60 * 1000;   // an avatar or artwork that could not be read
const ACCOUNTS_CACHE_MAX = 100;
const COVERS_CACHE_MAX = 80;
const ACCOUNT_BATCH_MS = 30;

// A category as the feed route takes it ("/trending/web3").
const CATEGORY_RE = /^[a-z0-9-]{1,32}$/;
// Never suggested, whatever the reader's own NSFW settings.
const HIDDEN_CATEGORIES = new Set(["nsfw", "deleted"]);
// The account a notification is about: "@alice voted on your post".
const ACTOR_RE = /^@([a-z][a-z0-9.-]{2,15})(?![a-z0-9.-])/;
// Notifications that are somebody doing something to the reader's content.
const INTERACTIONS = new Set(["vote", "reply", "reply_comment", "mention", "follow", "reblog"]);
// The official portals have their own grid in the drawer and are not
// "trending": left out while enough others exist (as in MenuContent).
const GOVERNANCE_PORTAL_IDS = new Set([PROPOSALS_PORTAL, ...COMMUNITY_PORTALS].map((p) => p.id));

// ── Seeded randomness ──────────────────────────────────────────────────
const SESSION_SEED = (Math.random() * 0x100000000) >>> 0;

const hashString = (s) => {
    let h = 0x811c9dc5;
    for (let i = 0; i < s.length; i++) {
        h ^= s.charCodeAt(i);
        h = Math.imul(h, 0x01000193);
    }
    return h >>> 0;
};

// mulberry32
const rngFrom = (seed) => {
    let a = seed >>> 0;
    return () => {
        a = (a + 0x6D2B79F5) | 0;
        let t = Math.imul(a ^ (a >>> 15), 1 | a);
        t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
        return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
};

const shuffle = (list, rng) => {
    for (let i = list.length - 1; i > 0; i--) {
        const j = Math.floor(rng() * (i + 1));
        const tmp = list[i]; list[i] = list[j]; list[j] = tmp;
    }
    return list;
};

// ── Placement ──────────────────────────────────────────────────────────
/** The post card `k` follows, counted from 1 in the visible list. */
export const discoverySlotAt = (feedKey, k) => {
    const seed = (SESSION_SEED ^ hashString(String(feedKey)) ^ Math.imul(k + 1, 0x9E3779B1)) >>> 0;
    const span = DISCOVERY_MAX_AT - DISCOVERY_MIN_AT + 1;
    return k * DISCOVERY_EVERY + DISCOVERY_MIN_AT + Math.floor(rngFrom(seed)() * span);
};

/** Every card place a list of `postCount` posts has room for, in order. */
export const planDiscoverySlots = (feedKey, postCount) => {
    const slots = [];
    for (let k = 0; ; k++) {
        const at = discoverySlotAt(feedKey, k);
        if (at > postCount) break;
        slots.push(at);
    }
    return slots;
};

// ── Cards ──────────────────────────────────────────────────────────────
export const isDiscoveryCard = (item) => !!item && item._discovery === true;

// What a card's height depends on: its row count. Rows are one fixed height
// and the header another, so a placeholder and the card that replaces it —
// or a card dealt again from fresher pools — measure the same.
export const discoveryCardLayoutKey = (card) =>
    "discovery|" + (card && card.rows ? card.rows.length : DISCOVERY_ROWS);

// The card a slot holds until the pools have landed: one per slot, for good,
// so the masonry entry made from it keeps its identity.
const PLACEHOLDERS = [];
const placeholderCard = (k) => {
    let card = PLACEHOLDERS[k];
    if (!card) {
        card = Object.freeze({ _discovery: true, id: "discovery:" + k, slot: k, recipe: null, rows: null });
        PLACEHOLDERS[k] = card;
    }
    return card;
};

// The masonry entry of a card — { item, size }, the shape the measured posts
// have. The size is a stand-in (the CellMeasurer measures the real card), one
// per card object.
const ENTRIES = new WeakMap();
export const discoveryEntryOf = (card) => {
    let entry = ENTRIES.get(card);
    if (!entry) {
        entry = { item: card, size: { id: card.id, width: 1, height: 1 } };
        ENTRIES.set(card, entry);
    }
    return entry;
};

// Deals the pools to cards, in slot order. Seeded by the listing and the
// reader, so the same pools give the same cards after a remount.
const createDeal = (pools, viewer, feedKey) => {
    const rng = rngFrom((SESSION_SEED ^ hashString(feedKey + "|" + viewer)) >>> 0);
    const lists = {
        interacted: pools.interacted.slice(),
        recent: pools.recent.filter((row) => row.username !== viewer),
        categories: shuffle(pools.categories.slice(), rng),
        portals: shuffle(pools.portals.slice(), rng),
    };
    const cursor = { interacted: 0, recent: 0, categories: 0, portals: 0 };

    // The next `count` rows of a pool. A pool that runs out starts over — a
    // random one in a new order — and the card being dealt goes on from
    // there, without taking a row twice: two cards only show the same rows
    // when the pool has no others.
    const draw = (pool, count) => {
        const list = lists[pool] || [];
        const n = Math.min(count, list.length);
        const rows = [];
        while (rows.length < n) {
            if (cursor[pool] >= list.length) {
                cursor[pool] = 0;
                if (RANDOM_POOLS[pool]) shuffle(list, rng);
            }
            const row = list[cursor[pool]++];
            if (rows.indexOf(row) === -1) rows.push(row);
        }
        return rows;
    };

    const rowsAvailable = (id) => {
        const recipe = DISCOVERY_RECIPES[id];
        if (!recipe) return 0;
        let n = 0;
        for (const [pool, count] of recipe.parts) n += Math.min(count, (lists[pool] || []).length);
        return n;
    };
    const eligible = DISCOVERY_DECK.filter((id) => rowsAvailable(id) >= DISCOVERY_MIN_ROWS);

    // Every eligible recipe once, shuffled, before any comes up again — and
    // never the same one on two cards in a row.
    let queue = [];
    let last = null;
    const nextRecipe = () => {
        if (queue.length === 0) {
            queue = shuffle(eligible.slice(), rng);
            if (queue.length > 1 && queue[0] === last) { queue[0] = queue[1]; queue[1] = last; }
        }
        last = queue.shift();
        return last;
    };

    const cards = [];
    return {
        pools,
        feedKey,
        cards,
        dealUpTo(count) {
            while (eligible.length > 0 && cards.length < count) {
                const id = nextRecipe();
                const recipe = DISCOVERY_RECIPES[id];
                let rows = [];
                const seen = new Set();
                for (const [pool, n] of recipe.parts) {
                    for (const row of draw(pool, n)) {
                        if (seen.has(row.key)) continue;
                        seen.add(row.key);
                        rows.push(row);
                    }
                }
                if (recipe.shuffle) rows = shuffle(rows, rng);
                const slot = cards.length;
                cards.push(Object.freeze({
                    _discovery: true,
                    id: "discovery:" + slot,
                    slot,
                    recipe: id,
                    rows: Object.freeze(rows),
                }));
            }
            return cards;
        },
    };
};

// ── Reading the chain ──────────────────────────────────────────────────
const withTimeout = (promise, fallback) => new Promise((resolve) => {
    let done = false;
    const timer = setTimeout(() => { if (!done) { done = true; resolve(fallback); } }, FETCH_TIMEOUT_MS);
    Promise.resolve(promise).then(
        (value) => { if (!done) { done = true; clearTimeout(timer); resolve(value); } },
        () => { if (!done) { done = true; clearTimeout(timer); resolve(fallback); } },
    );
});

// A list read that never rejects and always answers with an array.
const readList = async (read) => {
    let rows = null;
    try { rows = await withTimeout(read(), null); } catch (e) { rows = null; }
    return Array.isArray(rows) ? rows : [];
};

// The api object is built once and initialized in place: wait for it the way
// the pages' loaders do (a short poll), for ten seconds at most.
const apiReady = (api) => new Promise((resolve) => {
    let tries = 0;
    const check = () => {
        if (api && api.initialized) { resolve(true); return; }
        if (++tries > 40) { resolve(false); return; }
        setTimeout(check, 250);
    };
    check();
});

// Chain dates come as "2026-12-14T10:00:00" (UTC, no zone) or already as ms.
const toMs = (date) => {
    if (typeof date === "number") return Number.isFinite(date) ? date : 0;
    if (typeof date !== "string" || !date) return 0;
    const ms = new Date(/Z|[+-]\d\d:?\d\d$/.test(date) ? date : date + "Z").getTime();
    return Number.isFinite(ms) ? ms : 0;
};

// The id a post has as a card (Feed's enrichPostForCard) — what the NSFW
// detector files its verdicts under.
const cardIdOf = (post) => post._entity_id || post.id || `${post.author}_${post.permlink}`;

// Labelled NSFW by its author: the tag, or the json_metadata flag.
const isLabelledNsfw = (post) => {
    const isNsfwTag = (tag) => typeof tag === "string" && tag.toLowerCase() === "nsfw";
    if (Array.isArray(post._tags) && post._tags.some(isNsfwTag)) return true;
    let meta = post.json_metadata;
    if (typeof meta === "string") {
        try { meta = JSON.parse(meta || "{}"); } catch (e) { meta = null; }
    }
    if (!meta || typeof meta !== "object") return false;
    if (meta.nsfw === true || meta.nsfw === "true" || meta.nsfw === 1) return true;
    return Array.isArray(meta.tags) && meta.tags.some(isNsfwTag);
};

// The artwork of a post, when it may be shown small on a discovery card:
// { id, src } — or null for a post without a usable image, a deleted one, or
// one its author labelled NSFW (never shown here, whatever the settings; the
// detector's own verdict is checked where the picture is drawn).
const artworkOf = (post) => {
    if (!post || isDeletedPost(post) || isLabelledNsfw(post)) return null;
    const first = Array.isArray(post._images) ? post._images[0] : null;
    const src = safeCssImageUrl(typeof first === "string" ? first : first && first.src);
    return src ? { id: cardIdOf(post), src } : null;
};

const categoriesOf = (rows) => {
    const out = [];
    const seen = new Set();
    for (const row of rows) {
        const name = typeof row === "string" ? row : row && row.name;
        if (typeof name !== "string" || !CATEGORY_RE.test(name)) continue;
        if (PORTAL_HANDLE_RE.test(name) || HIDDEN_CATEGORIES.has(name) || seen.has(name)) continue;
        seen.add(name);
        out.push(Object.freeze({ type: ROW_CATEGORY, key: "c:" + name, tag: name }));
    }
    return out;
};

const portalsOf = (rows) => {
    const all = [];
    const seen = new Set();
    for (const c of rows) {
        if (!c || typeof c.name !== "string" || !PORTAL_HANDLE_RE.test(c.name)) continue;
        if (!c.title || c.is_nsfw || seen.has(c.name)) continue;
        seen.add(c.name);
        all.push(Object.freeze({
            type: ROW_PORTAL,
            key: "p:" + c.name,
            name: c.name,
            title: String(c.title),
            about: typeof c.about === "string" ? c.about : "",
            image: c.avatar_url || "",
        }));
    }
    const community = all.filter((row) => !GOVERNANCE_PORTAL_IDS.has(row.name));
    return community.length >= DISCOVERY_ROWS ? community : all;
};

// One row per author of the newest artworks, newest first.
const recentArtistsOf = (posts) => {
    const out = [];
    const seen = new Set();
    for (const post of posts) {
        if (!post || typeof post.author !== "string" || !post.author) continue;
        if (seen.has(post.author) || isDeletedPost(post)) continue;
        // A portal's blog post is an article, not an artwork.
        if (PORTAL_HANDLE_RE.test(post.community || post.category || "")) continue;
        seen.add(post.author);
        out.push(Object.freeze({
            type: ROW_ARTIST,
            key: "a:" + post.author,
            username: post.author,
            date: toMs(post.created),
            action: "post",
            artwork: artworkOf(post),
        }));
    }
    return out;
};

// One row per account behind the reader's latest notifications, latest first.
const interactedArtistsOf = (rows, viewer) => {
    const out = [];
    const seen = new Set();
    for (const n of rows) {
        if (!n || !INTERACTIONS.has(n.type)) continue;
        const match = ACTOR_RE.exec(typeof n.msg === "string" ? n.msg : "");
        if (!match || match[1] === viewer || seen.has(match[1])) continue;
        seen.add(match[1]);
        out.push(Object.freeze({
            type: ROW_ARTIST,
            key: "a:" + match[1],
            username: match[1],
            date: toMs(n.date),
            action: n.type,
            artwork: null,
        }));
        if (out.length >= INTERACTED_MAX) break;
    }
    return out;
};

const readRecentPosts = async (api) => {
    // Same two reads as the feed's "created" sort: the database api first,
    // the bridge when it answers nothing.
    let posts = [];
    if (api.tags && api.tags.getDiscussionsByCreated) {
        posts = await readList(() => api.tags.getDiscussionsByCreated({ tag: "", limit: RECENT_POSTS_LIMIT }));
    }
    if (posts.length === 0 && api.communities && api.communities.getRankedPosts) {
        posts = await readList(() => api.communities.getRankedPosts({ sort: "created", tag: null, limit: RECENT_POSTS_LIMIT }));
    }
    return posts;
};

// ── Pools (module scope: they outlive the page) ────────────────────────
// The reader-independent pools, read once per POOLS_TTL_MS for everybody …
let sharedEntry = null;              // { at, promise }
// … and the whole set per reader ("" while logged out), with theirs added.
const poolsCache = new Map();        // viewer → { at, promise, value }

const loadShared = (api) => {
    const now = Date.now();
    if (sharedEntry && now - sharedEntry.at < POOLS_TTL_MS) return sharedEntry.promise;
    const entry = { at: now, promise: null };
    entry.promise = Promise.all([
        readList(() => api.tags.getTrendingTags(null, TRENDING_TAGS_LIMIT)),
        readList(() => api.communities.listCommunities({ sort: "rank", limit: PORTALS_LIMIT })),
        readRecentPosts(api),
    ]).then(([tags, communities, posts]) => {
        const shared = {
            categories: categoriesOf(tags),
            portals: portalsOf(communities),
            recent: recentArtistsOf(posts),
        };
        // Nothing at all: the node did not answer. Not kept, so the next
        // page tries again instead of going five minutes without cards.
        if (!shared.categories.length && !shared.portals.length && !shared.recent.length && sharedEntry === entry) {
            sharedEntry = null;
        }
        return shared;
    });
    sharedEntry = entry;
    return entry.promise;
};

const loadPools = (api, viewer) => {
    const now = Date.now();
    const hit = poolsCache.get(viewer);
    if (hit && now - hit.at < POOLS_TTL_MS) return hit.promise;
    const entry = { at: now, promise: null, value: null };
    entry.promise = apiReady(api).then(async (ready) => {
        const [shared, notifications] = ready
            ? await Promise.all([
                loadShared(api),
                viewer ? readList(() => api.accounts.getAccountNotifications(viewer, NOTIFICATIONS_LIMIT)) : [],
            ])
            : [{ categories: [], portals: [], recent: [] }, []];
        const pools = Object.freeze({ ...shared, interacted: interactedArtistsOf(notifications, viewer) });
        const empty = !pools.categories.length && !pools.portals.length && !pools.recent.length && !pools.interacted.length;
        entry.value = { viewer, pools };
        if (empty && poolsCache.get(viewer) === entry) poolsCache.delete(viewer);
        return entry.value;
    });
    poolsCache.delete(viewer);
    poolsCache.set(viewer, entry);
    while (poolsCache.size > POOLS_CACHE_MAX) poolsCache.delete(poolsCache.keys().next().value);
    return entry.promise;
};

// The pools already in hand for `viewer`, if any and still fresh.
const peekPools = (viewer) => {
    const hit = poolsCache.get(viewer);
    return hit && hit.value && Date.now() - hit.at < POOLS_TTL_MS ? hit.value : null;
};

// ── Row data, read by the rows themselves ──────────────────────────────
// Two small stores with the same shape: key → { at, ttl, value }. A value of
// null is a miss that was looked up (kept ROW_MISS_TTL_MS, so a node that is
// down is not asked again by every card scrolled past).
const fresh = (store, key) => {
    const hit = store.get(key);
    if (!hit) return null;
    if (Date.now() - hit.at > hit.ttl) { store.delete(key); return null; }
    return hit;
};
const remember = (store, key, value, max) => {
    store.delete(key);
    store.set(key, { at: Date.now(), ttl: value ? ROW_DATA_TTL_MS : ROW_MISS_TTL_MS, value });
    while (store.size > max) store.delete(store.keys().next().value);
};

// username → { name, image } (the display name and the profile picture: the
// whole account would keep its cover and both metadata strings alive too).
const accountStore = new Map();
let accountBatch = null;             // { api, names, promise }

// Rows mounting together (a card's five) share one getAccounts call.
const loadAccount = (api, username) => {
    if (!accountBatch || accountBatch.api !== api) {
        const batch = { api, names: new Set(), promise: null };
        batch.promise = new Promise((resolve) => setTimeout(resolve, ACCOUNT_BATCH_MS)).then(async () => {
            if (accountBatch === batch) accountBatch = null;
            const names = Array.from(batch.names);
            const rows = (await apiReady(api)) ? await readList(() => api.accounts.getAccounts(names)) : [];
            const byName = new Map();
            for (const account of rows) if (account && account.name) byName.set(account.name, account);
            for (const name of names) {
                const account = byName.get(name);
                const profile = (account && account._profile) || {};
                remember(accountStore, name, account ? {
                    name: (typeof profile.display_name === "string" && profile.display_name.trim()) || "",
                    image: profile.profile_image || "",
                } : null, ACCOUNTS_CACHE_MAX);
            }
        });
        accountBatch = batch;
    }
    accountBatch.names.add(username);
    return accountBatch.promise;
};

/**
 * The display name and profile picture of `username` — an artist, or a
 * portal's own account: { name, image }, or null until read (and for an
 * account that could not be). Reads nothing while `active` is false.
 */
export function useDiscoveryAccount(api, username, active) {
    const [, rerender] = useState(0);
    const hit = username ? fresh(accountStore, username) : null;
    useEffect(() => {
        if (!active || !api || !username || fresh(accountStore, username)) return undefined;
        let alive = true;
        loadAccount(api, username).then(() => { if (alive) rerender((n) => n + 1); });
        return () => { alive = false; };
    }, [api, username, active]);
    return hit ? hit.value : null;
}

// category → { id, src }: the artwork of its trending post.
const coverStore = new Map();
const coverLoads = new Map();        // category → the one read in flight

const loadCover = (api, tag) => {
    const running = coverLoads.get(tag);
    if (running) return running;
    const load = apiReady(api)
        .then((ready) => (ready
            ? readList(() => api.communities.getRankedPosts({ sort: "trending", tag, limit: COVER_CANDIDATES }))
            : []))
        .then((posts) => {
            let cover = null;
            for (const post of posts) {
                cover = artworkOf(post);
                if (cover) break;
            }
            remember(coverStore, tag, cover, COVERS_CACHE_MAX);
            coverLoads.delete(tag);
        });
    coverLoads.set(tag, load);
    return load;
};

/**
 * The artwork behind a category row: { id, src } of the category's trending
 * post (the first one that has an artwork and is not labelled NSFW), or null
 * until read and for a category without one. Reads nothing while `active` is
 * false.
 */
export function useCategoryCover(api, tag, active) {
    const [, rerender] = useState(0);
    const hit = tag ? fresh(coverStore, tag) : null;
    useEffect(() => {
        if (!active || !api || !tag || fresh(coverStore, tag)) return undefined;
        let alive = true;
        loadCover(api, tag).then(() => { if (alive) rerender((n) => n + 1); });
        return () => { alive = false; };
    }, [api, tag, active]);
    return hit ? hit.value : null;
}

// ── The hook ───────────────────────────────────────────────────────────
const NO_SLOTS = Object.freeze([]);

/**
 * @param {object}  params
 * @param {object}  params.api
 * @param {?string} params.viewer          the logged-in account, or null
 * @param {boolean} params.viewerResolved  false until that answer is known
 * @param {string}  params.feedKey         the listing on screen (sort + tag)
 * @param {number}  params.postCount       posts in the visible list
 * @param {boolean} [params.enabled=true]
 * @returns {?{slots: number[], cards: object[]}} `cards[k]` follows visible
 *          post number `slots[k]` (counted from 1); null while there is no
 *          card to place. Both arrays keep their identity until they change.
 */
export default function useFeedDiscovery({ api, viewer, viewerResolved, feedKey, postCount, enabled = true }) {
    const viewerKey = viewer || "";
    const wanted = !!(enabled && api && feedKey && postCount >= DISCOVERY_MIN_AT);

    // One of the pools is the reader's own: wait to know who that is, but
    // not for ever (the cards then go out without it).
    const [waitedOut, setWaitedOut] = useState(false);
    useEffect(() => {
        if (viewerResolved || waitedOut) return undefined;
        const timer = setTimeout(() => setWaitedOut(true), VIEWER_WAIT_MS);
        return () => clearTimeout(timer);
    }, [viewerResolved, waitedOut]);

    // { viewer, pools } once loaded. Not read before the reader is known (a
    // set kept for "nobody" would show first, then be swapped for theirs),
    // and kept while another reader's set is on its way (a login, a switch),
    // so the cards swap once instead of blinking back to placeholders.
    const [loaded, setLoaded] = useState(() => (viewerResolved ? peekPools(viewerKey) : null));
    const canLoad = wanted && (viewerResolved || waitedOut);
    useEffect(() => {
        if (!canLoad) return undefined;
        const hit = peekPools(viewerKey);
        if (hit) { setLoaded(hit); return undefined; }
        let alive = true;
        // On idle: the feed's own first page comes first.
        const handle = idle(() => {
            loadPools(api, viewerKey).then((value) => { if (alive) setLoaded(value); });
        }, { timeout: 1500 });
        return () => { alive = false; cancelIdle(handle); };
    }, [api, viewerKey, canLoad]);

    // The same array while the places are the same: a page appended further
    // down, or a vote, must not hand the page a new plan.
    const slotsRef = useRef(NO_SLOTS);
    const slots = useMemo(() => {
        const next = wanted ? planDiscoverySlots(feedKey, postCount) : NO_SLOTS;
        const prev = slotsRef.current;
        if (prev.length === next.length && prev.every((at, k) => at === next[k])) return prev;
        slotsRef.current = next;
        return next;
    }, [wanted, feedKey, postCount]);

    const dealRef = useRef(null);
    const cards = useMemo(() => {
        if (slots.length === 0) return null;
        if (!loaded) return slots.map((at, k) => placeholderCard(k));
        let deal = dealRef.current;
        if (!deal || deal.pools !== loaded.pools || deal.feedKey !== feedKey) {
            deal = dealRef.current = createDeal(loaded.pools, loaded.viewer, feedKey);
        }
        const dealt = deal.dealUpTo(slots.length);
        return dealt.length > 0 ? dealt.slice(0, slots.length) : null;
    }, [slots, loaded, feedKey]);

    return useMemo(() => (cards ? { slots, cards } : null), [slots, cards]);
}
