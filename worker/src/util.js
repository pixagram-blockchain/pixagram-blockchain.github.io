// Small pure helpers shared by the renderers. No Workers APIs in here, so the
// unit tests run them under plain Node.

const ESCAPES = { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" };

/** Escapes text for an HTML text node or a double-quoted attribute. */
export function esc(value) {
    return String(value == null ? "" : value).replace(/[&<>"']/g, (c) => ESCAPES[c]);
}

/**
 * JSON for a <script type="application/ld+json"> block. "<" is written as a
 * unicode escape so chain data can never close the script element.
 */
export function jsonLd(value) {
    return JSON.stringify(value)
        .replace(/</g, "\\u003c")
        .replace(/\u2028/g, "\\u2028")
        .replace(/\u2029/g, "\\u2029");
}

/** Chain timestamps are UTC without a zone ("2026-12-18T20:14:00"). */
export function isoDate(chainTime) {
    const s = String(chainTime || "");
    if (!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}/.test(s)) return null;
    return /[zZ]|[+\-]\d{2}:?\d{2}$/.test(s) ? s : s.slice(0, 19) + "Z";
}

const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];

/** "Dec 18, 2026" — fixed format, no Intl, so every render is identical. */
export function humanDate(chainTime) {
    const iso = isoDate(chainTime);
    if (!iso) return "";
    const d = new Date(iso);
    if (isNaN(d)) return "";
    return `${MONTHS[d.getUTCMonth()]} ${d.getUTCDate()}, ${d.getUTCFullYear()}`;
}

/**
 * Markdown (or plain text) → one line of plain text, for meta descriptions
 * and list snippets. Not a renderer: it only removes the syntax a reader
 * would not want to see in a search result.
 */
export function plainText(source) {
    let s = String(source == null ? "" : source);
    if (!s) return "";
    s = s
        .replace(/```[\s\S]*?```/g, " ")                    // fenced code
        .replace(/!\[[^\]]*\]\([^)]*\)/g, " ")              // images: nothing to say in a line of text
        .replace(/\[([^\]]*)\]\([^)]*\)/g, "$1")            // links → text
        .replace(/<[^>]{0,2000}>/g, " ")                    // raw HTML tags
        .replace(/^\s{0,3}(#{1,6}|>+|[-*+]|\d+\.)\s+/gm, "") // heading / quote / list markers
        .replace(/^\s*([-*_]\s*){3,}$/gm, " ")              // rules
        .replace(/[*_~`]{1,3}/g, "")                        // emphasis marks
        .replace(/\|/g, " ")                                // table pipes
        .replace(/&nbsp;/g, " ")
        .replace(/\s+/g, " ")
        .trim();
    return s;
}

/** Cuts on a word boundary and adds an ellipsis when something was cut. */
export function truncate(text, max) {
    const s = String(text || "");
    if (s.length <= max) return s;
    const cut = s.slice(0, max - 1);
    const space = cut.lastIndexOf(" ");
    return (space > max * 0.6 ? cut.slice(0, space) : cut).replace(/[\s.,;:!?\-–—]+$/, "") + "…";
}

/** json_metadata arrives parsed (bridge) or as a string (condenser). */
export function parseMeta(raw) {
    if (raw && typeof raw === "object" && !Array.isArray(raw)) return raw;
    if (typeof raw !== "string" || !raw) return {};
    try {
        const parsed = JSON.parse(raw);
        return parsed && typeof parsed === "object" && !Array.isArray(parsed) ? parsed : {};
    } catch {
        return {};
    }
}

/** An account's profile fields (name, about, profile_image…), from the metadata the chain stores. */
export function profileOf(account) {
    for (const raw of [account && account.posting_json_metadata, account && account.json_metadata]) {
        const profile = parseMeta(raw).profile;
        if (profile && typeof profile === "object" && !Array.isArray(profile)) return profile;
    }
    return {};
}

/** Text from metadata an author controls: a string on one line, or "". */
export const line = (value) => (typeof value === "string" ? value.replace(/\s+/g, " ").trim() : "");

/** A display name, or "" when there is none or it only repeats the account's name. */
export function displayNameOf(profile, account) {
    const name = truncate(line(profile && profile.name), 60);
    return name.toLowerCase().replace(/^@/, "") === account ? "" : name;
}

const TAG_RE = /^[a-z0-9\-]{1,64}$/;

/** The tags a post can be listed under, as the feed route spells them. */
export function cleanTags(meta, category) {
    const out = [];
    const push = (t) => {
        const tag = typeof t === "string" ? t.trim().toLowerCase() : "";
        if (TAG_RE.test(tag) && !out.includes(tag)) out.push(tag);
    };
    if (category) push(category);
    if (Array.isArray(meta && meta.tags)) meta.tags.slice(0, 20).forEach(push);
    return out;
}

export const COMMUNITY_RE = /^portal-[0-9]+$/;

/** Mirrors isDeletedPost() in the app's utils/constants.js for raw chain posts. */
export function isDeleted(post, meta) {
    const tags = Array.isArray(meta.tags) ? meta.tags : [];
    if (tags.some((t) => typeof t === "string" && t.toLowerCase() === "deleted")) return true;
    if (meta.deleted === true || meta.deleted === "true" || meta.deleted === 1) return true;
    const body = typeof post.body === "string" ? post.body.trim() : "";
    return body === "deleted";
}

export function isNsfw(post, meta) {
    if (meta.nsfw === true || meta.nsfw === "true" || meta.nsfw === 1) return true;
    const tags = Array.isArray(meta.tags) ? meta.tags : [];
    return tags.some((t) => typeof t === "string" && t.toLowerCase() === "nsfw");
}

/**
 * Mirrors detectContentType() in pixaproxyapi.js: an artwork post's body is
 * one bare data URI. Works on a truncated body too (the first characters are
 * enough), which is what the sitemap crawler has.
 */
export function isArtworkBody(body) {
    if (typeof body !== "string") return false;
    const t = body.trimStart();
    return t.startsWith("data:image/") && !t.includes("<") && !t.includes("\n");
}

export function count(n, one, many) {
    const v = Number(n) || 0;
    return `${v.toLocaleString("en-US")} ${v === 1 ? one : many}`;
}

/** The reading time the app shows for a written post, from its plain text. */
export const readingMinutes = (text) => Math.max(1, Math.round((text ? text.split(/\s+/).length : 0) / 200));

/**
 * Something an answer is better with but does not wait long for: `fallback`
 * when it fails, or is not there within `ms`.
 */
export function optional(promise, fallback, ms = 1500) {
    let timer;
    const late = new Promise((resolve) => { timer = setTimeout(resolve, ms, fallback); });
    return Promise.race([promise.catch(() => fallback), late]).finally(() => clearTimeout(timer));
}

/**
 * The opening of a written post, for its description: the first paragraphs
 * in one line, without headings, captions, code and tables. All of the text
 * when it has no paragraph.
 */
export function opening(source) {
    const paragraphs = String(source || "")
        .replace(/```[\s\S]*?```/g, "\n\n")
        .replace(/<(h[1-6]|figcaption|table)\b[\s\S]*?<\/\1>/gi, "\n\n")
        .replace(/^\s{0,3}#{1,6}\s.*$/gm, "\n")
        .replace(/^\s*\|.*$/gm, "")
        .split(/\n\s*\n/)
        .map((paragraph) => paragraph.trim())
        .filter((paragraph) => !/^([*_])[^*_\n]+\1$/.test(paragraph))      // a line of italics: a caption or a note
        .map(plainText)
        .filter((paragraph) => /\p{L}/u.test(paragraph));
    let out = "";
    for (const paragraph of paragraphs) {
        if (out.length >= 220) break;
        out += (out ? " " : "") + paragraph;
    }
    return out || plainText(source);
}
