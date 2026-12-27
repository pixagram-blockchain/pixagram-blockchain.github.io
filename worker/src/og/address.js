// Where a share image is served, and when that address changes.
//
//   /_og/<version>/@author/permlink.jpg    an artwork or a written post
//   /_og/<version>/@account.jpg            a profile
//   /_og/<version>/nfts/@account.jpg       the NFTs tab of a profile
//
// Social networks keep a preview for as long as its address stays the same,
// some for good. So the address carries a version made of everything the card
// shows: an edited title, a new artwork on a profile or a new design is a new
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

const NFTS_CARD_PATH = /^\/_og\/([0-9a-f]{8})\/nfts\/@([a-z0-9.\-]+)\.jpg$/;

export const isCardPath = (pathname) => pathname.startsWith("/_og/");

/**
 * @returns {null | {version: string, account: string, permlink: string, tab?: "nfts"}}
 *          permlink: "" for a profile; tab: the tab of the profile, when it is not the profile itself
 */
export function parseCardPath(pathname) {
    const tab = NFTS_CARD_PATH.exec(pathname);
    if (tab) return { version: tab[1], account: tab[2], permlink: "", tab: "nfts" };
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

/** Raise it when the drawing of a profile changes, and only that. */
const PROFILE_DESIGN = 2;

const LIST_LENGTH = 20; // chain.js, listPosts
const MOST_ARTWORKS = 6;
const MOST_TEXTS = 3;

/**
 * What a profile card shows of what the account published, newest first: its
 * artworks, or its texts when it has none.
 *
 * @param {object[]} posts      its blog as listPosts returns it: reblogs are in it
 * @param {string} account
 * @param {object|null} index   sitemap.js, publishedBy()
 * @returns {{artworks: string[], written: {permlink: string, title: string, updated: string}[], total: {artworks: number, texts: number}|null}}
 *          total: how many there are, when that is known
 */
export function profileWorks(posts, account, index) {
    const own = (posts || []).filter((post) => {
        if (!post || post.author !== account || post.depth > 0 || !post.permlink) return false;
        const meta = parseMeta(post.json_metadata);
        return !isDeleted(post, meta) && !isNsfw(post, meta);
    });
    const artworks = own.filter((post) => isArtworkBody(post.body)).map((post) => post.permlink);
    // A list that is not full holds all there is. Else the index knows, unless
    // it has less than the list: then it is new and still being filled.
    const listed = { artworks: artworks.length, texts: own.length - artworks.length };
    const total = posts && posts.length < LIST_LENGTH ? listed
        : index && index.artworks + index.texts >= own.length ? { artworks: index.artworks, texts: index.texts } : null;
    // Many reblogs push the account's own artworks out of the list.
    for (const permlink of (index && index.latest) || []) if (!artworks.includes(permlink)) artworks.push(permlink);
    return {
        artworks: artworks.slice(0, MOST_ARTWORKS),
        written: artworks.length ? [] : own.slice(0, MOST_TEXTS)
            .map((post) => ({ permlink: post.permlink, title: line(post.title), updated: String(post.last_update || post.updated || "") })),
        total,
    };
}

const MONTHS = ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"];

/** 1234 → "1.2K", as the app writes it. */
const compact = (value) =>
    (value >= 1e6 ? (value / 1e6).toFixed(1) + "M" : value >= 1e3 ? (value / 1e3).toFixed(1) + "K" : String(value));

/**
 * The line under a profile card: "87 artworks", "15 followers", "since Nov
 * 2026". A number nobody has yet reason to be proud of is not in it.
 *
 * @param {object} works  profileWorks()
 * @param {{followers: number, created: string}} facts
 */
export function profileStats(works, { followers, created }) {
    const out = [];
    const { artworks, texts } = works.total || { artworks: 0, texts: 0 };
    if (artworks) out.push(`${compact(artworks)} ${artworks === 1 ? "artwork" : "artworks"}`);
    else if (texts) out.push(`${compact(texts)} ${texts === 1 ? "post" : "posts"}`);
    if (followers >= 10) out.push(`${compact(followers)} followers`);
    const since = /^(\d{4})-(\d{2})/.exec(String(created || ""));
    const month = since && MONTHS[since[2] - 1];
    if (month) out.push(out.length ? `since ${month.slice(0, 3)} ${since[1]}` : `On Pixagram since ${month} ${since[1]}`);
    return out;
}

/** Stands for a picture kept in a profile, without reading all of it. */
const sign = (value) => (typeof value === "string" ? [value.length, value.slice(-64)] : 0);

/**
 * @param {string} account
 * @param {object} profile   its profile fields (util.js, profileOf)
 * @param {object} works     profileWorks()
 * @param {string[]} stats   profileStats()
 */
export function profileCardPath(account, profile, works, stats) {
    const version = versionOf([
        PROFILE_DESIGN, displayNameOf(profile, account), line(profile.about), sign(profile.profile_image), sign(profile.cover_image),
        works.artworks, works.written.map((post) => [post.permlink, post.title, post.updated]), stats,
    ]);
    return `/_og/${version}/@${account}.jpg`;
}

/** Raise it when the drawing of the NFTs tab changes, and only that. */
const NFTS_DESIGN = 1;

/**
 * What the image of an NFTs tab shows of createdNfts() (nfts.js), newest
 * first, and the line under it: "12 NFTs", "48 editions".
 *
 * @param {object|null} created  null: could not be read
 * @param {string} since         when the account was made; said when it has no NFTs
 * @returns {{nfts: {permlink: string, editions: number}[], stats: string[]}}
 */
export function nftWorks(created, since) {
    if (!created) return { nfts: [], stats: [] };
    const shown = created.items.filter((item) => !item.nsfw);
    const total = created.all ? shown.length : created.total;
    if (!total) return { nfts: [], stats: profileStats({ total: null }, { followers: 0, created: since }) };
    // The editions of all of them, or nothing: a part would be a wrong number.
    const editions = created.all ? shown.reduce((sum, item) => sum + item.editions, 0) : 0;
    return {
        nfts: shown.slice(0, MOST_ARTWORKS).map(({ permlink, editions: count }) => ({ permlink, editions: count })),
        stats: [`${compact(total)} ${total === 1 ? "NFT" : "NFTs"}`, ...(editions ? [`${compact(editions)} ${editions === 1 ? "edition" : "editions"}`] : [])],
    };
}

/** @param {object} works  nftWorks() */
export function nftsCardPath(account, profile, works) {
    // A minted post cannot be edited: its address stands for all of it.
    const version = versionOf([
        "nfts", NFTS_DESIGN, displayNameOf(profile, account), sign(profile.profile_image), sign(profile.cover_image),
        works.nfts.map((nft) => [nft.permlink, nft.editions]), works.stats,
    ]);
    return `/_og/${version}/nfts/@${account}.jpg`;
}
