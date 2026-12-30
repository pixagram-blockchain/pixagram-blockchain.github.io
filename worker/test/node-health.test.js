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
const { MAX_BLOCKS_BEHIND, chooseNode, followingNodes, highestHead, isBehind, isRecent } = await import(pathToFileURL(copy).href);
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

const NOW = Date.UTC(2026, 11, 31, 14, 0, 0);
const MOVING = "2026-12-31T13:59:57", STOPPED = "2026-12-31T12:00:00";
const at = (url, headTime, latencyMs, headBlock = headTime === MOVING ? 3_392_400 : 3_390_000) =>
    ({ url, ok: true, headBlock, headTime, latencyMs });
const choose = (results, options) => {
    const best = chooseNode(results, { now: NOW, ...options });
    return best && best.url;
};

test("the time decides before the height: an absurd height rules nobody out", () => {
    const results = [at("a", MOVING, 1), at("boaster", MOVING, 9, 99_999_999), at("old", STOPPED, 1, 99_999_999)];
    assert.deepEqual(followingNodes(results, NOW).map((r) => r.url), ["a", "boaster"]);
});

test("a stopped node is left for the fastest one that follows the chain", () => {
    const results = [at("left", STOPPED, 1), at("stopped", STOPPED, 2), at("far", MOVING, 90), at("near", MOVING, 40)];
    assert.equal(choose(results, { leaving: "left", answers: true }), "near");
    assert.equal(choose(results, { leaving: "left", failed: ["near"], answers: true }), "far");
});

test("no tour through the stopped nodes when the only good one failed a moment ago", () => {
    const results = [at("good", MOVING, 50), at("s1", STOPPED, 1), at("s2", STOPPED, 2)];
    assert.equal(choose(results, { leaving: "s1", failed: ["good"], answers: true }), null);
    assert.equal(choose(results, { leaving: "s1", answers: true }), "good");
});

test("away from a dead node any answer is better than none", () => {
    const dead = { url: "dead", ok: false, reason: "timeout" };
    assert.equal(choose([dead, at("back", MOVING, 50), at("s1", STOPPED, 1)], { leaving: "dead", failed: ["dead", "back"] }), "back");
    assert.equal(choose([dead, at("s1", STOPPED, 1)], { leaving: "dead", failed: ["dead"] }), "s1");
    assert.equal(choose([dead, at("s1", STOPPED, 1)], { leaving: "dead", failed: ["dead", "s1"] }), "s1");
    assert.equal(choose([dead], { leaving: "dead", failed: ["dead"] }), null);
});

test("a node that answers again and follows the chain is not left", () => {
    const back = at("left", MOVING, 200), stopped = at("left", STOPPED, 200);
    assert.equal(choose([back, at("near", MOVING, 40)], { leaving: "left", failed: ["left"] }), "left");
    assert.equal(choose([stopped, at("near", MOVING, 40)], { leaving: "left", failed: ["left"] }), "near");
});

test("with a wrong clock on the device the height decides", () => {
    const now = NOW + 86_400_000;
    const results = [at("left", STOPPED, 1), at("good", MOVING, 50)];
    assert.equal(choose(results, { leaving: "left", answers: true, now }), "good");
});
