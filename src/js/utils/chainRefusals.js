// ═════════════════════════════════════════════════════════════════════════════
// utils/chainRefusals.js — what the rules of hardfork 32 refuse, for the user
// ═════════════════════════════════════════════════════════════════════════════
// A node explains a refused transaction in English, and with amounts as JSON.
// The refusals that hardfork 32 added have a translation: explainRefusal() puts
// its key on the error, `errorKey` (+ `errorVars`), next to the message, which
// stays as the node wrote it for logic and logs. errorText() in utils/text.js
// shows the one or the other. Any other error is left as it is.
//
// The sentences are the node's (pixacore: blacklist_guard.cpp,
// database_conversion_power.cpp, hive_evaluator_transfer.cpp,
// nft_evaluator.cpp). A node that words one differently only loses the
// translation.
//
// This file imports nothing: worker/test/chain-refusals.test.js runs it as it
// is.

const KEYS = "components.chain_refusals.";

const REFUSALS = [
    // "Account alice is on the transfer blacklist …" for the sender itself,
    // "alice can't sell: the account is on …" for the seller of an NFT,
    // "Escrow opened by alice can't be approved: the account is on …".
    { says: /^(?:Account |Escrow opened by )?([a-z0-9.-]+) .*on the transfer blacklist of the witnesses/, key: "restricted_no_value_can_leave", account: true },
    { says: /^Account ([a-z0-9.-]+) is on the vote blacklist of the witnesses/, key: "restricted_it_cannot_vote", account: true },
    { says: /can't convert that much in seven days/, key: "over_the_weekly_conversion_limit" },
    { says: /would bring the debt ratio to its limit/, key: "the_pxs_supply_would_reach_its_limit" },
    { says: /have to be worth more than PXS it holds/, key: "your_pxp_has_to_be_worth_more" },
    { says: /too low - (?:conversion gives no PIXA|PXS have no value)/, key: "the_amount_is_too_small_to_convert" },
];

/** The translation of a node's message: { key, vars }, or null when it is another refusal. */
export const refusalOf = (message) => {
    const text = typeof message === "string" ? message : "";
    for (const { says, key, account } of REFUSALS) {
        const m = says.exec(text);
        if (m) return { key: KEYS + key, vars: account ? { account: m[1] } : undefined };
    }
    return null;
};

/** The same error, with `errorKey` and `errorVars` when its message has a translation. */
export const explainRefusal = (error) => {
    const refusal = error && !error.errorKey ? refusalOf(error.message) : null;
    if (refusal) {
        error.errorKey = refusal.key;
        error.errorVars = refusal.vars;
    }
    return error;
};
