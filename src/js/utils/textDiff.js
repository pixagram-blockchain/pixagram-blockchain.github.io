// ═════════════════════════════════════════════════════════════════════════════
// utils/textDiff.js — what changed between two versions of a text
// ═════════════════════════════════════════════════════════════════════════════
// The edit history of a post (PostHistoryDialog) shows what an edit changed:
// in a title, in a description, in the body of a blog post or a comment. That
// is prose, not code, so the result is made to be read inline — the words
// taken out struck through, the words put in highlighted, in the sentence
// where they stood — and not as two columns of lines.
//
//   diffWords(a, b)   two short texts (a title): the parts of one sentence
//   diffText(a, b)    two texts of any length: the lines that did not move,
//                     as they are, and between them the passages that changed,
//                     each one compared word by word
//
// Both return parts { op, text }: op is EQUAL (0), DELETE (-1, only in the old
// text) or INSERT (1, only in the new one). Reading the EQUAL and DELETE parts
// in order gives back the old text, EQUAL and INSERT the new one, character
// for character: nothing is dropped, trimmed or normalized, so a change of a
// single space is a part of its own.
//
// The comparison is Myers' algorithm (the shortest edit script), in its
// linear-space form: two searches, one from each end, that meet in the middle
// and split the problem in two. It runs on the page's thread while a dialog
// opens, so it works on a budget counted in steps, never in milliseconds: a
// comparison that would cost more — two long texts with almost nothing in
// common — stops searching and reports the rest as replaced, which is also
// what a reader would call it. Counted in steps, the same two texts give the
// same parts on every device.
//
// No import, no DOM: the module also runs under Node, where
// worker/test/post-history.test.js exercises it.

export const EQUAL = 0;
export const DELETE = -1;
export const INSERT = 1;

// Steps one comparison may take (a step is one diagonal extended, or one
// token matched). A few tens of milliseconds at worst; a thousand changed words fit.
const DEFAULT_BUDGET = 2000000;
// Texts above this many characters, both together, are not compared at all:
// diffText() answers `tooLarge` and the caller shows the two versions whole.
export const MAX_DIFF_CHARS = 600000;
// A passage whose two versions share less than this part of their characters
// is shown as one passage replaced by another: matching the few words they
// happen to have in common ("the", "a") only cuts both to pieces.
const MIN_SHARED = 0.2;
// …unless it is short: in a title, one word kept out of three is a real edit.
const MIN_SHARED_FROM_CHARS = 48;

// ── Tokens ──────────────────────────────────────────────────────────────────
// What counts as one unit of change. A run of spaces, a line break, a
// punctuation mark and a word are each one token; so is each character of a
// script written without spaces between words (Chinese, Japanese), where a
// "word" would otherwise be the whole sentence. Hangul is spaced: its words
// stay whole. Everything else — letters of any alphabet with their accents,
// digits, emoji — runs on until the next space or mark.
//
// Character classes rather than \p{…}: Firefox reads Unicode property escapes
// from 78 only, and the app is built for 74.
const MARKS = "!-\\/:-@\\[-`{-~\\u00a1-\\u00bf\\u2010-\\u2027\\u2030-\\u205e\\u3000-\\u303f\\uff01-\\uff0f\\uff1a-\\uff20\\uff3b-\\uff40\\uff5b-\\uff65";
const UNSPACED = "\\u3040-\\u30ff\\u3400-\\u4dbf\\u4e00-\\u9fff\\uf900-\\ufaff\\uff66-\\uff9f";
const WORD_TOKENS = new RegExp(
    "\\r?\\n|[^\\S\\n]+|[" + MARKS + "]|[" + UNSPACED + "]|[^\\s" + MARKS + UNSPACED + "]+", "g");

/** The tokens of a text, in order; joined, they are the text. */
export function tokenizeWords(text) {
    return String(text == null ? "" : text).match(WORD_TOKENS) || [];
}

/** The lines of a text, each with the line break that ends it; joined, they are the text. */
export function splitLines(text) {
    const s = String(text == null ? "" : text);
    if (s === "") return [];
    const lines = [];
    let from = 0;
    for (;;) {
        const at = s.indexOf("\n", from);
        if (at === -1) break;
        lines.push(s.slice(from, at + 1));
        from = at + 1;
    }
    if (from < s.length) lines.push(s.slice(from));
    return lines;
}

// ── Myers, on integers ──────────────────────────────────────────────────────
// Tokens are numbered first (the same token, the same number), so the search
// compares integers and never strings.

function numberTokens(a, b) {
    const ids = new Map();
    const number = (tokens) => {
        const out = new Int32Array(tokens.length);
        for (let i = 0; i < tokens.length; i++) {
            let id = ids.get(tokens[i]);
            if (id === undefined) { id = ids.size; ids.set(tokens[i], id); }
            out[i] = id;
        }
        return out;
    };
    return [number(a), number(b)];
}

/** Add a run to the script, joined to the previous one when it is of the same kind. */
function push(runs, op, count) {
    if (count <= 0) return;
    const last = runs.length - 2;
    if (last >= 0 && runs[last] === op) runs[last + 1] += count;
    else runs.push(op, count);
}

/** a[a0..a1) against b[b0..b1): what they start and end with alike, then the search between. */
function compare(a, a0, a1, b, b0, b1, runs, state) {
    let head = 0;
    while (a0 < a1 && b0 < b1 && a[a0] === b[b0]) { a0++; b0++; head++; }
    let tail = 0;
    while (a1 > a0 && b1 > b0 && a[a1 - 1] === b[b1 - 1]) { a1--; b1--; tail++; }
    state.budget -= head + tail;

    push(runs, EQUAL, head);
    if (a0 === a1) push(runs, INSERT, b1 - b0);
    else if (b0 === b1) push(runs, DELETE, a1 - a0);
    else bisect(a, a0, a1, b, b0, b1, runs, state);
    push(runs, EQUAL, tail);
}

/** Nothing in common was found (or looked for any longer): all of one replaced by all of the other. */
function replaced(a0, a1, b0, b1, runs) {
    push(runs, DELETE, a1 - a0);
    push(runs, INSERT, b1 - b0);
}

/**
 * The two searches met at (x, y), counted from (a0, b0): what comes before
 * and what comes after are compared on their own. A meeting point in a corner
 * would hand the whole problem back to itself; it cannot happen between two
 * texts that share neither their first nor their last token, and is answered
 * as a replacement rather than trusted not to.
 */
function split(a, a0, a1, b, b0, b1, x, y, runs, state) {
    if ((x === 0 && y === 0) || (x === a1 - a0 && y === b1 - b0)) { replaced(a0, a1, b0, b1, runs); return; }
    compare(a, a0, a0 + x, b, b0, b0 + y, runs, state);
    compare(a, a0 + x, a1, b, b0 + y, b1, runs, state);
}

/**
 * The middle of the shortest path from one text to the other: a search from
 * the start and one from the end, each a step further in turn, until they
 * overlap. Where they do, the two halves are compared on their own.
 */
function bisect(a, a0, a1, b, b0, b1, runs, state) {
    const n = a1 - a0;
    const m = b1 - b0;
    const maxD = Math.ceil((n + m) / 2);
    const offset = maxD;
    const size = 2 * maxD + 2;
    if (state.budget <= 0) { replaced(a0, a1, b0, b1, runs); return; }

    const v1 = new Int32Array(size).fill(-1);
    const v2 = new Int32Array(size).fill(-1);
    v1[offset + 1] = 0;
    v2[offset + 1] = 0;
    const delta = n - m;
    // With an odd difference of lengths the forward search is the one that
    // meets the other; with an even one, the backward search.
    const front = delta % 2 !== 0;
    let k1start = 0, k1end = 0, k2start = 0, k2end = 0;

    for (let d = 0; d < maxD; d++) {
        state.budget -= 2 * (d + 1);
        if (state.budget <= 0) break;

        // One step further from the start.
        for (let k1 = -d + k1start; k1 <= d - k1end; k1 += 2) {
            const k1o = offset + k1;
            let x1 = (k1 === -d || (k1 !== d && v1[k1o - 1] < v1[k1o + 1])) ? v1[k1o + 1] : v1[k1o - 1] + 1;
            let y1 = x1 - k1;
            const from = x1;
            while (x1 < n && y1 < m && a[a0 + x1] === b[b0 + y1]) { x1++; y1++; }
            state.budget -= x1 - from;
            v1[k1o] = x1;
            if (x1 > n) k1end += 2;            // off the right edge
            else if (y1 > m) k1start += 2;     // off the bottom edge
            else if (front) {
                const k2o = offset + delta - k1;
                if (k2o >= 0 && k2o < size && v2[k2o] !== -1) {
                    const x2 = n - v2[k2o];    // the other search, seen from the start
                    if (x1 >= x2) { split(a, a0, a1, b, b0, b1, x1, y1, runs, state); return; }
                }
            }
        }

        // One step further from the end.
        for (let k2 = -d + k2start; k2 <= d - k2end; k2 += 2) {
            const k2o = offset + k2;
            let x2 = (k2 === -d || (k2 !== d && v2[k2o - 1] < v2[k2o + 1])) ? v2[k2o + 1] : v2[k2o - 1] + 1;
            let y2 = x2 - k2;
            const from = x2;
            while (x2 < n && y2 < m && a[a1 - x2 - 1] === b[b1 - y2 - 1]) { x2++; y2++; }
            state.budget -= x2 - from;
            v2[k2o] = x2;
            if (x2 > n) k2end += 2;            // off the left edge
            else if (y2 > m) k2start += 2;     // off the top edge
            else if (!front) {
                const k1o = offset + delta - k2;
                if (k1o >= 0 && k1o < size && v1[k1o] !== -1) {
                    const x1 = v1[k1o];
                    const y1 = offset + x1 - k1o;
                    if (x1 >= n - x2) { split(a, a0, a1, b, b0, b1, x1, y1, runs, state); return; }
                }
            }
        }
    }
    replaced(a0, a1, b0, b1, runs);
}

/**
 * The edit script between two lists of tokens, as runs [op, count, op,
 * count, …]: `count` tokens alike in both, or only in `a`, or only in `b`.
 */
function diffTokens(a, b, state) {
    const [x, y] = numberTokens(a, b);
    const runs = [];
    compare(x, 0, x.length, y, 0, y.length, runs, state);
    return runs;
}

// ── Parts ───────────────────────────────────────────────────────────────────

/** Runs over two token lists → parts { op, text }, a DELETE always before the INSERT that replaces it. */
function partsOf(runs, a, b) {
    const parts = [];
    let i = 0;
    let j = 0;
    let removed = "";
    let added = "";
    const flush = () => {
        if (removed !== "") parts.push({ op: DELETE, text: removed });
        if (added !== "") parts.push({ op: INSERT, text: added });
        removed = "";
        added = "";
    };
    for (let r = 0; r < runs.length; r += 2) {
        const op = runs[r];
        const count = runs[r + 1];
        if (op === EQUAL) {
            flush();
            parts.push({ op: EQUAL, text: a.slice(i, i + count).join("") });
            i += count;
            j += count;
        } else if (op === DELETE) {
            removed += a.slice(i, i + count).join("");
            i += count;
        } else {
            added += b.slice(j, j + count).join("");
            j += count;
        }
    }
    flush();
    return parts;
}

const SPACES_ONLY = /^[^\S\n]+$/;

/**
 * Join the changes that only a space separates. "the quick fox" → "a slow
 * fox" matches the space between two changed words, which is true and reads
 * as [the][a] [quick][slow]: two edits where the author made one. The space
 * goes to both sides, and the passage reads [the quick][a slow].
 */
function joinAcrossSpaces(parts) {
    const out = [];
    let removed = "";
    let added = "";
    let open = false;   // a change is being collected
    const flush = () => {
        if (removed !== "") out.push({ op: DELETE, text: removed });
        if (added !== "") out.push({ op: INSERT, text: added });
        removed = "";
        added = "";
        open = false;
    };
    for (let i = 0; i < parts.length; i++) {
        const part = parts[i];
        if (part.op === DELETE) { removed += part.text; open = true; continue; }
        if (part.op === INSERT) { added += part.text; open = true; continue; }
        const next = parts[i + 1];
        if (open && next && next.op !== EQUAL && SPACES_ONLY.test(part.text)) {
            removed += part.text;
            added += part.text;
            continue;
        }
        flush();
        out.push(part);
    }
    flush();
    return out;
}

/** How many characters of the longer text the two have in common, 0 to 1. */
function sharedOf(parts, aLength, bLength) {
    let shared = 0;
    for (const part of parts) if (part.op === EQUAL) shared += part.text.length;
    const longer = Math.max(aLength, bLength);
    return longer === 0 ? 1 : shared / longer;
}

function wordParts(a, b, state) {
    if (a === b) return a === "" ? [] : [{ op: EQUAL, text: a }];
    if (a === "") return [{ op: INSERT, text: b }];
    if (b === "") return [{ op: DELETE, text: a }];
    const x = tokenizeWords(a);
    const y = tokenizeWords(b);
    const parts = joinAcrossSpaces(partsOf(diffTokens(x, y, state), x, y));
    if (Math.max(a.length, b.length) >= MIN_SHARED_FROM_CHARS && sharedOf(parts, a.length, b.length) < MIN_SHARED) {
        return [{ op: DELETE, text: a }, { op: INSERT, text: b }];
    }
    return parts;
}

/**
 * Two short texts, word by word.
 *
 * @param {string} a - the old text
 * @param {string} b - the new text
 * @param {{ budget?: number }} [options]
 * @returns {Array<{ op: number, text: string }>}
 */
export function diffWords(a, b, options) {
    const state = { budget: (options && options.budget) || DEFAULT_BUDGET };
    return wordParts(String(a == null ? "" : a), String(b == null ? "" : b), state);
}

/** The characters an edit took out and put in. */
export function countChanges(parts) {
    let added = 0;
    let removed = 0;
    for (const part of parts || []) {
        if (part.op === INSERT) added += part.text.length;
        else if (part.op === DELETE) removed += part.text.length;
    }
    return { added, removed };
}

/**
 * Two texts of any length.
 *
 * Lines are compared first, which is cheap and finds what did not move; each
 * passage that changed is then compared word by word. The answer is a list
 * of blocks, in the order of the text:
 *
 *   { type: "equal",  lines: [...] }   lines found in both, without their
 *                                      line breaks (a caller folds long runs)
 *   { type: "change", parts: [...] }   a passage that differs: the parts of
 *                                      diffWords(), over whole lines
 *
 * @param {string} a - the old text
 * @param {string} b - the new text
 * @param {{ budget?: number }} [options]
 * @returns {{ blocks: Array<object>, added: number, removed: number, identical: boolean, tooLarge: boolean }}
 *   `added` / `removed`: characters; `tooLarge`: the texts are over
 *   MAX_DIFF_CHARS together and were not compared (`blocks` is empty).
 */
export function diffText(a, b, options) {
    const oldText = String(a == null ? "" : a);
    const newText = String(b == null ? "" : b);
    if (oldText === newText) {
        return {
            blocks: oldText === "" ? [] : [{ type: "equal", lines: splitLines(oldText).map(stripBreak) }],
            added: 0, removed: 0, identical: true, tooLarge: false,
        };
    }
    if (oldText.length + newText.length > MAX_DIFF_CHARS) {
        return { blocks: [], added: 0, removed: 0, identical: false, tooLarge: true };
    }

    const state = { budget: (options && options.budget) || DEFAULT_BUDGET };
    const x = splitLines(oldText);
    const y = splitLines(newText);
    const runs = diffTokens(x, y, state);

    const blocks = [];
    let added = 0;
    let removed = 0;
    let i = 0;
    let j = 0;
    let before = "";
    let after = "";
    const flush = () => {
        if (before === "" && after === "") return;
        const parts = wordParts(before, after, state);
        const counts = countChanges(parts);
        added += counts.added;
        removed += counts.removed;
        blocks.push({ type: "change", parts });
        before = "";
        after = "";
    };
    for (let r = 0; r < runs.length; r += 2) {
        const op = runs[r];
        const count = runs[r + 1];
        if (op === EQUAL) {
            flush();
            blocks.push({ type: "equal", lines: x.slice(i, i + count).map(stripBreak) });
            i += count;
            j += count;
        } else if (op === DELETE) {
            before += x.slice(i, i + count).join("");
            i += count;
        } else {
            after += y.slice(j, j + count).join("");
            j += count;
        }
    }
    flush();
    return { blocks, added, removed, identical: false, tooLarge: false };
}

function stripBreak(line) {
    if (line.endsWith("\r\n")) return line.slice(0, -2);
    return line.endsWith("\n") ? line.slice(0, -1) : line;
}
