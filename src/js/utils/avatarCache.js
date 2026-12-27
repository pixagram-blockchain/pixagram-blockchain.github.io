"use strict";

import { lacerta } from "./settings";

// ── avatarCache — profile pictures kept on the device ───────────────────
//
// A card needs two things from its author's account: the display name and the
// profile picture. Reading them costs a whole get_accounts per page of a feed,
// and an account is heavy: picture AND cover are data URIs, stored twice each
// (json_metadata and posting_json_metadata), parsed and sanitized again for
// every page, for the same few dozen authors. They hardly ever change.
//
// So the name and the picture are kept here, in memory and in a LacertaDB
// database of their own ('avatars'), and only that: never a cover, a key, a
// balance or anything else of the account. What is stored is what the
// sanitizer let through; what is read back is checked again (safeImage).
//
//   younger than FRESH_MS   served, no request
//   younger than KEEP_MS    served, and read again behind the reader's back
//   older, or unknown       read before answering (as without a cache)
//
// ── A changed picture ───────────────────────────────────────────────────
// The risk of keeping pictures is showing the old one to the person who just
// changed theirs. `profile_updated` (the broadcast of updateProfile) and
// `account_updated` therefore drop the account from memory and from the
// database at once, answers of requests that were already under way included
// (`dropped`), and for SETTLE_MS whatever is read counts as stale: the node
// may still serve the old profile for a block or two.
//
// Nothing here may fail a page: with no IndexedDB (private mode, a full disk,
// another tab holding the database) every call falls back to the network.

const DB_NAME = "avatars";
const COLLECTION = "profiles";
const FRESH_MS = 60 * 60_000;            // no request below this age
const KEEP_MS = 3 * 24 * 60 * 60_000;    // not served above it
const SETTLE_MS = 60_000;                // after an update: see above
const REWRITE_MS = FRESH_MS / 2;         // unchanged entries are re-dated at most this often
const DB_DEADLINE_MS = 400;              // a database that is slower than the node is no cache
const MEMORY_MAX = 300;                  // accounts kept in memory
const DB_LIMIT_KB = 24 * 1024;           // the oldest go first above 80% of it
const DB_SWEEP_MS = 5 * 60_000;

const memory = new Map();                // name → entry, least recently used first
const reading = new Map();               // name → promise of the request that reads it
const dropped = new Map();               // name → { at, turn } of its last invalidation
let turn = 0;                            // counts invalidations: tells an answer asked for before one
const bound = new WeakSet();             // apis whose events are listened to

const norm = (name) => String(name || "").trim().toLowerCase();

const safeImage = (src) =>
    (typeof src === "string" && (src.startsWith("data:image/") || src.startsWith("https://")) ? src : "");

// An entry has the shape of the account it stands for, as far as the card
// builders read it (name, _profile, image), so it can take its place.
const entryOf = (name, displayName, image, at) => ({
    name,
    image,
    _profile: { display_name: typeof displayName === "string" ? displayName : "", profile_image: image },
    at,
});

const remember = (entry) => {
    memory.delete(entry.name);
    memory.set(entry.name, entry);
    if (memory.size > MEMORY_MAX) memory.delete(memory.keys().next().value);
};

const droppedSince = (name, since) => dropped.has(name) && dropped.get(name).turn > since;

// ── Database ────────────────────────────────────────────────────────────

let opening = null;
const store = () => {
    if (!opening) {
        opening = (async () => {
            const db = await lacerta.getDatabase(DB_NAME);
            const profiles = db.ensureCollection(COLLECTION);
            await profiles.init();
            if (db.settings.sizeLimitKB !== DB_LIMIT_KB) {
                await db.updateSettings({ sizeLimitKB: DB_LIMIT_KB, freeSpaceEvery: DB_SWEEP_MS });
            }
            return profiles;
        })().catch(() => null);
    }
    return opening;
};

const withDeadline = (promise, ms, fallback) => new Promise((resolve) => {
    const timer = setTimeout(resolve, ms, fallback);
    promise.then(
        (value) => { clearTimeout(timer); resolve(value); },
        () => { clearTimeout(timer); resolve(fallback); },
    );
});

const readStored = async (names) => {
    const started = turn;
    const profiles = await store();
    if (!profiles) return;
    // One get per name: as fast as a query over the ids, and a missing one
    // (it throws) costs nothing.
    await Promise.all(names.map(async (name) => {
        const doc = await profiles.get(name).catch(() => null);
        if (!doc || memory.has(name) || droppedSince(name, started)) return;
        // Left by forget: dropped, maybe before a reload of the page.
        if (typeof doc.dropped_at === "number") { if (!dropped.has(name)) dropped.set(name, { at: doc.dropped_at, turn: 0 }); return; }
        if (typeof doc.at === "number") remember(entryOf(name, doc.display_name, safeImage(doc.image), doc.at));
    }));
};

const writeStored = async (entries) => {
    const profiles = await store();
    if (!profiles) return;
    for (const entry of entries) {
        // Dropped or replaced since: that one writes itself.
        if (memory.get(entry.name) !== entry) continue;
        await profiles.upsert(entry.name, {
            display_name: entry._profile.display_name,
            image: entry.image,
            at: entry.at,
        }).catch(() => {});
    }
};

// ── Reading ─────────────────────────────────────────────────────────────

const isSettling = (name, now) => dropped.has(name) && now - dropped.get(name).at < SETTLE_MS;

/**
 * Takes the accounts of an answer (asked for at `askedAt`, a value of `turn`).
 * Whoever reads whole accounts anyway (a profile) hands them over here, so a
 * picture changed on another device is noticed there first.
 */
export const rememberAccounts = (accounts, askedAt = turn) => {
    const now = Date.now();
    const toWrite = [];
    for (const account of accounts || []) {
        const name = account && norm(account.name || account._entity_id);
        if (!name || !account._profile || droppedSince(name, askedAt)) continue;
        const image = safeImage(account._profile.profile_image);
        const displayName = account._profile.display_name || "";
        const known = memory.get(name);
        const same = !!known && known.image === image && known._profile.display_name === displayName;
        if (same && now - known.at < REWRITE_MS) continue;
        // The string already in use is kept: comparing two props that are the
        // same string costs nothing, two equal ones are read to the end.
        const entry = entryOf(name, displayName, same ? known.image : image, isSettling(name, now) ? now - FRESH_MS : now);
        remember(entry);
        toWrite.push(entry);
    }
    if (toWrite.length) writeStored(toWrite);
};

// Reads `names` from the node, each at most once at a time.
const readAccounts = (api, names) => {
    const ask = names.filter((name) => !reading.has(name));
    if (ask.length) {
        const askedAt = turn;
        const request = Promise.resolve(api.accounts.getAccounts(ask))
            .then((accounts) => rememberAccounts(accounts, askedAt))
            .catch(() => {})
            .finally(() => { for (const name of ask) if (reading.get(name) === request) reading.delete(name); });
        for (const name of ask) reading.set(name, request);
    }
    return Promise.all(new Set(names.map((name) => reading.get(name))));
};

const forget = (rawName) => {
    const name = norm(rawName);
    if (!name) return;
    dropped.set(name, { at: Date.now(), turn: ++turn });
    memory.delete(name);
    reading.delete(name);
    // Not deleted but marked, so that SETTLE_MS outlives a reload.
    store().then((profiles) => profiles && profiles.upsert(name, { dropped_at: dropped.get(name).at })).catch(() => {});
};

/** Listens for changed profiles. Called at startup, and by every read. */
export const bindAvatarCache = (api) => {
    if (!api || bound.has(api) || !api.eventEmitter || typeof api.eventEmitter.on !== "function") return;
    bound.add(api);
    const onUpdate = (data) => forget(typeof data === "string" ? data : data && (data.account || data.name || data.username));
    api.eventEmitter.on("profile_updated", onUpdate);
    api.eventEmitter.on("account_updated", onUpdate);
};

/**
 * What is kept of `names`, without a request: { accounts, complete }.
 * `complete` tells that every one of them was there.
 */
export const cachedAvatars = async (api, names) => {
    bindAvatarCache(api);
    const wanted = [...new Set((names || []).map(norm).filter(Boolean))];
    const unread = wanted.filter((name) => !memory.has(name));
    if (unread.length) await withDeadline(readStored(unread), DB_DEADLINE_MS);
    const oldest = Date.now() - KEEP_MS;
    const accounts = [];
    for (const name of wanted) {
        const entry = memory.get(name);
        if (!entry || entry.at < oldest) continue;
        remember(entry);
        accounts.push(entry);
    }
    return { accounts, complete: accounts.length === wanted.length };
};

/**
 * The display names and profile pictures of `names`, as account-shaped
 * objects ({ name, image, _profile: { display_name, profile_image } }). Waits
 * for the node only for the accounts that are not kept yet. Never rejects: an
 * account that could not be read is missing from the answer.
 */
export const loadAvatars = async (api, names) => {
    if (!api || !api.accounts || !names || !names.length) return [];
    const { accounts, complete } = await cachedAvatars(api, names);
    const stale = Date.now() - FRESH_MS;
    const have = new Map(accounts.map((entry) => [entry.name, entry]));
    const old = accounts.filter((entry) => entry.at <= stale).map((entry) => entry.name);
    if (complete) {
        if (old.length) readAccounts(api, old);
        return accounts;
    }
    const missing = [...new Set(names.map(norm).filter((name) => name && !have.has(name)))];
    await readAccounts(api, missing.concat(old));
    const now = [];
    for (const name of have.keys()) now.push(memory.get(name) || have.get(name));
    for (const name of missing) if (memory.has(name)) now.push(memory.get(name));
    return now;
};
