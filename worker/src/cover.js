// The picture that stands for a written post.
//
// The app shows the cover an author declared in json_metadata.image (its own
// editor writes a gradient there, as an SVG; other front ends a list of
// addresses). Without one, the first picture of the text is used here.

import { base64ToBytes, parseDataUri } from "./image.js";

const SVG_URI = /^data:image\/svg\+xml;base64,([A-Za-z0-9+/=\s]+)$/i;
const MAX_SVG = 200_000;

/**
 * @param {object} meta             the post's json_metadata
 * @param {string|null} firstImage  the first picture in the text (markdown.js)
 * @returns {null | {url: string} | {svg: string} | {bytes: Uint8Array}}
 *          url: a picture on the web; svg: a gradient, nothing to index;
 *          bytes: a picture kept in the post itself
 */
export function coverOf(meta, firstImage) {
    const declared = Array.isArray(meta.image) ? meta.image[0] : meta.image;
    let address = typeof declared === "string" ? declared.trim() : "";
    if (address.startsWith("//")) address = "https:" + address;
    if (/^https:\/\/[^\s"'<>]+$/i.test(address)) return { url: address };

    const svg = address.length <= MAX_SVG && SVG_URI.exec(address);
    if (svg) {
        try { return { svg: new TextDecoder().decode(base64ToBytes(svg[1].replace(/\s+/g, ""))) }; } catch { /* not base64: as if there were none */ }
    }
    const raster = parseDataUri(address);
    if (raster) {
        try { return { bytes: base64ToBytes(raster.base64) }; } catch { /* as above */ }
    }
    return firstImage ? { url: firstImage } : null;
}

/**
 * The address of a picture that shows something, for search engines: the
 * cover when it is one, else the first picture of the text. null when the
 * post has neither; its share image is then the only one there is.
 */
export const plainPicture = (cover, firstImage) => (cover && cover.url) || firstImage || null;
