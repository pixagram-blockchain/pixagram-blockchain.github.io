// Who may subscribe a device for an account: whoever can sign for it.
//
// A subscription request carries a signature, made in the app with the
// account's posting key, over a few lines of text that say what is being
// asked: which site, which account, which device, when. The chain node
// checks it against the account's authority (chain.verifyPostingSignature),
// so no key and no list of keys is kept here.
//
// The text can never be mistaken for a transaction: a transaction is signed
// over the 32 bytes of the chain id followed by binary, and this is a few
// lines of ASCII that start with a sentence.
//
// The app's copy of proofMessage() is in src/js/utils/push.js. The two must
// produce the same bytes.

import { verifyPostingSignature, UpstreamError } from "../chain.js";

/** How old (or how far ahead, for a clock that runs fast) a proof may be. */
export const PROOF_WINDOW_SECONDS = 600;

/**
 * @param {object} what
 * @param {string} what.origin   the site, as the Worker sees it and tells the app (`site` of /_push/config)
 * @param {string} what.account
 * @param {string} what.device   the endpoint's SHA-256, hex (store.deviceId)
 * @param {number} what.time     seconds since 1970, from this server's clock (/_push/config)
 */
export function proofMessage({ origin, account, device, time }) {
    return [
        "Pixagram push notifications",
        "site: " + origin,
        "account: " + account,
        "device: " + device,
        "time: " + time,
    ].join("\n");
}

export async function sha256Hex(text) {
    const digest = new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(text)));
    let hex = "";
    for (const byte of digest) hex += byte.toString(16).padStart(2, "0");
    return hex;
}

const SIGNATURE = /^[0-9a-f]{130}$/;

/**
 * @param {object} proof  { origin, account, device, time, signature }
 * @param {number} now    ms
 * @returns {Promise<{ok: true} | {ok: false, status: number, error: string}>}
 */
export async function verifyProof(env, proof, now) {
    const time = Number(proof.time);
    if (!Number.isInteger(time) || Math.abs(now / 1000 - time) > PROOF_WINDOW_SECONDS) {
        return { ok: false, status: 400, error: "stale" };
    }
    const signature = String(proof.signature || "").toLowerCase();
    if (!SIGNATURE.test(signature)) return { ok: false, status: 400, error: "bad_signature" };

    const hash = await sha256Hex(proofMessage({ origin: proof.origin, account: proof.account, device: proof.device, time }));
    let valid;
    try {
        valid = await verifyPostingSignature(env, proof.account, hash, signature);
    } catch (error) {
        if (!(error instanceof UpstreamError)) throw error;
        console.warn("[push] proof not checked:", error.message);
        return { ok: false, status: 503, error: "unavailable" };
    }
    return valid ? { ok: true } : { ok: false, status: 403, error: "bad_signature" };
}
