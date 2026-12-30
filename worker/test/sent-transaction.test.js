// Did a transaction that was sent get into a block: src/js/utils/sentTransaction.js.
//
// It is the app's code, tested here like market.test.js. A wrong answer costs
// money: "failed" makes people send a transfer again, "done" lets them believe
// in one that never happened.
import test from "node:test";
import assert from "node:assert/strict";
import { copyFileSync, mkdtempSync, readdirSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";

const dir = mkdtempSync(join(tmpdir(), "sent-transaction-"));
const copy = join(dir, "sentTransaction.mjs");
copyFileSync(new URL("../../src/js/utils/sentTransaction.js", import.meta.url), copy);
const { findInBlocks, saysDuplicate, saysTooLate } = await import(pathToFileURL(copy).href);
test.after(() => rmSync(dir, { recursive: true, force: true }));

const START = Date.parse("2026-12-31T12:00:00Z");
const iso = (ms) => new Date(ms).toISOString().slice(0, 19);
const REF = 0x33ffff; // the next block's number ends in 0000
const timeOf = (number) => iso(START + (number - REF) * 3000);
const transaction = { ref_block_num: REF & 0xffff, expiration: iso(START + 60000) };

// A node at block `head` that gets a block with every `every`-th look at it.
const node = ({ head, inBlock = 0, every = 1 }) => {
    const asked = [];
    let looks = 0;
    const ask = async (method, [number]) => {
        if (method === "get_dynamic_global_properties") {
            return { head_block_number: head + (every ? Math.floor(looks++ / every) : 0) };
        }
        asked.push(number);
        return { timestamp: timeOf(number), transaction_ids: number === inBlock ? ["other", "mine"] : ["other"] };
    };
    return { ask, asked };
};
const look = (ask) => findInBlocks(ask, transaction, "mine", { pause: 0 });

test("a transaction in a block is found, long after it expired too", async () => {
    const { ask, asked } = node({ head: REF + 5000, inBlock: REF + 2 });
    assert.deepEqual(await look(ask), { id: "mine", block_num: REF + 2, trx_num: 1, expired: false });
    assert.deepEqual(asked, [REF + 1, REF + 2]);
});

test("one that only waits is found once a block has it", async () => {
    const { ask } = node({ head: REF, inBlock: REF + 4, every: 3 });
    assert.equal((await look(ask)).block_num, REF + 4);
});

test("one that is in no block until its time is over has failed", async () => {
    const { ask, asked } = node({ head: REF + 5000 });
    assert.equal(await look(ask), null);
    assert.equal(asked.at(-1), REF + 20, "no later block can hold it");
    assert.equal(asked.length, 40, "every block is read twice");
    assert.equal(await look(node({ head: REF + 1 }).ask), null, "after waiting for the last one");
});

test("a block that another one replaced after it was read is read again", async () => {
    const { ask } = node({ head: REF + 3 });
    let read = 0;
    const forked = async (method, params) => {
        const answer = await ask(method, params);
        if (params[0] === REF + 3 && ++read > 1) answer.transaction_ids.push("mine");
        return answer;
    };
    assert.equal((await look(forked)).block_num, REF + 3);
});

test("a node a few blocks behind the reference block gets there", async () => {
    const { ask, asked } = node({ head: REF - 3, inBlock: REF + 1 });
    assert.equal((await look(ask)).block_num, REF + 1);
    assert.equal(asked[0], REF + 1);
});

test("a node that stands still or gives no blocks can't tell", async () => {
    assert.equal(await look(node({ head: REF + 2, every: 0 }).ask), undefined);
    assert.equal(await look(async () => { throw new Error("method not found"); }), undefined);
    assert.equal(await look(async (method) => (method === "get_block" ? null : { head_block_number: REF + 9 })), undefined);
});

test("the node's refusals are told apart", () => {
    assert.ok(saysDuplicate("Duplicate transaction check failed"));
    assert.ok(saysDuplicate("Transaction is a duplicate"));
    assert.ok(saysTooLate("now=2026-12-31T12:01:03 full_transaction->get_runtime_expiration()=2026-12-31T12:01:00"));
    assert.ok(saysTooLate("trx.ref_block_prefix=1 tapos_block_summary=2"));
    for (const message of ["Duplicate signature detected", "Account alice does not have sufficient funds", "", undefined]) {
        assert.equal(saysDuplicate(message) || saysTooLate(message), false, message);
    }
});

test("every language says that it may have gone through, or that it didn't", () => {
    const locales = new URL("../../src/js/locales/", import.meta.url);
    for (const file of readdirSync(locales).filter((name) => /^[a-z]{2}\.js$/.test(name))) {
        const text = readFileSync(new URL(file, locales), "utf8");
        for (const key of ["it_may_have_gone_through", "it_did_not_go_through"]) {
            assert.equal(text.split(`"${key}": "`).length, 2, `${file}: ${key}`);
        }
    }
});
