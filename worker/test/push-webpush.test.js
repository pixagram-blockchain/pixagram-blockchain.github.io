import test from "node:test";
import assert from "node:assert/strict";
import {
    b64uEncode, b64uDecode, importVapidKeys, vapidToken, vapidAuthorization,
    encryptPayload, assertSubscriptionKeys, classify, topicFor, sendPush, MAX_PAYLOAD,
} from "../src/push/webpush.js";

const ECDH = { name: "ECDH", namedCurve: "P-256" };
const text = (s) => new TextEncoder().encode(s);

// A P-256 key pair from its base64url scalar and point, as the RFCs print them.
async function keyPair(privateText, publicText, algorithm, usages) {
    const point = b64uDecode(publicText);
    const jwk = { kty: "EC", crv: "P-256", x: b64uEncode(point.subarray(1, 33)), y: b64uEncode(point.subarray(33, 65)) };
    return {
        privateKey: await crypto.subtle.importKey("jwk", { ...jwk, d: privateText }, algorithm, true, usages),
        publicKey: await crypto.subtle.importKey("jwk", jwk, algorithm, true, []),
    };
}

// What a browser does with a push message (RFC 8291, receiving side). Written
// apart from the sender's code: it derives the keys from the RECEIVER's
// private key and reads the sender's public key out of the message.
async function decryptAsBrowser(body, receiverPrivate, receiverPublicText, authText) {
    const hkdf = async (salt, ikm, info, length) => new Uint8Array(await crypto.subtle.deriveBits(
        { name: "HKDF", hash: "SHA-256", salt, info },
        await crypto.subtle.importKey("raw", ikm, "HKDF", false, ["deriveBits"]), length * 8));
    const salt = body.subarray(0, 16);
    const recordSize = new DataView(body.buffer, body.byteOffset).getUint32(16);
    const idLength = body[20];
    const senderPoint = body.subarray(21, 21 + idLength);
    const sealed = body.subarray(21 + idLength);
    const receiverPoint = b64uDecode(receiverPublicText);
    const senderKey = await crypto.subtle.importKey("raw", senderPoint, ECDH, false, []);
    const shared = new Uint8Array(await crypto.subtle.deriveBits({ name: "ECDH", public: senderKey }, receiverPrivate, 256));
    const info = new Uint8Array([...text("WebPush: info\0"), ...receiverPoint, ...senderPoint]);
    const ikm = await hkdf(b64uDecode(authText), shared, info, 32);
    const cek = await hkdf(salt, ikm, text("Content-Encoding: aes128gcm\0"), 16);
    const nonce = await hkdf(salt, ikm, text("Content-Encoding: nonce\0"), 12);
    const aes = await crypto.subtle.importKey("raw", cek, "AES-GCM", false, ["decrypt"]);
    const record = new Uint8Array(await crypto.subtle.decrypt({ name: "AES-GCM", iv: nonce }, aes, sealed));
    let end = record.length - 1;
    while (end >= 0 && record[end] === 0) end--;            // padding
    assert.equal(record[end], 2, "last-record delimiter");
    return { plaintext: record.subarray(0, end), recordSize, idLength };
}

// RFC 8291, section 5 and appendix A.
const RFC8291 = {
    plaintext: "When I grow up, I want to be a watermelon",
    auth: "BTBZMqHH6r4Tts7J_aSIgg",
    receiverPrivate: "q1dXpw3UpT5VOmu_cf_v6ih07Aems3njxI-JWgLcM94",
    receiverPublic: "BCVxsr7N_eNgVRqvHtD0zTZsEc6-VV-JvLexhqUzORcxaOzi6-AYWXvTBHm4bjyPjs7Vd8pZGH6SRpkNtoIAiw4",
    senderPrivate: "yfWPiYE-n46HLnH0KqZOF1fJJU3MYrct3AELtAQ-oRw",
    senderPublic: "BP4z9KsN6nGRTbVYI_c7VJSPQTBtkgcy27mlmlMoZIIgDll6e3vCYLocInmYWAmS6TlzAC8wEqKK6PBru3jl7A8",
    salt: "DGv6ra1nlYgDCS1FRnbzlw",
    body: "DGv6ra1nlYgDCS1FRnbzlwAAEABBBP4z9KsN6nGRTbVYI_c7VJSPQTBtkgcy27mlmlMoZIIgDll6e3vCYLocInmYWAmS6TlzAC8wEqKK6PBru3jl7A_yl95bQpu6cVPTpK4Mqgkf1CXztLVBSt2Ks3oZwbuwXPXLWyouBWLVWGNWQexSgSxsj_Qulcy4a-fN",
};

test("base64url round trip, and what is not base64", () => {
    for (let n = 0; n < 70; n++) {
        const bytes = crypto.getRandomValues(new Uint8Array(n));
        assert.deepEqual(b64uDecode(b64uEncode(bytes)), bytes);
    }
    assert.deepEqual(b64uDecode("+/8="), new Uint8Array([251, 255]));   // plain base64 is read too
    assert.throws(() => b64uDecode("a"));
    assert.throws(() => b64uDecode("ab cd"));
    assert.throws(() => b64uDecode("ab$d"));
});

test("encryption gives the exact bytes of the RFC 8291 example", async () => {
    const sender = await keyPair(RFC8291.senderPrivate, RFC8291.senderPublic, ECDH, ["deriveBits"]);
    const body = await encryptPayload(text(RFC8291.plaintext), RFC8291.receiverPublic, RFC8291.auth, { salt: b64uDecode(RFC8291.salt), keyPair: sender });
    assert.equal(b64uEncode(body), RFC8291.body);
    // 86 of header, the 41 of the text, the delimiter, the 16 of the tag.
    // (The example's "Content-Length: 145" is one too many: its own body,
    // decoded, is these 144 bytes.)
    assert.equal(body.length, 144);
    assert.equal(b64uDecode(RFC8291.body).length, 144);
});

test("the RFC's own message, and ours, read back the way a browser reads them", async () => {
    const receiver = await keyPair(RFC8291.receiverPrivate, RFC8291.receiverPublic, ECDH, ["deriveBits"]);
    const theirs = await decryptAsBrowser(b64uDecode(RFC8291.body), receiver.privateKey, RFC8291.receiverPublic, RFC8291.auth);
    assert.equal(new TextDecoder().decode(theirs.plaintext), RFC8291.plaintext);
    assert.equal(theirs.recordSize, 4096);
    assert.equal(theirs.idLength, 65);

    // A fresh subscription, random salt and message key, as in production.
    const browser = await crypto.subtle.generateKey(ECDH, true, ["deriveBits"]);
    const p256dh = b64uEncode(await crypto.subtle.exportKey("raw", browser.publicKey));
    const auth = b64uEncode(crypto.getRandomValues(new Uint8Array(16)));
    for (const message of ["", "x", JSON.stringify({ web_push: 8030, notification: { title: "@alice replied to your post", body: "Réponses 3 · 提及 1", navigate: "https://pixagram.com/" } }), "é".repeat(MAX_PAYLOAD / 2)]) {
        const a = await encryptPayload(text(message), p256dh, auth);
        const b = await encryptPayload(text(message), p256dh, auth);
        assert.notDeepEqual(a, b, "two sends of one message never look alike");
        assert.equal(a.length, 86 + text(message).length + 1 + 16);
        const back = await decryptAsBrowser(a, browser.privateKey, p256dh, auth);
        assert.equal(new TextDecoder().decode(back.plaintext), message);
    }
    // Another browser cannot read it, and neither can this one with another secret.
    const other = await crypto.subtle.generateKey(ECDH, true, ["deriveBits"]);
    const sealed = await encryptPayload(text("private"), p256dh, auth);
    await assert.rejects(decryptAsBrowser(sealed, other.privateKey, p256dh, auth));
    await assert.rejects(decryptAsBrowser(sealed, browser.privateKey, p256dh, b64uEncode(new Uint8Array(16))));
});

test("payload and key checks", async () => {
    const browser = await crypto.subtle.generateKey(ECDH, true, ["deriveBits"]);
    const p256dh = b64uEncode(await crypto.subtle.exportKey("raw", browser.publicKey));
    const auth = b64uEncode(new Uint8Array(16));
    await assert.rejects(encryptPayload(new Uint8Array(MAX_PAYLOAD + 1), p256dh, auth), /over/);
    await assert.rejects(encryptPayload("text", p256dh, auth), /bytes expected/);
    await assertSubscriptionKeys(p256dh, auth);
    await assert.rejects(assertSubscriptionKeys(p256dh, b64uEncode(new Uint8Array(15))), /16 bytes/);
    await assert.rejects(assertSubscriptionKeys(p256dh.slice(0, 40), auth), /65 bytes/);
    await assert.rejects(assertSubscriptionKeys("!!!", auth), /base64url/);
    // 65 bytes that start like a point but are not on the curve
    const offCurve = new Uint8Array(65); offCurve[0] = 4; offCurve[64] = 1;
    await assert.rejects(assertSubscriptionKeys(b64uEncode(offCurve), auth), /not a point/);
});

// RFC 8292, section 2.1 (figures 1 and 2).
const RFC8292 = {
    token: "eyJ0eXAiOiJKV1QiLCJhbGciOiJFUzI1NiJ9.eyJhdWQiOiJodHRwczovL3B1c2guZXhhbXBsZS5uZXQiLCJleHAiOjE0NTM1MjM3NjgsInN1YiI6Im1haWx0bzpwdXNoQGV4YW1wbGUuY29tIn0.i3CYb7t4xfxCDquptFOepC9GAu_HLGkMlMuCGSK2rpiUfnK9ojFwDXb1JrErtmysazNjjvW2L9OkSSHzvoD1oA",
    publicKey: "BA1Hxzyi1RUM1b5wjxsn7nGxAszw2u61m164i3MrAIxHF6YK5h4SDYic-dRuU_RCPCfA5aq9ojSwk5Y2EmClBPs",
    audience: "https://push.example.net", expires: 1453523768, subject: "mailto:push@example.com",
};

async function verifyToken(token, publicKeyText) {
    const [header, claims, signature] = token.split(".");
    const point = b64uDecode(publicKeyText);
    const key = await crypto.subtle.importKey("raw", point, { name: "ECDSA", namedCurve: "P-256" }, false, ["verify"]);
    const valid = await crypto.subtle.verify({ name: "ECDSA", hash: "SHA-256" }, key, b64uDecode(signature), text(header + "." + claims));
    return { valid, header: JSON.parse(new TextDecoder().decode(b64uDecode(header))), claims: JSON.parse(new TextDecoder().decode(b64uDecode(claims))) };
}

async function newVapidPair() {
    const pair = await crypto.subtle.generateKey({ name: "ECDSA", namedCurve: "P-256" }, true, ["sign", "verify"]);
    const jwk = await crypto.subtle.exportKey("jwk", pair.privateKey);
    return { publicKey: b64uEncode(await crypto.subtle.exportKey("raw", pair.publicKey)), privateKey: jwk.d };
}

test("VAPID: the RFC 8292 example verifies, and our token has its exact header and claims", async () => {
    const theirs = await verifyToken(RFC8292.token, RFC8292.publicKey);
    assert.equal(theirs.valid, true);

    const pair = await newVapidPair();
    const keys = await importVapidKeys(pair.publicKey, pair.privateKey);
    assert.equal(keys.publicKey, pair.publicKey);
    const token = await vapidToken(keys, RFC8292.audience, RFC8292.subject, RFC8292.expires);
    // Same bytes as the RFC's up to the signature, which is random by design.
    assert.equal(token.split(".").slice(0, 2).join("."), RFC8292.token.split(".").slice(0, 2).join("."));
    const ours = await verifyToken(token, pair.publicKey);
    assert.equal(ours.valid, true);
    assert.deepEqual(ours.header, { typ: "JWT", alg: "ES256" });
    assert.deepEqual(ours.claims, { aud: RFC8292.audience, exp: RFC8292.expires, sub: RFC8292.subject });
    assert.equal(b64uDecode(token.split(".")[2]).length, 64);
    assert.equal((await verifyToken(token, RFC8292.publicKey)).valid, false);
    assert.equal(vapidAuthorization(token, keys.publicKey), `vapid t=${token}, k=${pair.publicKey}`);
});

test("VAPID keys that do not go together are refused at once", async () => {
    const a = await newVapidPair();
    const b = await newVapidPair();
    await assert.rejects(importVapidKeys(a.publicKey, b.privateKey), /does not belong|not a P-256 key pair/);
    await assert.rejects(importVapidKeys(a.publicKey.slice(0, 20), a.privateKey), /65 bytes/);
    await assert.rejects(importVapidKeys(a.publicKey, "AAAA"), /32 bytes/);
    await assert.rejects(importVapidKeys("", a.privateKey), /65 bytes/);
});

test("what a push service's answer means", () => {
    assert.deepEqual(classify(201), { outcome: "ok" });
    assert.deepEqual(classify(200), { outcome: "ok" });
    assert.deepEqual(classify(410), { outcome: "gone" });
    assert.deepEqual(classify(404), { outcome: "gone" });
    assert.deepEqual(classify(429, "120"), { outcome: "retry", retryAfter: 120 });
    assert.deepEqual(classify(503), { outcome: "retry", retryAfter: null });
    assert.deepEqual(classify(429, "Wed, 21 Oct 2026 07:28:00 GMT"), { outcome: "retry", retryAfter: null });
    for (const status of [400, 401, 403, 413, 301]) assert.deepEqual(classify(status), { outcome: "rejected" }, String(status));
});

test("a topic is 32 characters of the base64url alphabet, the same for the same text", async () => {
    const t = await topicFor("notifications:alice");
    assert.match(t, /^[A-Za-z0-9_-]{32}$/);
    assert.equal(t, await topicFor("notifications:alice"));
    assert.notEqual(t, await topicFor("notifications:bob"));
});

test("sendPush: the request a push service gets, and its answers", async () => {
    const browser = await crypto.subtle.generateKey(ECDH, true, ["deriveBits"]);
    const subscription = {
        endpoint: "https://push.example.net/wp/abc",
        p256dh: b64uEncode(await crypto.subtle.exportKey("raw", browser.publicKey)),
        auth: b64uEncode(crypto.getRandomValues(new Uint8Array(16))),
    };
    const real = globalThis.fetch;
    let seen = null;
    let answer = () => new Response(null, { status: 201 });
    globalThis.fetch = async (url, init) => { seen = { url, init }; return answer(); };
    try {
        const ok = await sendPush(subscription, text("hello"), { authorization: "vapid t=x, k=y", ttl: 3600, topic: "t".repeat(32), urgency: "normal" });
        assert.deepEqual(ok, { outcome: "ok", status: 201, detail: "" });
        assert.equal(seen.url, subscription.endpoint);
        assert.equal(seen.init.method, "POST");
        assert.equal(seen.init.headers["content-encoding"], "aes128gcm");
        assert.equal(seen.init.headers.ttl, "3600");
        assert.equal(seen.init.headers.urgency, "normal");
        assert.equal(seen.init.headers.topic, "t".repeat(32));
        assert.equal(seen.init.headers.authorization, "vapid t=x, k=y");
        const back = await decryptAsBrowser(seen.init.body, browser.privateKey, subscription.p256dh, subscription.auth);
        assert.equal(new TextDecoder().decode(back.plaintext), "hello");

        answer = () => new Response("gone", { status: 410 });
        assert.equal((await sendPush(subscription, text("x"), { authorization: "a" })).outcome, "gone");
        answer = () => new Response('{"reason":"BadJwtToken"}', { status: 403 });
        const rejected = await sendPush(subscription, text("x"), { authorization: "a" });
        assert.equal(rejected.outcome, "rejected");
        assert.match(rejected.detail, /BadJwtToken/);
        answer = () => new Response("slow down", { status: 429, headers: { "retry-after": "30" } });
        assert.deepEqual(await sendPush(subscription, text("x"), { authorization: "a" }), { outcome: "retry", retryAfter: 30, status: 429, detail: "slow down" });
        answer = () => { throw new TypeError("connection reset"); };
        const down = await sendPush(subscription, text("x"), { authorization: "a" });
        assert.equal(down.outcome, "retry");
        assert.equal(down.status, 0);
        // Keys that cannot encrypt anything: the subscription is void, nothing is sent.
        seen = null;
        const broken = await sendPush({ ...subscription, auth: "AAAA" }, text("x"), { authorization: "a" });
        assert.equal(broken.outcome, "gone");
        assert.equal(seen, null);
    } finally {
        globalThis.fetch = real;
    }
});
