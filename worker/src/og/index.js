// Answers /_og/…: the share images. card.js draws them, address.js says
// where they are; here the facts are collected from the chain, and the
// pictures and the font a card needs from the web.
//
// A card always comes back. What cannot be had is left out (an avatar, a
// cover, a rare script), and the card is then kept for an hour instead of a
// month; when it cannot be drawn at all, the answer leads to the plain
// picture, so a shared link never shows an empty box.

import { getPost, getAccount, getProfile, listPosts, isMissing } from "../chain.js";
import { describeArtwork, describeAvatar, describePicture, shownPicture } from "../image.js";
import { renderMarkdown } from "../markdown.js";
import { coverOf, plainPicture } from "../cover.js";
import { publishedBy } from "../sitemap.js";
import { createdNfts } from "../nfts.js";
import { parseMeta, profileOf, displayNameOf, line, plainText, cleanTags, readingMinutes, isDeleted, isNsfw, isArtworkBody, optional, COMMUNITY_RE } from "../util.js";
import { parseCardPath, postCardPath, profileCardPath, profileWorks, profileStats, portalOf, nftWorks, nftsCardPath } from "./address.js";
import { artworkCard, postCard, profileCard, nftsCard } from "./card.js";
import { kit, industry, decodePicture, decodeGradient, encodeCard } from "./engine.js";
import { extraFont, readFont } from "./type.js";

const GENERIC = "/og-image.jpg";

const redirect = (path, ttl) =>
    new Response(null, { status: 302, headers: { location: path, "cache-control": ttl ? `public, max-age=${ttl}` : "no-store" } });

const notFound = () =>
    new Response("Not found", { status: 404, headers: { "content-type": "text/plain; charset=utf-8", "cache-control": "public, max-age=60" } });

// ── From the web ─────────────────────────────────────────────────────────

const AGENT = "Mozilla/5.0 (compatible; PixagramPreview/1.0; +https://pixagram.com)";
const MAX_COVER_BYTES = 4_000_000;
const COVER_MS = 4000;
const FONT_MS = 1500;

async function download(address, signal) {
    const res = await fetch(address, { headers: { accept: "image/webp,image/png,image/jpeg,image/gif;q=0.9", "user-agent": AGENT }, signal });
    if (!res.ok || !res.body) throw new Error(`HTTP ${res.status}`);
    const parts = [];
    let size = 0;
    for await (const part of res.body) {
        size += part.length;
        if (size > MAX_COVER_BYTES) throw new Error("larger than 4 MB");
        parts.push(part);
    }
    const bytes = new Uint8Array(size);
    let at = 0;
    for (const part of parts) { bytes.set(part, at); at += part.length; }
    return bytes;
}

/**
 * An address an author wrote: a public web host, and not a share image. (A
 * post with its own card as its cover would have this Worker ask itself.)
 */
function fetchable(address) {
    let url;
    try { url = new URL(address); } catch { return false; }
    return url.protocol === "https:" && !url.port && !url.username && /\.[a-z]{2,}$/i.test(url.hostname)
        && !/(\/|%2f)_og(\/|%2f)/i.test(address);
}

/**
 * The picture itself, from its own host or through the site's image proxy,
 * whichever answers first: some hosts refuse one, some the other.
 *
 * @param {string[]} lost  what could not be had is added to it, here and below
 */
async function coverPicture(site, address, lost) {
    if (!fetchable(address)) return null;
    const stop = new AbortController();
    const signal = AbortSignal.any([stop.signal, AbortSignal.timeout(COVER_MS)]);
    const read = async (from) => decodePicture(await download(from, signal));
    try {
        return await Promise.any([
            read(address),
            ...(site.imageProxy ? [read(site.imageProxy + encodeURIComponent(address))] : []),
        ]);
    } catch (error) {
        lost.push(`cover ${address.slice(0, 120)}: ${(error.errors || [error]).map((e) => e && e.message).join(", ")}`);
        return null;
    } finally {
        stop.abort();
    }
}

/**
 * The characters of a title Industry has no letters for (Thai, Chinese,
 * Cyrillic…), as a font of a few kilobytes that holds just those.
 */
async function fontFor(texts, lost) {
    const { bold } = await industry();
    const need = extraFont(texts, bold);
    if (!need) return null;
    try {
        const signal = AbortSignal.timeout(FONT_MS);
        const sheet = await fetch(`https://fonts.googleapis.com/css2?family=${need.family.replace(/ /g, "+")}:wght@700&text=${encodeURIComponent(need.characters)}`, { signal });
        const address = /url\((https:\/\/fonts\.gstatic\.com\/[^)]+)\)\s*format\('truetype'\)/.exec(await sheet.text());
        if (!address) throw new Error("no TrueType file offered");
        const file = await fetch(address[1], { signal });
        if (!file.ok) throw new Error(`HTTP ${file.status}`);
        return readFont(new Uint8Array(await file.arrayBuffer()), need.family, 700);
    } catch (error) {
        lost.push(`${need.family}: ${error && error.message}`);
        return null;
    }
}

// ── The four cards ───────────────────────────────────────────────────────

const soft = (promise, lost) => promise.catch((error) => { lost.push(String(error && error.message)); return null; });

/** A picture out of a profile: written into it, as the app does, or at an address. */
async function profilePicture(site, value, lost) {
    const uri = typeof value === "string" ? value.trim() : "";
    const written = describePicture(uri, "", {});
    if (written) return soft(decodePicture(written.bytes), lost);
    return /^https:/i.test(uri) ? coverPicture(site, uri, lost) : null;
}

async function authorFacts(site, name, account, lost) {
    if (!account) lost.push(`account ${name}`);
    const profile = account ? profileOf(account) : {};
    return { account: name, name: displayNameOf(profile, name), avatar: await profilePicture(site, profile.profile_image, lost) };
}

/** The picture of a written post's cover (cover.js, coverOf), or null. */
const postCover = (site, cover, lost) =>
    (!cover ? null
        : cover.svg ? soft(decodeGradient(cover.svg), lost)
            : cover.bytes ? soft(decodePicture(cover.bytes), lost)
                : coverPicture(site, cover.url, lost));

/** Moderated away, deleted or adult: not on the page (render.js), so not in an image either. */
function isHidden(post, meta) {
    const stats = post.stats || {};
    return stats.gray === true || stats.hide === true || isDeleted(post, meta) || isNsfw(post, meta);
}

/**
 * @returns {Promise<null | {path: string, unsure?: string, fallback?: string, plain?: boolean, draw?: (lost: string[]) => Promise<object>}>}
 *          path: where this card is now, or what is shown instead of one
 *          unsure: what could not be read of the facts that make its address
 *          fallback: what is shown when it cannot be drawn
 *          plain: the page has a picture without text on it as well
 */
async function cardOfPost(env, site, { account, permlink }) {
    const [post, stored] = await Promise.all([getPost(env, account, permlink), optional(getAccount(env, account), null, 2000)]);
    if (!post || post.depth > 0) return null;
    const meta = parseMeta(post.json_metadata);
    if (isDeleted(post, meta)) return null;
    const stats = post.stats || {};
    // What the page does not show, its preview does not either (render.js).
    if (stats.gray === true || stats.hide === true || (isNsfw(post, meta) && !site.indexNsfw)) return { path: GENERIC };

    const title = line(post.title);
    if (isArtworkBody(post.body)) {
        const art = describeArtwork(post, env);
        if (!art) return { path: GENERIC };
        return {
            path: postCardPath(post),
            fallback: shownPicture(art).path,
            plain: true,
            draw: async (lost) => {
                const [picture, author] = await Promise.all([decodePicture(art.bytes), authorFacts(site, account, stored, lost)]);
                const tags = cleanTags(meta, String(post.category || "")).filter((tag) => !COMMUNITY_RE.test(tag)).slice(0, 5);
                return artworkCard(await kit(await fontFor([title, author.name], lost)), { picture, title, author, tags });
            },
        };
    }

    const { firstImage } = renderMarkdown(post.body, {});
    const cover = coverOf(meta, firstImage);
    return {
        path: postCardPath(post),
        fallback: GENERIC,
        plain: !!plainPicture(cover, firstImage),
        draw: async (lost) => {
            const section = portalOf(post);
            const [picture, author] = await Promise.all([postCover(site, cover, lost), authorFacts(site, account, stored, lost)]);
            return postCard(await kit(await fontFor([title, author.name, section], lost)), {
                cover: picture, detail: !(cover && cover.svg), title, section, author,
                note: `${readingMinutes(plainText(post.body))} min read`,
            });
        },
    };
}

async function cardOfProfile(env, site, { account }) {
    // The accounts the chain began with are not in the node's social index:
    // it says so, and they have no posts and no followers.
    const known = (promise, nothing) => promise.catch((error) => { if (isMissing(error)) return nothing; throw error; });
    const [stored, posts, summary, index] = await Promise.all([
        getAccount(env, account),
        optional(known(listPosts(env, "blog", account, { truncate: 240 }), []), null, 4000),
        optional(known(getProfile(env, account), {}), null, 2500),
        env.DB ? optional(publishedBy(env, account), null, 1500) : {},
    ]);
    if (!stored) return null;
    const profile = profileOf(stored);
    const works = profileWorks(posts, account, index && index.latest ? index : null);
    const stats = profileStats(works, { followers: Number(summary && summary.stats && summary.stats.followers) || 0, created: stored.created });
    const missing = [posts ? "" : "posts", summary ? "" : "followers", index ? "" : "index"].filter(Boolean);
    return {
        path: profileCardPath(account, profile, works, stats),
        unsure: missing.join(", "),
        fallback: GENERIC,
        plain: !!describeAvatar(account, profile, env),
        draw: async (lost) => {
            const whole = (permlink) => soft(getPost(env, account, permlink), lost);
            const artwork = async (permlink) => {
                const post = await whole(permlink);
                if (!post || isHidden(post, parseMeta(post.json_metadata))) return null;
                const art = describeArtwork(post, env);
                return art ? soft(decodePicture(art.bytes), lost) : null;
            };
            const text = async ({ permlink, title }) => {
                const post = await whole(permlink);
                if (!post) return { title, author: account, cover: null };
                const meta = parseMeta(post.json_metadata);
                if (isHidden(post, meta)) return null;
                return { title, author: account, cover: await postCover(site, coverOf(meta, renderMarkdown(post.body, {}).firstImage), lost) };
            };
            const [author, cover, artworks, written] = await Promise.all([
                authorFacts(site, account, stored, lost),
                profilePicture(site, profile.cover_image, lost),
                Promise.all(works.artworks.map(artwork)),
                Promise.all(works.written.map(text)),
            ]);
            const about = line(profile.about).slice(0, 220);
            const font = await fontFor([author.name, about, ...works.written.map((post) => post.title)], lost);
            return profileCard(await kit(font), {
                author, about, cover, stats, artworks: artworks.filter(Boolean), written: written.filter(Boolean),
            });
        },
    };
}

async function cardOfNfts(env, site, { account }) {
    const [stored, created] = await Promise.all([getAccount(env, account), optional(createdNfts(env, account), null, 4000)]);
    if (!stored) return null;
    const profile = profileOf(stored);
    const works = nftWorks(created, stored.created);
    return {
        path: nftsCardPath(account, profile, works),
        unsure: created ? "" : "NFTs",
        fallback: GENERIC,
        plain: !!describeAvatar(account, profile, env),
        draw: async (lost) => {
            // An artwork, or the cover of a text that was minted.
            const pictureOf = async ({ permlink, editions }) => {
                const post = await soft(getPost(env, account, permlink), lost);
                const meta = parseMeta(post && post.json_metadata);
                if (!post || isHidden(post, meta)) return null;
                const art = isArtworkBody(post.body) ? describeArtwork(post, env) : null;
                const picture = art ? await soft(decodePicture(art.bytes), lost)
                    : isArtworkBody(post.body) ? null
                        : await postCover(site, coverOf(meta, renderMarkdown(post.body, {}).firstImage), lost);
                return picture && { picture, editions };
            };
            const [author, cover, nfts] = await Promise.all([
                authorFacts(site, account, stored, lost),
                profilePicture(site, profile.cover_image, lost),
                Promise.all(works.nfts.map(pictureOf)),
            ]);
            return nftsCard(await kit(await fontFor([author.name], lost)), { author, cover, nfts: nfts.filter(Boolean), stats: works.stats });
        },
    };
}

/** @returns {Promise<Response>} */
export async function handleCard(env, site, url) {
    const asked = parseCardPath(url.pathname);
    if (!asked) return notFound();

    let card;
    try {
        card = asked.permlink ? await cardOfPost(env, site, asked)
            : asked.tab === "nfts" ? await cardOfNfts(env, site, asked) : await cardOfProfile(env, site, asked);
    } catch (error) {
        if (isMissing(error)) return notFound();
        console.warn("[og] chain API:", error && error.message);
        return redirect(GENERIC, 0);
    }
    if (!card) return notFound();
    // An older version (the post was edited since), or nothing to draw.
    // Not while part of the facts could not be read: the version made without
    // them would be wrong again a minute later.
    if (card.path !== url.pathname && !card.unsure) return redirect(card.path, 300);

    try {
        const lost = card.unsure ? [card.unsure] : [];
        const jpeg = await encodeCard(await card.draw(lost));
        if (lost.length) console.warn("[og] left out:", url.pathname, lost.join("; "));
        const headers = new Headers({
            "content-type": "image/jpeg",
            "content-length": String(jpeg.byteLength),
            // The address changes when the card does. One that lacks
            // something is drawn again before long: a host may be back.
            "cache-control": lost.length ? "public, max-age=3600" : "public, max-age=604800, s-maxage=2592000, immutable",
            "x-content-type-options": "nosniff",
            "access-control-allow-origin": "*",
            "cross-origin-resource-policy": "cross-origin",
        });
        // Search engines have the plain picture for their results, and prefer
        // one without text or logo (structured.js, webPage). Networks do not
        // read this header.
        if (card.plain) headers.set("x-robots-tag", "noindex");
        return new Response(jpeg, { status: 200, headers });
    } catch (error) {
        console.error("[og] not drawn:", url.pathname, error && error.stack || error);
        return redirect(card.fallback, 300);
    }
}
