import test from "node:test";
import assert from "node:assert/strict";
import { esc, jsonLd, isoDate, humanDate, plainText, truncate, parseMeta, cleanTags, isDeleted, isNsfw, isArtworkBody } from "../src/util.js";

test("esc and jsonLd cannot be broken out of", () => {
    assert.equal(esc(`"><script>alert(1)</script>&'`), "&quot;&gt;&lt;script&gt;alert(1)&lt;/script&gt;&amp;&#39;");
    const ld = jsonLd({ name: "</script><script>alert(1)</script>" });
    assert.ok(!ld.includes("<"));
    assert.equal(JSON.parse(ld).name, "</script><script>alert(1)</script>");
});

test("dates", () => {
    assert.equal(isoDate("2026-12-18T20:14:00"), "2026-12-18T20:14:00Z");
    assert.equal(isoDate("2026-12-18T20:14:00Z"), "2026-12-18T20:14:00Z");
    assert.equal(isoDate("garbage"), null);
    assert.equal(humanDate("2026-12-07T19:16:12"), "Dec 7, 2026");
});

test("plainText strips the syntax, keeps the words", () => {
    const md = "## Three logos\n\n![alt text](https://x/y.png)\n\nPixagram runs on **three** units: [PIXA](https://pixagram.com), `PXP`.\n\n- one\n- two";
    assert.equal(plainText(md), "Three logos Pixagram runs on three units: PIXA, PXP. one two");
    assert.equal(plainText("<div class='x'>Hello</div> <b>world</b>"), "Hello world");
    assert.equal(plainText(null), "");
});

test("truncate cuts on a word", () => {
    assert.equal(truncate("short", 10), "short");
    const cut = truncate("The quick brown fox jumps over the lazy dog", 20);
    assert.ok(cut.length <= 20 && cut.endsWith("…") && !cut.includes("  "), cut);
});

test("metadata", () => {
    assert.deepEqual(parseMeta('{"tags":["a"]}'), { tags: ["a"] });
    assert.deepEqual(parseMeta("not json"), {});
    assert.deepEqual(parseMeta(["x"]), {});
    assert.deepEqual(cleanTags({ tags: ["PixelArt", "bad tag", "<x>", "cozy", "pixelart"] }, "pixelart"), ["pixelart", "cozy"]);
    assert.equal(isDeleted({ body: "x" }, { tags: ["Deleted"] }), true);
    assert.equal(isDeleted({ body: "deleted" }, {}), true);
    assert.equal(isDeleted({ body: "x" }, { tags: ["art"] }), false);
    assert.equal(isNsfw({}, { nsfw: true }), true);
    assert.equal(isNsfw({}, { tags: ["nsfw"] }), true);
    assert.equal(isNsfw({}, { nsfw: false, tags: [] }), false);
    assert.equal(isArtworkBody("data:image/webp;base64,UklGR"), true);
    assert.equal(isArtworkBody("data:image/webp;base64,UklGR\n<p>text</p>"), false);
    assert.equal(isArtworkBody("## A blog post"), false);
});
