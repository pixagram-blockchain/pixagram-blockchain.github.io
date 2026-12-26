import test from "node:test";
import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import { handlePush, isPushPath, allowedEndpoint } from "../src/push/api.js";
import { dispatchPush, backoff, MAX_FAILS } from "../src/push/dispatch.js";
import { proofMessage, sha256Hex, PROOF_WINDOW_SECONDS } from "../src/push/auth.js";
import { deviceId, MAX_DEVICES_PER_ACCOUNT, MAX_ACCOUNTS_PER_DEVICE } from "../src/push/store.js";
import { b64uEncode, b64uDecode } from "../src/push/webpush.js";
import { ALL_CATEGORIES, CATEGORIES } from "../src/push/digest.js";

const HOUR = 3600_000;
const MIN = 60_000;
const ORIGIN = "https://pixagram.com";
const site = { origin: ORIGIN };
const NODE = "https://node.test";
const T0 = Date.UTC(2026, 11, 25, 8, 0, 0);

// ── The slice of D1 the Worker uses, over an in-memory SQLite ────────────
function fakeD1() {
    const db = new DatabaseSync(":memory:");
    const statement = (sql, params = []) => ({
        bind: (...values) => statement(sql, values),
        first: async () => db.prepare(sql).get(...params) ?? null,
        all: async () => ({ results: db.prepare(sql).all(...params) }),
        run: async () => ({ success: true, meta: { changes: Number(db.prepare(sql).run(...params).changes) } }),
        _run: () => db.prepare(sql).run(...params),
    });
    return {
        prepare: (sql) => statement(sql),
        batch: async (statements) => {
            db.exec("BEGIN");
            try { for (const s of statements) s._run(); db.exec("COMMIT"); } catch (error) { db.exec("ROLLBACK"); throw error; }
            return statements.map(() => ({ success: true }));
        },
        rows: (where = "1 = 1", ...params) => db.prepare(`SELECT * FROM push_subs WHERE ${where} ORDER BY account, created_at, id`).all(...params),
        state: (k) => (db.prepare("SELECT v FROM push_state WHERE k = ?").get(k) || {}).v,
        exec: (sql, ...params) => db.prepare(sql).run(...params),
    };
}

// ── A browser: a push subscription, and reading what arrives on it ───────
const ECDH = { name: "ECDH", namedCurve: "P-256" };
const utf8 = (s) => new TextEncoder().encode(s);

async function newBrowser(endpoint) {
    const pair = await crypto.subtle.generateKey(ECDH, true, ["deriveBits"]);
    const p256dh = b64uEncode(await crypto.subtle.exportKey("raw", pair.publicKey));
    const auth = b64uEncode(crypto.getRandomValues(new Uint8Array(16)));
    return {
        endpoint,
        subscription: { endpoint, expirationTime: null, keys: { p256dh, auth } },
        // RFC 8291, receiving side.
        async read(body) {
            const hkdf = async (salt, ikm, info, length) => new Uint8Array(await crypto.subtle.deriveBits(
                { name: "HKDF", hash: "SHA-256", salt, info }, await crypto.subtle.importKey("raw", ikm, "HKDF", false, ["deriveBits"]), length * 8));
            const salt = body.subarray(0, 16);
            const senderPoint = body.subarray(21, 21 + body[20]);
            const senderKey = await crypto.subtle.importKey("raw", senderPoint, ECDH, false, []);
            const shared = new Uint8Array(await crypto.subtle.deriveBits({ name: "ECDH", public: senderKey }, pair.privateKey, 256));
            const ikm = await hkdf(b64uDecode(auth), shared, new Uint8Array([...utf8("WebPush: info\0"), ...b64uDecode(p256dh), ...senderPoint]), 32);
            const cek = await hkdf(salt, ikm, utf8("Content-Encoding: aes128gcm\0"), 16);
            const nonce = await hkdf(salt, ikm, utf8("Content-Encoding: nonce\0"), 12);
            const aes = await crypto.subtle.importKey("raw", cek, "AES-GCM", false, ["decrypt"]);
            const record = new Uint8Array(await crypto.subtle.decrypt({ name: "AES-GCM", iv: nonce }, aes, body.subarray(21 + body[20])));
            return JSON.parse(new TextDecoder().decode(record.subarray(0, record.lastIndexOf(2))));
        },
    };
}

// ── The world outside: a chain node and the push services ────────────────
// The node holds each account's notifications and the signatures it would
// accept; a push service keeps what it was sent and answers as told.
function world() {
    const real = globalThis.fetch;
    const w = {
        notifications: new Map(),     // account → raw list, newest first
        accepted: new Set(),          // "account|hash|signature" the node calls valid
        nodeDown: false,
        nodeCalls: [],
        pushes: [],                   // { url, headers, body }
        pushAnswer: () => new Response(null, { status: 201 }),
        restore: () => { globalThis.fetch = real; },
    };
    globalThis.fetch = async (url, init = {}) => {
        const address = String(url);
        if (address.startsWith(NODE)) {
            if (w.nodeDown) throw new TypeError("connect ECONNREFUSED");
            const { method, params } = JSON.parse(init.body);
            w.nodeCalls.push({ method, params });
            if (method === "bridge.account_notifications") {
                if (!w.notifications.has(params.account)) {
                    return Response.json({ jsonrpc: "2.0", id: 1, error: { code: -32602, message: `Assert Exception:Account ${params.account} does not exist` } });
                }
                const list = w.notifications.get(params.account);
                return Response.json({ jsonrpc: "2.0", id: 1, result: list.length ? list.slice(0, params.limit) : null });
            }
            if (method === "database_api.verify_signatures") {
                const valid = w.accepted.has(`${params.required_posting[0]}|${params.hash}|${params.signatures[0]}`);
                return Response.json({ jsonrpc: "2.0", id: 1, result: { valid } });
            }
            return Response.json({ jsonrpc: "2.0", id: 1, error: { code: -32002, message: "Assert Exception: Could not find method " + method } });
        }
        w.pushes.push({ url: address, headers: init.headers, body: init.body });
        return w.pushAnswer(address);
    };
    return w;
}

let noteCounter = 0;
const TYPE_IDS = { reply: 12, reply_comment: 13, reblog: 14, follow: 15, mention: 16, vote: 17 };
function note(type, at, actor = "alice") {
    const seconds = BigInt(Math.floor(at / 1000) - 1458835200);
    const id = (((seconds << 6n) | BigInt(TYPE_IDS[type])) << 22n) | BigInt(++noteCounter);
    const text = { reply: "replied to your post", reply_comment: "replied to your comment", reblog: "reblogged your post", follow: "followed you", mention: "mentioned you", vote: "voted on your post ($0.42)" }[type];
    return { id: String(id), type, score: 25, date: new Date(at).toISOString().slice(0, 19), msg: `@${actor} ${text}`, url: `@${actor}/p` };
}

async function vapidPair() {
    const pair = await crypto.subtle.generateKey({ name: "ECDSA", namedCurve: "P-256" }, true, ["sign", "verify"]);
    return {
        publicKey: b64uEncode(await crypto.subtle.exportKey("raw", pair.publicKey)),
        privateKey: (await crypto.subtle.exportKey("jwk", pair.privateKey)).d,
        key: pair.publicKey,
    };
}

async function bench(extraEnv = {}) {
    const vapid = await vapidPair();
    const env = {
        PUSH_DB: fakeD1(), API_NODES: NODE, API_TIMEOUT_MS: "500",
        VAPID_PUBLIC_KEY: vapid.publicKey, VAPID_PRIVATE_KEY: vapid.privateKey, VAPID_SUBJECT: "mailto:push@pixagram.test",
        ...extraEnv,
    };
    const w = world();
    const call = (path, body, { now = T0, method = "POST", headers = {} } = {}) => handlePush(
        new Request(ORIGIN + "/_push/" + path, {
            method,
            headers: method === "POST" ? { "content-type": "application/json", origin: ORIGIN, ...headers } : headers,
            body: method === "POST" ? JSON.stringify(body) : undefined,
        }), env, new URL(ORIGIN + "/_push/" + path), site, now);
    // What the app does: sign the proof with the account's posting key. Here
    // the "signature" is a marker the fake node knows; the real thing is
    // checked against the live node in docs/PUSH.md, "What was tested".
    const subscribe = async (browser, account, { now = T0, valid = true, ...prefs } = {}) => {
        const time = Math.floor(now / 1000);
        const signature = b64uDecode(b64uEncode(crypto.getRandomValues(new Uint8Array(65)))).reduce((s, b) => s + b.toString(16).padStart(2, "0"), "");
        const hash = await sha256Hex(proofMessage({ origin: ORIGIN, account, device: await deviceId(browser.endpoint), time }));
        if (valid) w.accepted.add(`${account}|${hash}|${signature}`);
        return call("subscribe", { account, subscription: browser.subscription, time, signature, ...prefs }, { now });
    };
    return { env, db: env.PUSH_DB, w, call, subscribe, vapid, run: (now, more = {}) => dispatchPush({ ...env, ...more }, ORIGIN, now) };
}

const FCM = (n) => `https://fcm.googleapis.com/fcm/send/device-${n}`;
const answer = async (res) => ({ status: res.status, body: await res.json() });

// ─────────────────────────────────────────────────────────────────────────

test("only the push services' addresses are accepted as endpoints", () => {
    for (const ok of [
        "https://fcm.googleapis.com/fcm/send/abc:def", "https://fcm.googleapis.com/wp/abc",
        "https://updates.push.services.mozilla.com/wpush/v2/gAAAA", "https://web.push.apple.com/QGuQyavXutnMH",
        "https://wns2-par02p.notify.windows.com/w/?token=BQYAAAD%2f",
    ]) assert.equal(allowedEndpoint(ok), ok, ok);
    for (const bad of [
        "http://fcm.googleapis.com/fcm/send/abc", "https://fcm.googleapis.com.evil.test/x", "https://evil.test/fcm.googleapis.com",
        "https://notify.windows.com/w", "https://xnotify.windows.com/w", "https://push.apple.com/x", "https://user:pw@fcm.googleapis.com/x",
        "https://fcm.googleapis.com:8443/x", "https://169.254.169.254/latest/meta-data", "https://localhost/x", "ftp://fcm.googleapis.com/x",
        "javascript:alert(1)", "", null, 7, "https://fcm.googleapis.com/" + "x".repeat(2100), "https://fcm.googleapis.com/x#frag",
        " https://fcm.googleapis.com/fcm/send/abc",
    ]) assert.equal(allowedEndpoint(bad), null, String(bad).slice(0, 60));
    // Returned as given, never rewritten: its SHA-256 is the device's name.
    assert.equal(allowedEndpoint("https://FCM.googleapis.com/fcm/send/a%7Eb"), "https://FCM.googleapis.com/fcm/send/a%7Eb");
    // A test bench, or another push service, is named in PUSH_ENDPOINT_HOSTS.
    const env = { PUSH_ENDPOINT_HOSTS: "http://127.0.0.1:8799, *.push.example.net ,push.example.org" };
    assert.ok(allowedEndpoint("http://127.0.0.1:8799/push/1", env));
    assert.equal(allowedEndpoint("http://127.0.0.1:8800/push/1", env), null);
    assert.ok(allowedEndpoint("https://eu.push.example.net/p/1", env));
    assert.ok(allowedEndpoint("https://push.example.org/p/1", env));
    assert.equal(allowedEndpoint("http://push.example.org/p/1", env), null);
    assert.equal(isPushPath("/_push/config"), true);
    assert.equal(isPushPath("/_pushy"), false);
});

test("nothing is offered until the keys are set", async () => {
    const b = await bench({ VAPID_PRIVATE_KEY: "" });
    try {
        assert.deepEqual(await answer(await b.call("config", null, { method: "GET" })), { status: 200, body: { enabled: false } });
        assert.deepEqual(await answer(await b.subscribe(await newBrowser(FCM(1)), "alice")), { status: 503, body: { ok: false, error: "not_configured" } });
        assert.deepEqual(await b.run(T0), { skipped: "not configured" });
        assert.deepEqual(await dispatchPush({ ...b.env, VAPID_PRIVATE_KEY: "x", PUSH: "off" }, ORIGIN, T0), { skipped: "not configured" });
        assert.equal(b.w.nodeCalls.length, 0);
    } finally { b.w.restore(); }
});

test("config: the public key, the server's clock, the bounds", async () => {
    const b = await bench({ PUSH_DEFAULT_GAP_HOURS: "3", PUSH_SUMMARY_HOURS: "6" });
    try {
        const res = await b.call("config", null, { method: "GET", now: T0 });
        assert.equal(res.headers.get("cache-control"), "no-store");
        assert.deepEqual(await res.json(), {
            enabled: true, key: b.vapid.publicKey, site: ORIGIN, time: T0 / 1000, gap: { min: 1, max: 8, default: 3 }, summaryHours: 6,
            categories: CATEGORIES, allCategories: 63,
        });
        assert.equal((await b.call("config", {}, { method: "POST" })).status, 405);
        assert.equal((await b.call("nothing-here", {})).status, 404);
        assert.equal((await b.call("status", null, { method: "GET" })).status, 405);
    } finally { b.w.restore(); }
});

test("subscribing takes the account's signature, checked by the chain node", async () => {
    const b = await bench();
    try {
        const phone = await newBrowser(FCM(1));
        const ok = await answer(await b.subscribe(phone, "alice", { lang: "fr-CH", gap: 4, cats: CATEGORIES.replies | CATEGORIES.mentions }));
        assert.deepEqual(ok, { status: 200, body: { ok: true, created: true, account: "alice", gap: 4, cats: 3, lang: "fr" } });
        const asked = b.w.nodeCalls.at(-1);
        assert.equal(asked.method, "database_api.verify_signatures");
        assert.deepEqual(asked.params.required_posting, ["alice"]);
        assert.deepEqual([asked.params.required_owner, asked.params.required_active, asked.params.required_other], [[], [], []]);
        assert.equal(asked.params.hash, await sha256Hex(
            `Pixagram push notifications\nsite: ${ORIGIN}\naccount: alice\ndevice: ${await deviceId(phone.endpoint)}\ntime: ${T0 / 1000}`));

        const [row] = b.db.rows();
        assert.equal(row.id, await deviceId(phone.endpoint));
        assert.deepEqual([row.account, row.endpoint, row.gap, row.cats, row.lang, row.created_at, row.seen_at, row.due_at, row.last_push_at, row.pushed_id],
            ["alice", phone.endpoint, 4, 3, "fr", T0, T0, T0, 0, ""]);

        // Defaults; "@" in front of the name is fine.
        const laptop = await newBrowser("https://updates.push.services.mozilla.com/wpush/v2/laptop");
        const plain = await answer(await b.subscribe(laptop, "alice"));
        assert.deepEqual(plain.body, { ok: true, created: true, account: "alice", gap: 2, cats: ALL_CATEGORIES, lang: "en" });

        // A signature the node does not accept: someone else's account.
        const thief = await newBrowser(FCM(66));
        assert.deepEqual(await answer(await b.subscribe(thief, "bob", { valid: false })), { status: 403, body: { ok: false, error: "bad_signature" } });
        // A valid proof for one device cannot subscribe another device.
        const time = T0 / 1000;
        const good = [...b.w.accepted][0].split("|");
        assert.equal((await b.call("subscribe", { account: "alice", subscription: thief.subscription, time, signature: good[2] })).status, 403);
        assert.equal(b.db.rows().length, 2);
    } finally { b.w.restore(); }
});

test("what subscribing refuses", async () => {
    const b = await bench();
    try {
        const phone = await newBrowser(FCM(1));
        const base = { account: "alice", subscription: phone.subscription, time: T0 / 1000, signature: "ab".repeat(65) };
        const code = async (body, options) => (await answer(await b.call("subscribe", body, options))).body.error;

        assert.equal(await code({ ...base, account: "Al" }), "bad_account");
        assert.equal(await code({ ...base, account: "alice'; DROP TABLE push_subs;--" }), "bad_account");
        assert.equal(await code({ ...base, subscription: { ...phone.subscription, endpoint: "https://evil.test/hook" } }), "endpoint_not_allowed");
        assert.equal(await code({ ...base, subscription: { endpoint: phone.endpoint, keys: { p256dh: "AAAA", auth: "AAAA" } } }), "bad_keys");
        assert.equal(await code({ ...base, subscription: { endpoint: phone.endpoint } }), "bad_keys");
        assert.equal(await code({ ...base, signature: "zz" }), "bad_signature");
        assert.equal(await code({ ...base, time: T0 / 1000 - PROOF_WINDOW_SECONDS - 1 }), "stale");
        assert.equal(await code({ ...base, time: T0 / 1000 + PROOF_WINDOW_SECONDS + 1 }), "stale");
        assert.equal(await code({ ...base, time: "now" }), "stale");
        assert.equal(await code(base), "bad_signature", "well-formed, and the node says no");
        assert.equal(await code(base, { headers: { origin: "https://evil.test" } }), "cross_origin");
        assert.equal(await code(base, { headers: { "content-type": "text/plain" } }), "json_expected");
        assert.equal(await code([1, 2]), "bad_request");
        assert.equal(await code({ ...base, pad: "x".repeat(9000) }), "too_large");

        // The node cannot be asked: not a "no", try again later.
        b.w.nodeDown = true;
        assert.deepEqual(await answer(await b.subscribe(phone, "alice")), { status: 503, body: { ok: false, error: "unavailable" } });
        b.w.nodeDown = false;
        assert.equal(b.db.rows().length, 0);

        // The visitor's address has used up its calls.
        const env = { ...b.env, PUSH_RATE: { limit: async ({ key }) => ({ success: !key.startsWith("proof:") }) } };
        const limited = await handlePush(new Request(ORIGIN + "/_push/subscribe", { method: "POST", headers: { "content-type": "application/json", "cf-connecting-ip": "203.0.113.9" }, body: JSON.stringify(base) }), env, new URL(ORIGIN + "/_push/subscribe"), site, T0);
        assert.equal(limited.status, 429);
    } finally { b.w.restore(); }
});

test("a device manages its own rows with its endpoint, and only those", async () => {
    const b = await bench();
    try {
        const phone = await newBrowser(FCM(1));
        const other = await newBrowser(FCM(2));
        await b.subscribe(phone, "alice");
        await b.subscribe(phone, "bob", { gap: 8 });
        await b.subscribe(other, "alice");

        assert.deepEqual((await answer(await b.call("status", { endpoint: phone.endpoint }))).body.accounts, [
            { account: "alice", gap: 2, cats: 63, lang: "en" }, { account: "bob", gap: 8, cats: 63, lang: "en" }]);
        assert.deepEqual((await answer(await b.call("status", { endpoint: FCM(404) }))).body, { ok: true, accounts: [] });
        assert.equal((await b.call("status", { endpoint: "https://evil.test/x" })).status, 400);

        // Settings: only what is given changes, and stays inside the bounds.
        const changed = await answer(await b.call("prefs", { endpoint: phone.endpoint, account: "alice", gap: 99, cats: CATEGORIES.replies }, { now: T0 + MIN }));
        assert.deepEqual(changed.body, { ok: true, account: "alice", gap: 8, cats: 1, lang: "en" });
        assert.deepEqual((await answer(await b.call("prefs", { endpoint: phone.endpoint, account: "alice", lang: "de" }))).body, { ok: true, account: "alice", gap: 8, cats: 1, lang: "de" });
        assert.equal((await b.call("prefs", { endpoint: other.endpoint, account: "bob", gap: 1 })).status, 404, "the other device has no row for bob");
        assert.deepEqual(b.db.rows("account = 'alice'").map((r) => r.gap).sort(), [2, 8]);

        // Seen: every device of the account learns it; a device without a row for it cannot say it.
        assert.equal((await b.call("seen", { endpoint: phone.endpoint, account: "alice" }, { now: T0 + HOUR })).status, 200);
        assert.deepEqual(b.db.rows("account = 'alice'").map((r) => r.seen_at), [T0 + HOUR, T0 + HOUR]);
        assert.equal(b.db.rows("account = 'bob'")[0].seen_at, T0);
        assert.equal((await b.call("seen", { endpoint: other.endpoint, account: "bob" })).status, 404);
        assert.equal((await b.call("seen", { endpoint: phone.endpoint, account: "alice" }, { now: T0 })).status, 200);
        assert.equal(b.db.rows("account = 'alice'")[0].seen_at, T0 + HOUR, "an older clock never moves it back");

        // One account off, then the whole device.
        assert.deepEqual((await answer(await b.call("unsubscribe", { endpoint: phone.endpoint, account: "bob" }))).body, { ok: true, removed: 1 });
        assert.deepEqual((await answer(await b.call("unsubscribe", { endpoint: phone.endpoint }))).body, { ok: true, removed: 1 });
        assert.deepEqual((await answer(await b.call("unsubscribe", { endpoint: phone.endpoint }))).body, { ok: true, removed: 0 });
        assert.deepEqual(b.db.rows().map((r) => r.account), ["alice"]);
    } finally { b.w.restore(); }
});

test("subscribing again keeps the row's clock; the oldest rows make room", async () => {
    const b = await bench();
    try {
        const phone = await newBrowser(FCM(1));
        await b.subscribe(phone, "alice", { gap: 1 });
        b.db.exec("UPDATE push_subs SET last_push_at = ?, pushed_id = ?, due_at = ?", T0 + MIN, "00000000000000000042", T0 + HOUR);
        const again = await answer(await b.subscribe(phone, "alice", { now: T0 + 10 * MIN, gap: 3, lang: "it" }));
        assert.deepEqual(again.body, { ok: true, created: false, account: "alice", gap: 3, cats: 63, lang: "it" });
        const [row] = b.db.rows();
        assert.deepEqual([row.created_at, row.updated_at, row.last_push_at, row.pushed_id, row.gap, row.due_at], [T0, T0 + 10 * MIN, T0 + MIN, "00000000000000000042", 3, T0 + 10 * MIN]);

        for (let n = 2; n <= MAX_DEVICES_PER_ACCOUNT + 3; n++) await b.subscribe(await newBrowser(FCM(n)), "alice", { now: T0 + n * HOUR });
        const devices = b.db.rows("account = 'alice'");
        assert.equal(devices.length, MAX_DEVICES_PER_ACCOUNT);
        assert.ok(!devices.some((r) => r.endpoint === phone.endpoint), "the device touched longest ago went");

        const shared = await newBrowser(FCM(500));
        for (let n = 0; n < MAX_ACCOUNTS_PER_DEVICE + 2; n++) await b.subscribe(shared, "user" + n, { now: T0 + n * MIN });
        assert.deepEqual(b.db.rows("id = ?", await deviceId(shared.endpoint)).map((r) => r.account), ["user2", "user3", "user4", "user5", "user6", "user7", "user8", "user9"]);
    } finally { b.w.restore(); }
});

test("a replaced subscription takes its rows along", async () => {
    const b = await bench();
    try {
        const old = await newBrowser(FCM(1));
        await b.subscribe(old, "alice", { gap: 5 });
        await b.subscribe(old, "bob");
        b.db.exec("UPDATE push_subs SET pushed_id = '00000000000000000007', last_push_at = ?", T0 + MIN);
        const fresh = await newBrowser(FCM(2));
        await b.subscribe(fresh, "bob", { now: T0 + 2 * MIN, gap: 1 });       // already there for bob

        const moved = await answer(await b.call("rotate", { old: old.endpoint, subscription: fresh.subscription }, { now: T0 + 5 * MIN }));
        assert.deepEqual(moved.body, { ok: true, moved: 2 });
        const rows = b.db.rows();
        assert.deepEqual(rows.map((r) => [r.account, r.endpoint, r.p256dh, r.gap, r.pushed_id]), [
            ["alice", fresh.endpoint, fresh.subscription.keys.p256dh, 5, "00000000000000000007"],
            ["bob", fresh.endpoint, fresh.subscription.keys.p256dh, 1, ""],
        ]);
        assert.deepEqual((await answer(await b.call("rotate", { old: FCM(77), subscription: fresh.subscription }))).body, { ok: true, moved: 0 });
        assert.equal((await b.call("rotate", { old: old.endpoint, subscription: { endpoint: "https://evil.test/x", keys: fresh.subscription.keys } })).status, 400);
        // Same address, new keys.
        const rekeyed = await newBrowser(fresh.endpoint);
        assert.deepEqual((await answer(await b.call("rotate", { old: fresh.endpoint, subscription: rekeyed.subscription }))).body, { ok: true, moved: 2 });
        assert.ok(b.db.rows().every((r) => r.auth === rekeyed.subscription.keys.auth));
    } finally { b.w.restore(); }
});

test("the test notification reaches the device, readable by it alone, signed by us", async () => {
    const b = await bench();
    try {
        const phone = await newBrowser("https://web.push.apple.com/QGuQyavXutnMH");
        await b.subscribe(phone, "alice", { lang: "es" });
        const sent = await answer(await b.call("test", { endpoint: phone.endpoint, account: "alice" }, { now: T0 + MIN }));
        assert.deepEqual(sent, { status: 200, body: { ok: true, outcome: "ok", status: 201 } });

        const [push] = b.w.pushes;
        assert.equal(push.url, phone.endpoint);
        assert.equal(push.headers["content-encoding"], "aes128gcm");
        assert.equal(push.headers.ttl, "86400");
        assert.equal(push.headers.topic, undefined, "a test never replaces a summary on its way");
        assert.equal(push.headers.urgency, "high", "somebody is waiting for it");
        const message = await phone.read(push.body);
        assert.equal(message.web_push, 8030);
        assert.equal(message.notification.title, "Las notificaciones están activadas");
        assert.equal(message.notification.body, "Este dispositivo ya recibe las notificaciones de @alice.");
        assert.equal(message.notification.navigate, ORIGIN + "/trending/?pwa=notifications&account=alice");

        // The Authorization header: our public key, and a token it verifies.
        const [, token, key] = /^vapid t=([\w.-]+), k=([\w-]+)$/.exec(push.headers.authorization);
        assert.equal(key, b.vapid.publicKey);
        const [head, claims, signature] = token.split(".");
        assert.ok(await crypto.subtle.verify({ name: "ECDSA", hash: "SHA-256" }, b.vapid.key, b64uDecode(signature), utf8(head + "." + claims)));
        const said = JSON.parse(new TextDecoder().decode(b64uDecode(claims)));
        assert.equal(said.aud, "https://web.push.apple.com");
        assert.equal(said.sub, "mailto:push@pixagram.test");
        assert.ok(said.exp * 1000 > T0 + MIN && said.exp * 1000 <= T0 + MIN + 24 * HOUR);

        // Not twice in a row; not for a device that is not subscribed.
        assert.equal((await b.call("test", { endpoint: phone.endpoint, account: "alice" }, { now: T0 + MIN + 5000 })).status, 429);
        assert.equal((await b.call("test", { endpoint: FCM(9), account: "alice" })).status, 404);
        // The service says the address is gone: so is the row.
        b.w.pushAnswer = () => new Response("", { status: 410 });
        assert.deepEqual(await answer(await b.call("test", { endpoint: phone.endpoint, account: "alice" }, { now: T0 + 5 * MIN })), { status: 410, body: { ok: false, error: "gone" } });
        assert.equal(b.db.rows().length, 0);
    } finally { b.w.restore(); }
});

test("a run: one request per account, one summary per device, each in its language", async () => {
    const b = await bench();
    try {
        const phone = await newBrowser(FCM(1));
        const laptop = await newBrowser("https://updates.push.services.mozilla.com/wpush/v2/laptop");
        const tablet = await newBrowser("https://web.push.apple.com/tablet");
        await b.subscribe(phone, "alice", { lang: "fr", gap: 1 });
        await b.subscribe(laptop, "alice", { lang: "de", gap: 4, cats: CATEGORIES.replies });
        await b.subscribe(tablet, "bob", { lang: "ja" });
        b.w.nodeCalls.length = 0;

        // Nothing has happened yet.
        b.w.notifications.set("alice", [note("reply", T0 - HOUR, "old")]);
        b.w.notifications.set("bob", []);
        assert.deepEqual(await b.run(T0 + MIN), { accounts: 2, asked: 2, sent: 0, waiting: 3, gone: 0, retry: 0, rejected: 0, errors: 0, left: 0 });
        assert.equal(b.w.pushes.length, 0);
        assert.ok(b.db.rows().every((r) => r.due_at === T0 + 11 * MIN), "looked at again after the poll interval");
        assert.deepEqual(await b.run(T0 + 5 * MIN), { accounts: 0, asked: 0, sent: 0, waiting: 0, gone: 0, retry: 0, rejected: 0, errors: 0, left: 0 });

        // A follower, a vote, two replies and a mention for alice; a follower for bob.
        b.w.notifications.set("alice", [
            note("mention", T0 + 9 * MIN, "dave"), note("reply_comment", T0 + 8 * MIN, "carol"), note("reply", T0 + 7 * MIN, "erin"),
            note("vote", T0 + 6 * MIN, "whale"), note("follow", T0 + 5 * MIN, "frank"), note("reply", T0 - HOUR, "old"),
        ]);
        b.w.notifications.set("bob", [note("follow", T0 + 6 * MIN, "gina")]);
        b.w.nodeCalls.length = 0;
        const report = await b.run(T0 + 11 * MIN);
        assert.deepEqual(report, { accounts: 2, asked: 2, sent: 3, waiting: 0, gone: 0, retry: 0, rejected: 0, errors: 0, left: 0 });
        assert.deepEqual(b.w.nodeCalls.map((c) => [c.method, c.params.account, c.params.limit]).sort(),
            [["bridge.account_notifications", "alice", 100], ["bridge.account_notifications", "bob", 100]]);

        const read = async (browser) => browser.read(b.w.pushes.find((p) => p.url === browser.endpoint).body);
        const onPhone = (await read(phone)).notification;
        assert.equal(onPhone.title, "@dave vous a mentionné");
        assert.equal(onPhone.body, "Réponses 2 · Mentions 1 · Abonnés 1 · Votes 1");
        assert.equal(onPhone.data.count, 5);
        assert.equal(onPhone.tag, "pxg-notifications-alice");
        const onLaptop = (await read(laptop)).notification;
        assert.equal(onLaptop.title, "@carol hat auf deinen Kommentar geantwortet", "replies only on this device");
        assert.equal(onLaptop.body, "Antworten 2");
        const onTablet = (await read(tablet)).notification;
        assert.equal(onTablet.title, "@gina があなたをフォローしました");
        assert.equal(onTablet.body, "");

        // Same account, same topic on every device; another account, another.
        const topic = (browser) => b.w.pushes.find((p) => p.url === browser.endpoint).headers.topic;
        assert.match(topic(phone), /^[A-Za-z0-9_-]{32}$/);
        assert.equal(topic(phone), topic(laptop));
        assert.notEqual(topic(phone), topic(tablet));

        // Each row: pushed now, quiet for its own gap.
        const rows = Object.fromEntries(b.db.rows().map((r) => [r.endpoint, r]));
        assert.deepEqual([rows[phone.endpoint].last_push_at, rows[phone.endpoint].due_at], [T0 + 11 * MIN, T0 + 11 * MIN + HOUR]);
        assert.equal(rows[laptop.endpoint].due_at, T0 + 11 * MIN + 4 * HOUR);
        assert.equal(rows[tablet.endpoint].due_at, T0 + 11 * MIN + 2 * HOUR);
        assert.match(rows[phone.endpoint].pushed_id, /^\d{20}$/);
        assert.ok(rows[laptop.endpoint].pushed_id < rows[phone.endpoint].pushed_id, "the laptop was told up to the reply, not the mention");
        assert.equal(JSON.parse(b.db.state("run:last")).sent, 3);

        // More replies during the phone's hour: silence, and no request for alice.
        b.w.notifications.get("alice").unshift(note("reply", T0 + 30 * MIN, "hugo"), note("reply", T0 + 20 * MIN, "ivan"));
        b.w.nodeCalls.length = 0;
        b.w.pushes.length = 0;
        const quiet = await b.run(T0 + 40 * MIN);
        assert.equal(quiet.sent, 0);
        assert.equal(b.w.nodeCalls.length, 0);

        // The hour is over: the phone gets one push for everything, the laptop still waits.
        const after = await b.run(T0 + 11 * MIN + HOUR);
        assert.deepEqual([after.accounts, after.asked, after.sent], [1, 1, 1]);
        const second = (await phone.read(b.w.pushes[0].body)).notification;
        assert.equal(second.title, "@hugo a répondu à votre publication");
        assert.equal(second.body, "Réponses 4 · Mentions 1 · Abonnés 1 · Votes 1", "everything unseen, not only what is new");
        assert.equal(second.data.count, 7);
    } finally { b.w.restore(); }
});

test("what was seen in the app is not pushed; a follower alone waits for the summary", async () => {
    const b = await bench();
    try {
        const phone = await newBrowser(FCM(1));
        await b.subscribe(phone, "alice");
        b.w.notifications.set("alice", [note("reply", T0 + 2 * MIN, "bob")]);
        assert.equal((await b.run(T0 + 3 * MIN)).sent, 1);
        assert.equal(b.w.pushes[0].headers.urgency, "high", "a reply is urgent");

        // Two hours later: a new reply, but alice opened the app after it.
        b.w.notifications.get("alice").unshift(note("reply", T0 + 150 * MIN, "carol"));
        await b.call("seen", { endpoint: phone.endpoint, account: "alice" }, { now: T0 + 160 * MIN });
        b.w.pushes.length = 0;
        assert.equal((await b.run(T0 + 170 * MIN)).sent, 0);

        // A follower three hours after the push: not yet. Eight hours after: the summary.
        b.w.notifications.get("alice").unshift(note("follow", T0 + 175 * MIN, "dave"));
        assert.equal((await b.run(T0 + 185 * MIN)).sent, 0);
        assert.equal((await b.run(T0 + 7 * HOUR)).sent, 0);
        const summary = await b.run(T0 + 3 * MIN + 8 * HOUR);
        assert.equal(summary.sent, 1);
        const n = (await phone.read(b.w.pushes[0].body)).notification;
        assert.equal(n.title, "@dave followed you");
        assert.equal(n.body, "", "one unseen line: nothing to count");
        assert.equal(b.w.pushes[0].headers.urgency, "normal", "a summary is not");
    } finally { b.w.restore(); }
});

test("an account gone for a month is left alone, without a request, until it comes back", async () => {
    const b = await bench();
    try {
        const phone = await newBrowser(FCM(1));
        await b.subscribe(phone, "alice");
        const later = T0 + 31 * 24 * HOUR;
        b.w.notifications.set("alice", [note("reply", later - MIN, "bob")]);
        b.w.nodeCalls.length = 0;
        const asleep = await b.run(later);
        assert.deepEqual([asleep.accounts, asleep.asked, asleep.sent], [1, 0, 0]);
        assert.equal(b.db.rows()[0].due_at, later + 24 * HOUR);
        assert.equal((await b.run(later + HOUR)).accounts, 0);

        // It opens the app: awake at the next run, and the reply it has now seen is not pushed.
        await b.call("seen", { endpoint: phone.endpoint, account: "alice" }, { now: later + HOUR });
        assert.equal(b.db.rows()[0].due_at, later + HOUR);
        b.w.notifications.get("alice").unshift(note("mention", later + 2 * HOUR, "carol"));
        const awake = await b.run(later + 2 * HOUR + MIN);
        assert.deepEqual([awake.asked, awake.sent], [1, 1]);
        assert.equal((await phone.read(b.w.pushes[0].body)).notification.title, "@carol mentioned you");
    } finally { b.w.restore(); }
});

test("when the node or a push service fails", async () => {
    const b = await bench();
    try {
        const phone = await newBrowser(FCM(1));
        const laptop = await newBrowser("https://updates.push.services.mozilla.com/wpush/v2/laptop");
        await b.subscribe(phone, "alice");
        await b.subscribe(laptop, "alice");
        b.w.notifications.set("alice", [note("reply", T0 + MIN, "bob")]);

        // No node answers: nothing sent, nothing lost, asked again after the poll interval.
        b.w.nodeDown = true;
        const down = await b.run(T0 + 2 * MIN);
        assert.deepEqual([down.sent, down.errors], [0, 1]);
        assert.ok(b.db.rows().every((r) => r.due_at === T0 + 12 * MIN && r.pushed_id === "" && r.last_push_at === 0));
        b.w.nodeDown = false;

        // The phone's service is overloaded, the laptop's says the address is gone.
        b.w.pushAnswer = (url) => url.includes("fcm") ? new Response("busy", { status: 503, headers: { "retry-after": "3600" } }) : new Response("", { status: 410 });
        const mixed = await b.run(T0 + 12 * MIN);
        assert.deepEqual([mixed.sent, mixed.retry, mixed.gone], [0, 1, 1]);
        let rows = b.db.rows();
        assert.equal(rows.length, 1, "the device that is gone is forgotten");
        assert.deepEqual([rows[0].fails, rows[0].due_at, rows[0].pushed_id], [1, T0 + 12 * MIN + HOUR, ""], "the service's Retry-After is kept to");

        // Still failing, without a Retry-After: twice the poll interval, then four times…
        b.w.pushAnswer = () => new Response("busy", { status: 500 });
        await b.run(T0 + 12 * MIN + HOUR);
        rows = b.db.rows();
        assert.deepEqual([rows[0].fails, rows[0].due_at], [2, T0 + 12 * MIN + HOUR + 40 * MIN]);
        assert.deepEqual([1, 2, 3, 12].map((n) => backoff(n, null, 10 * MIN) / MIN), [20, 40, 80, 360]);

        // Our own request is refused (a wrong key, say): said loudly, the device kept.
        b.w.pushAnswer = () => new Response('{"reason":"BadJwtToken"}', { status: 403 });
        const errors = [];
        const realError = console.error;
        console.error = (...args) => errors.push(args.join(" "));
        let refused;
        try { refused = await b.run(T0 + 5 * HOUR); } finally { console.error = realError; }
        assert.equal(refused.rejected, 1);
        assert.match(errors.join("\n"), /refused by fcm\.googleapis\.com \(403\).*BadJwtToken/);
        rows = b.db.rows();
        assert.deepEqual([rows.length, rows[0].fails, rows[0].due_at], [1, 3, T0 + 11 * HOUR]);

        // Back to normal: delivered, counters cleared.
        b.w.pushAnswer = () => new Response(null, { status: 201 });
        b.w.pushes.length = 0;
        assert.equal((await b.run(T0 + 11 * HOUR)).sent, 1);
        assert.equal(b.db.rows()[0].fails, 0);
    } finally { b.w.restore(); }
});

test("a device no send gets through to is removed after about five days of trying", async () => {
    const b = await bench();
    const realError = console.error, realWarn = console.warn;
    const said = [];
    console.error = () => {};
    console.warn = (...args) => said.push(args.join(" "));
    try {
        await b.subscribe(await newBrowser(FCM(1)), "alice");
        await b.subscribe(await newBrowser(FCM(2)), "alice");
        b.w.notifications.set("alice", [note("reply", T0 + MIN, "bob")]);
        // The first device was subscribed with keys this Worker no longer has
        // (the push service refuses every send); the second is fine.
        b.w.pushAnswer = (url) => url.endsWith("device-1") ? new Response('{"reason":"VapidPkHashMismatch"}', { status: 403 }) : new Response(null, { status: 201 });
        let now = T0 + 2 * MIN;
        let sends = 0;
        for (; sends < MAX_FAILS + 5 && b.db.rows().length === 2; sends++) {
            const before = b.w.pushes.filter((p) => p.url.endsWith("device-1")).length;
            await b.run(now);
            assert.equal(b.w.pushes.filter((p) => p.url.endsWith("device-1")).length, before + 1, "one try per look");
            const left = b.db.rows().find((r) => r.endpoint.endsWith("device-1"));
            if (left) { assert.equal(left.fails, sends + 1); now = left.due_at; }
        }
        assert.equal(sends, MAX_FAILS);
        const days = (now - T0) / (24 * HOUR);
        assert.ok(days > 4 && days < 6, `removed after ${days.toFixed(1)} days`);
        assert.deepEqual(b.db.rows().map((r) => r.endpoint), [FCM(2)], "the other device of the account is untouched");
        assert.match(said.join("\n"), /fcm\.googleapis\.com: 20 sends in a row did not get through \(last: 403\), device removed/);
    } finally { console.error = realError; console.warn = realWarn; b.w.restore(); }
});

test("an account the indexer does not know is an account with nothing to say", async () => {
    const b = await bench();
    try {
        await b.subscribe(await newBrowser(FCM(1)), "newcomer");
        const run = await b.run(T0 + MIN);
        assert.deepEqual([run.asked, run.errors, run.waiting], [0, 0, 1]);
    } finally { b.w.restore(); }
});

test("tokens are made once per push service and reused by the next runs", async () => {
    const b = await bench();
    try {
        const one = await newBrowser(FCM(1));
        const two = await newBrowser(FCM(2));
        const fox = await newBrowser("https://updates.push.services.mozilla.com/wpush/v2/fox");
        for (const [browser, account] of [[one, "alice"], [two, "bob"], [fox, "carol"]]) {
            await b.subscribe(browser, account, { gap: 1 });
            b.w.notifications.set(account, [note("reply", T0 + MIN, "zed")]);
        }
        await b.run(T0 + 2 * MIN);
        const token = (browser) => /t=([\w.-]+),/.exec(b.w.pushes.filter((p) => p.url === browser.endpoint).at(-1).headers.authorization)[1];
        const first = { one: token(one), two: token(two), fox: token(fox) };
        assert.equal(first.one, first.two, "one token for one push service");
        assert.notEqual(first.one, first.fox);

        // Three hours later, another run (another isolate, as far as the code knows): the same tokens.
        for (const account of ["alice", "bob", "carol"]) b.w.notifications.get(account).unshift(note("reply", T0 + 2 * HOUR, "yan"));
        await b.run(T0 + 3 * HOUR);
        assert.equal(token(one), first.one);
        assert.equal(token(fox), first.fox);
        // Twelve hours later they have expired: new ones.
        for (const account of ["alice", "bob", "carol"]) b.w.notifications.get(account).unshift(note("reply", T0 + 12 * HOUR, "xia"));
        await b.run(T0 + 12 * HOUR + MIN);
        assert.notEqual(token(one), first.one);
        const claims = JSON.parse(new TextDecoder().decode(b64uDecode(token(one).split(".")[1])));
        assert.equal(claims.aud, "https://fcm.googleapis.com");
        assert.equal(claims.exp, (T0 + 24 * HOUR + MIN) / 1000);
    } finally { b.w.restore(); }
});

test("two runs at once never push the same row twice; a run takes what its limits allow", async () => {
    const b = await bench();
    try {
        for (let n = 1; n <= 9; n++) {
            await b.subscribe(await newBrowser(FCM(n)), "user" + n, { now: T0 + n });
            b.w.notifications.set("user" + n, [note("reply", T0 + MIN, "zed")]);
        }
        const [a, c] = await Promise.all([b.run(T0 + 2 * MIN), b.run(T0 + 2 * MIN)]);
        assert.equal(a.sent + c.sent, 9);
        assert.equal(b.w.pushes.length, 9);
        assert.equal(new Set(b.w.pushes.map((p) => p.url)).size, 9);

        // The longest-waiting accounts first, the rest at the next run.
        for (let n = 1; n <= 9; n++) b.w.notifications.get("user" + n).unshift(note("mention", T0 + 3 * HOUR, "yan"));
        b.w.pushes.length = 0;
        const part = await b.run(T0 + 4 * HOUR, { PUSH_BATCH_ACCOUNTS: "4" });
        assert.deepEqual([part.accounts, part.sent, part.left], [4, 4, 0]);
        const rest = await b.run(T0 + 4 * HOUR + 5 * MIN, { PUSH_BATCH_ACCOUNTS: "100" });
        assert.equal(rest.sent, 5);
        assert.equal(new Set(b.w.pushes.map((p) => p.url)).size, 9);
    } finally { b.w.restore(); }
});
