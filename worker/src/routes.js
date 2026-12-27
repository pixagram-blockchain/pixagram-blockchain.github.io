// The app's address grammar, server side.
//
// These expressions mirror PAGE_ROUTES, POST_URL_REGEX and splitMetaPath() in
// src/js/utils/constants.js. When a route changes there, change it here too:
// an address the app can open but this file does not know is answered with
// the plain app shell and a 404 status, which keeps it out of search results.

const META_SEPARATOR = /\+|%2b/i;

const SORTS = "created|hot|trending|promoted";
const COMMUNITY = new RegExp(`^\\/(portal-[0-9]+)(?:\\/(${SORTS}))?(\\/editor)?\\/?$`);
const FEED = new RegExp(`^\\/(${SORTS})(?:\\/([a-z0-9\\-]+))?\\/?$`);
const FEED_PERSONAL = /^\/feed(?:\/@[0-9a-z.\-]+)?\/?$/;
const PROFILE = /^\/@([a-z0-9.\-]+)(?:\/([a-z0-9\/\-]*))?$/;
const POST = /^\/([a-z0-9\-]+)\/@([a-z0-9.\-]+)\/([a-z0-9.\-]+)\/?$/;

/** "/trending+info-privacy" → { path: "/trending", meta: "info-privacy" }. */
export function splitMeta(pathname) {
    const p = String(pathname || "/");
    const m = META_SEPARATOR.exec(p);
    if (!m) return { path: p || "/", meta: "" };
    return { path: p.slice(0, m.index) || "/", meta: p.slice(m.index + m[0].length).replace(/\/+$/, "") };
}

/**
 * What an address is. `canonical` is the path search engines should keep for
 * it (null: decided later from chain data, or not indexable at all).
 *
 * @returns {{type: string, canonical?: string|null, [key: string]: any}}
 */
export function matchRoute(pathname) {
    let decoded = pathname;
    try { decoded = decodeURI(pathname); } catch { /* keep the raw path */ }
    const { path } = splitMeta(decoded);

    if (path === "/" || path === "") return { type: "home", canonical: "/" };

    let m = COMMUNITY.exec(path);
    if (m) {
        return {
            type: "community", name: m[1], sort: m[2] || "", editor: !!m[3],
            canonical: "/" + m[1],
        };
    }

    m = FEED.exec(path);
    if (m) {
        const sort = m[1], tag = m[2] || "";
        return { type: "feed", sort, tag, canonical: `/${sort}/${tag}` };
    }

    if (FEED_PERSONAL.test(path)) return { type: "feedpersonal", canonical: null };

    m = PROFILE.exec(path);
    if (m) {
        const tab = (m[2] || "").replace(/\/+$/, "");
        // The NFTs a person created are a page of their own (render.js,
        // nftsPage); every other tab is the profile.
        return { type: "profile", account: m[1], tab, canonical: "/@" + m[1] + (tab === "nfts" ? "/nfts" : "") };
    }

    m = POST.exec(path);
    if (m) return { type: "post", tag: m[1], author: m[2], permlink: m[3], canonical: null };

    return { type: "unknown", canonical: null };
}

/** True when the last path segment looks like a file ("/client/chunk_9.min.js"). */
export function looksLikeFile(pathname) {
    const last = pathname.slice(pathname.lastIndexOf("/") + 1);
    return /\.[a-z0-9]{1,8}$/i.test(last);
}
