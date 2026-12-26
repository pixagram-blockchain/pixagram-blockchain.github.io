// Answers /_og/…: the share images. card.js draws them, address.js says
// where they are; here the facts are collected from the chain, and the
// pictures and the font a card needs from the web.
//
// A card always comes back. What cannot be had is left out (an avatar, a
// cover, a rare script), and the card is then kept for an hour instead of a
// month; when it cannot be drawn at all, the answer leads to the plain
// picture, so a shared link never shows an empty box.

import { getPost, getAccount, listPosts, RpcError } from "../chain.js";
import { describeArtwork, describeAvatar, shownPicture } from "../image.js";
import { renderMarkdown } from "../markdown.js";
import { coverOf, plainPicture } from "../cover.js";
import { parseMeta, profileOf, displayNameOf, line, plainText, cleanTags, readingMinutes, isDeleted, isNsfw, isArtworkBody, optional, COMMUNITY_RE } from "../util.js";
import { parseCardPath, postCardPath, profileCardPath, profileArtworks, portalOf } from "./address.js";
import { artworkCard, postCard, profileCard } from "./card.js";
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

// ── The three cards ──────────────────────────────────────────────────────

const soft = (promise, lost) => promise.catch((error) => { lost.push(String(error && error.message)); return null; });

async function authorFacts(env, name, account, lost) {
    if (!account) lost.push(`account ${name}`);
    const profile = account ? profileOf(account) : {};
    const avatar = describeAvatar(name, profile, env);
    return {
        account: name,
        name: displayNameOf(profile, name),
        avatar: avatar ? await soft(decodePicture(avatar.bytes), lost) : null,
    };
}

/**
 * @returns {Promise<null | {path: string, fallback?: string, plain?: boolean, draw?: (lost: string[]) => Promise<object>}>}
 *          path: where this card is now, or what is shown instead of one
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
                const [picture, author] = await Promise.all([decodePicture(art.bytes), authorFacts(env, account, stored, lost)]);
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
            const [picture, author] = await Promise.all([
                !cover ? null
                    : cover.svg ? soft(decodeGradient(cover.svg), lost)
                        : cover.bytes ? soft(decodePicture(cover.bytes), lost)
                            : coverPicture(site, cover.url, lost),
                authorFacts(env, account, stored, lost),
            ]);
            return postCard(await kit(await fontFor([title, author.name, section], lost)), {
                cover: picture, detail: !(cover && cover.svg), title, section, author,
                note: `${readingMinutes(plainText(post.body))} min read`,
            });
        },
    };
}

async function cardOfProfile(env, site, { account }) {
    const [stored, posts] = await Promise.all([getAccount(env, account), listPosts(env, "blog", account, { truncate: 240 }).catch(() => [])]);
    if (!stored) return null;
    const profile = profileOf(stored);
    const artworks = profileArtworks(posts, account);
    return {
        path: profileCardPath(account, profile, artworks),
        fallback: GENERIC,
        plain: !!describeAvatar(account, profile, env),
        draw: async (lost) => {
            const [author, ...pictures] = await Promise.all([
                authorFacts(env, account, stored, lost),
                ...artworks.map((permlink) => soft((async () => {
                    const art = describeArtwork(await getPost(env, account, permlink), env);
                    return art ? decodePicture(art.bytes) : null;
                })(), lost)),
            ]);
            const about = line(profile.about).slice(0, 220);
            return profileCard(await kit(await fontFor([author.name, about], lost)), { author, about, artworks: pictures.filter(Boolean) });
        },
    };
}

/** @returns {Promise<Response>} */
export async function handleCard(env, site, url) {
    const asked = parseCardPath(url.pathname);
    if (!asked) return notFound();

    let card;
    try {
        card = asked.permlink ? await cardOfPost(env, site, asked) : await cardOfProfile(env, site, asked);
    } catch (error) {
        if (error instanceof RpcError) return notFound();
        console.warn("[og] chain API:", error && error.message);
        return redirect(GENERIC, 0);
    }
    if (!card) return notFound();
    // An older version (the post was edited since), or nothing to draw.
    if (card.path !== url.pathname) return redirect(card.path, 300);

    try {
        const lost = [];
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
