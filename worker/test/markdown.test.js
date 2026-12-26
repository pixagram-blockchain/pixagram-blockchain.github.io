import test from "node:test";
import assert from "node:assert/strict";
import { renderMarkdown } from "../src/markdown.js";

const options = { imageProxy: "https://img.example/?url=", siteOrigin: "https://pixagram.com" };

test("pictures go through the proxy, https only", () => {
    const { html, firstImage } = renderMarkdown("![cat](https://turbo-gateway.com/abc?x=1&y=2)\n\n![no](http://plain.example/a.png)\n\n![no](data:image/png;base64,AAAA)", options);
    assert.equal(firstImage, "https://turbo-gateway.com/abc?x=1&y=2");
    assert.ok(html.includes(`<img src="https://img.example/?url=https%3A%2F%2Fturbo-gateway.com%2Fabc%3Fx%3D1%26y%3D2" alt="cat" loading="lazy" decoding="async">`), html);
    assert.ok(!html.includes("plain.example"));
    assert.ok(!html.includes("data:image"));
});

test("links that leave the site are marked as user content", () => {
    const { html } = renderMarkdown("[in](https://pixagram.com/@rex) [rel](/trending/) [out](https://example.org/x)", options);
    assert.ok(html.includes(`<a href="https://pixagram.com/@rex">in</a>`));
    assert.ok(html.includes(`<a href="/trending/">rel</a>`));
    assert.ok(html.includes(`<a href="https://example.org/x" rel="nofollow ugc noopener">out</a>`));
});

test("nothing a post writes can run", () => {
    const hostile = [
        `<script>alert(1)</script>`,
        `<img src=x onerror=alert(1)>`,
        `[click](javascript:alert(1))`,
        `![x](javascript:alert(1))`,
        `<a href="javascript:alert(1)">a</a>`,
        `<iframe src="https://evil.example"></iframe>`,
        `<svg onload=alert(1)>`,
        `"><script>alert(2)</script>`,
        `<style>body{display:none}</style>`,
    ].join("\n\n");
    const { html } = renderMarkdown(hostile, options);
    assert.ok(!/<script/i.test(html), html);
    assert.ok(!/<iframe/i.test(html), html);
    assert.ok(!/<svg/i.test(html), html);
    assert.ok(!/<style/i.test(html), html);
    assert.ok(!/href="javascript:/i.test(html), html);
    assert.ok(!/src="javascript:/i.test(html), html);
    assert.ok(!/<[a-z][^>]*\son[a-z]+\s*=/i.test(html), html);
});

test("the page keeps a single h1", () => {
    const { html } = renderMarkdown("# Title\n\n## Sub", options);
    assert.ok(html.includes("<h2>Title</h2>") && !html.includes("<h1>"));
});

test("tables and empty input", () => {
    assert.ok(renderMarkdown("| a | b |\n|---|---|\n| 1 | 2 |", options).html.includes("<table>"));
    assert.deepEqual(renderMarkdown("", options), { html: "", firstImage: null });
    assert.deepEqual(renderMarkdown(null, options), { html: "", firstImage: null });
});

test("without pictures, as in comments", () => {
    const { html } = renderMarkdown("Nice ![cat](https://pics.example/a.png) [link](https://example.org/x)", { ...options, pictures: false });
    assert.ok(!html.includes("<img") && !html.includes("pics.example"), html);
    assert.ok(html.includes(`<a href="https://example.org/x" rel="nofollow ugc noopener">link</a>`), html);
});
