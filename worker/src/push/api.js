// /_push/* : what the app and its service worker ask of the Worker.
//
//   GET  /_push/config        is it on, the VAPID public key, this server's
//                             clock, the bounds of the settings
//   POST /_push/subscribe     this device, for this account (proof: a
//                             signature of the account's posting key)
//   POST /_push/status        the accounts this device is subscribed for
//   POST /_push/prefs         new settings for one of them
//   POST /_push/unsubscribe   remove one of them, or all
//   POST /_push/seen          the account was looked at in the app
//   POST /_push/rotate        the browser replaced its subscription
//   POST /_push/test          send this device a test notification
//
// Subscribing is the only call that names an account without already having
// a row for it, so it is the one that must prove the account agrees. Every
// other call names the device by its endpoint, which only that browser, its
// push service and the database know: holding it is the right to manage it.
//
// Same origin only: JSON bodies (a form on another site cannot send one
// without a preflight, which is never answered), and an Origin header that
// is this site's when a browser sends one.

import {
    ensureSchema, deviceId, saveSubscription, rowsOfDevice, getRow,
    setPrefs, removeRows, markSeen, rotate, settle, forgetDevice,
} from "./store.js";
import { verifyProof } from "./auth.js";
import { cleanGap, cleanCats, composeTest, rulesFrom, CATEGORIES, ALL_CATEGORIES, GAP_MIN_HOURS, GAP_MAX_HOURS } from "./digest.js";
import { pickLanguage } from "./i18n.js";
import { assertSubscriptionKeys } from "./webpush.js";
import { Sender, pushSettings } from "./send.js";

export const PUSH_PREFIX = "/_push/";

export function isPushPath(pathname) {
    return pathname === "/_push" || pathname.startsWith(PUSH_PREFIX);
}

const MAX_BODY = 8192;
const TEST_EVERY_MS = 30_000;

class HttpError extends Error {
    constructor(status, code) {
        super(code);
        this.status = status;
        this.code = code;
    }
}

function json(status, body) {
    return new Response(JSON.stringify(body), {
        status,
        headers: {
            "content-type": "application/json; charset=utf-8",
            "cache-control": "no-store",
            "x-content-type-options": "nosniff",
            "x-robots-tag": "noindex",
        },
    });
}

async function readJson(request) {
    const type = (request.headers.get("content-type") || "").toLowerCase();
    if (!type.startsWith("application/json")) throw new HttpError(415, "json_expected");
    if (Number(request.headers.get("content-length")) > MAX_BODY) throw new HttpError(413, "too_large");
    const text = await request.text();
    if (text.length > MAX_BODY) throw new HttpError(413, "too_large");
    let body;
    try { body = JSON.parse(text); } catch { throw new HttpError(400, "bad_request"); }
    if (!body || typeof body !== "object" || Array.isArray(body)) throw new HttpError(400, "bad_request");
    return body;
}

// ── What is accepted ─────────────────────────────────────────────────────

// An account name of the chain: 3 to 16 characters.
const ACCOUNT = /^[a-z][a-z0-9.\-]{2,15}$/;

function accountOf(value) {
    const name = typeof value === "string" ? value.trim().replace(/^@/, "") : "";
    if (!ACCOUNT.test(name)) throw new HttpError(400, "bad_account");
    return name;
}

// The push services of the browsers: Chrome, Edge, Opera, Brave, Samsung
// Internet (Google's), Firefox (Mozilla's), Safari (Apple's), Edge on Windows
// (Microsoft's). The Worker POSTs to whatever address a subscription names,
// so the address has to be one of theirs: anything else would make this an
// open relay to any host. PUSH_ENDPOINT_HOSTS adds to the list.
const PUSH_SERVICES = ["fcm.googleapis.com", "android.googleapis.com", "updates.push.services.mozilla.com", "*.push.apple.com", "*.notify.windows.com"];

/**
 * The endpoint, when it is an address of a known push service.
 * An entry of PUSH_ENDPOINT_HOSTS is a host ("push.example.net"), a suffix
 * ("*.example.net"), or a whole origin ("http://127.0.0.1:8799", which is
 * the only way an address that is not https on the default port gets in:
 * that is for a test bench).
 */
export function allowedEndpoint(value, env = {}) {
    if (typeof value !== "string" || value.length < 12 || value.length > 2048 || value !== value.trim()) return null;
    let url;
    try { url = new URL(value); } catch { return null; }
    if (url.username || url.password || url.hash) return null;
    const extra = String(env.PUSH_ENDPOINT_HOSTS || "").split(",").map((s) => s.trim().toLowerCase()).filter(Boolean);
    const host = url.hostname.toLowerCase();
    // What is returned is the string as the browser gave it, not the parsed
    // address written out again: a device is named by the SHA-256 of that
    // string, here and in the app (utils/push.js), and the two must agree
    // to the byte.
    for (const entry of [...PUSH_SERVICES, ...extra]) {
        if (entry.includes("://")) {
            if (url.origin.toLowerCase() === entry.replace(/\/+$/, "")) return value;
            continue;
        }
        if (url.protocol !== "https:" || url.port) continue;
        if (entry.startsWith("*.") ? host.endsWith(entry.slice(1)) && host.length > entry.length - 1 : host === entry) return value;
    }
    return null;
}

async function subscriptionOf(value, env) {
    const endpoint = allowedEndpoint(value && value.endpoint, env);
    if (!endpoint) {
        // A browser whose push service is not on the list: its name is worth
        // a line (PUSH_ENDPOINT_HOSTS adds it), the address itself is not kept.
        let host = "";
        try { host = new URL(String(value && value.endpoint)).host; } catch { host = ""; }
        if (host) console.warn("[push] not a known push service:", host.slice(0, 120));
        throw new HttpError(400, "endpoint_not_allowed");
    }
    const keys = (value && value.keys) || {};
    const p256dh = typeof keys.p256dh === "string" ? keys.p256dh.trim() : "";
    const auth = typeof keys.auth === "string" ? keys.auth.trim() : "";
    try {
        await assertSubscriptionKeys(p256dh, auth);
    } catch {
        throw new HttpError(400, "bad_keys");
    }
    return { id: await deviceId(endpoint), endpoint, p256dh, auth };
}

/** The device a call is about, from the endpoint it names. */
async function deviceOf(body, env, key = "endpoint") {
    const endpoint = allowedEndpoint(body[key], env);
    if (!endpoint) throw new HttpError(400, "endpoint_not_allowed");
    return deviceId(endpoint);
}

// ── Too many requests ────────────────────────────────────────────────────

// PUSH_RATE is a Workers rate-limit binding (wrangler.jsonc, "ratelimits").
// Counted per visitor address and per kind of call; without the binding
// nothing is counted. "proof" calls make the Worker ask the chain node or a
// push service, the others only touch the database.
async function limited(env, request, kind) {
    const limiter = env.PUSH_RATE;
    if (!limiter || typeof limiter.limit !== "function") return false;
    const who = request.headers.get("cf-connecting-ip") || "unknown";
    try {
        const { success } = await limiter.limit({ key: `${kind}:${who}` });
        return !success;
    } catch {
        return false;
    }
}

// ── The calls ────────────────────────────────────────────────────────────

function configAnswer(settings, env, url, now) {
    if (!settings.enabled) return { enabled: false };
    const rules = rulesFrom(env);
    return {
        enabled: true,
        key: settings.publicKey,
        // What the app writes into the proof it signs: the site as this
        // Worker sees it, and this Worker's clock. On the site itself that
        // is the page's own address; under `wrangler dev` the Worker is
        // handed the address of its route, not of the local server, and
        // subscribe() below checks against what it sees.
        site: url.origin,
        time: Math.floor(now / 1000),
        gap: { min: GAP_MIN_HOURS, max: GAP_MAX_HOURS, default: cleanGap(env.PUSH_DEFAULT_GAP_HOURS) },
        summaryHours: Math.round(rules.summaryMs / 3600_000),
        categories: CATEGORIES,
        allCategories: ALL_CATEGORIES,
    };
}

const view = (row) => ({ account: row.account, gap: row.gap, cats: row.cats, lang: row.lang });

async function subscribe(body, env, db, url, now) {
    const account = accountOf(body.account);
    const sub = await subscriptionOf(body.subscription, env);
    const proof = await verifyProof(env, { origin: url.origin, account, device: sub.id, time: body.time, signature: body.signature }, now);
    if (!proof.ok) throw new HttpError(proof.status, proof.error);
    const row = {
        ...sub,
        account,
        lang: pickLanguage(body.lang),
        gap: cleanGap(body.gap, cleanGap(env.PUSH_DEFAULT_GAP_HOURS)),
        cats: cleanCats(body.cats === undefined ? ALL_CATEGORIES : body.cats),
    };
    const { created } = await saveSubscription(db, row, now);
    return json(200, { ok: true, created, ...view(row) });
}

async function status(body, env, db) {
    const id = await deviceOf(body, env);
    return json(200, { ok: true, accounts: (await rowsOfDevice(db, id)).map(view) });
}

async function prefs(body, env, db, now) {
    const id = await deviceOf(body, env);
    const account = accountOf(body.account);
    const changes = {};
    if (body.gap !== undefined) changes.gap = cleanGap(body.gap, cleanGap(env.PUSH_DEFAULT_GAP_HOURS));
    if (body.cats !== undefined) changes.cats = cleanCats(body.cats);
    if (body.lang !== undefined) changes.lang = pickLanguage(body.lang);
    if (!(await setPrefs(db, id, account, changes, now))) throw new HttpError(404, "not_subscribed");
    return json(200, { ok: true, ...view(await getRow(db, id, account)) });
}

async function unsubscribe(body, env, db) {
    const id = await deviceOf(body, env);
    const account = body.account === undefined || body.account === null ? null : accountOf(body.account);
    return json(200, { ok: true, removed: await removeRows(db, id, account) });
}

async function seen(body, env, db, now) {
    const id = await deviceOf(body, env);
    const account = accountOf(body.account);
    if (!(await markSeen(db, id, account, now, rulesFrom(env).dormantMs))) throw new HttpError(404, "not_subscribed");
    return json(200, { ok: true });
}

async function rotated(body, env, db, now) {
    const oldId = await deviceOf(body, env, "old");
    const next = await subscriptionOf(body.subscription, env);
    return json(200, { ok: true, moved: await rotate(db, oldId, next, now) });
}

async function test(body, env, db, url, settings, now) {
    const id = await deviceOf(body, env);
    const account = accountOf(body.account);
    const row = await getRow(db, id, account);
    if (!row) throw new HttpError(404, "not_subscribed");
    if (now - Number(row.test_at || 0) < TEST_EVERY_MS) throw new HttpError(429, "rate_limited");
    await settle(db, id, account, { test_at: now }).run();

    const payload = composeTest({ origin: url.origin, account, lang: row.lang });
    // Its own message: it must not take the place of a summary on its way.
    // Urgent: somebody is looking at the phone, waiting for it.
    const result = await new Sender(env, db, settings).send(row, payload, now, { topic: false, urgent: true });
    if (result.outcome === "gone") {
        await forgetDevice(db, id).run();
        throw new HttpError(410, "gone");
    }
    if (result.outcome !== "ok") console.warn("[push] test not delivered:", result.status, result.detail);
    return json(result.outcome === "ok" ? 200 : 502, { ok: result.outcome === "ok", outcome: result.outcome, status: result.status });
}

/**
 * @param {Request} request
 * @param {object} env
 * @param {URL} url
 * @param {{origin: string}} site  the canonical site (SITE_ORIGIN)
 */
export async function handlePush(request, env, url, site, now = Date.now()) {
    const route = url.pathname.slice(PUSH_PREFIX.length).replace(/\/+$/, "");
    const settings = pushSettings(env, site.origin);
    try {
        if (route === "config") {
            if (request.method !== "GET" && request.method !== "HEAD") throw new HttpError(405, "method_not_allowed");
            return json(200, configAnswer(settings, env, url, now));
        }
        const calls = { subscribe: "proof", test: "proof", status: "touch", prefs: "touch", unsubscribe: "touch", seen: "touch", rotate: "touch" };
        if (!Object.prototype.hasOwnProperty.call(calls, route)) throw new HttpError(404, "not_found");
        if (request.method !== "POST") throw new HttpError(405, "method_not_allowed");
        const origin = request.headers.get("origin");
        if (origin && origin !== url.origin) throw new HttpError(403, "cross_origin");
        if (!settings.enabled) throw new HttpError(503, "not_configured");
        if (await limited(env, request, calls[route])) throw new HttpError(429, "rate_limited");

        const body = await readJson(request);
        const db = env.PUSH_DB;
        await ensureSchema(db);
        switch (route) {
            case "subscribe": return await subscribe(body, env, db, url, now);
            case "status": return await status(body, env, db);
            case "prefs": return await prefs(body, env, db, now);
            case "unsubscribe": return await unsubscribe(body, env, db);
            case "seen": return await seen(body, env, db, now);
            case "rotate": return await rotated(body, env, db, now);
            default: return await test(body, env, db, url, settings, now);
        }
    } catch (error) {
        if (error instanceof HttpError) {
            const res = json(error.status, { ok: false, error: error.code });
            if (error.status === 405) res.headers.set("allow", route === "config" ? "GET, HEAD" : "POST");
            return res;
        }
        console.error("[push]", route, error && error.stack || error);
        return json(500, { ok: false, error: "internal" });
    }
}
