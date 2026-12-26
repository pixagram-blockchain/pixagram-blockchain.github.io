// NFT operations in an account's history, and NFT notifications:
// src/js/utils/nftHistory.js.
//
// It is the app's code, not the Worker's. It is tested here because this is
// the test run the deployment has (like post-history.test.js), and because
// what it guards is money on a screen: the wallet's and the profile's History
// tabs say what an account paid and was paid for NFTs. The node files one
// purchase as up to three entries of a history, so a mistake shows a sale
// twice, or with the wrong sign, or with the price where the seller's share
// belongs.
//
// The module imports nothing and touches no DOM, so it runs here as it is.
// The operations below are written the way api.pixagram.com answers them,
// with other account names.
import test from "node:test";
import assert from "node:assert/strict";
import { copyFileSync, mkdtempSync, readdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

// The app's package.json names no module type, so Node would have to guess
// what a .js file of it is. A copy with the .mjs extension says it.
const dir = mkdtempSync(join(tmpdir(), "nft-history-"));
const load = async (folder, name) => {
    copyFileSync(new URL(`../../src/js/${folder}/${name}.js`, import.meta.url), join(dir, `${folder}-${name}.mjs`));
    return import(pathToFileURL(join(dir, `${folder}-${name}.mjs`)).href);
};
const nft = await load("utils", "nftHistory");
test.after(() => rmSync(dir, { recursive: true, force: true }));

const {
    nftActionOf, withNftActionData, pxsMillisOf, nftEventOf, nftTitleOf, nftEditionsOf,
    nftShownMillisOf, nftPartiesOf, isNftNotification, nftNotificationOf, nftNotificationTextOf,
} = nft;

// ── The operations ─────────────────────────────────────────────────────────

const PXS = "@@000000013";
const nai = (thousandths) => ({ amount: String(thousandths), precision: 3, nai: PXS });

// alice minted "sunrise" in ten editions, with a royalty of 10%.
const PERMLINK = "sunrise-1790000000000";
const mint = { account: "alice", action: [0, { permlink: PERMLINK, editions: 10, royalty: 1000, license: "PIXA NFT LICENSE 1.0\n…", fee: "10.000 PXS", extensions: [] }], extensions: [] };
// bob bought one from her reserve: it became edition 7.
const reserveBuy = { account: "bob", action: [3, { author: "alice", permlink: PERMLINK, edition: 0, price: "2.000 PXS", extensions: [] }], extensions: [] };
const reserveSold = { seller: "alice", buyer: "bob", author: "alice", permlink: PERMLINK, edition: 7, price: "2.000 PXS", royalty: "0.000 PXS" };
// carol offered her edition 4, never expiring, then eve bought it: a resale, and alice's royalty.
const offer = { account: "carol", action: [1, { author: "alice", permlink: PERMLINK, edition: 4, price: "20.000 PXS", expiration: "1969-12-31T23:59:59", extensions: [] }], extensions: [] };
const withdrawal = { account: "carol", action: [2, { author: "alice", permlink: PERMLINK, edition: 4, extensions: [] }], extensions: [] };
const resaleBuy = { account: "eve", action: [3, { author: "alice", permlink: PERMLINK, edition: 4, price: "20.000 PXS", extensions: [] }], extensions: [] };
const resaleSold = { seller: "carol", buyer: "eve", author: "alice", permlink: PERMLINK, edition: 4, price: "20.000 PXS", royalty: "2.000 PXS" };
const resaleRoyalty = { creator: "alice", seller: "carol", buyer: "eve", permlink: PERMLINK, edition: 4, royalty: "2.000 PXS" };
// eve gave it to dave, and dave burned it.
const gift = { account: "eve", action: [4, { author: "alice", permlink: PERMLINK, edition: 4, to: "dave", extensions: [] }], extensions: [] };
const burn = { account: "dave", action: [4, { author: "alice", permlink: PERMLINK, edition: 4, to: "null", extensions: [] }], extensions: [] };

/** The same operation as the AppBase API (account_history_api) writes it. */
function appbase(payload) {
    const assets = (fields) => Object.fromEntries(Object.entries(fields).map(([k, v]) => (
        [k, typeof v === "string" && / PXS$/.test(v) ? nai(Math.round(parseFloat(v) * 1000)) : v])));
    if (!payload.action) return assets(payload);
    const [index, fields] = payload.action;
    return { ...payload, action: { type: nft.NFT_ACTIONS[index], value: assets(fields) } };
}

/** What a history shows of its entries: the events that are not told by another one. */
const shown = (me, entries) => entries
    .map(([type, payload]) => nftEventOf(type, payload, me))
    .filter((event) => event && !event.repeated);

test("an action is read from the Condenser API, from an application and from AppBase", () => {
    assert.deepEqual(nftActionOf(resaleBuy), { name: "nft_buy", data: resaleBuy.action[1] });
    assert.deepEqual(nftActionOf({ account: "eve", action: ["nft_buy", resaleBuy.action[1]] }), { name: "nft_buy", data: resaleBuy.action[1] });
    assert.deepEqual(nftActionOf(appbase(resaleBuy)), { name: "nft_buy", data: appbase(resaleBuy).action.value });
    assert.deepEqual(nft.NFT_ACTIONS.map((_, i) => nftActionOf({ action: [i, {}] }).name),
        ["nft_mint", "nft_list", "nft_unlist", "nft_buy", "nft_transfer"]);

    // An action newer than this code, or no action at all: not guessed.
    for (const payload of [null, {}, { action: null }, { action: [5, {}] }, { action: [-1, {}] }, { action: ["nft_swap", {}] },
        { action: { type: "nft_swap", value: {} } }, { action: [3] }, { action: [3, "x"] }, { action: "nft_buy" }, { action: ["toString", {}] }]) {
        assert.equal(nftActionOf(payload), null, JSON.stringify(payload));
        assert.equal(nftEventOf("nft", payload, "eve"), null, JSON.stringify(payload));
    }
});

test("an action's fields are replaced in the shape they came in", () => {
    const clipped = { permlink: PERMLINK, license: "PIXA…" };
    assert.deepEqual(withNftActionData(mint, clipped), { account: "alice", action: [0, clipped], extensions: [] });
    assert.deepEqual(withNftActionData(appbase(mint), clipped),
        { account: "alice", action: { type: "nft_mint", value: clipped }, extensions: [] });
    // The operation it was read from is left as it was.
    assert.equal(mint.action[1].editions, 10);
    assert.equal(withNftActionData({ account: "alice" }, clipped).action, undefined);
});

test("an amount is counted in thousandths from its digits", () => {
    assert.equal(pxsMillisOf("2.000 PXS"), 2000);
    assert.equal(pxsMillisOf("0.001 PXS"), 1);
    assert.equal(pxsMillisOf("123456789.123 PXS"), 123456789123);
    assert.equal(pxsMillisOf("10.000"), 10000);
    assert.equal(pxsMillisOf("10"), 10000);
    assert.equal(pxsMillisOf("4.1 PXS"), 4100);
    assert.equal(pxsMillisOf(nai(2000)), 2000);
    assert.equal(pxsMillisOf({ amount: "0", precision: 3, nai: PXS }), 0);
    assert.equal(pxsMillisOf({ amount: 38000, precision: 3, nai: PXS }), 38000);
    // Sums that a float gets wrong are right in thousandths.
    assert.equal(pxsMillisOf("0.100 PXS") + pxsMillisOf("0.200 PXS"), 300);

    for (const junk of [null, undefined, "", "PXS", "-2.000 PXS", "2.0000 PXS", "2,000 PXS", "1e3 PXS", "2.000 PXS extra",
        {}, [], { amount: "-5", precision: 3 }, { amount: "1.5", precision: 3 }, { amount: null }, 2000, true]) {
        assert.equal(pxsMillisOf(junk), 0, JSON.stringify(junk));
    }
});

test("each action, in the history of the account that signed it", () => {
    assert.deepEqual(nftEventOf("nft", mint, "alice"), {
        kind: "mint", author: "alice", permlink: PERMLINK, edition: 0, editions: 10, royaltyBps: 1000,
        direction: "out", amountMillis: 10000, repeated: false,
    });
    assert.deepEqual(nftEventOf("nft", offer, "carol"), {
        kind: "list", author: "alice", permlink: PERMLINK, edition: 4, priceMillis: 20000,
        direction: "self", amountMillis: 0, repeated: false,
    });
    assert.deepEqual(nftEventOf("nft", withdrawal, "carol"), {
        kind: "unlist", author: "alice", permlink: PERMLINK, edition: 4, direction: "self", amountMillis: 0, repeated: false,
    });
    assert.deepEqual(nftEventOf("nft", gift, "eve"), {
        kind: "gave", author: "alice", permlink: PERMLINK, edition: 4, from: "eve", to: "dave",
        direction: "out", amountMillis: 0, repeated: false,
    });
    assert.deepEqual(nftEventOf("nft", burn, "dave"), {
        kind: "burned", author: "alice", permlink: PERMLINK, edition: 4, from: "dave",
        direction: "out", amountMillis: 0, repeated: false,
    });
});

test("a gift is given in one history and received in the other", () => {
    assert.equal(nftEventOf("nft", gift, "eve").kind, "gave");
    const received = nftEventOf("nft", gift, "dave");
    assert.deepEqual([received.kind, received.from, received.direction, received.edition], ["received", "eve", "in", 4]);
});

test("a purchase from the reserve: the buyer's one row and the creator's one row", () => {
    // bob's history: his own operation, and the sale. alice's: the sale, once.
    const bob = shown("bob", [["nft", reserveBuy], ["nft_sold", reserveSold]]);
    assert.equal(bob.length, 1);
    assert.deepEqual([bob[0].kind, bob[0].seller, bob[0].edition, bob[0].direction, bob[0].amountMillis], ["bought", "alice", 7, "out", 2000]);

    const alice = shown("alice", [["nft_sold", reserveSold]]);
    assert.equal(alice.length, 1);
    assert.deepEqual([alice[0].kind, alice[0].buyer, alice[0].edition, alice[0].direction, alice[0].amountMillis], ["sold", "bob", 7, "in", 2000]);

    // The operation bob signed names no edition (0: from the reserve); it is the one left out.
    const signed = nftEventOf("nft", reserveBuy, "bob");
    assert.deepEqual([signed.kind, signed.edition, signed.repeated], ["buy", 0, true]);
    assert.equal(nftTitleOf(signed), null);
});

test("a resale: one row in each of the three histories, and the amounts add up", () => {
    const eve = shown("eve", [["nft", resaleBuy], ["nft_sold", resaleSold]]);
    const carol = shown("carol", [["nft_sold", resaleSold], ["nft_royalty", resaleRoyalty]]);
    const alice = shown("alice", [["nft_sold", resaleSold], ["nft_royalty", resaleRoyalty]]);

    assert.deepEqual(eve.map((e) => [e.kind, e.direction, e.amountMillis]), [["bought", "out", 20000]]);
    assert.deepEqual(carol.map((e) => [e.kind, e.direction, e.amountMillis]), [["sold", "in", 18000]]);
    assert.deepEqual(alice.map((e) => [e.kind, e.direction, e.amountMillis]), [["royalty", "in", 2000]]);
    // What the buyer paid is what the seller and the creator received.
    assert.equal(eve[0].amountMillis, carol[0].amountMillis + alice[0].amountMillis);

    // The royalty names the NFT by its creator: the operation has no author field.
    assert.deepEqual([alice[0].author, alice[0].permlink, alice[0].edition], ["alice", PERMLINK, 4]);
    assert.deepEqual(nftPartiesOf(alice[0]), ["carol", "eve"]);
    assert.equal(nftPartiesOf(eve[0]), null);

    // The entries left out are there, and marked.
    assert.deepEqual([nftEventOf("nft_sold", resaleSold, "alice").kind, nftEventOf("nft_sold", resaleSold, "alice").repeated], ["resold", true]);
    assert.deepEqual([nftEventOf("nft_royalty", resaleRoyalty, "carol").kind, nftEventOf("nft_royalty", resaleRoyalty, "carol").repeated], ["royalty", true]);
    assert.equal(nftEventOf("nft_royalty", resaleRoyalty, "carol").amountMillis, 0);
});

test("the AppBase API tells the same story", () => {
    const eve = shown("eve", [["nft", appbase(resaleBuy)], ["nft_sold", appbase(resaleSold)]]);
    const carol = shown("carol", [["nft_sold", appbase(resaleSold)], ["nft_royalty", appbase(resaleRoyalty)]]);
    const alice = shown("alice", [["nft_sold", appbase(resaleSold)], ["nft_royalty", appbase(resaleRoyalty)]]);
    assert.deepEqual([eve, carol, alice].map((rows) => rows.map((e) => [e.kind, e.direction, e.amountMillis])),
        [[["bought", "out", 20000]], [["sold", "in", 18000]], [["royalty", "in", 2000]]]);
    assert.deepEqual(nftEventOf("nft", appbase(mint), "alice"), nftEventOf("nft", mint, "alice"));
    assert.deepEqual(nftEventOf("nft", appbase(offer), "carol"), nftEventOf("nft", offer, "carol"));
    assert.deepEqual(nftEventOf("nft", appbase(gift), "dave"), nftEventOf("nft", gift, "dave"));
});

test("a creator who buys an edition back pays the price and is paid the royalty", () => {
    const sold = { ...resaleSold, buyer: "alice" };
    const royalty = { ...resaleRoyalty, buyer: "alice" };
    const alice = shown("alice", [["nft", { ...resaleBuy, account: "alice" }], ["nft_sold", sold], ["nft_royalty", royalty]]);
    assert.deepEqual(alice.map((e) => [e.kind, e.direction, e.amountMillis]), [["bought", "out", 20000], ["royalty", "in", 2000]]);
});

test("a resale that pays no royalty is one entry of the creator's history, and moves nothing of theirs", () => {
    const sold = { ...resaleSold, royalty: "0.000 PXS" };
    const event = nftEventOf("nft_sold", sold, "alice");
    assert.deepEqual([event.kind, event.repeated, event.direction, event.amountMillis], ["resold", false, "self", 0]);
    // The price is still what the row shows; the seller received all of it.
    assert.equal(nftShownMillisOf(event), 20000);
    assert.equal(nftEventOf("nft_sold", sold, "carol").amountMillis, 20000);
});

test("other operations, and payloads that are not objects, are not NFT events", () => {
    assert.equal(nftEventOf("transfer", { from: "a", to: "b", amount: "1.000 PXS" }, "a"), null);
    assert.equal(nftEventOf("nft", null, "a"), null);
    assert.equal(nftEventOf("nft", "nft_buy", "a"), null);
    // A virtual operation with fields missing is still an event, with nothing made up.
    const bare = nftEventOf("nft_sold", {}, "a");
    assert.deepEqual([bare.kind, bare.seller, bare.buyer, bare.edition, bare.amountMillis], ["resold", "", "", 0, 0]);
});

// ── Titles ─────────────────────────────────────────────────────────────────

test("titles name the other account, and the editions a row is about", () => {
    const title = (type, payload, me) => nftTitleOf(nftEventOf(type, payload, me));
    assert.deepEqual(title("nft", mint, "alice"), { key: "components.wallet_history.nft_minted", vars: {}, names: [] });
    assert.deepEqual(title("nft", offer, "carol"), { key: "components.wallet_history.nft_offered", vars: {}, names: [] });
    assert.deepEqual(title("nft", withdrawal, "carol"), { key: "components.wallet_history.nft_withdrawn", vars: {}, names: [] });
    assert.deepEqual(title("nft_sold", resaleSold, "eve"), { key: "components.wallet_history.nft_bought_from", vars: { seller: "carol" }, names: ["seller"] });
    assert.deepEqual(title("nft_sold", resaleSold, "carol"), { key: "components.wallet_history.nft_sold_to", vars: { buyer: "eve" }, names: ["buyer"] });
    assert.deepEqual(title("nft", gift, "eve"), { key: "components.wallet_history.nft_given_to", vars: { to: "dave" }, names: ["to"] });
    assert.deepEqual(title("nft", gift, "dave"), { key: "components.wallet_history.nft_received_from", vars: { from: "eve" }, names: ["from"] });
    assert.deepEqual(title("nft", burn, "dave"), { key: "components.wallet_history.nft_burned", vars: {}, names: [] });
    assert.deepEqual(title("nft_royalty", resaleRoyalty, "alice"), { key: "components.wallet_history.nft_royalty", vars: {}, names: [] });
    assert.deepEqual(title("nft_sold", resaleSold, "alice"), { key: "components.wallet_history.nft_resold", vars: {}, names: [] });
    assert.equal(nftTitleOf(null), null);

    assert.deepEqual(nftEditionsOf(nftEventOf("nft", mint, "alice")),
        { key: "components.post_dialog.edition_count", vars: { edition: { edition: 10 } } });
    assert.deepEqual(nftEditionsOf(nftEventOf("nft_sold", resaleSold, "eve")),
        { key: "components.post_dialog.edition_number", vars: { edition: 4 } });
    // An offer of the reserve names no edition.
    const reserveOffer = { account: "alice", action: [1, { author: "alice", permlink: PERMLINK, edition: 0, price: "2.000 PXS", expiration: "1969-12-31T23:59:59" }] };
    assert.equal(nftEditionsOf(nftEventOf("nft", reserveOffer, "alice")), null);
    assert.equal(nftEditionsOf(null), null);

    // The amount beside a row: what moved, or the price asked for an offer.
    assert.equal(nftShownMillisOf(nftEventOf("nft", mint, "alice")), 10000);
    assert.equal(nftShownMillisOf(nftEventOf("nft", offer, "carol")), 20000);
    assert.equal(nftShownMillisOf(nftEventOf("nft", withdrawal, "carol")), 0);
    assert.equal(nftShownMillisOf(nftEventOf("nft", gift, "dave")), 0);
    assert.equal(nftShownMillisOf(nftEventOf("nft_sold", resaleSold, "carol")), 18000);
    assert.equal(nftShownMillisOf(null), 0);
});

// ── Notifications ──────────────────────────────────────────────────────────

// The sentences of bridge.account_notifications (Pixamind's
// pixamind/sql/runtime/56_nft_notifications.sql), one edition and several.
const NOTIFICATIONS = [
    [{ type: "nft_sold", msg: "@bob bought your copy 4 for 10.000 PXS" }, { type: "nft_sold", actor: "bob", edition: 4, count: 1, amountMillis: 10000 }],
    [{ type: "nft_sold", msg: "@bob bought 3 of your copies for 30.000 PXS" }, { type: "nft_sold", actor: "bob", edition: 0, count: 3, amountMillis: 30000 }],
    [{ type: "nft_royalty", msg: "@eve paid you a royalty of 2.000 PXS on copy 4" }, { type: "nft_royalty", actor: "eve", edition: 4, count: 1, amountMillis: 2000 }],
    [{ type: "nft_royalty", msg: "@eve paid you a royalty of 4.000 PXS on 2 copies" }, { type: "nft_royalty", actor: "eve", edition: 0, count: 2, amountMillis: 4000 }],
    [{ type: "nft_transfer", msg: "@carol gave you copy 4 of an NFT" }, { type: "nft_transfer", actor: "carol", edition: 4, count: 1, amountMillis: 0 }],
    [{ type: "nft_transfer", msg: "@carol gave you 3 copies of an NFT" }, { type: "nft_transfer", actor: "carol", edition: 0, count: 3, amountMillis: 0 }],
];

test("the indexer's six sentences are read into their parts", () => {
    for (const [notification, parts] of NOTIFICATIONS) {
        assert.equal(isNftNotification(notification), true);
        assert.deepEqual(nftNotificationOf(notification), parts, notification.msg);
    }
    // Account names as the chain allows them, and amounts of any size.
    assert.equal(nftNotificationOf({ type: "nft_transfer", msg: "@pixa.bot-2 gave you copy 10000 of an NFT" }).actor, "pixa.bot-2");
    assert.equal(nftNotificationOf({ type: "nft_sold", msg: "@bob bought your copy 1 for 123456789.123 PXS" }).amountMillis, 123456789123);
    // On another chain of the same code the symbol differs; the amount is read all the same.
    assert.equal(nftNotificationOf({ type: "nft_sold", msg: "@bob bought your copy 1 for 5.000 HBD" }).amountMillis, 5000);
});

test("a sentence written another way, or of another type, is left to the indexer's words", () => {
    for (const notification of [
        null, {}, { type: "nft_sold" }, { type: "nft_sold", msg: 12 },
        { type: "vote", msg: "@bob bought your copy 4 for 10.000 PXS" },
        { type: "nft_royalty", msg: "@bob bought your copy 4 for 10.000 PXS" },
        { type: "nft_sold", msg: "@bob bought your copy 4 for 10.000 PXS " },
        { type: "nft_sold", msg: "@bob bought your copy 0 for 10.000 PXS" },
        { type: "nft_sold", msg: "@bob bought your copy 4 for ten PXS" },
        { type: "nft_sold", msg: "@Bob bought your copy 4 for 10.000 PXS" },
        { type: "nft_sold", msg: "bob bought your copy 4 for 10.000 PXS" },
        { type: "nft_sold", msg: "@bob purchased your copy 4 for 10.000 PXS" },
        { type: "nft_transfer", msg: "@carol gave you copy 4 of an NFT\n@mallory gave you copy 5 of an NFT" },
    ]) {
        assert.equal(nftNotificationOf(notification), null, JSON.stringify(notification));
        assert.equal(nftNotificationTextOf(notification, { amount: String }), null);
    }
    assert.equal(isNftNotification({ type: "vote" }), false);
    assert.equal(isNftNotification(null), false);
});

test("the list's sentence and its line of editions", () => {
    const amount = (millis) => `<${millis}>`;
    const said = NOTIFICATIONS.map(([notification]) => nftNotificationTextOf(notification, { amount }));
    assert.deepEqual(said, [
        { primary: { key: "components.notifications_dialog.nft_sold", vars: { actor: "bob", price: "<10000>" } },
          detail: { key: "components.post_dialog.edition_number", vars: { edition: 4 } } },
        { primary: { key: "components.notifications_dialog.nft_sold", vars: { actor: "bob", price: "<30000>" } },
          detail: { key: "components.post_dialog.edition_count", vars: { edition: { edition: 3 } } } },
        { primary: { key: "components.notifications_dialog.nft_royalty", vars: { actor: "eve", amount: "<2000>" } },
          detail: { key: "components.post_dialog.edition_number", vars: { edition: 4 } } },
        { primary: { key: "components.notifications_dialog.nft_royalty", vars: { actor: "eve", amount: "<4000>" } },
          detail: { key: "components.post_dialog.edition_count", vars: { edition: { edition: 2 } } } },
        { primary: { key: "components.notifications_dialog.nft_transfer", vars: { actor: "carol" } },
          detail: { key: "components.post_dialog.edition_number", vars: { edition: 4 } } },
        { primary: { key: "components.notifications_dialog.nft_transfer", vars: { actor: "carol" } },
          detail: { key: "components.post_dialog.edition_count", vars: { edition: { edition: 3 } } } },
    ]);
    // Without a formatter the amount is still a number, never blank.
    assert.equal(nftNotificationTextOf(NOTIFICATIONS[0][0]).primary.vars.price, "10");
});

// ── The words ──────────────────────────────────────────────────────────────

// Every string the module can ask for, with the variables it gives. A locale
// may leave a string out (utils/text falls back to English), but one it has
// must take the same variables: a translation that renamed {{seller}} would
// print the braces in place of the account.
const events = [
    nftEventOf("nft", mint, "alice"), nftEventOf("nft", offer, "carol"), nftEventOf("nft", withdrawal, "carol"),
    nftEventOf("nft_sold", resaleSold, "eve"), nftEventOf("nft_sold", resaleSold, "carol"), nftEventOf("nft_sold", resaleSold, "alice"),
    nftEventOf("nft", gift, "eve"), nftEventOf("nft", gift, "dave"), nftEventOf("nft", burn, "dave"),
    nftEventOf("nft_royalty", resaleRoyalty, "alice"),
];
const asked = new Map();
for (const event of events) {
    for (const said of [nftTitleOf(event), nftEditionsOf(event)]) if (said) asked.set(said.key, said.vars);
}
for (const [notification] of NOTIFICATIONS) {
    const said = nftNotificationTextOf(notification, { amount: String });
    asked.set(said.primary.key, said.primary.vars);
    asked.set(said.detail.key, said.detail.vars);
}

const localesDir = fileURLToPath(new URL("../../src/js/locales/", import.meta.url));
const languages = readdirSync(localesDir).filter((f) => /^[a-z]{2}\.js$/.test(f)).map((f) => f.slice(0, 2)).sort();
const at = (catalogue, key) => key.split(".").reduce((node, part) => (node && typeof node === "object" ? node[part] : undefined), catalogue);
// {{name}}: a variable. {{{_plurals.name}}} with its %n: a count and its noun.
const variablesOf = (string) => {
    const plurals = [...string.matchAll(/\{\{\{_plurals\.([A-Za-z0-9_]+)\}\}\}/g)].map((m) => m[1]);
    const plain = [...string.replace(/\{\{\{[^}]*\}\}\}/g, "").matchAll(/\{\{([A-Za-z0-9_]+)\}\}/g)].map((m) => m[1]);
    return [...new Set([...plain, ...plurals])].sort();
};

test("the words exist in English, and every language that has them takes the same variables", async () => {
    assert.equal(asked.size, 15);      // 10 titles, 3 sentences, "Edition #4" and "10 editions"
    assert.ok(languages.includes("en") && languages.length >= 2, languages.join(" "));
    for (const language of languages) {
        const catalogue = (await load("locales", language)).default;
        for (const [key, vars] of asked) {
            const string = at(catalogue, key);
            if (language === "en") assert.equal(typeof string, "string", `${key} is missing in English`);
            if (string === undefined) continue;
            assert.equal(typeof string, "string", `${language} ${key}`);
            assert.ok(string.trim().length > 0, `${language} ${key} is empty`);
            assert.deepEqual(variablesOf(string), Object.keys(vars).sort(), `${language} ${key}: ${string}`);
        }
    }
});
