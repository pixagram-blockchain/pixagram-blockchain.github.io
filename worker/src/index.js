// pixagram.com on Cloudflare Workers.
//
// The static build (index.html, /client, /src/fonts, /src/images…) is served
// by Workers static assets without running this script. The script runs only
// for an address that is not a file, which is every address of the app
// except the files themselves:
//
//   /pixelart/@author/permlink   a post       → its content, as HTML
//   /@account                    a profile    → who it is, its latest posts
//   /@account/nfts               its NFTs tab → the NFTs it created
//   /trending/, /trending/tag    a feed       → the list, as links
//   /portal-123456               a portal     → what it is about, its posts
//   /_art/@author/permlink.*     an artwork, as an image file (art.js)
//   /_avatar/@account.*          an account's avatar, the same way
//   /_og/<version>/…             the branded share image of a post, a profile
//                                or its NFTs tab, drawn here (og/)
//   /sitemap.xml, /sitemaps/*    the sitemap (sitemap.js)
//   /<32 hex digits>.txt         the key of the IndexNow notices, when it is
//                                that one (indexnow.js)
//   /client/<big file>           build files over the 25 MiB asset limit (R2)
//   /_push/*                     push notifications: subscribing a device and
//                                its settings (push/api.js). The cron trigger
//                                sends them (push/dispatch.js).
//
// For the four page kinds the Worker reads the chain API, writes the answer
// into index.html (shell.js) and answers 200; the app then starts on top of
// it as it always did. A post that does not exist is a real 404.

import { matchRoute, splitMeta, looksLikeFile } from "./routes.js";
import { buildPage, unavailablePage } from "./render.js";
import { writePage } from "./shell.js";
import { handleArt, isArtPath } from "./art.js";
import { handleCard } from "./og/index.js";
import { isCardPath } from "./og/address.js";
import { isKeyPath, keyFile } from "./indexnow.js";
import { handleSitemap, isSitemapPath, syncPosts, announcePosts } from "./sitemap.js";
import { isolate } from "./isolation.js";
import { handlePush, isPushPath } from "./push/api.js";
import { dispatchPush } from "./push/dispatch.js";

const DEFAULT_ORIGIN = "https://pixagram.com";
const DEFAULT_IMAGE_PROXY = "https://pixa-image-service.p1x4.workers.dev/?url=";

function siteOf(env) {
    const origin = String(env.SITE_ORIGIN || DEFAULT_ORIGIN).replace(/\/+$/, "");
    const proxy = env.IMAGE_PROXY_BASE === undefined ? DEFAULT_IMAGE_PROXY : String(env.IMAGE_PROXY_BASE || "");
    return {
        origin,
        host: new URL(origin).host,
        imageProxy: proxy || null,
        indexNsfw: String(env.INDEX_NSFW || "off").toLowerCase() === "on",
        cards: String(env.OG_CARDS || "on").toLowerCase() !== "off",
    };
}

const text = (status, body, headers = {}) =>
    new Response(body, { status, headers: { "content-type": "text/plain; charset=utf-8", ...headers } });

// ── Build files that are too large for static assets ─────────────────────

const BIG_TYPES = { wasm: "application/wasm", onnx: "application/octet-stream", bin: "application/octet-stream", js: "text/javascript; charset=utf-8", mjs: "text/javascript; charset=utf-8" };

// Only names webpack content-hashes ("/client/7159377c07b0033df76a.wasm") are
// looked up, so a made-up address never costs a bucket read.
const BIG_ASSET_PATH = /^\/client\/[0-9a-f]{16,64}(?:\.[a-z0-9]{1,8}){1,2}$/;

async function bigAsset(env, pathname) {
    if (!env.BIG_ASSETS || !BIG_ASSET_PATH.test(pathname)) return null;
    const object = await env.BIG_ASSETS.get(pathname.slice(1));
    if (!object) return null;
    const ext = pathname.slice(pathname.lastIndexOf(".") + 1).toLowerCase();
    return new Response(object.body, {
        status: 200,
        headers: {
            "content-type": BIG_TYPES[ext] || "application/octet-stream",
            "content-length": String(object.size),
            etag: object.httpEtag,
            // scripts/cf-assets.mjs only sends content-hashed files here.
            "cache-control": "public, max-age=31536000, immutable",
            "access-control-allow-origin": "*",
            "x-content-type-options": "nosniff",
        },
    });
}

// ── Pages ────────────────────────────────────────────────────────────────

async function shell(env, url) {
    const res = await env.ASSETS.fetch(new Request(new URL("/index.html", url.origin), { method: "GET" }));
    if (!res.ok) throw new Error(`index.html not in the asset store (HTTP ${res.status})`);
    return res;
}

// A page waits for the chain API. Past this budget the visitor gets the app
// without the server-written content rather than a blank tab; a crawler gets
// a 503 and comes back.
const PAGE_BUDGET_MS = 5000;

function withBudget(promise, ms) {
    let timer;
    const timeout = new Promise((_, reject) => { timer = setTimeout(() => reject(new Error(`no answer from the chain API in ${ms} ms`)), ms); });
    return Promise.race([promise, timeout]).finally(() => clearTimeout(timer));
}

/** @returns {Promise<{response: Response, ttl: number}>} ttl: seconds the page stays fresh */
async function pageResponse(env, site, url, route, onCanonicalHost) {
    let page;
    try {
        page = await withBudget(buildPage(env, site, route), Number(env.PAGE_BUDGET_MS) || PAGE_BUDGET_MS);
    } catch (error) {
        console.warn("[page] chain API:", error && error.message);
        page = unavailablePage(site);
    }

    const html = writePage(await shell(env, url), page);
    const headers = new Headers({
        "content-type": "text/html; charset=utf-8",
        "x-content-type-options": "nosniff",
        "referrer-policy": "strict-origin-when-cross-origin",
        "x-pxg-render": `${route.type}; body=${page.body ? "yes" : "no"}`,
    });
    // The content's language; <html lang> is the app's own (language.js).
    if (page.language) headers.set("content-language", page.language);
    if (page.status === 503) headers.set("retry-after", "60");
    // A preview host (workers.dev) must not compete with the real one.
    if (!onCanonicalHost) headers.set("x-robots-tag", "noindex");
    return { response: new Response(html.body, { status: page.status, headers }), ttl: page.status === 503 ? 0 : page.ttl };
}

// ── Edge cache ───────────────────────────────────────────────────────────

const CACHEABLE = new Set([200, 301, 302, 404, 410]);

/** Files (images, sitemaps): kept for as long as their own Cache-Control says. */
async function cached(ctx, key, produce) {
    const cache = caches.default;
    const hit = await cache.match(key);
    if (hit) {
        const res = new Response(hit.body, hit);
        res.headers.set("x-pxg-cache", "HIT");
        return res;
    }
    const res = await produce();
    const control = res.headers.get("cache-control") || "";
    if (CACHEABLE.has(res.status) && !/no-store|private/.test(control)) {
        ctx.waitUntil(cache.put(key, res.clone()).catch((error) => console.warn("[cache] put:", error && error.message)));
    }
    res.headers.set("x-pxg-cache", "MISS");
    return res;
}

// Pages are fresh for a few minutes (render.js, TTL) and then kept a day
// longer. In that day a request is answered at once with the kept copy while
// a new one is rendered in the background, so only the first visitor of a
// page waits for the chain API, and a short API outage is not seen at all.
const FRESH_UNTIL = "x-pxg-fresh-until";
const STALE_SECONDS = 86400;
// Browsers always ask again: the edge decides what is fresh, and a deploy is
// picked up at once.
const PAGE_CACHE_CONTROL = "public, max-age=0, must-revalidate";

function forVisitor(res, state) {
    const out = new Response(res.body, res);
    out.headers.delete(FRESH_UNTIL);
    out.headers.set("cache-control", out.status === 503 ? "no-store" : PAGE_CACHE_CONTROL);
    out.headers.set("x-pxg-cache", state);
    // Every page leaves cross-origin isolated (isolation.js). Set on the way
    // out, so a kept copy never decides it.
    isolate(out.headers);
    return out;
}

async function storePage(cache, key, response, ttl) {
    if (!(ttl > 0) || !CACHEABLE.has(response.status)) {
        await response.body?.cancel();
        return;
    }
    const keep = ttl + (response.status === 200 ? STALE_SECONDS : 0);
    const copy = new Response(response.body, response);
    copy.headers.set("cache-control", `public, s-maxage=${keep}`);
    copy.headers.set(FRESH_UNTIL, String(Date.now() + ttl * 1000));
    await cache.put(key, copy);
}

async function cachedPage(ctx, key, produce) {
    const cache = caches.default;
    const hit = await cache.match(key);
    if (hit) {
        const stale = Date.now() > (Number(hit.headers.get(FRESH_UNTIL)) || 0);
        if (stale) {
            ctx.waitUntil((async () => {
                const { response, ttl } = await produce();
                // An unreachable API (ttl 0) leaves the kept copy in place.
                await storePage(cache, key, response, ttl);
            })().catch((error) => console.warn("[cache] refresh:", error && error.message)));
        }
        return forVisitor(hit, stale ? "STALE" : "HIT");
    }
    const { response, ttl } = await produce();
    if (ttl > 0 && CACHEABLE.has(response.status)) {
        ctx.waitUntil(storePage(cache, key, response.clone(), ttl).catch((error) => console.warn("[cache] put:", error && error.message)));
    }
    return forVisitor(response, "MISS");
}

// ── Entry ────────────────────────────────────────────────────────────────

export default {
    async fetch(request, env, ctx) {
        const url = new URL(request.url);
        const site = siteOf(env);

        if (url.hostname === "www." + site.host) {
            return Response.redirect(`${site.origin}${url.pathname}${url.search}`, 301);
        }

        const pathname = url.pathname;

        // The app's and the service worker's calls about push notifications:
        // JSON in, JSON out, never cached. The only POSTs this script takes.
        if (isPushPath(pathname)) return handlePush(request, env, url, site);

        if (request.method !== "GET" && request.method !== "HEAD") {
            // The installed app's share target is answered by the service
            // worker. Without one (first launch), open the app instead of
            // failing: the share is lost, the visit is not.
            if (request.method === "POST" && /^\/share-target\/?$/.test(pathname)) {
                return Response.redirect(`${url.origin}/trending/`, 303);
            }
            return text(405, "Method not allowed", { allow: "GET, HEAD" });
        }

        // One cache entry per address: the query string never changes what
        // is rendered (the app reads it itself, in the browser).
        const key = new Request(`${url.origin}${pathname}`, { method: "GET" });
        const onCanonicalHost = url.host === site.host;

        try {
            if (isSitemapPath(pathname)) {
                return await cached(ctx, key, () => handleSitemap(env, site, pathname));
            }
            if (isArtPath(pathname)) {
                return await cached(ctx, key, () => handleArt(request, env, url));
            }
            if (isCardPath(pathname)) {
                return await cached(ctx, key, () => handleCard(env, site, url));
            }
            if (isKeyPath(pathname)) return await keyFile(env, pathname);

            // The landing page. With html_handling "none" the asset store
            // serves /index.html only under that name.
            if (pathname === "/") {
                // The browser's own headers go along, so an unchanged page
                // is answered 304 as it would be without this script.
                const res = await env.ASSETS.fetch(new Request(new URL("/index.html", url.origin), request));
                // On the 304 too: a browser adds a 304's headers to the copy
                // it kept.
                const headers = isolate(new Headers(res.headers));
                headers.set("x-pxg-render", "home; body=no");
                if (!onCanonicalHost) headers.set("x-robots-tag", "noindex");
                return new Response(res.body, { status: res.status, headers });
            }

            const route = matchRoute(pathname);

            if (route.type === "unknown") {
                if (pathname.startsWith("/client/")) {
                    const res = await cached(ctx, key, async () => (await bigAsset(env, pathname)) || text(404, "Not found", { "cache-control": "public, max-age=60" }));
                    // The headers every other file of the build gets from
                    // public/_headers: a script served from here may be a
                    // worker's. Set on the way out, because the edge keeps
                    // these files for a year: a copy it already holds must
                    // leave with today's headers too.
                    isolate(res.headers);
                    return res;
                }
                // A missing file is a plain 404, not the app.
                if (looksLikeFile(pathname) || pathname.startsWith("/src/") || pathname.startsWith("/.well-known/")) {
                    return text(404, "Not found", { "cache-control": "public, max-age=60" });
                }
            }

            // "/trending+settings" is "/trending" with an overlay the app
            // opens by itself: one rendered page, one cache entry. The
            // deployed version is part of the key, so a page rendered into an
            // older index.html is never served after a deploy.
            const version = (env.CF_VERSION_METADATA && env.CF_VERSION_METADATA.id) || "dev";
            const pageKey = new Request(`${url.origin}${splitMeta(pathname).path}?__v=${version}`, { method: "GET" });
            return await cachedPage(ctx, pageKey, () => pageResponse(env, site, url, route, onCanonicalHost));
        } catch (error) {
            console.error("[worker]", error && error.stack || error);
            // Last resort: the app itself, so a visitor is never left with an
            // error page because of this script.
            try {
                const res = await shell(env, url);
                return new Response(res.body, { status: 200, headers: isolate(new Headers({ "content-type": "text/html; charset=utf-8", "cache-control": "no-store", "x-robots-tag": "noindex", "x-pxg-render": "fallback" })) });
            } catch {
                return text(500, "Internal error", { "cache-control": "no-store" });
            }
        }
    },

    // One trigger, every five minutes (wrangler.jsonc), two jobs. Each is
    // waited for on its own: one failing or taking long is nothing to the
    // other.
    async scheduled(controller, env, ctx) {
        // Push notifications: every run (push/dispatch.js). Does nothing
        // until the VAPID keys are set.
        ctx.waitUntil(
            dispatchPush(env, siteOf(env).origin)
                .then((report) => { if (!report.skipped) console.log("[push] run", JSON.stringify(report)); })
                .catch((error) => console.error("[push] run failed:", error && error.stack || error)));

        // The post index: every ten minutes, as before the trigger was
        // shared. Taken in the first half of each ten-minute window, so it
        // keeps that rhythm whatever minutes the trigger fires on.
        const time = Number(controller && controller.scheduledTime) || Date.now();
        if (time % SITEMAP_EVERY_MS < SITEMAP_EVERY_MS / 2) {
            ctx.waitUntil(
                syncPosts(env)
                    .then((report) => console.log("[sitemap] sync", JSON.stringify(report)))
                    .catch((error) => console.error("[sitemap] sync failed:", error && error.stack || error))
                    // What the run found goes to the search engines at once.
                    .then(() => announcePosts(env, siteOf(env)))
                    .then((report) => { if (report.sent || report.error) console.log("[indexnow]", JSON.stringify(report)); })
                    .catch((error) => console.error("[indexnow] failed:", error && error.stack || error)));
        }
    },
};

const SITEMAP_EVERY_MS = 10 * 60_000;
