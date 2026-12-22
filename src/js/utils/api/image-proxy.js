/**
 * image-proxy.js
 * ---------------------------------------------------------------------------
 * The image proxy's address, and what goes behind it.
 *
 * Every picture the page shows from another host goes through the image proxy
 * (the pixa-image-service worker). Two reasons, and the second one is not
 * optional:
 *
 *   - the reader's browser never asks a host chosen by whoever wrote the post
 *     for anything, so that host learns nothing about the reader;
 *   - the page is cross-origin isolated (worker/src/isolation.js), and an
 *     isolated page only loads a picture from another host if the answer
 *     carries `Cross-Origin-Resource-Policy: cross-origin`. The proxy sends
 *     it; almost no other host does. A picture address used as it is, in an
 *     <img> or a CSS url(), shows nothing. See docs/CLOUDFLARE.md,
 *     "Cross-origin isolation".
 *
 * The sanitizer applies this to every <img> of a post or a comment
 * (makeImgTransform in sanitizer.js). throughImageProxy() is the same rule
 * for an address used outside sanitized HTML: the cover of a written post on
 * its card, a CSS background (utils/safeUrl.js), a picture in the editor.
 *
 * This file is on its own, away from sanitizer.js, because the first bundle
 * the page loads needs it (utils/safeUrl.js is in it) and must not bring the
 * sanitizer along. The sanitizer imports it, so there is one address.
 */

/**
 * Default image proxy prefix — the deployed pixa-image-service worker.
 * @type {string}
 */
export const DEFAULT_IMAGE_PROXY_BASE = 'https://pixa-image-service.p1x4.workers.dev/?url=';

/**
 * Base URL of the image proxy worker. Every non-base64 image is rewritten to
 * sit behind it, so the browser never fetches a third-party origin directly.
 *
 * Module-level rather than per-call because safeHTML() — the component-side
 * guard — has no access to the api instance and must apply the same rule.
 * Defaults to the deployed worker, so proxying is on even if nothing calls
 * setImageProxyBase(); pass null to that to turn it off.
 *
 * @type {string|null} null disables proxying (images are emitted direct).
 */
let IMAGE_PROXY_BASE = DEFAULT_IMAGE_PROXY_BASE;

/**
 * Configure the image proxy prefix.
 *
 * The whole prefix is yours, so either URL shape works:
 *   'https://img.example.com/?url='   → query style
 *   'https://img.example.com/p/'      → path style
 * The original URL is appended encodeURIComponent'd, so query strings and
 * fragments in the source URL survive intact.
 *
 * @param {string|null} base — prefix, or null/'' to disable proxying
 */
export function setImageProxyBase(base) {
    IMAGE_PROXY_BASE = (typeof base === 'string' && base) ? base : null;
}

/** @returns {string|null} the configured prefix */
export function getImageProxyBase() {
    return IMAGE_PROXY_BASE;
}

/**
 * A picture address as the page may load it.
 *
 *   `https://…` and `//…`  → behind the proxy. An address already behind it
 *                            is left alone, so this can be applied twice.
 *   anything else          → returned as it is: `data:` and `blob:` need no
 *                            proxy, and refusing the rest is the caller's
 *                            own guard's job (safeCssImageUrl, the sanitizer).
 *
 * It only changes where the picture is fetched from. Keep the address you
 * were given for everything else: what is saved, shared, linked or compared.
 *
 * @param {*} url
 * @returns {*} the address to load; `url` itself when nothing changes
 */
export function throughImageProxy(url) {
    const base = IMAGE_PROXY_BASE;
    if (!base || typeof url !== 'string' || !/^\s*(https:)?\/\//i.test(url)) return url;
    let src = url.trim();
    if (src.startsWith('//')) src = `https:${src}`;
    return src.startsWith(base) ? url : base + encodeURIComponent(src);
}

/**
 * The reverse: the address a proxied one stands for. For the one place that
 * reads an address back from what is shown — the editor, when a picture of
 * its own is pasted or dropped into it — so that the post keeps the address
 * its author gave and not the proxy's.
 *
 * @param {*} url
 * @returns {*} the address behind the proxy; `url` itself when it is not one
 */
export function fromImageProxy(url) {
    const base = IMAGE_PROXY_BASE;
    if (!base || typeof url !== 'string' || !url.startsWith(base)) return url;
    try {
        const behind = decodeURIComponent(url.slice(base.length));
        return /^https:\/\//i.test(behind) ? behind : url;
    } catch (e) {
        return url;
    }
}
