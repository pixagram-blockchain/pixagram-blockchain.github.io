// What is worth a push, when, and what it says.
//
// The source is the list the app's bell shows: bridge.account_notifications.
// An active account gets one to five of these an hour (measured on the chain,
// December 2026), so a push per notification would be 15 to 120 a day. This
// file turns the list into at most one push per device every few hours.
//
// The rules, all of them in decide():
//
//   1. A device is left alone for `gap` hours after a push: the account's own
//      setting, 1 to 8.
//   2. After that, the first IMPORTANT notification goes out at the next
//      look: a reply, a mention, a moderator acting on the account or on its
//      post.
//   3. The rest (followers, reblogs, votes, community news) waits for a
//      summary: one push every `summaryHours` (8) at most, unless something
//      important carries it along earlier.
//   4. One push is one summary of everything the account has not seen in the
//      app yet, led by the most important new line, never a push per event.
//      It replaces the previous one on the device (same tag, same topic).
//   5. What the account has seen in the app is never pushed: opening the app
//      or its bell moves `seen_at`.
//   6. An account that has not opened the app for `dormantDays` gets nothing
//      more until it comes back: pushes nobody reads cost the permission.
//
// Pure functions, no Workers APIs: the tests run them under plain Node.

import { word, pickLanguage } from "./i18n.js";
import { isoDate } from "../util.js";

// ── Categories: what an account can switch on and off ────────────────────
// A bit each; `cats` in the database and in the app is their sum. The app's
// copy of this table is PUSH_CATEGORIES in src/js/utils/push.js.

export const CATEGORIES = Object.freeze({
    replies: 1,
    mentions: 2,
    follows: 4,
    reblogs: 8,
    votes: 16,
    community: 32,
});
export const CATEGORY_ORDER = Object.freeze(["replies", "mentions", "follows", "reblogs", "votes", "community"]);
export const ALL_CATEGORIES = 63;

// Notification type → its category, and whether it may break the silence
// before the summary is due. The types are the indexer's
// (hivemind_postgrest_utilities.get_notify_type_from_id in Pixamind).
// "error" is the indexer's answer to the account's own refused community
// operation: the app shows it where it happened, it is never pushed. A type
// this table does not know is not pushed either.
const TYPES = Object.freeze({
    reply:         { cat: "replies",   important: true },
    reply_comment: { cat: "replies",   important: true },
    mention:       { cat: "mentions",  important: true },
    follow:        { cat: "follows",   important: false },
    reblog:        { cat: "reblogs",   important: false },
    vote:          { cat: "votes",     important: false },
    mute_post:     { cat: "community", important: true },
    flag_post:     { cat: "community", important: true },
    set_role:      { cat: "community", important: true },
    unmute_post:   { cat: "community", important: false },
    pin_post:      { cat: "community", important: false },
    unpin_post:    { cat: "community", important: false },
    set_title:     { cat: "community", important: false },
    set_props:     { cat: "community", important: false },
    subscribe:     { cat: "community", important: false },
    new_community: { cat: "community", important: false },
});

export const GAP_MIN_HOURS = 1;
export const GAP_MAX_HOURS = 8;

const HOUR = 3600_000;
const ID_WIDTH = 20;

/** 1 to 8, whole hours; anything else is the default. */
export function cleanGap(value, fallback = 2) {
    const n = Math.round(Number(value));
    if (!Number.isFinite(n)) return Math.min(GAP_MAX_HOURS, Math.max(GAP_MIN_HOURS, Math.round(Number(fallback)) || 2));
    return Math.min(GAP_MAX_HOURS, Math.max(GAP_MIN_HOURS, n));
}

/** A sum of CATEGORIES bits; anything else is "all of them". */
export function cleanCats(value) {
    const n = Number(value);
    if (!Number.isInteger(n) || n < 0) return ALL_CATEGORIES;
    return n & ALL_CATEGORIES;
}

// ── One notification, as the rules need it ───────────────────────────────

const ACTOR = /^@([a-z][a-z0-9.\-]{2,15})(?=\s|$)/;
const VOTE_VALUE = /\(\$[0-9][0-9.,]*\)\s*$/;
// Line and paragraph separators, controls and the bidi overrides: a title is
// one line of text, and chain data must not reorder what is around it.
const UNPRINTABLE = /[\u0000-\u001f\u007f-\u009f\u200e\u200f\u202a-\u202e\u2028\u2029\u2066-\u2069]/g;

function oneLine(text, max) {
    const s = String(text == null ? "" : text).replace(UNPRINTABLE, " ").replace(/\s+/g, " ").trim();
    return s.length > max ? s.slice(0, max - 1).trimEnd() + "…" : s;
}

/**
 * A notification id as a string that sorts like the number: the ids are
 * 64-bit (seconds since the chain's genesis, the type, a counter), past what
 * a JavaScript number or a D1 integer read back into one can hold exactly.
 */
export function padId(id) {
    const s = String(id == null ? "" : id);
    return /^\d{1,20}$/.test(s) ? s.padStart(ID_WIDTH, "0") : "";
}

/**
 * @param {object} raw  one entry of bridge.account_notifications
 * @returns {null | {id: string, type: string, cat: string, important: boolean, ts: number, actor: string, value: string, msg: string}}
 */
export function normalize(raw) {
    if (!raw || typeof raw !== "object") return null;
    const kind = TYPES[String(raw.type || "")];
    const id = padId(raw.id);
    const iso = isoDate(raw.date);
    const ts = iso ? Date.parse(iso) : NaN;
    if (!kind || !id || !Number.isFinite(ts)) return null;
    const msg = oneLine(raw.msg, 160);
    const actor = ACTOR.exec(msg);
    const value = raw.type === "vote" ? VOTE_VALUE.exec(msg) : null;
    return {
        id,
        type: String(raw.type),
        cat: kind.cat,
        important: kind.important,
        ts,
        actor: actor ? actor[1] : "",
        value: value ? value[0].trim() : "",
        msg,
    };
}

/** The list as the rules read it: known types only, newest first. */
export function normalizeAll(list) {
    const out = [];
    for (const raw of Array.isArray(list) ? list : []) {
        const item = normalize(raw);
        if (item) out.push(item);
    }
    out.sort((a, b) => (a.id < b.id ? 1 : a.id > b.id ? -1 : 0));
    return out;
}

// ── When ─────────────────────────────────────────────────────────────────

/**
 * @typedef {object} Row  one device subscribed for one account (push_subs)
 * @property {number} gap           hours of silence after a push, 1 to 8
 * @property {number} cats          the categories switched on
 * @property {number} created_at    ms; nothing older is ever pushed
 * @property {number} seen_at       ms; the account last looked at the app
 * @property {string} pushed_id     newest notification already announced
 * @property {number} last_push_at  ms; 0 = never
 */

/**
 * @typedef {object} Rules
 * @property {number} pollMs        how long until the next look when there is nothing to send
 * @property {number} summaryMs     silence before a push without anything important in it
 * @property {number} dormantMs     0 = never dormant
 */

export function rulesFrom(env = {}) {
    const number = (value, fallback, min, max) => {
        const n = Number(value);
        return Number.isFinite(n) && value !== "" && value != null ? Math.min(max, Math.max(min, n)) : fallback;
    };
    return {
        pollMs: number(env.PUSH_POLL_MINUTES, 10, 1, 720) * 60_000,
        summaryMs: number(env.PUSH_SUMMARY_HOURS, 8, 1, 72) * HOUR,
        dormantMs: number(env.PUSH_DORMANT_DAYS, 30, 0, 3650) * 24 * HOUR,
    };
}

/** When the account last showed up: in the app, or to subscribe. */
function lastSeen(row) {
    return Math.max(Number(row.seen_at) || 0, Number(row.created_at) || 0);
}

/**
 * What can be said about a row before reading the chain. A row that waits
 * for a reason the chain cannot change (silence still running, account gone
 * for a month) needs no request at all.
 *
 * @returns {null | {send: false, dueAt: number, reason: string}}
 */
export function decideEarly(row, now, rules) {
    if (!(Number(row.cats) > 0)) return { send: false, dueAt: now + 24 * HOUR, reason: "nothing switched on" };
    if (rules.dormantMs > 0 && now - lastSeen(row) > rules.dormantMs) {
        // A visit sets due_at back to "now" (store.markSeen), so this can sleep.
        return { send: false, dueAt: now + 24 * HOUR, reason: "dormant" };
    }
    const quietUntil = row.last_push_at ? Number(row.last_push_at) + cleanGap(row.gap) * HOUR : 0;
    if (now < quietUntil) return { send: false, dueAt: quietUntil, reason: "quiet" };
    return null;
}

/**
 * The decision for one row, given the account's notifications.
 *
 * @param {Row} row
 * @param {ReturnType<typeof normalizeAll>} items  newest first
 * @param {number} now
 * @param {Rules} rules
 * @returns {{send: false, dueAt: number, reason: string}
 *         | {send: true, fresh: object[], unseen: object[], newestId: string}}
 */
export function decide(row, items, now, rules) {
    const early = decideEarly(row, now, rules);
    if (early) return early;

    const cats = cleanCats(row.cats);
    const since = lastSeen(row);
    const unseen = items.filter((item) => (cats & CATEGORIES[item.cat]) !== 0 && item.ts > since);
    const pushedId = String(row.pushed_id || "");
    const fresh = unseen.filter((item) => item.id > pushedId);

    if (!fresh.length) return { send: false, dueAt: now + rules.pollMs, reason: "nothing new" };

    if (!fresh.some((item) => item.important) && row.last_push_at) {
        const summaryAt = Number(row.last_push_at) + Math.max(cleanGap(row.gap) * HOUR, rules.summaryMs);
        // Looked at again before that: something important may come first.
        if (now < summaryAt) return { send: false, dueAt: Math.min(summaryAt, now + rules.pollMs), reason: "summary later" };
    }

    return { send: true, fresh, unseen, newestId: fresh[0].id };
}

// ── What it says ─────────────────────────────────────────────────────────

// The kinds worded per language in i18n.js. The others (a moderator muting a
// post, a role being set) keep the chain's own message: it carries the
// moderator's note, which no template could.
const WORDED = Object.freeze({ reply: 1, reply_comment: 1, mention: 1, follow: 1, reblog: 1, vote: 1, set_props: 1 });

/** "@alice replied to your post", in `lang`; the chain's words when there are none here. */
export function sentence(item, lang) {
    if (item.actor && Object.prototype.hasOwnProperty.call(WORDED, item.type)) {
        const text = word(lang, item.type).replace("{actor}", "@" + item.actor);
        // A vote's value, as the chain prints it: "($1.78)".
        if (text) return item.value ? `${text} ${item.value}` : text;
    }
    return item.msg || word(lang, "generic");
}

/** "Replies 3 · Followers 1": a label and a number, which no language has to decline. */
export function tally(items, lang, full) {
    const counts = {};
    for (const item of items) counts[item.cat] = (counts[item.cat] || 0) + 1;
    const parts = CATEGORY_ORDER.filter((cat) => counts[cat]).map((cat) => `${word(lang, cat)} ${counts[cat]}`);
    // A full page: there may be more than was read.
    return parts.join(" · ") + (full && parts.length ? " +" : "");
}

/** Where a push leads: the app, with the bell open (pwa.js reads ?pwa=notifications). */
export function landingUrl(origin, account) {
    return `${origin}/trending/?pwa=notifications&account=${encodeURIComponent(account)}`;
}

/** One tag per account: a newer push takes the place of the one still showing. */
export function tagFor(account) {
    return "pxg-notifications-" + account;
}

const ICON = "/src/images/manifest/icons/icon-192.png";
const BADGE = "/src/images/manifest/icons/badge-96.png";

function envelope(origin, lang, account, notification) {
    // The declarative form of the Push API (Safari 18.4+ shows it without
    // running any script). Browsers that do not know it hand the same JSON to
    // the service worker, which shows the same notification
    // (service-worker.js, "push"). Only members the specification lists go
    // inside "notification"; "title" and "navigate" are the two it requires,
    // and "renotify" needs a "tag" (the browser refuses one without).
    return {
        web_push: 8030,
        notification: {
            lang: pickLanguage(lang),
            dir: "auto",
            icon: origin + ICON,
            badge: origin + BADGE,
            navigate: landingUrl(origin, account),
            ...notification,
        },
    };
}

/**
 * The push for a decision of decide().
 *
 * @param {object} how
 * @param {string} how.origin    "https://pixagram.com"
 * @param {string} how.account
 * @param {string} how.lang
 * @param {boolean} how.shared   the device is subscribed for several accounts: say which one
 * @param {object[]} how.fresh   what is new since the last push, newest first
 * @param {object[]} how.unseen  everything not seen in the app yet, newest first
 * @param {boolean} how.full     the list read from the chain was a full page
 */
export function compose({ origin, account, lang, shared, fresh, unseen, full }) {
    const lead = fresh.find((item) => item.important) || fresh[0];
    const lines = [];
    if (shared) lines.push("@" + account);
    if (unseen.length > 1) lines.push(tally(unseen, lang, full));
    return envelope(origin, lang, account, {
        title: oneLine(sentence(lead, lang), 120),
        body: oneLine(lines.join(" · "), 200),
        tag: tagFor(account),
        renotify: true,
        timestamp: lead.ts,
        // `count` is the number for the app's icon, set by the service worker.
        // It is not sent as the declarative form's "app_badge": Safari 18
        // reads that member inside "notification" and Safari 26 beside it,
        // and Safari 18.6 crashes on it (WebKit bugs 293457, 296773).
        data: { account, count: unseen.length, newest: fresh[0].id },
    });
}

/** The push behind "Send a test notification". */
export function composeTest({ origin, account, lang }) {
    return envelope(origin, lang, account, {
        title: word(lang, "test_title"),
        body: word(lang, "test_body").replace("{account}", "@" + account),
        tag: "pxg-test",
        renotify: true,
        timestamp: Date.now(),
        data: { account, test: true },
    });
}
