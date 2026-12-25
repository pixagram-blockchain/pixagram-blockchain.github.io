// ═════════════════════════════════════════════════════════════════════════════
// utils/postHistory.js — the edit history of a post or a comment
// ═════════════════════════════════════════════════════════════════════════════
// A post or a comment is edited by sending it again: same author, same
// permlink, another title, body or json_metadata. The chain keeps the latest
// state only; the indexer (Pixamind) records every one of them, and
// api.content.getPostHistory() reads them back: the creation, then each
// edit, oldest first. PostHistoryDialog shows them — who wants to know what an
// author changed after the votes came in can see it, the artwork included.
//
// What the pages, the menus and that dialog share is here:
//
//   edited    a post says when it was last touched (`last_update` from the
//             chain's own API, `updated` from the indexer's); it was edited
//             when that is later than its creation. historyFieldsOf() is what
//             a card keeps of a post to tell, isEdited() / editedAtOf() tell
//   body      what a version's body is: a picture (an artwork is one data
//             URI and nothing else), an erased artwork, a text, or nothing
//   details   what an edit changed in json_metadata, key by key:
//             metaChanges() names the tags added and removed, the switches
//             flipped, the texts and pictures replaced, and every other value
//
// No import, no DOM: the module also runs under Node, where
// worker/test/post-history.test.js exercises it.

// ── Times ──────────────────────────────────────────────────────────────────

/** Milliseconds of a chain time ("2026-12-24T14:19:57", UTC, no zone) or of a number; 0 when neither. */
const toMs = (value) => {
    if (typeof value === "number") return Number.isFinite(value) && value > 0 ? value : 0;
    if (typeof value !== "string" || !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}/.test(value)) return 0;
    const ms = Date.parse(/Z$|[+-]\d{2}:?\d{2}$/.test(value) ? value : value + "Z");
    return Number.isFinite(ms) && ms > 0 ? ms : 0;
};

const pick = (item, first, second) => (item[first] != null ? item[first] : item[second]);

/**
 * When a post or a comment was last edited, in ms; 0 when it never was, or
 * when what was handed in cannot tell. `item` is a post as the API returns it
 * (`created`, `last_update`), a card (`date`, `last_update`) or a comment of
 * the dialogs (`date`, `last_update`).
 *
 * An edit in the very block that created the post has the creation's time
 * and is not seen here; the history itself shows it.
 */
export const editedAtOf = (item) => {
    if (!item || typeof item !== "object") return 0;
    const created = toMs(pick(item, "created", "date"));
    const updated = toMs(pick(item, "last_update", "updated"));
    return created > 0 && updated > created ? updated : 0;
};

/** Whether a post or a comment was edited after it was published. */
export const isEdited = (item) => editedAtOf(item) > 0;

/**
 * What a card keeps of a post for the above. One definition for every page's
 * card: spread it into the card (`...historyFieldsOf(post)`), so the menu's
 * "Edit history" and the "Edited" mark of the dialogs read the same field
 * wherever the card was built.
 */
export const historyFieldsOf = (post) => ({
    last_update: post && typeof post === "object" ? toMs(pick(post, "last_update", "updated")) : 0,
});

const nameOf = (value) => String(
    typeof value === "string" ? value : (value && (value.username || value.name)) || ""
).replace(/^@+/, "").trim();

/** { author, permlink } of a post, a card or a comment; null when it names neither. */
export const historyRefOf = (item) => {
    if (!item || typeof item !== "object") return null;
    const author = nameOf(item.author) || nameOf(item.username);
    const permlink = typeof item.permlink === "string" ? item.permlink.trim() : "";
    return author && permlink ? { author, permlink } : null;
};

// ── Body ───────────────────────────────────────────────────────────────────

export const BODY = Object.freeze({
    PICTURE: "picture",   // an artwork: one image data URI and nothing else
    ERASED: "erased",     // "deleted": the artwork was erased (EditPostDialog)
    TEXT: "text",         // a blog post, a comment
    EMPTY: "empty",
});

/**
 * What a version's body is. The rule for a picture is the API's own
 * (detectContentType in pixaproxyapi): a data URI of an image, with no markup
 * and no line break. Whether the picture can be shown is another question,
 * which the sanitizer answers (inspectImageDataUri).
 */
export const bodyKindOf = (body) => {
    const text = typeof body === "string" ? body.trim() : "";
    if (text === "") return BODY.EMPTY;
    if (text === "deleted") return BODY.ERASED;
    if (text.startsWith("data:image/") && text.indexOf("<") === -1 && text.indexOf("\n") === -1) return BODY.PICTURE;
    return BODY.TEXT;
};

// A picture written into a text as a data URI: megabytes of base64 on one
// line. From 64 characters of base64 on; shorter ones are left as they are.
const DATA_URI = /data:([a-z]+\/[a-z0-9.+-]+)?(?:;[a-z0-9=-]+)*;base64,([A-Za-z0-9+/]{64,}={0,2})/gi;

/** FNV-1a, 32 bits, as 8 hex digits: enough to tell two pictures of one post apart. */
export const fingerprint = (text) => {
    let h = 0x811c9dc5;
    for (let i = 0; i < text.length; i++) {
        h ^= text.charCodeAt(i);
        h = Math.imul(h, 0x01000193);
    }
    return (h >>> 0).toString(16).padStart(8, "0");
};

/** "812 B", "35.6 kB", "1.2 MB" — a file's weight as a technical mark, the same in every language. */
export const weightOf = (bytes) => {
    const n = Math.max(0, Math.floor(Number(bytes) || 0));
    if (n < 1000) return n + " B";
    if (n < 1000000) return (n / 1000).toFixed(1) + " kB";
    return (n / 1000000).toFixed(1) + " MB";
};

/** The bytes a base64 text decodes to. */
export const base64Bytes = (base64) => {
    const text = String(base64 || "");
    const padding = text.endsWith("==") ? 2 : (text.endsWith("=") ? 1 : 0);
    return Math.max(0, Math.floor(text.length * 3 / 4) - padding);
};

/**
 * A text with each picture written into it as a data URI replaced by a short
 * mark: "⟦image/png · 35.6 kB · 1a2b3c4d⟧". The text can then be read and
 * compared (a megabyte of base64 is neither readable nor worth comparing
 * character by character), and the fingerprint at the end still tells one
 * picture from another: a picture that was replaced reads as a mark replaced.
 *
 * @param {string} text
 * @returns {{ text: string, pictures: number }}
 */
export const maskDataUris = (text) => {
    const source = typeof text === "string" ? text : "";
    if (source.indexOf(";base64,") === -1) return { text: source, pictures: 0 };
    let pictures = 0;
    const masked = source.replace(DATA_URI, (uri, mime, base64) => {
        pictures++;
        return "⟦" + (mime || "data").toLowerCase() + " · " + weightOf(base64Bytes(base64)) + " · " + fingerprint(uri) + "⟧";
    });
    return { text: masked, pictures };
};

// ── Details (json_metadata) ────────────────────────────────────────────────

/** A json_metadata string (or object) as a plain object; {} for anything else. */
export const parseMeta = (json) => {
    let meta = json;
    if (typeof meta === "string") {
        if (meta === "") return {};
        try { meta = JSON.parse(meta); } catch (e) { return {}; }
    }
    return meta && typeof meta === "object" && !Array.isArray(meta) ? meta : {};
};

const hasTag = (meta, tag) => Array.isArray(meta.tags)
    && meta.tags.some((t) => typeof t === "string" && t.toLowerCase() === tag);

/** true / false as a switch was written (true, "true", 1…), null when it was not. */
const switchOf = (value) => {
    if (value === true || value === "true" || value === 1) return true;
    if (value === false || value === "false" || value === 0) return false;
    return null;
};

/** Whether a version is labelled NSFW by its author: the switch, or the tag. */
export const isNsfwMeta = (json) => {
    const meta = parseMeta(json);
    return switchOf(meta.nsfw) === true || hasTag(meta, "nsfw");
};

/** Whether a version is marked deleted: the switch of EditPostDialog, or the tag older posts used. */
export const isDeletedMeta = (json) => {
    const meta = parseMeta(json);
    return switchOf(meta.deleted) === true || hasTag(meta, "deleted");
};

export const META = Object.freeze({
    LIST: "list",         // a list of words: { added, removed, reordered }
    SWITCH: "switch",     // on, off or not said: { before, after } — true, false or null
    TEXT: "text",         // a text: { before, after }
    PICTURE: "picture",   // a picture, or the address of one: { before, after }
    VALUE: "value",       // anything else: { before, after }, undefined when the key is absent
});

// The keys Pixagram writes, in the order the dialog lists them; the others
// follow, by name.
const KNOWN_KEYS = ["tags", "description", "nsfw", "oc", "ai", "image", "license", "deleted", "format", "app"];
const SWITCH_KEYS = new Set(["nsfw", "oc", "deleted"]);
// More than this many changes in one edit are counted, not listed.
export const META_CHANGES_MAX = 40;
// How deep a value is followed: a license is three levels down.
const META_DEPTH_MAX = 6;

const isObject = (v) => !!v && typeof v === "object" && !Array.isArray(v);
const isWord = (v) => typeof v === "string" || typeof v === "number" || typeof v === "boolean";
const isWordList = (v) => Array.isArray(v) && v.every(isWord);
const isPictureText = (v) => typeof v === "string" && /^data:image\//i.test(v);

/** Same value, whatever the order of an object's keys. */
const sameValue = (a, b) => {
    if (a === b) return true;
    if (Array.isArray(a) || Array.isArray(b)) {
        if (!Array.isArray(a) || !Array.isArray(b) || a.length !== b.length) return false;
        for (let i = 0; i < a.length; i++) if (!sameValue(a[i], b[i])) return false;
        return true;
    }
    if (isObject(a) && isObject(b)) {
        const keys = Object.keys(a);
        if (keys.length !== Object.keys(b).length) return false;
        for (const key of keys) {
            if (!Object.prototype.hasOwnProperty.call(b, key) || !sameValue(a[key], b[key])) return false;
        }
        return true;
    }
    return false;
};

/** What two lists of words do not share, each word counted as often as it is written. */
const listChange = (path, before, after) => {
    const left = before.map(String);
    const right = after.map(String);
    const spare = new Map();
    for (const word of left) spare.set(word, (spare.get(word) || 0) + 1);
    const added = [];
    for (const word of right) {
        const n = spare.get(word) || 0;
        if (n > 0) spare.set(word, n - 1);
        else added.push(word);
    }
    const removed = [];
    for (const word of left) {
        const n = spare.get(word) || 0;
        if (n > 0) { removed.push(word); spare.set(word, n - 1); }
    }
    const reordered = added.length === 0 && removed.length === 0 && left.some((word, i) => word !== right[i]);
    return { kind: META.LIST, path, added, removed, reordered };
};

/** The picture a post declares as its cover: `image`, or the first of a list of them. */
const coverOf = (value) => {
    if (typeof value === "string") return value;
    return Array.isArray(value) && typeof value[0] === "string" ? value[0] : "";
};

function collect(path, before, after, depth, out) {
    if (sameValue(before, after)) return;

    if (isObject(before) && isObject(after) && depth < META_DEPTH_MAX) {
        const keys = new Set([...Object.keys(before), ...Object.keys(after)]);
        for (const key of keys) {
            collect(path ? path + "." + key : key, before[key], after[key], depth + 1, out);
        }
        return;
    }
    if (isWordList(before === undefined ? [] : before) && isWordList(after === undefined ? [] : after)
        && (Array.isArray(before) || Array.isArray(after))) {
        const change = listChange(path, before || [], after || []);
        // No list and an empty one, 1 and "1": nothing a reader would see.
        if (change.added.length > 0 || change.removed.length > 0 || change.reordered) out.push(change);
        return;
    }
    const text = (v) => v === undefined || v === null || typeof v === "string";
    if (text(before) && text(after)) {
        const kind = isPictureText(before) || isPictureText(after) ? META.PICTURE : META.TEXT;
        out.push({ kind, path, before: before || "", after: after || "" });
        return;
    }
    out.push({ kind: META.VALUE, path, before, after });
}

/**
 * What an edit changed in json_metadata.
 *
 * Each change names its key by its path ("tags", "license.royaltyPercentage")
 * and is one of META's kinds. Keys are compared by value, so an edit that
 * only wrote the same metadata in another order changes nothing here — the
 * node says such an edit "changed json_metadata", and the caller says that
 * nothing it shows did.
 *
 * @param {string|object} beforeJson - json_metadata of the version before
 * @param {string|object} afterJson  - json_metadata of the version
 * @returns {{ changes: Array<object>, more: number }} `more`: changes beyond
 *          META_CHANGES_MAX, left out of `changes`
 */
export const metaChanges = (beforeJson, afterJson) => {
    const before = parseMeta(beforeJson);
    const after = parseMeta(afterJson);
    const found = [];

    const keys = new Set([...Object.keys(before), ...Object.keys(after)]);
    for (const key of keys) {
        const a = before[key];
        const b = after[key];
        if (sameValue(a, b)) continue;

        if (SWITCH_KEYS.has(key)) {
            const was = switchOf(a);
            const is = switchOf(b);
            // A switch written another way ("true" for true) did not move.
            if (was !== is) found.push({ kind: META.SWITCH, path: key, before: was, after: is });
            else if (was === null) collect(key, a, b, 1, found);
            continue;
        }
        if (key === "image") {
            const was = coverOf(a);
            const is = coverOf(b);
            if (was !== is) { found.push({ kind: META.PICTURE, path: key, before: was, after: is }); continue; }
            // The same cover: one address, or a list that starts with it, say
            // the same thing. What can still differ is the rest of a list.
            const listed = (v) => (typeof v === "string" ? (v === "" ? [] : [v]) : v);
            collect(key, listed(a), listed(b), 1, found);
            continue;
        }
        collect(key, a, b, 1, found);
    }

    const rank = (change) => {
        const top = change.path.split(".")[0];
        const at = KNOWN_KEYS.indexOf(top);
        return at === -1 ? KNOWN_KEYS.length : at;
    };
    found.sort((x, y) => rank(x) - rank(y) || (x.path < y.path ? -1 : x.path > y.path ? 1 : 0));

    return {
        changes: found.slice(0, META_CHANGES_MAX),
        more: Math.max(0, found.length - META_CHANGES_MAX),
    };
};

/**
 * What a version says of itself in json_metadata, for the "This version"
 * view: its tags, its description, the switches it sets, the app it was
 * written with, whether it declares a cover.
 */
export const metaSummaryOf = (json) => {
    const meta = parseMeta(json);
    return {
        tags: Array.isArray(meta.tags) ? meta.tags.filter((t) => typeof t === "string" && t !== "") : [],
        description: typeof meta.description === "string" ? meta.description : "",
        nsfw: isNsfwMeta(meta),
        oc: switchOf(meta.oc),
        ai: typeof meta.ai === "string" ? meta.ai.trim() : "",
        app: typeof meta.app === "string" ? meta.app : "",
        cover: coverOf(meta.image),
    };
};

// ── Versions ───────────────────────────────────────────────────────────────

export const FIELD = Object.freeze({ TITLE: "title", BODY: "body", META: "json_metadata" });

/**
 * The fields a version changed, as the indexer says: a list (empty for an
 * edit that changed nothing), or null when it cannot tell — the first version
 * recorded of a post that is older than the recording, whose state before is
 * not known.
 */
export const changedOf = (version) => (version && Array.isArray(version.changed) ? version.changed : null);

/** Whether the bodies of a version and of the one before are needed to show what it changed. */
export const needsBodies = (version) => {
    const changed = changedOf(version);
    return changed === null || changed.indexOf(FIELD.BODY) !== -1;
};
