// Markdown → HTML for post bodies and artwork descriptions.
//
// micromark is safe by default: raw HTML in the source is escaped and unsafe
// link protocols are dropped, so its output needs no second sanitizer. Two
// passes then bring it in line with what the app shows (utils/api/sanitizer):
// images are https only and go through the image proxy, and links that leave
// the site are marked as user content.

import { micromark } from "micromark";
import { gfm, gfmHtml } from "micromark-extension-gfm";

const MAX_SOURCE_LENGTH = 200_000;

const decodeEntities = (s) =>
    s.replace(/&amp;/g, "&").replace(/&quot;/g, '"').replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&#39;/g, "'");
const encodeAttr = (s) =>
    s.replace(/&/g, "&amp;").replace(/"/g, "&quot;").replace(/</g, "&lt;").replace(/>/g, "&gt;");

// Posts written on other front ends sometimes carry HTML. Shown escaped it
// would be noise, so the common layout tags are taken out before rendering
// and images and line breaks are turned into their Markdown form.
const LAYOUT_TAGS = /<\/?(?:div|p|center|span|font|small|big|b|i|u|s|strong|em|strike|del|ins|sup|sub|table|thead|tbody|tfoot|tr|td|th|ul|ol|li|hr|blockquote|h[1-6]|a|details|summary|iframe|video|audio|source|figure|figcaption)\b[^>]{0,2000}>/gi;

function htmlToMarkdownish(source) {
    if (source.indexOf("<") < 0) return source;
    return source
        .replace(/<img\b[^>]{0,2000}?\bsrc\s*=\s*["']([^"']+)["'][^>]{0,2000}>/gi, (_, src) => `\n\n![](${src})\n\n`)
        .replace(/<br\s*\/?>/gi, "\n")
        .replace(LAYOUT_TAGS, "\n");
}

/**
 * @param {string} source
 * @param {{imageProxy?: string|null, siteOrigin?: string, pictures?: boolean}} options
 * @returns {{html: string, firstImage: string|null}}  firstImage is the first
 *          picture's original address (not proxied), for share previews
 */
export function renderMarkdown(source, options = {}) {
    const text = htmlToMarkdownish(String(source == null ? "" : source).slice(0, MAX_SOURCE_LENGTH));
    if (!text.trim()) return { html: "", firstImage: null };

    let html = micromark(text, { extensions: [gfm()], htmlExtensions: [gfmHtml()] });
    let firstImage = null;
    const proxy = options.imageProxy || "";
    const origin = options.siteOrigin || "";

    html = html.replace(/<img src="([^"]*)"([^>]*)>/g, (_, rawSrc, rest) => {
        let src = decodeEntities(rawSrc).trim();
        if (src.startsWith("//")) src = "https:" + src;
        if (!/^https:\/\/[^\s]+$/i.test(src)) return "";            // plaintext http, empty, anything else: dropped
        if (!firstImage) firstImage = src;
        if (options.pictures === false) return "";
        const shown = proxy && !src.startsWith(proxy) ? proxy + encodeURIComponent(src) : src;
        return `<img src="${encodeAttr(shown)}"${rest.replace(/\s*\/$/, "")} loading="lazy" decoding="async">`;
    });

    html = html.replace(/<a href="([^"]*)"/g, (whole, rawHref) => {
        const href = decodeEntities(rawHref);
        const internal = href.startsWith("/") && !href.startsWith("//")
            || href.startsWith("#")
            || (origin && (href === origin || href.startsWith(origin + "/")));
        return internal ? whole : `${whole} rel="nofollow ugc noopener"`;
    });

    // The page has one <h1>, the post's title.
    html = html.replace(/<(\/?)h1>/g, "<$1h2>");

    return { html, firstImage };
}
