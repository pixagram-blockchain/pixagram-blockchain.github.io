// Web Push, sender side.
//
// A browser that subscribes hands out three things: an address at its vendor's
// push service (the endpoint), a public key and a 16-byte secret. To reach
// that browser a server POSTs to the endpoint
//
//   · a message only that browser can read: RFC 8291, which is ECDH with the
//     browser's key, HKDF, and one AES-128-GCM record (RFC 8188, "aes128gcm");
//   · the proof of who is sending: a JWT signed with the key the browser was
//     subscribed with (VAPID, RFC 8292).
//
// The push service never sees the text, and needs no account with Google,
// Mozilla, Apple or Microsoft: the VAPID key pair is the whole identity.
//
// WebCrypto only, so the same file runs in workerd and under plain Node (the
// tests check it against the worked example of RFC 8291).

const encoder = new TextEncoder();

// ── base64url ────────────────────────────────────────────────────────────

/** @param {Uint8Array|ArrayBuffer} bytes */
export function b64uEncode(bytes) {
    const view = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes);
    let binary = "";
    for (let i = 0; i < view.length; i++) binary += String.fromCharCode(view[i]);
    return btoa(binary).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

/**
 * Reads base64url, and plain base64 too: browsers print subscription keys in
 * the first, some tools in the second. Throws on anything else.
 * @returns {Uint8Array}
 */
export function b64uDecode(text) {
    const s = String(text == null ? "" : text).trim().replace(/-/g, "+").replace(/_/g, "/").replace(/=+$/, "");
    if (!/^[A-Za-z0-9+/]*$/.test(s) || s.length % 4 === 1) throw new Error("not base64");
    const binary = atob(s + "===".slice((s.length + 3) % 4));
    const out = new Uint8Array(binary.length);
    for (let i = 0; i < binary.length; i++) out[i] = binary.charCodeAt(i);
    return out;
}

function concat(...parts) {
    let length = 0;
    for (const p of parts) length += p.length;
    const out = new Uint8Array(length);
    let at = 0;
    for (const p of parts) { out.set(p, at); at += p.length; }
    return out;
}

// ── VAPID ────────────────────────────────────────────────────────────────

const P256 = { name: "ECDSA", namedCurve: "P-256" };
const ES256 = { name: "ECDSA", hash: "SHA-256" };

/**
 * The key pair, from the two strings `scripts/vapid-keys.mjs` prints (the
 * format of every Web Push tool): the public key as the 65 bytes of an
 * uncompressed P-256 point, the private key as its 32-byte scalar, both
 * base64url.
 *
 * Signs and verifies once: a public key that is not the private key's would
 * otherwise only show as every push being refused (403) by every service.
 *
 * @returns {Promise<{publicKey: string, privateKey: CryptoKey}>}
 */
export async function importVapidKeys(publicKeyText, privateKeyText) {
    let point, scalar;
    try { point = b64uDecode(publicKeyText); } catch { throw new Error("VAPID public key: not base64url"); }
    try { scalar = b64uDecode(privateKeyText); } catch { throw new Error("VAPID private key: not base64url"); }
    if (point.length !== 65 || point[0] !== 4) throw new Error("VAPID public key: expected the 65 bytes of an uncompressed P-256 point");
    if (scalar.length !== 32) throw new Error("VAPID private key: expected 32 bytes");

    const x = b64uEncode(point.subarray(1, 33));
    const y = b64uEncode(point.subarray(33, 65));
    let privateKey, publicKey;
    try {
        privateKey = await crypto.subtle.importKey("jwk", { kty: "EC", crv: "P-256", x, y, d: b64uEncode(scalar) }, P256, false, ["sign"]);
        publicKey = await crypto.subtle.importKey("jwk", { kty: "EC", crv: "P-256", x, y }, P256, false, ["verify"]);
    } catch (error) {
        throw new Error("VAPID keys: not a P-256 key pair (" + (error && error.message) + ")");
    }
    const probe = encoder.encode("pixagram");
    const signature = await crypto.subtle.sign(ES256, privateKey, probe);
    if (!(await crypto.subtle.verify(ES256, publicKey, signature, probe))) {
        throw new Error("VAPID keys: the public key does not belong to the private key");
    }
    return { publicKey: b64uEncode(point), privateKey };
}

/**
 * The signed statement "this sender, for this push service, until then".
 *
 * @param {{privateKey: CryptoKey}} keys
 * @param {string} audience   origin of the endpoint ("https://fcm.googleapis.com")
 * @param {string} subject    a way to reach the sender: "mailto:…" or "https://…"
 * @param {number} expires    seconds since 1970; at most 24 h ahead
 */
export async function vapidToken(keys, audience, subject, expires) {
    const part = (value) => b64uEncode(encoder.encode(JSON.stringify(value)));
    const unsigned = part({ typ: "JWT", alg: "ES256" }) + "." + part({ aud: audience, exp: Math.floor(expires), sub: subject });
    // WebCrypto answers r || s, 64 bytes, which is the form a JWT carries.
    const signature = await crypto.subtle.sign(ES256, keys.privateKey, encoder.encode(unsigned));
    return unsigned + "." + b64uEncode(signature);
}

/** The Authorization header of RFC 8292. */
export function vapidAuthorization(token, publicKey) {
    return `vapid t=${token}, k=${publicKey}`;
}

// ── Message encryption ───────────────────────────────────────────────────

const ECDH = { name: "ECDH", namedCurve: "P-256" };
const RECORD_SIZE = 4096;

/**
 * The largest text one push carries. A record of 4096 bytes holds the text,
 * one delimiter byte and the 16-byte tag; Apple caps the whole request at
 * 4 kB. The summaries sent here are a few hundred bytes.
 */
export const MAX_PAYLOAD = 3000;

async function hkdf(salt, keyMaterial, info, length) {
    const key = await crypto.subtle.importKey("raw", keyMaterial, "HKDF", false, ["deriveBits"]);
    return new Uint8Array(await crypto.subtle.deriveBits({ name: "HKDF", hash: "SHA-256", salt, info }, key, length * 8));
}

/**
 * A subscription's two keys, checked: a point of the curve, and 16 bytes.
 * @returns {{point: Uint8Array, secret: Uint8Array}}
 */
export function readSubscriptionKeys(p256dh, auth) {
    let point, secret;
    try { point = b64uDecode(p256dh); } catch { throw new Error("p256dh: not base64url"); }
    try { secret = b64uDecode(auth); } catch { throw new Error("auth: not base64url"); }
    if (point.length !== 65 || point[0] !== 4) throw new Error("p256dh: expected the 65 bytes of an uncompressed P-256 point");
    if (secret.length !== 16) throw new Error("auth: expected 16 bytes");
    return { point, secret };
}

/** Rejects when `p256dh` is not a point of P-256 (importKey checks it). */
export async function assertSubscriptionKeys(p256dh, auth) {
    const { point } = readSubscriptionKeys(p256dh, auth);
    try {
        await crypto.subtle.importKey("raw", point, ECDH, false, []);
    } catch {
        throw new Error("p256dh: not a point of P-256");
    }
}

/**
 * Encrypts `plaintext` for one subscription. The result is the request body:
 * salt (16) · record size (4) · key length (1) · this message's public key
 * (65) · the encrypted record.
 *
 * `salt` and `keyPair` are random per message; the tests pass the values of
 * the RFC's example to get its exact bytes.
 *
 * @param {Uint8Array} plaintext
 * @param {string} p256dh   the subscription's public key
 * @param {string} auth     the subscription's secret
 * @param {{salt?: Uint8Array, keyPair?: CryptoKeyPair}} [fixed]
 * @returns {Promise<Uint8Array>}
 */
export async function encryptPayload(plaintext, p256dh, auth, fixed = {}) {
    if (!(plaintext instanceof Uint8Array)) throw new TypeError("plaintext: bytes expected");
    if (plaintext.length > MAX_PAYLOAD) throw new Error(`payload of ${plaintext.length} bytes, over ${MAX_PAYLOAD}`);
    const { point: theirPoint, secret } = readSubscriptionKeys(p256dh, auth);

    const salt = fixed.salt || crypto.getRandomValues(new Uint8Array(16));
    const pair = fixed.keyPair || await crypto.subtle.generateKey(ECDH, true, ["deriveBits"]);
    const ourPoint = new Uint8Array(await crypto.subtle.exportKey("raw", pair.publicKey));

    const theirKey = await crypto.subtle.importKey("raw", theirPoint, ECDH, false, []);
    const shared = new Uint8Array(await crypto.subtle.deriveBits({ name: "ECDH", public: theirKey }, pair.privateKey, 256));

    // RFC 8291, section 3.4: the subscription's secret and both public keys
    // go into the key, so a message cannot be replayed to another browser.
    const keyMaterial = await hkdf(secret, shared, concat(encoder.encode("WebPush: info\0"), theirPoint, ourPoint), 32);
    const contentKey = await hkdf(salt, keyMaterial, encoder.encode("Content-Encoding: aes128gcm\0"), 16);
    const nonce = await hkdf(salt, keyMaterial, encoder.encode("Content-Encoding: nonce\0"), 12);

    // One record, the last one: the text, then the delimiter 0x02.
    const record = concat(plaintext, Uint8Array.of(2));
    const aes = await crypto.subtle.importKey("raw", contentKey, "AES-GCM", false, ["encrypt"]);
    const sealed = new Uint8Array(await crypto.subtle.encrypt({ name: "AES-GCM", iv: nonce, tagLength: 128 }, aes, record));

    const header = new Uint8Array(21);
    header.set(salt, 0);
    new DataView(header.buffer).setUint32(16, RECORD_SIZE);
    header[20] = ourPoint.length;
    return concat(header, ourPoint, sealed);
}

// ── Sending ──────────────────────────────────────────────────────────────

/**
 * What a push service's answer means for the subscription.
 *
 *   ok        the service took the message (201; some answer 200 or 202)
 *   gone      the subscription no longer exists (404, 410): forget it
 *   retry     try again later (429, 5xx, no answer); `retryAfter` in seconds
 *             when the service named one
 *   rejected  the request itself is wrong (400, 401, 403, 413…): the same
 *             request will fail again, and it says nothing about the
 *             subscription. A wrong VAPID key answers 403 for every
 *             subscription at once, which is why this never deletes one.
 */
export function classify(status, retryAfterHeader) {
    if (status >= 200 && status < 300) return { outcome: "ok" };
    if (status === 404 || status === 410) return { outcome: "gone" };
    if (status === 429 || status >= 500 || status === 0) {
        const seconds = Number(retryAfterHeader);
        return { outcome: "retry", retryAfter: Number.isFinite(seconds) && seconds > 0 ? Math.min(seconds, 86400) : null };
    }
    return { outcome: "rejected" };
}

/** "Topic" header: at most 32 characters of the base64url alphabet. */
export async function topicFor(text) {
    const digest = new Uint8Array(await crypto.subtle.digest("SHA-256", encoder.encode(String(text))));
    return b64uEncode(digest.subarray(0, 24));
}

/**
 * Sends one message to one subscription.
 *
 * @param {{endpoint: string, p256dh: string, auth: string}} subscription
 * @param {Uint8Array} payload
 * @param {object} how
 * @param {string} how.authorization   vapidAuthorization(…) for this endpoint's origin
 * @param {number} [how.ttl]           seconds the service keeps the message for an offline device
 * @param {string} [how.urgency]       very-low | low | normal | high
 * @param {string} [how.topic]         a newer message with the same topic replaces one not yet delivered
 * @param {number} [how.timeoutMs]
 * @returns {Promise<{outcome: string, status: number, retryAfter?: number|null, detail?: string}>}
 */
export async function sendPush(subscription, payload, how) {
    let body;
    try {
        body = await encryptPayload(payload, subscription.p256dh, subscription.auth);
    } catch (error) {
        // Keys that cannot be used will never work: the subscription is void.
        return { outcome: "gone", status: 0, detail: "keys: " + (error && error.message) };
    }
    const headers = {
        "content-encoding": "aes128gcm",
        "content-type": "application/octet-stream",
        ttl: String(Math.max(0, Math.floor(how.ttl == null ? 86400 : how.ttl))),
        urgency: how.urgency || "normal",
        authorization: how.authorization,
    };
    if (how.topic) headers.topic = how.topic;

    let res;
    try {
        res = await fetch(subscription.endpoint, {
            method: "POST",
            headers,
            body,
            redirect: "manual",
            signal: AbortSignal.timeout(how.timeoutMs || 10000),
        });
    } catch (error) {
        return { outcome: "retry", status: 0, retryAfter: null, detail: String(error && error.message || error).slice(0, 200) };
    }
    const verdict = classify(res.status, res.headers.get("retry-after"));
    let detail = "";
    if (verdict.outcome !== "ok") {
        try { detail = (await res.text()).slice(0, 300); } catch { /* nothing to read */ }
    } else {
        try { await res.body?.cancel(); } catch { /* nothing to release */ }
    }
    return { ...verdict, status: res.status, detail };
}
