/*
 * utils/push.js — push notifications on this device.
 *
 * What the browser gives: a push subscription (an address at its vendor's
 * push service and two keys), which the service worker shows notifications
 * for (/service-worker.js, "push"). What this file adds: who it is for. It
 * registers the subscription with the Worker for the logged-in account
 * (worker/src/push, the /_push/* calls), which then sends at most one push
 * every few hours: a summary of the account's new notifications, the same
 * list the bell shows.
 *
 * One subscription per browser, any number of accounts on it. The Worker
 * keeps a row per account; this file keeps a small note in localStorage
 * (which accounts, which endpoint) so that a page load costs no request for
 * someone who never switched notifications on.
 *
 * Turning it on, from a click (enablePush):
 *   1. the browser's permission, asked for before anything is awaited: Safari
 *      and Firefox only show the question from the click itself;
 *   2. the subscription, made with the Worker's public key (/_push/config);
 *   3. the proof that the account agrees: a few lines of text signed with its
 *      posting key (pixaAPI.auth.signMessageAs), which the Worker has the
 *      chain node check. A locked session asks for its PIN here, like a vote;
 *   4. POST /_push/subscribe.
 *
 * Everything after that names the device by its endpoint alone: the browser,
 * its push service and the Worker are the only ones who know it.
 *
 * Kept in step with the Worker by hand:
 *   PUSH_CATEGORIES   CATEGORIES in worker/src/push/digest.js
 *   proofMessage()    proofMessage() in worker/src/push/auth.js (same bytes)
 */

import { getLanguage, subscribe as onLanguageChange } from "./text";
import { getStoreId, STORE_IDS } from "./store";

// What an account can be notified about: a bit each, `cats` is their sum.
export const PUSH_CATEGORIES = Object.freeze({
    replies: 1,
    mentions: 2,
    follows: 4,
    reblogs: 8,
    votes: 16,
    community: 32,
});
export const PUSH_CATEGORY_ORDER = Object.freeze(["replies", "mentions", "follows", "reblogs", "votes", "community"]);
export const PUSH_ALL_CATEGORIES = 63;

// Why notifications can or cannot be switched on here.
export const PUSH_SUPPORT = Object.freeze({
    OK: "ok",
    BLOCKED: "blocked",            // the person said no to this site in the browser
    IOS_INSTALL: "ios-install",    // iPhone / iPad: only a Home Screen web app may subscribe
    STORE_APP: "store-app",        // the App Store shell: no Push API in its web view
    UNSUPPORTED: "unsupported",    // no service worker, no Push API, or not https
    UNAVAILABLE: "unavailable",    // the Worker has no keys (or is not the host: a dev server)
});

const API = "/_push/";
const LOCAL_KEY = "pxg_push";               // { endpoint, key, lang, accounts: [] }
const CTA_KEY = "pxg_push_cta_off";         // the bell's invitation was closed
const SW_CACHE = "pixagram-pwa-data";       // = PWA_DATA_CACHE in /service-worker.js
const SW_STATE_URL = "/__pwa/push.json";    // = PWA_PUSH_STATE_KEY there
const CONFIG_MAX_AGE_MS = 10 * 60 * 1000;
const SEEN_EVERY_MS = 5 * 60 * 1000;
const RECONCILE_WAIT_MS = 4000;
const SW_READY_WAIT_MS = 15 * 1000;
const LOGOUT_RETRY_MS = 20 * 1000;
const TAG_PREFIX = "pxg-notifications-";    // = tagFor() in worker/src/push/digest.js

// ── Small helpers ───────────────────────────────────────────────────────────

const coded = (code, message) => {
    const error = new Error(message || code);
    error.code = code;
    return error;
};

const safe = (fn, fallback = null) => {
    try { return fn(); } catch (e) { return fallback; }
};

function bytesFromBase64Url(text) {
    const b64 = String(text || "").replace(/-/g, "+").replace(/_/g, "/");
    const raw = atob(b64 + "===".slice((b64.length + 3) % 4));
    const out = new Uint8Array(raw.length);
    for (let i = 0; i < raw.length; i++) out[i] = raw.charCodeAt(i);
    return out;
}

function base64UrlFromBytes(buffer) {
    const bytes = new Uint8Array(buffer || []);
    let binary = "";
    for (let i = 0; i < bytes.length; i++) binary += String.fromCharCode(bytes[i]);
    return btoa(binary).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

async function sha256Hex(text) {
    const digest = new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(String(text))));
    let hex = "";
    for (let i = 0; i < digest.length; i++) hex += digest[i].toString(16).padStart(2, "0");
    return hex;
}

/** The text the account signs. Byte for byte the Worker's (push/auth.js). */
export function proofMessage({ origin, account, device, time }) {
    return [
        "Pixagram push notifications",
        "site: " + origin,
        "account: " + account,
        "device: " + device,
        "time: " + time,
    ].join("\n");
}

// ── What this browser can do ────────────────────────────────────────────────

const isIos = () => safe(() => /iPad|iPhone|iPod/.test(navigator.userAgent || "")
    || (navigator.platform === "MacIntel" && navigator.maxTouchPoints > 1), false);

/** One of PUSH_SUPPORT, from what the browser itself says (no request). */
export function pushSupport() {
    if (typeof window === "undefined" || typeof navigator === "undefined") return PUSH_SUPPORT.UNSUPPORTED;
    if (getStoreId() === STORE_IDS.APP_STORE) return PUSH_SUPPORT.STORE_APP;
    const hasApi = "serviceWorker" in navigator && "PushManager" in window && "Notification" in window;
    // Safari on iPhone and iPad has the Push API only inside a web app opened
    // from the Home Screen (iOS 16.4 and later).
    if (!hasApi) return isIos() ? PUSH_SUPPORT.IOS_INSTALL : PUSH_SUPPORT.UNSUPPORTED;
    if (!window.isSecureContext) return PUSH_SUPPORT.UNSUPPORTED;
    if (safe(() => Notification.permission) === "denied") return PUSH_SUPPORT.BLOCKED;
    return PUSH_SUPPORT.OK;
}

// ── The note kept on this device ────────────────────────────────────────────

function readLocal() {
    const raw = safe(() => JSON.parse(localStorage.getItem(LOCAL_KEY) || "null"));
    if (!raw || typeof raw !== "object" || typeof raw.endpoint !== "string") return null;
    return {
        endpoint: raw.endpoint,
        key: typeof raw.key === "string" ? raw.key : "",
        lang: typeof raw.lang === "string" ? raw.lang : "",
        accounts: Array.isArray(raw.accounts) ? raw.accounts.filter((a) => typeof a === "string") : [],
    };
}

function writeLocal(state) {
    // One spelling per state, so "the same as before" can be told: a write
    // that changes nothing tells nobody. (A listener reads the state again,
    // and reading it writes it: without this the two would never stop.)
    const next = state && state.accounts.length
        ? JSON.stringify({ endpoint: state.endpoint, key: state.key || "", lang: state.lang || "", accounts: Array.from(new Set(state.accounts)).sort() })
        : null;
    const before = safe(() => localStorage.getItem(LOCAL_KEY));
    if (next === before) return;
    safe(() => {
        if (next) localStorage.setItem(LOCAL_KEY, next);
        else localStorage.removeItem(LOCAL_KEY);
    });
    // The service worker's copy: what it needs to renew the subscription by
    // itself when the push service replaces it (pushsubscriptionchange).
    safe(() => caches.open(SW_CACHE).then((cache) => (next
        ? cache.put(SW_STATE_URL, new Response(JSON.stringify({ endpoint: state.endpoint, key: state.key || "" }), { headers: { "Content-Type": "application/json" } }))
        : cache.delete(SW_STATE_URL))).catch(() => {}));
    for (const fn of listeners) safe(() => fn());
}

/** True when this device holds a subscription for `account` (no request). */
export function isSubscribedLocally(account) {
    const local = readLocal();
    return !!(local && account && local.accounts.indexOf(account) !== -1);
}

// Components that show the state (the Settings section, the bell) follow it.
const listeners = new Set();
export function onPushStateChange(fn) {
    listeners.add(fn);
    return () => { listeners.delete(fn); };
}

// ── The Worker ──────────────────────────────────────────────────────────────

async function call(path, body) {
    let res;
    try {
        res = await fetch(API + path, body === undefined
            ? { cache: "no-store" }
            : { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body), cache: "no-store" });
    } catch (e) {
        throw coded("network");
    }
    let data = null;
    try { data = await res.json(); } catch (e) { data = null; }
    if (!res.ok || !data || data.ok === false) throw coded((data && data.error) || "http_" + res.status);
    return data;
}

let configCache = null; // { at, value, offset }
let configAsked = null; // the request on its way, shared by those who ask meanwhile

/**
 * /_push/config: whether the Worker sends pushes, its public key, the bounds
 * of the settings. `{ enabled: false }` when it does not, or when this host
 * has no Worker in front of it (the development server).
 */
export function getPushConfig(force = false) {
    if (!force && configCache && Date.now() - configCache.at < CONFIG_MAX_AGE_MS) return Promise.resolve(configCache.value);
    // The bell and its invitation ask in the same instant: one request.
    if (!configAsked) {
        configAsked = (async () => {
            let value = { enabled: false };
            let offset = 0;
            try {
                const res = await fetch(API + "config", { cache: "no-store" });
                const type = res.headers.get("content-type") || "";
                if (res.ok && type.indexOf("application/json") !== -1) {
                    const data = await res.json();
                    if (data && data.enabled === true && typeof data.key === "string" && data.key) {
                        value = data;
                        // The proof is dated with the Worker's clock, not this device's.
                        offset = Number(data.time) * 1000 - Date.now();
                    }
                }
            } catch (e) { /* offline: not available right now */ }
            configCache = { at: Date.now(), value, offset: Number.isFinite(offset) ? offset : 0 };
            configAsked = null;
            return value;
        })();
    }
    return configAsked;
}

const serverSeconds = () => Math.floor((Date.now() + (configCache ? configCache.offset : 0)) / 1000);

// The service worker's registration, once it has an active worker. Not
// waited for for ever: where the worker could not be installed nothing
// here can work, and a switch must not stay busy over it.
let registrationPromise = null;
function registration() {
    if (!registrationPromise) registrationPromise = navigator.serviceWorker.ready;
    return Promise.race([
        registrationPromise,
        new Promise((resolve, reject) => setTimeout(() => reject(coded("no_service_worker")), SW_READY_WAIT_MS)),
    ]);
}

const sameKey = (subscription, key) => safe(() =>
    base64UrlFromBytes(subscription.options.applicationServerKey) === base64UrlFromBytes(bytesFromBase64Url(key)), true);

// ── State ───────────────────────────────────────────────────────────────────

/**
 * Everything the Settings section shows for `account` (null: nobody is
 * logged in, and only `others` matters).
 *
 * @returns {Promise<{support: string, enabled: boolean, gap: number, cats: number,
 *                    config: object|null, others: string[]}>}
 *   `others`: the other accounts this device is subscribed for.
 */
export async function getPushState(account) {
    const off = (support, config = null) => ({
        support, enabled: false, config, others: [],
        gap: config && config.gap ? config.gap.default : 2, cats: PUSH_ALL_CATEGORIES,
    });
    const support = pushSupport();
    if (support !== PUSH_SUPPORT.OK && support !== PUSH_SUPPORT.BLOCKED) return off(support);
    const config = await getPushConfig();
    if (!config.enabled) return off(PUSH_SUPPORT.UNAVAILABLE);
    if (support === PUSH_SUPPORT.BLOCKED) return off(support, config);

    const sub = await currentSubscription();
    if (!sub) return off(support, config);
    let rows = [];
    try {
        rows = (await call("status", { endpoint: sub.endpoint })).accounts || [];
    } catch (e) {
        // Not reachable right now: say what this device remembers.
        const local = readLocal();
        const known = local ? local.accounts : [];
        return { ...off(support, config), enabled: !!account && known.indexOf(account) !== -1, others: known.filter((a) => a !== account) };
    }
    remember(sub, config.key, rows);
    const mine = rows.find((r) => r.account === account);
    return {
        support,
        config,
        enabled: !!mine,
        gap: mine ? mine.gap : config.gap.default,
        cats: mine ? mine.cats : PUSH_ALL_CATEGORIES,
        others: rows.filter((r) => r.account !== account).map((r) => r.account),
    };
}

// The note, brought in line with what the Worker holds for this device.
// `lang` is the interface language the Worker was last given for every row
// (attachPush sends a new one); when the note is being made again from the
// Worker's rows, that is their language if they agree, and unknown ("")
// otherwise, which has it sent again.
function remember(sub, key, rows) {
    const local = readLocal();
    const langs = Array.from(new Set(rows.map((r) => r.lang)));
    const lang = local && local.endpoint === sub.endpoint ? local.lang : (langs.length === 1 ? langs[0] : "");
    writeLocal({ endpoint: sub.endpoint, key: key || (local && local.key) || "", lang, accounts: rows.map((r) => r.account) });
}

/**
 * The browser's subscription, with the Worker brought up to date first when
 * it is not the one this device registered: the push service replaced it
 * while no page was open and the service worker could not tell the Worker
 * (offline, say), or the browser dropped it.
 */
async function currentSubscription() {
    const reg = await registration();
    const sub = await reg.pushManager.getSubscription();
    const local = readLocal();
    if (!local) return sub;
    if (!sub) {
        // Gone from the browser (permission withdrawn, site data cleared):
        // the Worker would be pushing to an address that no longer answers.
        try { await call("unsubscribe", { endpoint: local.endpoint }); } catch (e) { /* its next push finds out */ }
        writeLocal(null);
        return null;
    }
    if (sub.endpoint !== local.endpoint) {
        try {
            await call("rotate", { old: local.endpoint, subscription: sub.toJSON() });
            writeLocal({ ...local, endpoint: sub.endpoint });
        } catch (e) { /* tried again at the next start */ }
    }
    return sub;
}

// ── On, off, settings ───────────────────────────────────────────────────────

/**
 * Turns notifications on for `account` on this device. Call it straight from
 * the click: the permission question is the first thing it does.
 *
 * @param {object} pixaAPI  the PixaProxyAPI instance (signs the proof)
 * @param {string} account  the active account
 * @param {{gap?: number, cats?: number}} [prefs]
 * @returns {Promise<{gap: number, cats: number}>}
 * @throws an Error with `code`: "blocked" (the person said no), "dismissed"
 *   (closed the question), "not_available", "unsupported",
 *   "no_service_worker" (it never became ready), "subscribe_failed" (the
 *   browser could not reach its push service), "sign_failed" (no key, or the
 *   PIN dialog was closed), or the Worker's own code
 */
export async function enablePush(pixaAPI, account, prefs = {}) {
    const support = pushSupport();
    if (support === PUSH_SUPPORT.BLOCKED) throw coded("blocked");
    if (support !== PUSH_SUPPORT.OK) throw coded("unsupported");
    // Before any await (see the header).
    const asked = Notification.permission === "granted" ? Promise.resolve("granted") : Notification.requestPermission();
    const permission = await asked;
    if (permission === "denied") throw coded("blocked");
    if (permission !== "granted") throw coded("dismissed");

    const config = await getPushConfig();
    if (!config.enabled) throw coded("not_available");

    const reg = await registration();
    let sub = await reg.pushManager.getSubscription();
    // Made with another key (the Worker's keys were replaced): no push could
    // be sent to it any more.
    if (sub && !sameKey(sub, config.key)) {
        const stale = sub.endpoint;
        await sub.unsubscribe().catch(() => {});
        call("unsubscribe", { endpoint: stale }).catch(() => {});
        sub = null;
    }
    if (!sub) {
        try {
            sub = await reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: bytesFromBase64Url(config.key) });
        } catch (e) {
            if (safe(() => Notification.permission) === "denied") throw coded("blocked");
            throw coded("subscribe_failed", e && e.message);
        }
    }

    // The site and the time are the Worker's (`site` and `time` of
    // /_push/config): it checks the signature against what it sees itself.
    const time = serverSeconds();
    const message = proofMessage({ origin: config.site || location.origin, account, device: await sha256Hex(sub.endpoint), time });
    let signature;
    try {
        signature = await pixaAPI.auth.signMessageAs(account, message, "posting");
    } catch (e) {
        throw coded("sign_failed", e && e.message);
    }

    const lang = getLanguage();
    const row = await call("subscribe", {
        account,
        subscription: sub.toJSON(),
        time,
        signature,
        lang,
        gap: prefs.gap,
        cats: prefs.cats,
    });
    const local = readLocal();
    const others = local && local.endpoint === sub.endpoint ? local.accounts.filter((a) => a !== account) : [];
    writeLocal({
        endpoint: sub.endpoint,
        key: config.key,
        // The other accounts' rows keep the language they were given.
        lang: others.length && local.lang !== lang ? "" : lang,
        accounts: others.concat(account),
    });
    return { gap: row.gap, cats: row.cats };
}

// The browser's subscription and the address it (or the note) gives, for the
// calls that take something away.
async function deviceNow() {
    const reg = await registration().catch(() => null);
    const sub = reg ? await reg.pushManager.getSubscription().catch(() => null) : null;
    const local = readLocal();
    return { sub, endpoint: (sub && sub.endpoint) || (local && local.endpoint) || null };
}

// "Off" has to be true on the Worker before it is shown here: a row it still
// holds would go on being pushed to. Two refusals mean there is no such row
// to remove (no keys on the Worker any more, or an address it never takes).
async function unsubscribeAt(endpoint, account) {
    try {
        await call("unsubscribe", account ? { endpoint, account } : { endpoint });
    } catch (e) {
        if (e.code !== "not_configured" && e.code !== "endpoint_not_allowed") throw e;
    }
}

/**
 * Turns notifications off for `account` on this device. When it was the last
 * account, the browser's subscription goes too.
 */
export async function disablePush(account) {
    const { sub, endpoint } = await deviceNow();
    if (!endpoint) return;
    await unsubscribeAt(endpoint, account);
    // Read now, not before the request: another account may have left meanwhile.
    const local = readLocal();
    const left = local ? local.accounts.filter((a) => a !== account) : [];
    if (!left.length && sub) await sub.unsubscribe().catch(() => {});
    writeLocal(left.length && local ? { ...local, accounts: left } : null);
}

/**
 * Turns notifications off on this device for every account it receives
 * them for: the way out for an account that is no longer logged in here.
 */
export async function disableAllPush() {
    const { sub, endpoint } = await deviceNow();
    if (!endpoint) return;
    await unsubscribeAt(endpoint, null);
    if (sub) await sub.unsubscribe().catch(() => {});
    writeLocal(null);
}

/** @param {{gap?: number, cats?: number, lang?: string}} prefs */
export async function updatePushPrefs(account, prefs) {
    const sub = await currentSubscription();
    if (!sub) throw coded("not_subscribed");
    const row = await call("prefs", { endpoint: sub.endpoint, account, ...prefs });
    return { gap: row.gap, cats: row.cats };
}

/** Has the Worker send this device a test notification, now. */
export async function sendPushTest(account) {
    const sub = await currentSubscription();
    if (!sub) throw coded("not_subscribed");
    return call("test", { endpoint: sub.endpoint, account });
}

// ── Seen ────────────────────────────────────────────────────────────────────

const lastSeenSent = new Map();

/**
 * The account is looking at the app: what it has now seen is not pushed any
 * more, on any of its devices, and the notification still showing for it on
 * this one is taken down. Costs nothing for a device that is not subscribed;
 * otherwise one small request, at most every five minutes, or at once with
 * `now` (the bell was opened).
 */
export function markPushSeen(account, now = false) {
    const local = readLocal();
    if (!local || !account || local.accounts.indexOf(account) === -1) return;
    if (typeof document !== "undefined" && document.visibilityState === "hidden") return;
    const last = lastSeenSent.get(account) || 0;
    if (!now && Date.now() - last < SEEN_EVERY_MS) return;
    lastSeenSent.set(account, Date.now());

    // The address first: the push service may have replaced it while the app
    // was closed, and the service worker may not have reached the Worker
    // then. Not waited for longer than a few seconds: a browser whose
    // service worker never becomes ready still says "seen" for the others.
    const settled = Promise.race([
        currentSubscription().catch(() => null),
        new Promise((resolve) => setTimeout(resolve, RECONCILE_WAIT_MS)),
    ]);
    settled.then(() => {
        const state = readLocal();
        if (!state || state.accounts.indexOf(account) === -1) return null;
        return call("seen", { endpoint: state.endpoint, account });
    }).catch((e) => {
        // The Worker has no such row (removed on its side): forget it here too.
        if (e && e.code === "not_subscribed") {
            const current = readLocal();
            if (current) writeLocal({ ...current, accounts: current.accounts.filter((a) => a !== account) });
        }
    });
    safe(() => registration().then((reg) => reg.getNotifications({ tag: TAG_PREFIX + account }))
        .then((shown) => shown.forEach((n) => n.close())).catch(() => {}));
    safe(() => { if (navigator.clearAppBadge) navigator.clearAppBadge().catch(() => {}); });
}

// ── The bell's invitation ───────────────────────────────────────────────────

export const isPushInviteDismissed = () => safe(() => localStorage.getItem(CTA_KEY) === "1", false);
export const dismissPushInvite = () => { safe(() => localStorage.setItem(CTA_KEY, "1")); for (const fn of listeners) safe(() => fn()); };

// ── Following the session and the language ──────────────────────────────────

const attached = new WeakSet();
let languageBound = false;
let languageSyncing = false;

/**
 * Wires this file to the API instance, once per instance (a node switch makes
 * a new one):
 *   · an account logged out here stops getting pushes here. A session that
 *     merely expired keeps them: a push is what brings its owner back, and
 *     the next log-in finds the device still subscribed;
 *   · a new interface language becomes the language of the pushes.
 */
export function attachPush(pixaAPI) {
    const emitter = pixaAPI && pixaAPI.eventEmitter;
    if (emitter && typeof emitter.on === "function" && !attached.has(pixaAPI)) {
        attached.add(pixaAPI);
        emitter.on("accounts_changed", (event) => {
            const reason = event && event.reason;
            if (reason !== "logout" && reason !== "logout_all") return;
            const gone = (Array.isArray(event.removed) ? event.removed : (event.account ? [event.account] : [])).filter(isSubscribedLocally);
            // One after the other: each rewrites the same note. A try that
            // fails (no network at that moment) is made once more a little
            // later; after that, Settings → Notifications still lists the
            // account and can turn it off.
            const off = (accounts, again) => accounts.reduce(
                (chain, account) => chain.then(() => disablePush(account)).catch(() => {
                    if (again) setTimeout(() => { if (isSubscribedLocally(account)) off([account], false); }, LOGOUT_RETRY_MS);
                }),
                Promise.resolve());
            off(gone, true);
        });
    }
    if (!languageBound) {
        languageBound = true;
        onLanguageChange(() => {
            const local = readLocal();
            const lang = getLanguage();
            // The same listener also hears every catalogue that lands.
            if (languageSyncing || !local || !local.accounts.length || !lang || local.lang === lang) return;
            languageSyncing = true;
            Promise.all(local.accounts.map((account) => call("prefs", { endpoint: local.endpoint, account, lang })))
                .then(() => { const now = readLocal(); if (now) writeLocal({ ...now, lang }); })
                .catch(() => { /* tried again at the next language event or subscription */ })
                .then(() => { languageSyncing = false; });
        });
    }
}
