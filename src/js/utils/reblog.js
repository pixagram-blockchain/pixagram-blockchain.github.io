// ═════════════════════════════════════════════════════════════════════════════
// utils/reblog.js — reblogs: whose post a blog entry is, and who reblogged what
// ═════════════════════════════════════════════════════════════════════════════
// A reblog puts someone else's post on an account's blog: it shows among the
// posts of its profile and in its followers' feeds, dated at the reblog. On
// chain it is a `follow` custom_json the indexer reads (BroadcastAPI.reblog in
// pixaproxyapi; the same operation with `delete` takes it back).
//
// Two things follow from that, and both live here so that the pages and the
// card menu cannot disagree about them:
//
//   1. A blog is not a list of its owner's posts. An account's blog
//      (get_discussions_by_blog) holds its own posts AND the posts it
//      reblogged, and a reblog is told apart by one thing only: its `author`
//      is not the blog's account. Profile used to build every card of its
//      posts tab with the profile's account as the author — so a reblogged
//      artwork carried the reblogger's name and avatar, linked to
//      /@reblogger/permlink (a post that does not exist: it opened as "not
//      found"), was voted on under that same wrong reference, offered Edit /
//      Delete on the reblogger's own profile, and ended the infinite scroll
//      whenever it was the last card of a page (the pagination cursor named
//      the wrong author). isReblogOn() + withRebloggers() are the fix: the
//      card keeps its real author and says who reblogged it.
//
//   2. Whether the viewer has reblogged a post is only known to the indexer,
//      which trails a broadcast by a block or two. The card menu's entry
//      (Reblog / Undo Reblog) asks it when the menu opens; what the viewer
//      did in this session is remembered here in the meantime, so the entry
//      does not offer to reblog again a post reblogged a second ago.
//
// A card says who reblogged it in `reblogged_by`: [{ username, name }], the
// name being the display name when the account is known. PaperCardMentions
// prints it ("Reblogged by …") above the card's header.

const NO_ONE = Object.freeze([]);

/** "alice" from "alice", "@alice" or an author object ({ username }). */
export const accountNameOf = (account) => {
    const raw = account && typeof account === "object" ? (account.username || "") : (account || "");
    return typeof raw === "string" ? raw.replace(/^@+/, "").trim().toLowerCase() : "";
};

const displayNameOf = (account, fallback) => {
    const dn = account && account._profile && account._profile.display_name;
    return (typeof dn === "string" && dn.trim()) || fallback;
};

// ── Blog entries ───────────────────────────────────────────────────────────

/**
 * Whether a row of `owner`'s blog is a reblog: a post someone else wrote.
 * `row` is a post as the API returns it (author: a name) or a card (author:
 * { username }).
 */
export const isReblogOn = (row, owner) => {
    const author = accountNameOf(row && row.author);
    const blog = accountNameOf(owner);
    return !!author && !!blog && author !== blog;
};

/** The authors of the reblogs among `rows` of `owner`'s blog, each once. */
export const reblogAuthorsOf = (rows, owner) => {
    const out = [];
    const seen = new Set();
    for (const row of (Array.isArray(rows) ? rows : [])) {
        if (!isReblogOn(row, owner)) continue;
        const author = accountNameOf(row.author);
        if (!seen.has(author)) { seen.add(author); out.push(author); }
    }
    return out;
};

/**
 * One `reblogged_by` entry. `account` is an account as the API returns it
 * ({ name, _profile }), or nothing when only the name is known.
 */
export const rebloggerOf = (username, account) => {
    const name = accountNameOf(username);
    return { username: name, name: displayNameOf(account, name) };
};

/**
 * The `reblogged_by` entries for a post from the names a listing gives
 * (post.reblogged_by — see sanitizePost): never the author, each name once,
 * display names from `accountsByName` where it has the account.
 */
export const rebloggersFrom = (names, author, accountsByName) => {
    if (!Array.isArray(names) || names.length === 0) return NO_ONE;
    const self = accountNameOf(author);
    const out = [];
    const seen = new Set();
    for (const raw of names) {
        const name = accountNameOf(raw);
        if (!name || name === self || seen.has(name)) continue;
        seen.add(name);
        out.push(rebloggerOf(name, accountsByName ? accountsByName[name] : null));
    }
    return out.length ? out : NO_ONE;
};

/**
 * The one reblogger a card NAMES — the first of `names` that is not the
 * author; the others are only counted ("… +2") — or "" when there is none.
 * The account worth reading for the card, among all that reblogged it.
 */
export const leadRebloggerOf = (names, author) => {
    const list = rebloggersFrom(names, author, null);
    return list.length ? list[0].username : "";
};

/** `card` saying who reblogged it. An empty list leaves the card as it is. */
export const withRebloggers = (card, rebloggers) => (
    card && Array.isArray(rebloggers) && rebloggers.length > 0
        ? { ...card, reblogged_by: rebloggers }
        : card
);

/** Who a card says reblogged it ([] for a card that is not a reblog). */
export const rebloggersOf = (card) => (
    card && Array.isArray(card.reblogged_by) && card.reblogged_by.length > 0 ? card.reblogged_by : NO_ONE
);

/** Whether `account` is among the accounts a card says reblogged it. */
export const isRebloggedBy = (card, account) => {
    const name = accountNameOf(account);
    return !!name && rebloggersOf(card).some((r) => accountNameOf(r) === name);
};

/**
 * The rows of `owner`'s blog as cards — the one place that decides whose
 * post a blog entry is (point 1 above).
 *
 *   rows           posts as the API returns them, in the blog's order
 *   owner          the blog's account ({ name, … })
 *   authorsByName  accounts of the reblogs' authors, by name, as far as they
 *                  have been read (may be empty: the card then shows the
 *                  name with no picture until they are)
 *   toCard         (row, account) => card, the page's own card builder,
 *                  which takes the card's author from `account`
 *
 * The owner's own post is built with the owner's account. A reblog is built
 * with its AUTHOR's account and says who reblogged it (`reblogged_by`: the
 * owner). One row is left out: a reblog the owner took back a moment ago in
 * this session, which the indexer can still list for a block or two.
 */
export const blogRowsToCards = (rows, owner, authorsByName, toCard) => {
    const out = [];
    const blog = accountNameOf(owner && owner.name);
    for (const row of (Array.isArray(rows) ? rows : [])) {
        if (!row) continue;
        if (!isReblogOn(row, blog)) { out.push(toCard(row, owner)); continue; }
        const by = accountNameOf(row.author);
        if (recallReblog(blog, by, row.permlink) === false) continue;
        const author = (authorsByName && authorsByName[by]) || { name: by, _profile: {}, image: "" };
        out.push(withRebloggers(toCard(row, author), [rebloggerOf(blog, owner)]));
    }
    return out;
};

// ── The viewer's own reblogs ───────────────────────────────────────────────

// What the viewer did in this session outranks the indexer's answer for this
// long: Pixamind lists a reblog (or its removal) only once it has indexed the
// block, and until then get_reblogged_by still answers with the state before.
const LOCAL_TTL_MS = 3 * 60 * 1000;
// A node that never answers must not leave the menu's entry waiting.
const READ_TIMEOUT_MS = 4000;

const local = new Map();    // "viewer|author/permlink" → { reblogged, at }
const inFlight = new Map(); // same key → the broadcast's promise

const keyOf = (viewer, author, permlink) =>
    `${accountNameOf(viewer)}|${accountNameOf(author)}/${permlink || ""}`;

/** Record what the viewer just did to a post (true: reblogged, false: undone). */
export const rememberReblog = (viewer, author, permlink, reblogged, now = Date.now()) => {
    local.set(keyOf(viewer, author, permlink), { reblogged: !!reblogged, at: now });
};

/**
 * What the viewer did to a post in this session, while it still outranks the
 * indexer: true, false, or undefined when nothing is remembered.
 */
export const recallReblog = (viewer, author, permlink, now = Date.now()) => {
    const key = keyOf(viewer, author, permlink);
    const entry = local.get(key);
    if (!entry) return undefined;
    if (now - entry.at > LOCAL_TTL_MS) { local.delete(key); return undefined; }
    return entry.reblogged;
};

/**
 * Whether `viewer` has reblogged the post, as far as can be known: what was
 * done in this session first, else the indexer's list (follow.getRebloggedBy).
 * Resolves false when the list cannot be read — the menu then offers Reblog,
 * and reblogging a post twice changes nothing.
 */
export const fetchReblogState = async (api, viewer, author, permlink) => {
    const me = accountNameOf(viewer);
    if (!me || !author || !permlink) return false;
    const mine = recallReblog(me, author, permlink);
    if (mine !== undefined) return mine;
    const read = api && api.follow && typeof api.follow.getRebloggedBy === "function"
        ? api.follow.getRebloggedBy(accountNameOf(author), permlink)
        : null;
    if (!read) return false;
    const list = await new Promise((resolve) => {
        let done = false;
        const timer = setTimeout(() => { if (!done) { done = true; resolve(null); } }, READ_TIMEOUT_MS);
        Promise.resolve(read).then(
            (v) => { if (!done) { done = true; clearTimeout(timer); resolve(v); } },
            () => { if (!done) { done = true; clearTimeout(timer); resolve(null); } },
        );
    });
    // A broadcast of ours may have landed while the list was being read.
    const since = recallReblog(me, author, permlink);
    if (since !== undefined) return since;
    return Array.isArray(list) && list.some((name) => accountNameOf(name) === me);
};

/**
 * Reblog a post as `viewer` (reblogged: true) or take the reblog back
 * (false). Resolves with the broadcast's result once the transaction is in a
 * block; rejects with the API's error. A second call for the same post while
 * the first is still out returns the first one's promise.
 */
export const setReblog = (api, viewer, author, permlink, reblogged) => {
    const me = accountNameOf(viewer);
    const by = accountNameOf(author);
    if (!api || !api.broadcast || typeof api.broadcast.reblog !== "function" || !me || !by || !permlink) {
        return Promise.reject(new Error("Reblog is not available"));
    }
    const key = keyOf(me, by, permlink);
    const pending = inFlight.get(key);
    if (pending) return pending;
    const promise = Promise.resolve()
        .then(() => api.broadcast.reblog(me, by, permlink, { undo: !reblogged }))
        .then((result) => { rememberReblog(me, by, permlink, reblogged); return result; })
        .finally(() => { inFlight.delete(key); });
    inFlight.set(key, promise);
    return promise;
};

/** Tests only: forget everything remembered in this session. */
export const _resetReblogMemory = () => { local.clear(); inFlight.clear(); };
