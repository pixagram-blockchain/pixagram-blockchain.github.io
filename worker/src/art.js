// Artworks as files.
//
// A pixel-art post's body IS the picture ("data:image/webp;base64,…", stored
// on chain). A data URI cannot be indexed by Google Images or used as a share
// preview, so the picture is also served at an address of its own:
//
//   /_art/@author/permlink.webp        the bytes exactly as they are on chain
//   /_art/@author/permlink.large.png   the same pixels enlarged by a whole
//                                      factor to about 1200 px (ART_UPSCALE)
//
// "_art" cannot collide with a post address: a tag never holds an underscore.

import decodeWebp, { init as initWebp } from "@jsquash/webp/decode.js";
import WEBP_WASM from "@jsquash/webp/codec/dec/webp_dec.wasm";

import { getPost, RpcError } from "./chain.js";
import { describeArtwork, encodeScaledPng } from "./image.js";
import { parseMeta, isDeleted, isNsfw } from "./util.js";

const ART_PATH = /^\/_art\/@([a-z0-9.\-]+)\/([a-z0-9.\-]+?)(\.large)?\.(webp|png|gif|jpg|avif)$/;

export const isArtPath = (pathname) => pathname.startsWith("/_art/");

let webpReady = null;
async function decode(bytes) {
    if (!webpReady) webpReady = initWebp(WEBP_WASM);
    await webpReady;
    // decode() takes an ArrayBuffer; hand it exactly the picture's bytes.
    return decodeWebp(bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength));
}

const plain = (status, text) =>
    new Response(text, { status, headers: { "content-type": "text/plain; charset=utf-8", "cache-control": "public, max-age=60" } });

function imageResponse(bytes, mime, filename, noindex) {
    const headers = new Headers({
        "content-type": mime,
        "content-length": String(bytes.byteLength),
        // Browsers keep it an hour, the edge a day: an artwork can be edited.
        "cache-control": "public, max-age=3600, s-maxage=86400",
        "content-disposition": `inline; filename="${filename.replace(/[^a-z0-9.\-]/gi, "_")}"`,
        "x-content-type-options": "nosniff",
        "access-control-allow-origin": "*",
        "cross-origin-resource-policy": "cross-origin",
    });
    if (noindex) headers.set("x-robots-tag", "noindex");
    return new Response(bytes, { status: 200, headers });
}

export async function handleArt(request, env, url) {
    const m = ART_PATH.exec(url.pathname);
    if (!m) return plain(404, "Not found");
    const [, author, permlink, wantsLarge, ext] = m;

    let post;
    try {
        post = await getPost(env, author, permlink);
    } catch (error) {
        if (error instanceof RpcError) return plain(404, "Not found");
        return new Response("Chain API unavailable", { status: 503, headers: { "retry-after": "30", "cache-control": "no-store" } });
    }
    if (!post || post.depth > 0) return plain(404, "Not found");

    const meta = parseMeta(post.json_metadata);
    if (isDeleted(post, meta)) return plain(404, "Not found");

    const art = describeArtwork(post, env);
    if (!art) return plain(404, "Not found");

    const stats = post.stats || {};
    const noindex = isNsfw(post, meta) || stats.gray === true || stats.hide === true;
    const redirect = (path) =>
        new Response(null, { status: 302, headers: { location: path, "cache-control": "public, max-age=300" } });

    if (wantsLarge) {
        if (!art.large) return redirect(art.path);
        try {
            const image = await decode(art.bytes);
            const png = await encodeScaledPng(image.data, image.width, image.height, art.large.factor);
            return imageResponse(png.bytes, "image/png", `${permlink}.png`, noindex);
        } catch (error) {
            console.warn("[art] enlarging failed, serving the original:", error && error.message);
            return redirect(art.path);
        }
    }

    if (ext !== art.ext) return redirect(art.path);
    return imageResponse(art.bytes, art.mime, `${permlink}.${art.ext}`, noindex);
}
