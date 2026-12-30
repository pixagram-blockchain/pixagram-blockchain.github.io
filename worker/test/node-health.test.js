// Which public nodes still follow the chain: src/js/utils/nodeHealth.js.
//
// The app's code, not the Worker's, tested here because this is the test run
// the deployment has.
import test from "node:test";
import assert from "node:assert/strict";
import { copyFileSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";

// The app's package.json names no module type: the .mjs extension says it.
const dir = mkdtempSync(join(tmpdir(), "node-health-"));
const copy = join(dir, "nodeHealth.mjs");
copyFileSync(new URL("../../src/js/utils/nodeHealth.js", import.meta.url), copy);
const { MAX_BLOCKS_BEHIND, followingNodes, highestHead, isBehind, isRecent } = await import(pathToFileURL(copy).href);
test.after(() => rmSync(dir, { recursive: true, force: true }));

const node = (url, headBlock) => ({ url, ok: true, headBlock });

test("a node that stopped at a hardfork is left out, however fast it answers", () => {
    const results = [node("stopped", 3_390_000), node("a", 3_390_900), node("b", 3_390_901)];
    assert.deepEqual(followingNodes(results).map((r) => r.url), ["a", "b"]);
});

test("nodes a few blocks apart all count", () => {
    const results = [node("a", 1000), node("b", 998), node("c", 1000 - MAX_BLOCKS_BEHIND)];
    assert.equal(followingNodes(results).length, 3);
    assert.equal(followingNodes([...results, node("d", 1000 - MAX_BLOCKS_BEHIND - 1)]).length, 3);
});

test("when every node stands still, none is behind", () => {
    const results = [node("a", 500), node("b", 500)];
    assert.equal(followingNodes(results).length, 2);
});

test("a node without an answer is no yardstick and never follows", () => {
    const results = [{ url: "dead", ok: false, reason: "timeout" }, node("a", 10)];
    assert.equal(highestHead(results), 10);
    assert.deepEqual(followingNodes(results).map((r) => r.url), ["a"]);
    assert.equal(isBehind(results[0], 1_000_000), false);
    assert.equal(highestHead([]), 0);
    assert.deepEqual(followingNodes(undefined), []);
});

test("the time of a head block is read as UTC", () => {
    const now = Date.UTC(2026, 11, 31, 12, 10, 0);
    assert.equal(isRecent("2026-12-31T12:09:57", now), true);
    assert.equal(isRecent("2026-12-31T12:09:57Z", now), true);
    assert.equal(isRecent("2026-12-31T12:00:00", now), false);
    assert.equal(isRecent("2026-12-31T12:30:00", now), false);
    for (const bad of [undefined, null, "", "soon", 5]) assert.equal(isRecent(bad, now), false);
});
