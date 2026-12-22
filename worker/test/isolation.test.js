import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { ISOLATION_HEADERS, isolate } from "../src/isolation.js";

// public/_headers as { "/pattern": { "header-name": "value" } }.
function staticRules() {
    const rules = {};
    let current = null;
    for (const line of readFileSync(new URL("../public/_headers", import.meta.url), "utf8").split("\n")) {
        if (!line.trim() || line.trimStart().startsWith("#")) continue;
        if (!/^\s/.test(line)) {
            current = rules[line.trim()] = rules[line.trim()] || {};
            continue;
        }
        const colon = line.indexOf(":");
        current[line.slice(0, colon).trim().toLowerCase()] = line.slice(colon + 1).trim();
    }
    return rules;
}

// The two values that isolate a page. Any other one, or a missing header,
// leaves `crossOriginIsolated` false in every browser.
test("the two headers make a page cross-origin isolated", () => {
    assert.deepEqual(Object.keys(ISOLATION_HEADERS).sort(), ["cross-origin-embedder-policy", "cross-origin-opener-policy"]);
    assert.equal(ISOLATION_HEADERS["cross-origin-opener-policy"], "same-origin");
    assert.ok(["credentialless", "require-corp"].includes(ISOLATION_HEADERS["cross-origin-embedder-policy"]));
});

test("isolate() adds them and leaves the rest alone", () => {
    const headers = new Headers({ "content-type": "text/html; charset=utf-8", "cross-origin-embedder-policy": "unsafe-none" });
    assert.equal(isolate(headers), headers);
    assert.equal(headers.get("cross-origin-opener-policy"), ISOLATION_HEADERS["cross-origin-opener-policy"]);
    assert.equal(headers.get("cross-origin-embedder-policy"), ISOLATION_HEADERS["cross-origin-embedder-policy"]);
    assert.equal(headers.get("content-type"), "text/html; charset=utf-8");
});

// A page the Worker writes and the worker scripts it loads from /client are
// answered by two different things. With different values, or with the rule
// narrowed to some files, an isolated page could not start its workers.
test("every static file gets the same two headers as the pages (public/_headers)", () => {
    const everyFile = staticRules()["/*"];
    assert.ok(everyFile, "public/_headers has no rule for /*");
    for (const [name, value] of Object.entries(ISOLATION_HEADERS)) {
        assert.equal(everyFile[name], value, `public/_headers, rule "/*": ${name}`);
    }
});

// `npm run dev` serves the app without the Worker. Its server has to isolate
// the page as production does: otherwise a picture or a video that production
// refuses loads in development, and the first place it is seen missing is the
// live site. The file is read as text: loading it needs the app's dependencies.
test("the development server sends the same two headers (webpack.config.js)", () => {
    const config = readFileSync(new URL("../../webpack.config.js", import.meta.url), "utf8");
    const block = /devServer:\s*\{[\s\S]*?headers:\s*\{([\s\S]*?)\}/.exec(config);
    assert.ok(block, "webpack.config.js: devServer has no headers");
    const sent = {};
    for (const [, name, value] of block[1].matchAll(/["']([^"']+)["']\s*:\s*["']([^"']+)["']/g)) sent[name.toLowerCase()] = value;
    assert.deepEqual(sent, { ...ISOLATION_HEADERS });
});
