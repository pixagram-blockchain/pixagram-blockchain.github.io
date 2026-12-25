// The edit history of a post: src/js/utils/textDiff.js and
// src/js/utils/postHistory.js.
//
// They are the app's code, not the Worker's. They are tested here because
// this is the test run the deployment has (like upscale-threads.test.js), and
// because what they guard is worth a test: PostHistoryDialog shows readers
// what an author changed after the votes came in. A comparison that dropped a
// word, or called two different pictures the same, would misreport it.
//
// Both modules import nothing and touch no DOM, so they run here as they are.
import test from "node:test";
import assert from "node:assert/strict";
import { copyFileSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";

// The app's package.json names no module type, so Node would have to guess
// what a .js file of it is. A copy with the .mjs extension says it.
const dir = mkdtempSync(join(tmpdir(), "post-history-"));
const load = async (name) => {
    copyFileSync(new URL(`../../src/js/utils/${name}.js`, import.meta.url), join(dir, `${name}.mjs`));
    return import(pathToFileURL(join(dir, `${name}.mjs`)).href);
};
const diff = await load("textDiff");
const history = await load("postHistory");
test.after(() => rmSync(dir, { recursive: true, force: true }));

const { EQUAL, DELETE, INSERT } = diff;

// "kept [-taken out-]{+put in+}": a comparison on one line.
const shown = (parts) => parts.map((p) => (
    p.op === EQUAL ? p.text : p.op === DELETE ? `[-${p.text}-]` : `{+${p.text}+}`)).join("");
// One side of a comparison, read back: the old text (DELETE) or the new one (INSERT).
const side = (parts, op) => parts.filter((p) => p.op === EQUAL || p.op === op).map((p) => p.text).join("");

/** The old or the new text, read back from diffText()'s blocks, against the original. */
function readBack(result, original, op) {
    let at = 0;
    for (const block of result.blocks) {
        if (block.type === "equal") {
            for (const line of block.lines) {
                assert.ok(original.startsWith(line, at), `line ${JSON.stringify(line)} at ${at}`);
                at += line.length;
                if (original.startsWith("\r\n", at)) at += 2;
                else if (original[at] === "\n") at += 1;
            }
        } else {
            const text = side(block.parts, op);
            assert.ok(original.startsWith(text, at), `passage ${JSON.stringify(text.slice(0, 40))} at ${at}`);
            at += text.length;
        }
    }
    assert.equal(at, original.length);
}

// A generator with a seed: the same texts on every run.
function seeded(seed) {
    let s = seed >>> 0;
    return () => {
        s = (Math.imul(s, 1664525) + 1013904223) >>> 0;
        return s / 4294967296;
    };
}

// ── textDiff ─────────────────────────────────────────────────────────────────

test("tokens: joined, they are the text", () => {
    const text = "Hello, wörld!  It's 日本語のテスト 한국어 단어 😀👍 x_y\r\nnext\tline\n";
    const tokens = diff.tokenizeWords(text);
    assert.equal(tokens.join(""), text);
    // A word with its accents is one token; a run of spaces is one; a mark is one.
    assert.ok(tokens.includes("wörld") && tokens.includes("  ") && tokens.includes("!"));
    // Scripts written without spaces: one character, one token. Hangul is spaced.
    assert.ok(tokens.includes("日") && tokens.includes("語") && tokens.includes("テ"));
    assert.ok(tokens.includes("한국어") && tokens.includes("단어"));
    // A line break is a token of its own, CRLF included; an emoji is never cut in two.
    assert.ok(tokens.includes("\r\n") && tokens.includes("\n") && tokens.includes("😀👍"));
    assert.deepEqual(diff.tokenizeWords(""), []);
    assert.deepEqual(diff.tokenizeWords(null), []);
});

test("lines keep their line breaks", () => {
    assert.deepEqual(diff.splitLines("a\nb\r\n\nc"), ["a\n", "b\r\n", "\n", "c"]);
    assert.deepEqual(diff.splitLines("a\n"), ["a\n"]);
    assert.deepEqual(diff.splitLines(""), []);
});

test("a title: the word that changed, in its sentence", () => {
    assert.equal(shown(diff.diffWords("Mi pasó por La Fuente", "Mi paso por La Fuente")), "Mi [-pasó-]{+paso+} por La Fuente");
    assert.equal(shown(diff.diffWords("It reduce forced participation.", "It reduce forced participation. Please read carefully.")),
        "It reduce forced participation.{+ Please read carefully.+}");
    assert.equal(shown(diff.diffWords("Sang Pahlawan Hidup", "The Hero Of Life")), "[-Sang Pahlawan Hidup-]{+The Hero Of Life+}");
    // Two changed words a space apart are one edit, not two.
    assert.equal(shown(diff.diffWords("the quick brown fox", "a slow brown fox")), "[-the quick-]{+a slow+} brown fox");
    // A space alone is a change, and is reported.
    assert.equal(shown(diff.diffWords(" Pixa hardfork", "Pixa hardfork")), "[- -]Pixa hardfork");
});

test("a title: nothing, everything, nothing to compare", () => {
    assert.deepEqual(diff.diffWords("same", "same"), [{ op: EQUAL, text: "same" }]);
    assert.deepEqual(diff.diffWords("", ""), []);
    assert.deepEqual(diff.diffWords("", "new"), [{ op: INSERT, text: "new" }]);
    assert.deepEqual(diff.diffWords("old", ""), [{ op: DELETE, text: "old" }]);
    assert.deepEqual(diff.diffWords(null, undefined), []);
});

test("two unrelated texts are one passage replaced by another", () => {
    const a = "The quick brown fox jumps over the lazy dog near the bank of the river.";
    const b = "Pixel art is drawn one dot at a time, and every dot is a decision of its own.";
    const parts = diff.diffWords(a, b);
    assert.deepEqual(parts, [{ op: DELETE, text: a }, { op: INSERT, text: b }]);
});

test("a text: the lines that did not move, and the passages that changed", () => {
    const a = "one\ntwo\nthree\nfour\nfive\n";
    const b = "one\ntwo\nTHREE changed\nfour\nfive\nsix\n";
    const result = diff.diffText(a, b);
    assert.deepEqual(result.blocks.map((block) => block.type), ["equal", "change", "equal", "change"]);
    assert.deepEqual(result.blocks[0].lines, ["one", "two"]);
    assert.equal(shown(result.blocks[1].parts), "[-three-]{+THREE changed+}\n");
    assert.deepEqual(result.blocks[2].lines, ["four", "five"]);
    assert.equal(shown(result.blocks[3].parts), "{+six\n+}");
    assert.equal(result.identical, false);
    assert.equal(result.removed, 5);
    assert.equal(result.added, 13 + 4);
    readBack(result, a, DELETE);
    readBack(result, b, INSERT);
});

test("a text: identical, empty, too long", () => {
    const same = diff.diffText("a\nb", "a\nb");
    assert.equal(same.identical, true);
    assert.deepEqual(same.blocks, [{ type: "equal", lines: ["a", "b"] }]);
    assert.deepEqual(diff.diffText("", "").blocks, []);
    assert.equal(shown(diff.diffText("", "new\n").blocks[0].parts), "{+new\n+}");

    const long = "x".repeat(diff.MAX_DIFF_CHARS);
    const tooLarge = diff.diffText(long, long + "y");
    assert.equal(tooLarge.tooLarge, true);
    assert.deepEqual(tooLarge.blocks, []);
    // Identical texts are never "too long": there is nothing to compare.
    assert.equal(diff.diffText(long + "y", long + "y").tooLarge, false);
});

test("a change of line breaks alone is a change", () => {
    const result = diff.diffText("a\n\n\nb\n", "a\nb\n");
    assert.equal(result.identical, false);
    assert.equal(result.removed, 2);
    readBack(result, "a\n\n\nb\n", DELETE);
    readBack(result, "a\nb\n", INSERT);
});

test("whatever the edit, both texts can be read back from the comparison", () => {
    const random = seeded(20261225);
    const words = ["pixel", "art", "is", "drawn", "one", "dot", "at", "a", "time,", "the", "chain", "keeps", "it.", "NFT", "日本", "été", "😀"];
    const text = (n) => {
        let out = "";
        for (let i = 0; i < n; i++) {
            out += words[Math.floor(random() * words.length)];
            out += random() < 0.12 ? "\n" : random() < 0.05 ? "\n\n" : " ";
        }
        return out;
    };
    for (let round = 0; round < 60; round++) {
        const a = text(20 + Math.floor(random() * 300));
        // An edit: a few passages cut, a few written in.
        let b = a;
        for (let k = 0; k < 1 + Math.floor(random() * 6); k++) {
            const at = Math.floor(random() * b.length);
            b = random() < 0.5
                ? b.slice(0, at) + b.slice(at + Math.floor(random() * 40))
                : b.slice(0, at) + text(1 + Math.floor(random() * 12)) + b.slice(at);
        }
        const result = diff.diffText(a, b);
        readBack(result, a, DELETE);
        readBack(result, b, INSERT);
        const parts = diff.diffWords(a, b);
        assert.equal(side(parts, DELETE), a);
        assert.equal(side(parts, INSERT), b);
        const counts = diff.countChanges(parts);
        assert.equal(a.length - counts.removed, b.length - counts.added);
    }
});

test("a comparison that runs out of budget says replaced, and loses nothing", () => {
    const random = seeded(7);
    const text = () => Array.from({ length: 400 }, () => "w" + Math.floor(random() * 300)).join(" ");
    const a = text();
    const b = text();
    const cheap = diff.diffWords(a, b, { budget: 50 });
    assert.deepEqual(cheap, [{ op: DELETE, text: a }, { op: INSERT, text: b }]);
    // Counted in steps, not in time: the same answer on every run.
    assert.deepEqual(diff.diffWords(a, b, { budget: 20000 }), diff.diffWords(a, b, { budget: 20000 }));
    const result = diff.diffText(a + "\n" + a, b + "\n" + a, { budget: 50 });
    readBack(result, a + "\n" + a, DELETE);
    readBack(result, b + "\n" + a, INSERT);
});

// ── postHistory ──────────────────────────────────────────────────────────────

test("edited: the last update is later than the creation", () => {
    // A row of the chain's own API, of the indexer's, an entity, a card.
    assert.equal(history.isEdited({ created: "2026-12-24T14:16:06", last_update: "2026-12-24T14:19:57" }), true);
    assert.equal(history.isEdited({ created: "2026-12-24T14:16:06", updated: "2026-12-24T14:19:57" }), true);
    assert.equal(history.isEdited({ created: 1798121766000, last_update: 1798121997000 }), true);
    assert.equal(history.isEdited({ date: 1798121766000, last_update: 1798121997000 }), true);
    assert.equal(history.editedAtOf({ date: 1798121766000, last_update: 1798121997000 }), 1798121997000);
    // Chain times are UTC, with no zone written.
    assert.equal(history.editedAtOf({ created: "2026-12-24T14:16:06", last_update: "2026-12-24T14:19:57" }), Date.UTC(2026, 11, 24, 14, 19, 57));
    // Never edited: the two are the same.
    assert.equal(history.isEdited({ created: "2026-12-22T13:20:45", last_update: "2026-12-22T13:20:45" }), false);
    // Not known is not edited: a card that carries no last update, a paid-out post's epoch.
    assert.equal(history.isEdited({ date: 1798121766000 }), false);
    assert.equal(history.isEdited({ date: 1798121766000, last_update: 0 }), false);
    assert.equal(history.isEdited({ last_update: 1798121997000 }), false);
    assert.equal(history.isEdited({ created: "garbage", last_update: "1969-12-31T23:59:59" }), false);
    assert.equal(history.isEdited(null), false);
    assert.equal(history.isEdited("text"), false);
});

test("what a card keeps of a post", () => {
    assert.deepEqual(history.historyFieldsOf({ last_update: 1798121997000 }), { last_update: 1798121997000 });
    assert.deepEqual(history.historyFieldsOf({ updated: "2026-12-24T14:19:57" }), { last_update: Date.UTC(2026, 11, 24, 14, 19, 57) });
    // The chain's own word wins over the indexer's when a row has both.
    assert.deepEqual(history.historyFieldsOf({ last_update: 5000, updated: 9000 }), { last_update: 5000 });
    assert.deepEqual(history.historyFieldsOf({}), { last_update: 0 });
    assert.deepEqual(history.historyFieldsOf(null), { last_update: 0 });
});

test("the post a card or a comment is of", () => {
    assert.deepEqual(history.historyRefOf({ author: { username: "alice" }, permlink: "cat" }), { author: "alice", permlink: "cat" });
    assert.deepEqual(history.historyRefOf({ author: "@alice", permlink: "cat" }), { author: "alice", permlink: "cat" });
    // A comment of the dialogs names its author under `username`.
    assert.deepEqual(history.historyRefOf({ username: "bob", permlink: "re-cat" }), { author: "bob", permlink: "re-cat" });
    assert.equal(history.historyRefOf({ author: "alice" }), null);
    assert.equal(history.historyRefOf({ permlink: "cat" }), null);
    assert.equal(history.historyRefOf(null), null);
});

test("what a body is", () => {
    const { BODY, bodyKindOf } = history;
    assert.equal(bodyKindOf("data:image/webp;base64,UklGRmJQAABXRUJQ"), BODY.PICTURE);
    assert.equal(bodyKindOf("  data:image/gif;base64,R0lGODlh  \n"), BODY.PICTURE);
    assert.equal(bodyKindOf("deleted"), BODY.ERASED);
    assert.equal(bodyKindOf(""), BODY.EMPTY);
    assert.equal(bodyKindOf(null), BODY.EMPTY);
    assert.equal(bodyKindOf("Hello **world**"), BODY.TEXT);
    // A picture written into a text is a text: markup, or more than one line.
    assert.equal(bodyKindOf("![cat](data:image/png;base64,iVBORw0KGgo=)"), BODY.TEXT);
    assert.equal(bodyKindOf("data:image/png;base64,iVBORw0KGgo=\nand a caption"), BODY.TEXT);
    assert.equal(bodyKindOf("data:image/svg+xml;base64,PHN2Zz48c2NyaXB0Pg== <b>"), BODY.TEXT);
});

test("a picture inside a text becomes a mark that still tells pictures apart", () => {
    const cat = "data:image/png;base64," + "A".repeat(4000);
    const dog = "data:image/png;base64," + "A".repeat(3999) + "B";
    const one = history.maskDataUris(`Before ![cat](${cat}) after`);
    assert.equal(one.pictures, 1);
    assert.match(one.text, /^Before !\[cat\]\(⟦image\/png · 3\.0 kB · [0-9a-f]{8}⟧\) after$/);
    // The same picture, the same mark; another picture, another mark.
    assert.equal(history.maskDataUris(`Before ![cat](${cat}) after`).text, one.text);
    assert.notEqual(history.maskDataUris(`Before ![cat](${dog}) after`).text, one.text);
    // Two pictures, two marks; what is not a picture is left alone.
    assert.equal(history.maskDataUris(`${cat} and ${dog}`).pictures, 2);
    assert.deepEqual(history.maskDataUris("no picture, base64, or data: here"), { text: "no picture, base64, or data: here", pictures: 0 });
    assert.deepEqual(history.maskDataUris("data:image/png;base64,iVBORw0KGgo="), { text: "data:image/png;base64,iVBORw0KGgo=", pictures: 0 });
    assert.deepEqual(history.maskDataUris(null), { text: "", pictures: 0 });
});

test("weights", () => {
    assert.equal(history.weightOf(812), "812 B");
    assert.equal(history.weightOf(35575), "35.6 kB");
    assert.equal(history.weightOf(1200000), "1.2 MB");
    assert.equal(history.weightOf(-5), "0 B");
    assert.equal(history.base64Bytes("TWFu"), 3);
    assert.equal(history.base64Bytes("TWE="), 2);
    assert.equal(history.base64Bytes("TQ=="), 1);
    assert.equal(history.base64Bytes(""), 0);
});

test("details: tags added, removed, reordered", () => {
    const { META, metaChanges } = history;
    const before = { app: "pixtopia/0.1.0", tags: ["pixelart", "pixtopia", "indonesia"] };
    assert.deepEqual(metaChanges(before, { ...before, tags: ["pixelart", "pixtopia", "gambar"] }).changes, [
        { kind: META.LIST, path: "tags", added: ["gambar"], removed: ["indonesia"], reordered: false },
    ]);
    assert.deepEqual(metaChanges(before, { ...before, tags: ["pixtopia", "pixelart", "indonesia"] }).changes, [
        { kind: META.LIST, path: "tags", added: [], removed: [], reordered: true },
    ]);
    // A tag written twice is counted twice.
    assert.deepEqual(metaChanges({ tags: ["a", "a"] }, { tags: ["a"] }).changes, [
        { kind: META.LIST, path: "tags", added: [], removed: ["a"], reordered: false },
    ]);
    // Tags that appear, tags that go.
    assert.deepEqual(metaChanges({}, { tags: ["a"] }).changes[0].added, ["a"]);
    assert.deepEqual(metaChanges({ tags: ["a"] }, {}).changes[0].removed, ["a"]);
});

test("details: switches, texts, pictures, everything else", () => {
    const { META, metaChanges } = history;
    const cover = "data:image/svg+xml;base64,PHN2Zz48L3N2Zz4=";
    const before = JSON.stringify({
        tags: ["a"], description: "A cat.", nsfw: false, image: cover, format: "markdown",
        license: { type: "PIXA_LICENSE", royaltyPercentage: 0, rights: { modify: true, list: ["x", "y"] } },
    });
    const after = JSON.stringify({
        tags: ["a"], description: "A cat, at night.", nsfw: true, oc: true, ai: "SDXL", image: "", format: "image", extra: [{ a: 1 }],
        license: { type: "PIXA_LICENSE", royaltyPercentage: 5, rights: { modify: false, list: ["y", "x"] } },
    });
    const { changes, more } = metaChanges(before, after);
    assert.equal(more, 0);
    assert.deepEqual(changes, [
        { kind: META.TEXT, path: "description", before: "A cat.", after: "A cat, at night." },
        { kind: META.SWITCH, path: "nsfw", before: false, after: true },
        { kind: META.SWITCH, path: "oc", before: null, after: true },
        { kind: META.TEXT, path: "ai", before: "", after: "SDXL" },
        { kind: META.PICTURE, path: "image", before: cover, after: "" },
        { kind: META.LIST, path: "license.rights.list", added: [], removed: [], reordered: true },
        { kind: META.VALUE, path: "license.rights.modify", before: true, after: false },
        { kind: META.VALUE, path: "license.royaltyPercentage", before: 0, after: 5 },
        { kind: META.TEXT, path: "format", before: "markdown", after: "image" },
        { kind: META.VALUE, path: "extra", before: undefined, after: [{ a: 1 }] },
    ]);
});

test("details: the same thing written another way is no change", () => {
    const { metaChanges } = history;
    // Keys in another order, at any depth.
    assert.deepEqual(metaChanges('{"a":1,"license":{"x":1,"y":2}}', '{"license":{"y":2,"x":1},"a":1}').changes, []);
    // A switch written as a word or as a number.
    assert.deepEqual(metaChanges({ nsfw: true, oc: 0 }, { nsfw: "true", oc: false }).changes, []);
    // A cover as one address, or as the first of a list.
    assert.deepEqual(metaChanges({ image: "https://x/y.png" }, { image: ["https://x/y.png"] }).changes, []);
    // No list and an empty one; a number and its digits.
    assert.deepEqual(metaChanges({}, { image: [], tags: [] }).changes, []);
    assert.deepEqual(metaChanges({ tags: [] }, {}).changes, []);
    assert.deepEqual(metaChanges({ tags: [1, "a"] }, { tags: ["1", "a"] }).changes, []);
    // The same words in another order are a change, and said to be one.
    assert.deepEqual(metaChanges({ tags: ["a", "b"] }, { tags: ["b", "a"] }).changes, [
        { kind: history.META.LIST, path: "tags", added: [], removed: [], reordered: true },
    ]);
    // Not an object: nothing to say, and no throw.
    assert.deepEqual(metaChanges("not json", "[1,2]"), { changes: [], more: 0 });
    assert.deepEqual(metaChanges(null, undefined), { changes: [], more: 0 });
    assert.deepEqual(metaChanges("", ""), { changes: [], more: 0 });
});

test("details: a cover among several pictures", () => {
    const { META, metaChanges } = history;
    // The first of the list is the cover; a change further down is a list change.
    assert.deepEqual(metaChanges({ image: ["u1", "u2"] }, { image: ["u9", "u2"] }).changes, [
        { kind: META.PICTURE, path: "image", before: "u1", after: "u9" },
    ]);
    assert.deepEqual(metaChanges({ image: ["u1", "u2"] }, { image: ["u1", "u3"] }).changes, [
        { kind: META.LIST, path: "image", added: ["u3"], removed: ["u2"], reordered: false },
    ]);
});

test("details: an edit that changes everything is counted past the limit", () => {
    const before = {};
    const after = {};
    for (let i = 0; i < history.META_CHANGES_MAX + 7; i++) after["k" + String(i).padStart(3, "0")] = i;
    const { changes, more } = history.metaChanges(before, after);
    assert.equal(changes.length, history.META_CHANGES_MAX);
    assert.equal(more, 7);
});

test("what a version says of itself", () => {
    assert.deepEqual(history.metaSummaryOf('{"tags":["a","",5,"b"],"description":"Hi","nsfw":"true","oc":false,"ai":" SDXL ","app":"pixagram/3.0.2","image":["c1","c2"]}'), {
        tags: ["a", "b"], description: "Hi", nsfw: true, oc: false, ai: "SDXL", app: "pixagram/3.0.2", cover: "c1",
    });
    assert.deepEqual(history.metaSummaryOf("{}"), { tags: [], description: "", nsfw: false, oc: null, ai: "", app: "", cover: "" });
    assert.equal(history.isNsfwMeta('{"tags":["NSFW"]}'), true);
    assert.equal(history.isNsfwMeta('{"nsfw":false,"tags":["art"]}'), false);
    assert.equal(history.isDeletedMeta('{"deleted":true}'), true);
    assert.equal(history.isDeletedMeta('{"tags":["Deleted"]}'), true);
    assert.equal(history.isDeletedMeta('{"deleted":false}'), false);
    assert.equal(history.isDeletedMeta("not json"), false);
});

test("what a version changed, and whether its bodies are needed to show it", () => {
    const { changedOf, needsBodies } = history;
    assert.deepEqual(changedOf({ changed: ["title"] }), ["title"]);
    assert.deepEqual(changedOf({ changed: [] }), []);
    // The indexer does not know the version before: not "nothing changed".
    assert.equal(changedOf({ changed: null }), null);
    assert.equal(changedOf({}), null);
    assert.equal(changedOf(null), null);
    assert.equal(needsBodies({ changed: ["title", "json_metadata"] }), false);
    assert.equal(needsBodies({ changed: ["body"] }), true);
    assert.equal(needsBodies({ changed: null }), true);
});
