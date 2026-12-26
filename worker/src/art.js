// Pictures on chain, as files.
//
// A pixel-art post's body IS the picture ("data:image/webp;base64,…"), and an
// account's avatar is stored the same way in its profile. A data URI cannot
// be indexed by Google Images or named in structured data, so both are also
// served at an address of their own:
//
//   /_art/@author/permlink.webp        the bytes exactly as they are on chain
//   /_art/@author/permlink.large.png   the same pixels enlarged by a whole
//                                      factor to about 1200 px (ART_UPSCALE)
//   /_avatar/@account.webp             an avatar, and the same enlarged
//   /_avatar/@account.large.png
//
// "_art" and "_avatar" cannot collide with a post address: a tag never holds
// an underscore. These pictures carry no watermark: they are the artist's
// pixels, and what search engines index. The branded share image is og/.

import { getPost, getAccount, RpcError } from "./chain.js";
import { describeArtwork, describeAvatar, encodeScaledPng } from "./image.js";
import { decodeWebp } from "./webp.js";
import { parseMeta, profileOf, isDeleted, isNsfw } from "./util.js";

const ART_PATH = /^\/_art\/@([a-z0-9.\-]+)\/([a-z0-9.\-]+?)(\.large)?\.(webp|png|gif|jpg|avif)$/;
const AVATAR_PATH = /^\/_avatar\/@([a-z0-9.\-]+?)(\.large)?\.(webp|png|gif|jpg|avif)$/;

export const isArtPath = (pathname) => pathname.startsWith("/_art/") || pathname.startsWith("/_avatar/");

const plain = (status, text) =>
    new Response(text, { status, headers: { "content-type": "text/plain; charset=utf-8", "cache-control": "public, max-age=60" } });

const redirect = (path) =>
    new Response(null, { status: 302, headers: { location: path, "cache-control": "public, max-age=300" } });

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

/** The picture a path names, or null: { picture, name, noindex }. */
async function find(env, artwork, avatar) {
    if (avatar) {
        const account = await getAccount(env, avatar[1]);
        const picture = account && describeAvatar(account.name, profileOf(account), env);
        return picture ? { picture, name: account.name, noindex: false } : null;
    }
    const post = await getPost(env, artwork[1], artwork[2]);
    if (!post || post.depth > 0) return null;
    const meta = parseMeta(post.json_metadata);
    if (isDeleted(post, meta)) return null;
    const picture = describeArtwork(post, env);
    if (!picture) return null;
    const stats = post.stats || {};
    return { picture, name: post.permlink, noindex: isNsfw(post, meta) || stats.gray === true || stats.hide === true };
}

export async function handleArt(request, env, url) {
    const artwork = ART_PATH.exec(url.pathname);
    const avatar = artwork ? null : AVATAR_PATH.exec(url.pathname);
    if (!artwork && !avatar) return plain(404, "Not found");
    const [wantsLarge, ext] = artwork ? artwork.slice(3) : avatar.slice(2);

    let found;
    try {
        found = await find(env, artwork, avatar);
    } catch (error) {
        if (error instanceof RpcError) return plain(404, "Not found");
        return new Response("Chain API unavailable", { status: 503, headers: { "retry-after": "30", "cache-control": "no-store" } });
    }
    if (!found) return plain(404, "Not found");
    const { picture, name, noindex } = found;

    if (wantsLarge) {
        if (!picture.large) return redirect(picture.path);
        try {
            const image = await decodeWebp(picture.bytes);
            const png = await encodeScaledPng(image.data, image.width, image.height, picture.large.factor);
            return imageResponse(png.bytes, "image/png", `${name}.png`, noindex);
        } catch (error) {
            console.warn("[art] enlarging failed, serving the original:", error && error.message);
            return redirect(picture.path);
        }
    }

    if (ext !== picture.ext) return redirect(picture.path);
    return imageResponse(picture.bytes, picture.mime, `${name}.${picture.ext}`, noindex);
}
