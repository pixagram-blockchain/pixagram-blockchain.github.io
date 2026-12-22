// The app's rule for a picture address outside sanitized HTML:
// src/js/utils/api/image-proxy.js.
//
// It is the app's code, tested with the Worker's because the Worker is what
// makes the rule necessary: on the cross-origin isolated page it serves
// (src/isolation.js), a picture from another host shows only if the answer
// allows it to be embedded, which the image proxy's does. An https address
// that reaches an <img> or a CSS url() as it is shows nothing.
import test from "node:test";
import assert from "node:assert/strict";
import { copyFileSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";

// The app's package.json names no module type, so Node would have to guess
// what a .js file of it is. A copy with the .mjs extension says it.
const dir = mkdtempSync(join(tmpdir(), "image-proxy-"));
copyFileSync(new URL("../../src/js/utils/api/image-proxy.js", import.meta.url), join(dir, "image-proxy.mjs"));
const { DEFAULT_IMAGE_PROXY_BASE, setImageProxyBase, getImageProxyBase, throughImageProxy, fromImageProxy } =
    await import(pathToFileURL(join(dir, "image-proxy.mjs")).href);
test.after(() => rmSync(dir, { recursive: true, force: true }));

const BASE = DEFAULT_IMAGE_PROXY_BASE;
const COVER = "https://pixtopia.net/post/keychain-mobile/cover.webp";

test("an https address goes behind the proxy, whole", () => {
    assert.equal(throughImageProxy(COVER), BASE + encodeURIComponent(COVER));
    const awkward = "https://example.org/a b/pic (1).png?size=2&v=é#top";
    const shown = throughImageProxy(awkward);
    assert.ok(shown.startsWith(BASE));
    assert.equal(decodeURIComponent(shown.slice(BASE.length)), awkward, "query, fragment and odd characters survive");
    assert.equal(throughImageProxy("HTTPS://EXAMPLE.ORG/A.PNG"), BASE + encodeURIComponent("HTTPS://EXAMPLE.ORG/A.PNG"));
    assert.equal(throughImageProxy("  " + COVER + "\n"), BASE + encodeURIComponent(COVER), "surrounding blanks are dropped");
});

test("a scheme-relative address is https, and goes behind the proxy too", () => {
    assert.equal(throughImageProxy("//pixtopia.net/a.webp"), BASE + encodeURIComponent("https://pixtopia.net/a.webp"));
});

test("it can be applied twice", () => {
    const once = throughImageProxy(COVER);
    assert.equal(throughImageProxy(once), once);
});

test("what needs no proxy, or is not an address to load, comes back untouched", () => {
    const data = "data:image/svg+xml;base64,PHN2Zy8+";
    for (const value of [data, "blob:https://pixagram.com/1b2c", "http://example.org/a.png", "/_art/abc.png", "cover.png",
        "javascript:alert(1)", "", null, undefined, 42, { src: COVER }]) {
        assert.equal(throughImageProxy(value), value);
    }
});

test("fromImageProxy gives back the address behind a proxied one, and nothing else", () => {
    assert.equal(fromImageProxy(throughImageProxy(COVER)), COVER);
    assert.equal(fromImageProxy(COVER), COVER, "not proxied: as it is");
    assert.equal(fromImageProxy(BASE + "%E0%A4%A"), BASE + "%E0%A4%A", "not decodable: as it is");
    assert.equal(fromImageProxy(BASE + encodeURIComponent("javascript:alert(1)")), BASE + encodeURIComponent("javascript:alert(1)"),
        "only an https address is taken out");
    assert.equal(fromImageProxy(null), null);
});

test("with the proxy switched off, addresses are left alone", () => {
    try {
        setImageProxyBase(null);
        assert.equal(getImageProxyBase(), null);
        assert.equal(throughImageProxy(COVER), COVER);
        assert.equal(fromImageProxy(BASE + encodeURIComponent(COVER)), BASE + encodeURIComponent(COVER));
        setImageProxyBase("https://img.example.com/p/");
        assert.equal(throughImageProxy(COVER), "https://img.example.com/p/" + encodeURIComponent(COVER));
    } finally {
        setImageProxyBase(DEFAULT_IMAGE_PROXY_BASE);
    }
    assert.equal(getImageProxyBase(), BASE);
});

// The Worker writes the pictures of a post into the page it renders with the
// same proxy (src/index.js, DEFAULT_IMAGE_PROXY). Two addresses would mean
// two caches and, were one of them wrong, pictures missing in one view only.
test("the app and the Worker use the same proxy", async () => {
    const { readFileSync } = await import("node:fs");
    const worker = readFileSync(new URL("../src/index.js", import.meta.url), "utf8");
    const m = /DEFAULT_IMAGE_PROXY\s*=\s*["'`]([^"'`]+)["'`]/.exec(worker);
    assert.ok(m, "worker/src/index.js: DEFAULT_IMAGE_PROXY not found");
    assert.equal(m[1], BASE);
});
