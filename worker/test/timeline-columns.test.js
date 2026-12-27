// The two columns of the profile's History tab: src/js/utils/timelineColumns.js.
//
// It is the app's code, not the Worker's. It is tested here because this is
// the test run the deployment has (like nft-history.test.js).
import test from "node:test";
import assert from "node:assert/strict";
import { copyFileSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";

// The app's package.json names no module type: the .mjs extension says it.
const dir = mkdtempSync(join(tmpdir(), "timeline-columns-"));
const copy = join(dir, "timelineColumns.mjs");
copyFileSync(new URL("../../src/js/utils/timelineColumns.js", import.meta.url), copy);
const { RECEIVED, COMMITTED, timelineSideOf, createTimelinePositioner } = await import(pathToFileURL(copy).href);
test.after(() => rmSync(dir, { recursive: true, force: true }));

test("what others did, and what came in, is received", () => {
    for (const type of ["incoming_vote", "incoming_transfer", "reply_received", "curation_reward", "author_reward", "payout_update"]) {
        assert.equal(timelineSideOf({ type }, "alice"), RECEIVED, type);
    }
});

test("what the account signed is committed", () => {
    for (const type of ["outgoing_vote", "outgoing_transfer", "post_created", "comment_created", "market_order", "profile_update"]) {
        assert.equal(timelineSideOf({ type }, "alice"), COMMITTED, type);
    }
});

test("an account creation is committed by its creator and received by the new account", () => {
    const event = { type: "account_create", creator: "alice", newAccount: "bob" };
    assert.equal(timelineSideOf(event, "alice"), COMMITTED);
    assert.equal(timelineSideOf(event, "bob"), RECEIVED);
});

test("an NFT event goes by what it is for the account", () => {
    const side = (kind) => timelineSideOf({ type: "nft", nft: { kind } }, "alice");
    for (const kind of ["sold", "received", "royalty", "resold"]) assert.equal(side(kind), RECEIVED, kind);
    for (const kind of ["mint", "list", "unlist", "bought", "gave", "burned"]) assert.equal(side(kind), COMMITTED, kind);
});

// Cell 0 is the heading.
const layout = (cells, { step = 50, gap = 10 } = {}) => {
    const config = { cellMeasurerCache: { getHeight: (i) => cells[i][1] }, sideOf: (i) => cells[i][0], step, gap };
    const positioner = createTimelinePositioner(config);
    return { positioner, config, tops: () => cells.map((_, i) => positioner(i).top) };
};

test("each column stacks on its own, in chronological order along the line", () => {
    const { tops } = layout([
        [null, 30],
        [RECEIVED, 100],   // under the heading
        [COMMITTED, 100],  // beside it, one step lower
        [COMMITTED, 80],   // under its column: 80 + 100 + 10
        [RECEIVED, 80],    // room at 140, but never above the event before it
    ]);
    assert.deepEqual(tops(), [0, 30, 80, 190, 240]);
});

test("a one-sided history stacks without overlapping", () => {
    const { tops } = layout([[null, 30], [RECEIVED, 100], [RECEIVED, 60], [RECEIVED, 100]]);
    assert.deepEqual(tops(), [0, 30, 140, 210]);
});

test("a reset replays the same layout", () => {
    const { positioner, config, tops } = layout([[null, 30], [RECEIVED, 100], [COMMITTED, 100]]);
    const first = tops();
    positioner.reset(positioner.config);
    assert.equal(positioner.config, config);
    assert.deepEqual(tops(), first);
});
