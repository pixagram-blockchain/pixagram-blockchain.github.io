// Text on the share images: what a font can print, how wide it is, and how a
// title is broken into lines. Pure functions, no Workers APIs.
//
// The renderer (resvg) shapes the text itself; what it does not do is wrap
// it, or say beforehand that a character has no glyph. Both need only two
// tables of the font file: which character is which glyph (cmap) and how far
// each glyph advances (hmtx).

/**
 * @typedef {{bytes: Uint8Array, family: string, weight: number,
 *            has: (codePoint: number) => boolean, advance: (codePoint: number) => number}} Face
 *          advance: in ems
 */

/**
 * @param {Uint8Array} bytes  a TrueType font
 * @param {string} family     the name the renderer finds it by
 * @param {number} weight     400, 700…
 * @returns {Face}
 */
export function readFont(bytes, family, weight) {
    const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    const tables = {};
    for (let i = 0, n = view.getUint16(4); i < n; i++) {
        const at = 12 + i * 16;
        tables[String.fromCharCode(bytes[at], bytes[at + 1], bytes[at + 2], bytes[at + 3])] = view.getUint32(at + 8);
    }
    const unitsPerEm = view.getUint16(tables.head + 18) || 1000;
    const metrics = view.getUint16(tables.hhea + 34);
    const glyphs = new Map();

    const cmap = tables.cmap;
    for (let i = 0, n = view.getUint16(cmap + 2); i < n; i++) {
        const at = cmap + view.getUint32(cmap + 4 + i * 8 + 4);
        const format = view.getUint16(at);
        if (format === 4) {
            const segments = view.getUint16(at + 6) / 2;
            const ends = at + 14, starts = ends + segments * 2 + 2, deltas = starts + segments * 2, offsets = deltas + segments * 2;
            for (let s = 0; s < segments; s++) {
                const end = view.getUint16(ends + s * 2), start = view.getUint16(starts + s * 2);
                const delta = view.getUint16(deltas + s * 2), offset = view.getUint16(offsets + s * 2);
                for (let c = start; c <= end && c !== 0xffff; c++) {
                    let glyph;
                    if (offset === 0) glyph = (c + delta) & 0xffff;
                    else {
                        const g = offsets + s * 2 + offset + (c - start) * 2;
                        glyph = g + 1 < bytes.length ? view.getUint16(g) : 0;
                        if (glyph) glyph = (glyph + delta) & 0xffff;
                    }
                    if (glyph) glyphs.set(c, glyph);
                }
            }
        } else if (format === 12) {
            for (let g = 0, groups = view.getUint32(at + 12); g < groups; g++) {
                const o = at + 16 + g * 12;
                const start = view.getUint32(o), end = view.getUint32(o + 4), glyph = view.getUint32(o + 8);
                for (let c = start; c <= end && c - start < 0x10000; c++) glyphs.set(c, glyph + c - start);
            }
        }
    }

    return {
        bytes, family, weight,
        has: (c) => glyphs.has(c),
        advance: (c) => {
            const glyph = glyphs.get(c);
            if (glyph === undefined) return 0.6;
            return view.getUint16(tables.hmtx + Math.min(glyph, metrics - 1) * 4) / unitsPerEm;
        },
    };
}

/**
 * A font file with another weight written into it. Both Industry files say
 * they are "Industry", weight 400, so the renderer could not tell the bold
 * one from the other.
 */
export function withWeight(file, weight) {
    const bytes = new Uint8Array(file).slice();
    const view = new DataView(bytes.buffer);
    for (let i = 0, n = view.getUint16(4); i < n; i++) {
        const at = 12 + i * 16;
        if (view.getUint32(at) === 0x4f532f32) view.setUint16(view.getUint32(at + 8) + 4, weight); // "OS/2"
    }
    return bytes;
}

/** Width of `text` at `size` pixels. */
export function measure(text, face, size) {
    let ems = 0;
    for (const ch of text) ems += face.advance(ch.codePointAt(0));
    return ems * size;
}

// ── Which characters are printed, and in which font ──────────────────────

// Pictographs, their variation marks, flags, keycaps. The network shows the
// title as text beside the picture, emoji included; here they would be empty
// boxes.
const EMOJI = /[\p{Extended_Pictographic}\p{Emoji_Modifier}\u{1F1E6}-\u{1F1FF}\u20e3\ufe0e\ufe0f]/gu;
// Zero-width characters and marks of writing direction: they print nothing.
const INVISIBLE = /[\u200b-\u200f\u202a-\u202e\u2060-\u206f\ufeff]/g;
// Thai and Lao "am" is a mark and a letter in one character. The renderer
// gives such a pair the width of one of them, and the next letter lands on
// top of it; written as two characters it is spaced right.
const THAI_AM = /([\u0e34-\u0e3a\u0e47-\u0e4e]*)\u0e33/g;
const LAO_AM = /([\u0eb4-\u0ebc\u0ec8-\u0ecd]*)\u0eb3/g;

/** One line of printable text: no emoji, no control characters, single spaces. */
export function printable(text) {
    return String(text == null ? "" : text).normalize("NFC")
        .replace(EMOJI, " ").replace(INVISIBLE, "").replace(/[\s\p{Cc}]+/gu, " ").trim()
        .replace(THAI_AM, "\u0e4d$1\u0e32").replace(LAO_AM, "\u0ecd$1\u0eb2");
}

/** Whether `face` has a glyph for every character of `text`. */
export function covers(text, face) {
    for (const ch of text) if (ch !== " " && !face.has(ch.codePointAt(0))) return false;
    return true;
}

/** `text` without the characters `face` cannot print; "" when that takes most of its letters away. */
function reduced(text, face) {
    let kept = "", letters = 0, lost = 0;
    for (const ch of text) {
        const letter = /[\p{L}\p{N}]/u.test(ch);
        if (letter) letters++;
        if (ch === " " || face.has(ch.codePointAt(0))) kept += ch;
        else if (letter) lost++;
    }
    return lost * 3 > letters ? "" : kept.replace(/\s+/g, " ").trim();
}

/**
 * What can be printed of `value`, and in which face: the first one that has
 * every character, else the first one without the characters it lacks.
 *
 * @param {Array<Face|null>} faces  in order of preference
 * @returns {null | {text: string, face: Face}}
 */
export function setIn(value, faces) {
    const text = printable(value);
    const usable = faces.filter(Boolean);
    if (!text || !usable.length) return null;
    const face = usable.find((f) => covers(text, f));
    if (face) return { text, face };
    const rest = reduced(text, usable[0]);
    return rest ? { text: rest, face: usable[0] } : null;
}

// The Noto family that prints what Industry cannot, by script. The scripts
// of India, Burma and Cambodia are missing on purpose: the renderer overlaps
// their letters (see "am" above, without the way around it), and a title set
// wrong is worse than the plain one a card falls back to.
const FAMILIES = [
    [/[\p{Script=Hiragana}\p{Script=Katakana}]/u, "Noto Sans JP"],
    [/\p{Script=Hangul}/u, "Noto Sans KR"],
    [/\p{Script=Han}/u, "Noto Sans SC"],
    [/\p{Script=Thai}/u, "Noto Sans Thai"],
    [/\p{Script=Lao}/u, "Noto Sans Lao"],
    [/\p{Script=Arabic}/u, "Noto Sans Arabic"],
    [/\p{Script=Hebrew}/u, "Noto Sans Hebrew"],
    [/\p{Script=Armenian}/u, "Noto Sans Armenian"],
    [/\p{Script=Georgian}/u, "Noto Sans Georgian"],
    [/[\p{Script=Cyrillic}\p{Script=Greek}\p{Script=Latin}]/u, "Noto Sans"],
];

/**
 * The font to fetch so that `texts` can be printed, and the characters it is
 * needed for (all those of the texts Industry cannot print: a line is set in
 * one font). null when Industry is enough, or nothing would help.
 *
 * @returns {null | {family: string, characters: string}}
 */
export function extraFont(texts, face) {
    const short = texts.map(printable).filter((text) => text && !covers(text, face));
    const lacking = [...new Set(short.join(""))].filter((ch) => ch !== " " && !face.has(ch.codePointAt(0))).join("");
    const family = FAMILIES.find(([script]) => script.test(lacking));
    if (!family) return null;
    return { family: family[1], characters: [...new Set(short.join("") + "…")].filter((ch) => ch !== " ").join("") };
}

// ── Lines ────────────────────────────────────────────────────────────────

// The scripts written without spaces: a line may end inside a run of them.
const UNSPACED = /[\p{Script=Thai}\p{Script=Lao}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Han}]/u;

function pieces(text) {
    const out = [];
    for (const word of text.split(" ")) {
        if (!word) continue;
        if (!UNSPACED.test(word)) { out.push({ text: word, spaced: true }); continue; }
        const parts = [...new Intl.Segmenter(undefined, { granularity: "word" }).segment(word)].map((s) => s.segment);
        // A mark never starts a line, and closing punctuation does not either.
        const joined = [];
        for (const part of parts) {
            if (joined.length && /^[\p{M}\p{P}]/u.test(part)) joined[joined.length - 1] += part;
            else joined.push(part);
        }
        joined.forEach((part, i) => out.push({ text: part, spaced: i === 0 }));
    }
    return out;
}

function wrap(parts, face, size, width) {
    const lines = [];
    let line = "";
    for (const part of parts) {
        const longer = line ? line + (part.spaced ? " " : "") + part.text : part.text;
        if (!line || measure(longer, face, size) <= width) line = longer;
        else { lines.push(line); line = part.text; }
    }
    if (line) lines.push(line);
    return lines;
}

/** `text` cut to `width`, with an ellipsis when something was cut. */
export function clip(text, face, size, width) {
    if (measure(text, face, size) <= width) return text;
    const chars = [...text];
    while (chars.length && measure(chars.join("").trimEnd() + "…", face, size) > width) chars.pop();
    return chars.join("").replace(/[\s.,;:!?\-–—]+$/, "") + "…";
}

// From one baseline to the next, and from the first one up to the top of a
// capital, in ems.
export const LEADING = 1.1;
export const CAPITAL = 0.72;

/** From the top of the first line to the last baseline. */
export const heightOf = ({ size, lines }) => size * (CAPITAL + (lines.length - 1) * LEADING);

/**
 * The largest of `sizes` at which `text` fits in `maxLines` lines of `width`
 * pixels, no more than `maxHeight` high, and those lines. At the smallest
 * size the last line is cut.
 *
 * @returns {{face: Face, size: number, lines: string[]}}
 */
export function fit({ text, face }, { width, maxLines, sizes, maxHeight = Infinity }) {
    const parts = pieces(text);
    for (const size of sizes) {
        const block = { face, size, lines: wrap(parts, face, size, width) };
        if (block.lines.length <= maxLines && heightOf(block) <= maxHeight
            && block.lines.every((line) => measure(line, face, size) <= width)) return block;
    }
    const size = sizes[sizes.length - 1];
    const lines = wrap(parts, face, size, width);
    const kept = lines.slice(0, maxLines);
    if (lines.length > maxLines) kept[maxLines - 1] += " " + lines[maxLines];
    return { face, size, lines: kept.map((line) => clip(line, face, size, width)) };
}
