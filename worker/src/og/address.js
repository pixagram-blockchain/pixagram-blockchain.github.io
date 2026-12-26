// Where a share image is served, and when that address changes.
//
//   /_og/<version>/@author/permlink.jpg    an artwork or a written post
//   /_og/<version>/@account.jpg            a profile
//
// Social networks keep a preview for as long as its address stays the same,
// some for good. So the address carries a version made of everything the card
// shows: an edited title, a new avatar on a profile or a new design is a new
// address, and the next share shows it. An old address leads to the new one
// (og/index.js), so links shared before stay good.
//
// The pages (render.js) write these addresses and og/index.js answers them.
// Both make the version here, from the same chain data, or an address would
// redirect for ever.

import { COMMUNITY_RE, isArtworkBody, isDeleted, isNsfw, parseMeta, line, displayNameOf } from "../util.js";

/** Raise it when the drawing changes (card.js): every card gets a new address. */
const DESIGN = 1;

const CARD_PATH = /^\/_og\/([0-9a-f]{8})\/@([a-z0-9.\-]+?)(?:\/([a-z0-9.\-]+))?\.jpg$/;

export const isCardPath = (pathname) => pathname.startsWith("/_og/");

/** @returns {null | {version: string, account: string, permlink: string}} permlink: "" for a profile */
export function parseCardPath(pathname) {
    const m = CARD_PATH.exec(pathname);
    return m ? { version: m[1], account: m[2], permlink: m[3] || "" } : null;
}

/** Eight hexadecimal characters that stand for `values` (FNV-1a). */
function versionOf(values) {
    const text = JSON.stringify([DESIGN, ...values]);
    let h = 0x811c9dc5;
    for (let i = 0; i < text.length; i++) h = Math.imul(h ^ text.charCodeAt(i), 0x01000193);
    return (h >>> 0).toString(16).padStart(8, "0");
}

/** The portal a post is in, by its title, or "". */
export const portalOf = (post) =>
    (COMMUNITY_RE.test(String(post.category || "")) ? line(post.community_title) || String(post.category) : "");

/** Any edit of a post changes `updated`; votes and comments do not. */
export function postCardPath(post) {
    const version = versionOf([line(post.title), String(post.updated || post.created || ""), portalOf(post)]);
    return `/_og/${version}/@${post.author}/${post.permlink}.jpg`;
}

/** The artworks a profile card shows: the account's own, newest first, from its blog as listPosts returns it. */
export function profileArtworks(posts, account, limit = 6) {
    const out = [];
    for (const post of posts || []) {
        if (out.length >= limit) break;
        if (!post || post.author !== account || post.depth > 0 || !post.permlink || !isArtworkBody(post.body)) continue;
        const meta = parseMeta(post.json_metadata);
        if (!isDeleted(post, meta) && !isNsfw(post, meta)) out.push(post.permlink);
    }
    return out;
}

/**
 * @param {string} account
 * @param {object} profile      its profile fields (util.js, profileOf)
 * @param {string[]} artworks   profileArtworks()
 */
export function profileCardPath(account, profile, artworks) {
    const avatar = typeof profile.profile_image === "string" ? profile.profile_image : "";
    const version = versionOf([displayNameOf(profile, account), line(profile.about), avatar.length, avatar.slice(-64), artworks]);
    return `/_og/${version}/@${account}.jpg`;
}
