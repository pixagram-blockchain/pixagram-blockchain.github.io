// The refusals of hardfork 32 that have a translation: src/js/utils/chainRefusals.js.
//
// It is the app's code, tested here like market.test.js.
import test from "node:test";
import assert from "node:assert/strict";
import { copyFileSync, mkdtempSync, readdirSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";

const dir = mkdtempSync(join(tmpdir(), "chain-refusals-"));
const copy = join(dir, "chainRefusals.mjs");
copyFileSync(new URL("../../src/js/utils/chainRefusals.js", import.meta.url), copy);
const { refusalOf, explainRefusal } = await import(pathToFileURL(copy).href);
test.after(() => rmSync(dir, { recursive: true, force: true }));

const KEY = "components.chain_refusals.";
const NODE = [
    ["Account alice is on the transfer blacklist of the witnesses: no value can leave it.", "restricted_no_value_can_leave", "alice"],
    ["bob.art-1 can't sell: the account is on the transfer blacklist of the witnesses.", "restricted_no_value_can_leave", "bob.art-1"],
    ["bob can't sell from the reserve: the account is on the transfer blacklist of the witnesses.", "restricted_no_value_can_leave", "bob"],
    ["Escrow opened by bob can't be approved: the account is on the transfer blacklist of the witnesses.", "restricted_no_value_can_leave", "bob"],
    ["Escrow opened by bob can only be released back to it: the account is on the transfer blacklist of the witnesses.", "restricted_no_value_can_leave", "bob"],
    ["Account carol is on the vote blacklist of the witnesses: it can't vote, set a proxy or lease more PXP.", "restricted_it_cannot_vote", "carol"],
    ["Account dan can't convert that much in seven days: this conversion needs {\"amount\":\"2\",\"precision\":3,\"nai\":\"@@000000021\"} of conversion power, {\"amount\":\"0\",\"precision\":3,\"nai\":\"@@000000021\"} of {\"amount\":\"1\",\"precision\":3,\"nai\":\"@@000000021\"} is already used. Conversion of PXS to PIXA needs twice its value.", "over_the_weekly_conversion_limit"],
    ["Creation of new {\"amount\":\"1\",\"precision\":3,\"nai\":\"@@000000013\"} would bring the debt ratio to its limit. subject=1500", "the_pxs_supply_would_reach_its_limit"],
    ["PXP of erin have to be worth more than PXS it holds after the conversion. PXP: 1, PXS: 2.", "your_pxp_has_to_be_worth_more"],
    ["Amount {\"amount\":\"1\",\"precision\":3,\"nai\":\"@@000000013\"} is too low - conversion gives no PIXA", "the_amount_is_too_small_to_convert"],
    ["Amount of collateral too low - PXS have no value", "the_amount_is_too_small_to_convert"],
];

test("every refusal of hardfork 32 has its translation, with the account it names", () => {
    for (const [message, key, account] of NODE) {
        assert.deepEqual(refusalOf(message), { key: KEY + key, vars: account && { account } }, message);
    }
});

test("other errors stay as they are", () => {
    for (const message of ["Account alice does not have sufficient funds", "Failed to fetch", "", undefined]) {
        const error = new Error(message);
        assert.equal(explainRefusal(error), error);
        assert.equal("errorKey" in error, false);
    }
    assert.equal(explainRefusal(null), null);
    const own = Object.assign(new Error(NODE[0][0]), { errorKey: "own" });
    assert.equal(explainRefusal(own).errorKey, "own");
});

test("the message stays the node's", () => {
    const error = explainRefusal(new Error(NODE[0][0]));
    assert.equal(error.message, NODE[0][0]);
    assert.equal(error.errorKey, KEY + "restricted_no_value_can_leave");
    assert.deepEqual(error.errorVars, { account: "alice" });
});

test("every language has every one of them", () => {
    const locales = new URL("../../src/js/locales/", import.meta.url);
    const keys = [...new Set(NODE.map(([, key]) => key))];
    for (const file of readdirSync(locales).filter((name) => /^[a-z]{2}\.js$/.test(name))) {
        const text = readFileSync(new URL(file, locales), "utf8");
        for (const key of keys) assert.equal(text.split(`"${key}": "`).length, 2, `${file}: ${key}`);
    }
});
