// ═════════════════════════════════════════════════════════════════════════════
// utils/nftHistory.js — NFT operations and notifications, as an account reads them
// ═════════════════════════════════════════════════════════════════════════════
// From hardfork 31 three operations say what happens to NFTs, and the node
// files each in the history of the accounts it concerns:
//
//   nft           an account's own action — mint, offer, withdraw, buy, give —
//                 in the history of the account that signed it, and of the
//                 account a gift goes to
//   nft_sold      virtual: an edition changed owner for a price. In the
//                 history of the seller, the buyer and the creator
//   nft_royalty   virtual: the creator's share of a sale someone else made.
//                 In the history of the creator and of the seller
//
// One purchase is therefore up to three entries of the same history.
// nftEventOf() says what an entry is for the account whose history it is in,
// and marks the entries that repeat what another one already tells. The
// wallet's History tab (utils/chainOps), the profile's History tab
// (pages/Profile, TimelineEvent) and the transaction inspector all read the
// operations through it, so a sale shows once and reads the same everywhere.
//
// The indexer also tells the accounts concerned, as notifications of three
// types: nft_sold, nft_royalty, nft_transfer. nftNotificationOf() reads the
// parts of their English sentence, for the bell's list to say it in the
// reader's language.
//
// This file imports nothing and touches no DOM: worker/test/nft-history.test.js
// runs it as it is.

/**
 * The actions an `nft` operation carries, in the chain's order: the Condenser
 * API names an action by its position in this list.
 */
export const NFT_ACTIONS = Object.freeze(["nft_mint", "nft_list", "nft_unlist", "nft_buy", "nft_transfer"]);

/** The three operations of the NFT feature, as an account history names them. */
export const NFT_OPERATIONS = Object.freeze(["nft", "nft_sold", "nft_royalty"]);

/** The account an edition is given to in order to burn it. */
const BURN_ACCOUNT = "null";

const isObject = (v) => !!v && typeof v === "object" && !Array.isArray(v);
const text = (v) => (typeof v === "string" ? v : "");
const whole = (v) => {
    const n = Number(v);
    return Number.isInteger(n) && n >= 0 ? n : 0;
};

/**
 * The action of an `nft` operation, whichever API answered it:
 *   Condenser   [3, {…}], and ["nft_buy", {…}] as an application writes it
 *   AppBase     { type: "nft_buy", value: {…} }
 *
 * @param {object} payload - the operation's payload: { account, action, extensions }
 * @returns {{name: string, data: object}|null} null when it is not one of NFT_ACTIONS
 */
export function nftActionOf(payload) {
    const action = payload && payload.action;
    let tag;
    let data;
    if (Array.isArray(action)) {
        tag = action[0];
        data = action[1];
    } else if (isObject(action)) {
        tag = action.type;
        data = action.value;
    } else {
        return null;
    }
    const name = typeof tag === "number" ? NFT_ACTIONS[tag] : tag;
    if (typeof name !== "string" || NFT_ACTIONS.indexOf(name) === -1 || !isObject(data)) return null;
    return { name, data };
}

/**
 * `payload` with `data` as the fields of its action, in the shape the action
 * came in. The payload itself when it carries no action nftActionOf() reads.
 */
export function withNftActionData(payload, data) {
    if (!nftActionOf(payload)) return payload;
    const action = payload.action;
    return {
        ...payload,
        action: Array.isArray(action) ? [action[0], data, ...action.slice(2)] : { ...action, value: data },
    };
}

/**
 * Thousandths of a PXS in an amount as the chain writes it: "2.000 PXS"
 * (Condenser) or { amount: "2000", precision: 3, nai } (AppBase). Counted from
 * the digits, never through a float. 0 for anything that is not an amount.
 */
export function pxsMillisOf(asset) {
    if (typeof asset === "string") {
        const m = /^(\d{1,12})(?:\.(\d{1,3}))?(?:\s+[A-Z]{3,6})?$/.exec(asset.trim());
        if (!m) return 0;
        return Number(m[1]) * 1000 + Number(((m[2] || "") + "000").slice(0, 3));
    }
    if (isObject(asset) && asset.amount != null) {
        const digits = String(asset.amount);
        if (!/^\d{1,15}$/.test(digits)) return 0;
        const precision = Number.isInteger(asset.precision) ? asset.precision : 3;
        if (precision === 3) return Number(digits);
        if (precision < 0 || precision > 12) return 0;
        // Another precision: brought to thousandths on the digits, rounding down.
        const padded = precision < 3 ? digits + "0".repeat(3 - precision) : digits.slice(0, digits.length - (precision - 3)) || "0";
        return Number(padded);
    }
    return 0;
}

/**
 * What an NFT operation is in the history of `me`:
 *
 *   kind        "mint"      me minted the post, in `editions` editions
 *               "list"      me offered an edition, or the reserve (edition 0), at a price
 *               "unlist"    me withdrew that offer
 *               "buy"       me signed a purchase (edition 0: from the reserve)
 *               "bought"    me bought `edition` from `seller`
 *               "sold"      me sold `edition` to `buyer`
 *               "gave"      me gave `edition` to `to`
 *               "received"  `from` gave `edition` to me
 *               "burned"    the edition was given to the null account
 *               "royalty"   a sale of `edition` by `seller` to `buyer` paid the creator a royalty
 *               "resold"    `seller` sold `edition` of an NFT me created to `buyer`
 *   author, permlink, edition   the NFT, and the edition (0: none, or the reserve)
 *   direction   "in", "out" or "self": which way PXS or the edition went for me
 *   amountMillis   what the operation moved on me's PXS balance, in thousandths
 *                  (the direction says which way); 0 when it moved nothing
 *   repeated    true when another entry of the same history tells this already,
 *               with more to it: a history shows the other one only
 *               · "buy": the nft_sold beside it names the edition and its seller
 *               · "resold" that paid a royalty: the nft_royalty beside it says how much
 *               · "royalty" in the seller's history: its nft_sold is what it received
 *
 * @param {string} type    - "nft", "nft_sold" or "nft_royalty"
 * @param {object} payload - the operation's payload, Condenser or AppBase
 * @param {string} me      - the account whose history the operation is in
 * @returns {object|null} null when `type` is not an NFT operation, or carries no action known here
 */
export function nftEventOf(type, payload, me) {
    const d = isObject(payload) ? payload : {};

    if (type === "nft") {
        const action = nftActionOf(d);
        if (!action) return null;
        const a = action.data;
        const signer = text(d.account);
        const nft = { author: text(a.author), permlink: text(a.permlink), edition: whole(a.edition) };
        switch (action.name) {
            case "nft_mint":
                return {
                    kind: "mint", author: signer, permlink: nft.permlink, edition: 0,
                    editions: whole(a.editions), royaltyBps: whole(a.royalty),
                    direction: "out", amountMillis: pxsMillisOf(a.fee), repeated: false,
                };
            case "nft_list":
                return { kind: "list", ...nft, priceMillis: pxsMillisOf(a.price), direction: "self", amountMillis: 0, repeated: false };
            case "nft_unlist":
                return { kind: "unlist", ...nft, direction: "self", amountMillis: 0, repeated: false };
            case "nft_buy": {
                const price = pxsMillisOf(a.price);
                return { kind: "buy", ...nft, buyer: signer, priceMillis: price, direction: "out", amountMillis: price, repeated: true };
            }
            default: {      // nft_transfer
                const to = text(a.to);
                if (to === BURN_ACCOUNT) return { kind: "burned", ...nft, from: signer, direction: "out", amountMillis: 0, repeated: false };
                if (to === me && signer !== me) return { kind: "received", ...nft, from: signer, direction: "in", amountMillis: 0, repeated: false };
                return { kind: "gave", ...nft, from: signer, to, direction: "out", amountMillis: 0, repeated: false };
            }
        }
    }

    if (type === "nft_sold") {
        const price = pxsMillisOf(d.price);
        const royalty = pxsMillisOf(d.royalty);
        const sale = {
            author: text(d.author), permlink: text(d.permlink), edition: whole(d.edition),
            seller: text(d.seller), buyer: text(d.buyer), priceMillis: price, royaltyMillis: royalty,
        };
        if (sale.buyer === me) return { kind: "bought", ...sale, direction: "out", amountMillis: price, repeated: false };
        if (sale.seller === me) return { kind: "sold", ...sale, direction: "in", amountMillis: Math.max(0, price - royalty), repeated: false };
        // In the creator's history, a sale between two others.
        return { kind: "resold", ...sale, direction: "self", amountMillis: 0, repeated: royalty > 0 };
    }

    if (type === "nft_royalty") {
        const royalty = pxsMillisOf(d.royalty);
        const mine = text(d.creator) === me;
        return {
            kind: "royalty", author: text(d.creator), permlink: text(d.permlink), edition: whole(d.edition),
            seller: text(d.seller), buyer: text(d.buyer), royaltyMillis: royalty,
            direction: mine ? "in" : "self", amountMillis: mine ? royalty : 0, repeated: !mine,
        };
    }

    return null;
}

/**
 * The title of an event, as a translation key and its variables: a short
 * label in the voice of the wallet's other rows ("Received from @alice"), the
 * account whose history it is left unsaid. `names` lists the variables that
 * hold an account name, for a caller that makes them links.
 *
 * null for a "buy": it is only ever a repeated entry, and its nft_sold has
 * the title ("NFT bought from @seller").
 *
 * @returns {{key: string, vars: object, names: string[]}|null}
 */
export function nftTitleOf(event) {
    const label = (name, vars, names) => ({ key: "components.wallet_history." + name, vars: vars || {}, names: names || [] });
    switch (event && event.kind) {
        case "mint": return label("nft_minted");
        case "list": return label("nft_offered");
        case "unlist": return label("nft_withdrawn");
        case "bought": return label("nft_bought_from", { seller: event.seller }, ["seller"]);
        case "sold": return label("nft_sold_to", { buyer: event.buyer }, ["buyer"]);
        case "gave": return label("nft_given_to", { to: event.to }, ["to"]);
        case "received": return label("nft_received_from", { from: event.from }, ["from"]);
        case "burned": return label("nft_burned");
        case "royalty": return label("nft_royalty");
        case "resold": return label("nft_resold");
        default: return null;
    }
}

/**
 * Which editions an event is about, as a translation key and its variables:
 * "Edition #4", or "10 editions" for a mint. null when it names none: an
 * offer of the reserve, or its withdrawal.
 *
 * @returns {{key: string, vars: object}|null}
 */
export function nftEditionsOf(event) {
    if (!event) return null;
    if (event.kind === "mint") {
        return event.editions > 0 ? { key: "components.post_dialog.edition_count", vars: { edition: { edition: event.editions } } } : null;
    }
    return event.edition > 0 ? { key: "components.post_dialog.edition_number", vars: { edition: event.edition } } : null;
}

/**
 * The amount a row of a history shows for an event, in thousandths of a PXS:
 * what it moved on the account's balance, or the price asked for an offer
 * (which moves nothing). 0 when there is none to show.
 */
export function nftShownMillisOf(event) {
    if (!event) return 0;
    if (event.kind === "list") return event.priceMillis || 0;
    if (event.kind === "resold") return event.priceMillis || 0;
    return event.amountMillis || 0;
}

/**
 * The two accounts of a sale the account whose history it is took no part
 * in — the royalty it paid, or the resale — as [seller, buyer]. null for the
 * other events, whose title names the other account.
 */
export function nftPartiesOf(event) {
    if (!event || (event.kind !== "royalty" && event.kind !== "resold")) return null;
    return event.seller && event.buyer ? [event.seller, event.buyer] : null;
}

// ── Notifications ──────────────────────────────────────────────────────────

/** The notification types the indexer writes for NFTs (Pixamind, after 1.0.0). */
export const NFT_NOTIFICATION_TYPES = Object.freeze(["nft_sold", "nft_royalty", "nft_transfer"]);

/** Whether a notification is one of the three NFT types. */
export const isNftNotification = (notification) => (
    !!notification && NFT_NOTIFICATION_TYPES.indexOf(notification.type) !== -1
);

// The indexer's sentences, one edition or several (it gathers what two
// accounts did with one NFT in a block into one notification):
//   @bob bought your copy 4 for 10.000 PXS         @bob bought 3 of your copies for 30.000 PXS
//   @eve paid you a royalty of 2.000 PXS on copy 4   … of 4.000 PXS on 2 copies
//   @carol gave you copy 4 of an NFT                @carol gave you 3 copies of an NFT
const ACTOR = "@([a-z][a-z0-9.-]{2,15})";
const AMOUNT = "(\\d{1,12}(?:\\.\\d{1,3})?) [A-Z]{3,6}";
const NUMBER = "([1-9]\\d{0,4})";
const SENTENCES = {
    nft_sold: [
        { re: new RegExp(`^${ACTOR} bought your copy ${NUMBER} for ${AMOUNT}$`), read: (m) => ({ edition: Number(m[2]), count: 1, amount: m[3] }) },
        { re: new RegExp(`^${ACTOR} bought ${NUMBER} of your copies for ${AMOUNT}$`), read: (m) => ({ edition: 0, count: Number(m[2]), amount: m[3] }) },
    ],
    nft_royalty: [
        { re: new RegExp(`^${ACTOR} paid you a royalty of ${AMOUNT} on copy ${NUMBER}$`), read: (m) => ({ edition: Number(m[3]), count: 1, amount: m[2] }) },
        { re: new RegExp(`^${ACTOR} paid you a royalty of ${AMOUNT} on ${NUMBER} copies$`), read: (m) => ({ edition: 0, count: Number(m[3]), amount: m[2] }) },
    ],
    nft_transfer: [
        { re: new RegExp(`^${ACTOR} gave you copy ${NUMBER} of an NFT$`), read: (m) => ({ edition: Number(m[2]), count: 1, amount: "" }) },
        { re: new RegExp(`^${ACTOR} gave you ${NUMBER} copies of an NFT$`), read: (m) => ({ edition: 0, count: Number(m[2]), amount: "" }) },
    ],
};

/**
 * The parts of an NFT notification:
 *   { type, actor, edition, count, amountMillis }
 * `edition` is the edition's number when the notification is about one
 * (count 1), and 0 when it gathers `count` of them. `amountMillis` is the
 * price or the royalty in thousandths of a PXS, 0 for a gift.
 *
 * null for another type, and for a sentence that is not written as above: the
 * list then shows the indexer's own words.
 *
 * @param {{type: string, msg: string}} notification - one entry of bridge.account_notifications
 */
export function nftNotificationOf(notification) {
    if (!isNftNotification(notification) || typeof notification.msg !== "string") return null;
    const sentences = SENTENCES[notification.type];
    for (let i = 0; i < sentences.length; i++) {
        const m = sentences[i].re.exec(notification.msg);
        if (!m) continue;
        const parts = sentences[i].read(m);
        return {
            type: notification.type,
            actor: m[1],
            edition: parts.edition,
            count: parts.count,
            amountMillis: pxsMillisOf(parts.amount),
        };
    }
    return null;
}

/**
 * What the bell's list says for an NFT notification, as translation keys and
 * their variables: a sentence ("@bob bought your NFT for 10.000 PXS") and,
 * under it, which editions ("Edition #4", "3 editions").
 * `format.amount(millis)` writes the amount. null when nftNotificationOf()
 * cannot read the notification.
 *
 * @returns {{primary: {key: string, vars: object}, detail: {key: string, vars: object}}|null}
 */
export function nftNotificationTextOf(notification, format) {
    const parts = nftNotificationOf(notification);
    if (!parts) return null;
    const amount = format && typeof format.amount === "function" ? format.amount(parts.amountMillis) : String(parts.amountMillis / 1000);
    const vars = { actor: parts.actor };
    if (parts.type === "nft_sold") vars.price = amount;
    if (parts.type === "nft_royalty") vars.amount = amount;
    return {
        primary: { key: "components.notifications_dialog." + parts.type, vars },
        detail: parts.count > 1
            ? { key: "components.post_dialog.edition_count", vars: { edition: { edition: parts.count } } }
            : { key: "components.post_dialog.edition_number", vars: { edition: parts.edition } },
    };
}
