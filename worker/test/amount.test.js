// The amounts of the wallet's dialogs: src/js/utils/amount.js.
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
const dir = mkdtempSync(join(tmpdir(), "amount-"));
const copy = join(dir, "amount.mjs");
copyFileSync(new URL("../../src/js/utils/amount.js", import.meta.url), copy);
const { floorTo } = await import(pathToFileURL(copy).href);
test.after(() => rmSync(dir, { recursive: true, force: true }));

test("an amount is rounded down, never up", () => {
    assert.equal(floorTo(9.278, 2), 9.27);
    assert.equal(floorTo(9.2789, 3), 9.278);
    assert.equal(floorTo("250000.1234569", 6), 250000.123456);
    assert.equal(floorTo(0.0009, 3), 0);
    for (const none of [0, -1, "", "abc", null, undefined, NaN, Infinity]) assert.equal(floorTo(none, 3), 0, String(none));
});

test("an amount that has the asset's decimals stays as it is", () => {
    for (const [amount, decimals] of [[257.4, 6], [130.337134, 6], [273049.883154, 6], [66899.927, 3], [2.01, 3], [1.005, 3], [392825.252, 3], [9.278, 3]]) {
        assert.equal(floorTo(amount, decimals), amount);
        assert.equal(floorTo(String(amount), decimals), amount);
    }
    for (const decimals of [3, 6]) {
        for (let i = 0; i < 200000; i++) {
            const units = Math.floor(Math.pow(10, Math.random() * 12));
            const amount = Number((units / Math.pow(10, decimals)).toFixed(decimals));
            assert.equal(floorTo(amount, decimals), amount);
        }
    }
});
