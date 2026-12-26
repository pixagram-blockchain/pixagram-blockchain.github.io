// The WebP decoder: every artwork and avatar on chain is one. Shared by the
// enlarged pictures (art.js) and the share images (og/), so one instance of
// it lives in memory.

import decode, { init } from "@jsquash/webp/decode.js";
import WEBP_WASM from "@jsquash/webp/codec/dec/webp_dec.wasm";

let ready = null;

/**
 * @param {Uint8Array} bytes  a still WebP file (image.js, stillWebp, for an animated one)
 * @returns {Promise<{data: Uint8ClampedArray, width: number, height: number}>} RGBA
 */
export async function decodeWebp(bytes) {
    if (!ready) ready = init(WEBP_WASM);
    await ready;
    // decode() takes an ArrayBuffer; hand it exactly the picture's bytes.
    return decode(bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength));
}
