import * as React from "preact/compat";
import withStyles from "@material-ui/core/styles/withStyles";
import Dialog from "@material-ui/core/Dialog";
import DialogTitle from "@material-ui/core/DialogTitle";
import DialogContent from "@material-ui/core/DialogContent";
import DialogActions from "@material-ui/core/DialogActions";
import Button from "@material-ui/core/Button";
import Checkbox from "@material-ui/core/Checkbox";
import FormControlLabel from "@material-ui/core/FormControlLabel";
import TextField from "@material-ui/core/TextField";
import InputAdornment from "@material-ui/core/InputAdornment";
import Typography from "@material-ui/core/Typography";
import CircularProgress from "@material-ui/core/CircularProgress";
import PixaSupra from "../icons/PixaSupra";
import * as actions from "../actions/utils";
import { usePrices } from "../hooks/usePrices";
import { t, errorText, useLanguage } from "../utils/text";
import { formatAmount, formatWorth } from "../utils/numberFormat";
import { accountNameOf } from "../utils/reblog";
import {
    NFT_SYMBOL, NFT_DECIMALS, NFT_BURN_ACCOUNT,
    toMillis, millisToAsset, millisToNumber, nftIdOf, cleanPriceInput, priceProblem, royaltyTextOf, saleSplitMillis, showCleaned,
} from "../utils/nft";

const { useState, useEffect, useCallback, useMemo, useRef } = React;

/* ════════════════════════════════════════════════════════════════════════
 * NftActionDialog — what an edition's owner or a buyer does with it, from
 * the NFTs tab of PostDialog. One dialog, five actions (`action.kind`):
 *
 *   "buy"    take an offer: an edition (`edition` >= 1) or, with edition 0,
 *            the next edition of the creator's reserve
 *   "sell"   offer an edition at a fixed price in PXS, or change its price;
 *            edition 0 offers the creator's whole reserve at one price
 *   "give"   give an edition to another account — no payment, no royalty
 *   "burn"   give it to `null`, for good
 *
 * (Withdrawing an offer needs nothing asked: the tab sends it directly.)
 *
 * Each is one `nft` operation signed with the ACTIVE key (api.nft.*), and
 * none can be taken back once it is in a block. So, like MintNftDialog, the
 * dialog first reads what the chain holds AT HEAD BLOCK for this edition
 * (api.nft.getChainState) — the tab shows the indexer's view, a block or two
 * behind, and an action is checked against the chain:
 *
 *   · buy: the price shown and signed is the chain's asking price at that
 *     moment. The chain refuses a purchase whose price is not the asking
 *     price to the thousandth, so nobody pays a price changed after they
 *     agreed to one — and when the tab's price was stale, the dialog says
 *     the price changed instead of failing. How the price is shared (the
 *     seller's part, the creator's royalty) is shown before signing; an
 *     edition that is no longer for sale, or the buyer's own, gets a notice
 *     instead of a button. The amount is held to the buyer's PXS balance.
 *   · sell: only the owner; the royalty that a sale will pay the creator is
 *     shown for the price typed.
 *   · give: the receiver has to be an existing account, checked before the
 *     key is asked for; never the giver.
 *   · burn: an explicit "I understand".
 *
 *   <NftActionDialog open={…} action={{ kind, author, permlink, edition, price? }}
 *                    api={api} account={viewer}
 *                    onClose={…} onDone={(action, result) => …} />
 *
 * `action` should outlive `open`, so the dialog fades out on what it showed.
 * `onDone` fires once the operation is in a block; the tab then waits for
 * the indexer to reach that block and reads its lists again.
 * ════════════════════════════════════════════════════════════════════════ */

const READ_TIMEOUT_MS = 8000;

const styles = theme => ({
    dialogPaper: {
        backgroundColor: "#181818",
        borderRadius: "21px",
        color: "#fff",
        width: "100%",
    },
    dialogTitle: {
        "& .MuiTypography-h6": {
            color: "#fff",
            fontWeight: "bold",
            fontFamily: '"Industry Book", "Normative Pro"',
        },
        paddingBottom: 4,
    },
    subtitle: {
        color: "#888",
        fontSize: "0.8rem",
        marginTop: 2,
        wordBreak: "break-all",
    },
    intro: { color: "#aaa" },
    loading: {
        display: "flex",
        justifyContent: "center",
        padding: theme.spacing(4, 0),
    },
    facts: {
        margin: theme.spacing(2, 0, 1, 0),
        padding: theme.spacing(1.5),
        borderRadius: "21px",
        border: "1px solid #333",
    },
    fact: {
        display: "flex",
        justifyContent: "space-between",
        alignItems: "baseline",
        gap: 16,
        margin: "2px 0",
    },
    factLabel: { color: "#888", fontSize: "0.8rem" },
    factValue: { color: "#ddd", fontSize: "0.8rem", textAlign: "right" },
    factStrong: { color: "#fff", fontSize: "1rem", fontWeight: "bold", textAlign: "right" },
    helper: { color: "#888", fontSize: "0.75rem", marginTop: theme.spacing(0.5), marginLeft: theme.spacing(1.5), minHeight: "1.2em" },
    helperError: { color: "#ddd" },
    notice: {
        marginTop: theme.spacing(2),
        padding: theme.spacing(1.5),
        borderRadius: "21px",
        backgroundColor: "#242424",
        color: "#ddd",
    },
    note: { color: "#666", display: "block", marginTop: theme.spacing(1.5) },
    ack: {
        margin: theme.spacing(0.5, 0, 0, -1),
        "& .MuiFormControlLabel-label": { color: "#ddd", fontSize: "0.85rem" },
        "& .MuiCheckbox-root": { color: "#888" },
        "& .MuiCheckbox-root.Mui-checked": { color: "#fff" },
    },
    cancelButton: { color: "#888" },
    confirmButton: {
        backgroundColor: "#fff",
        color: "#000",
        fontWeight: "bold",
        borderRadius: "21px",
        padding: "6px 24px",
        "&:hover": { backgroundColor: "#ddd" },
        "&.Mui-disabled": { backgroundColor: "#333", color: "#777" },
    },
});

// The price field is a plain text field with a sanitizer (utils/nft
// cleanPriceInput), not the NumericFormat the wallet's amount fields use. That
// component corrects its text and caret in effects that run a frame after a
// key; a second key inside that frame — two fingers at once, or any typing on
// a device slow enough to stretch the frame — leaves it re-rendering without
// end, and the tab freezes. A dialog that asks for a signature must not be
// able to do that. The field keeps "." or "," as typed; toMillis reads both.
const STYLE_PRICE_ICON = Object.freeze({ margin: "0px 8px -24px 0px", fontSize: "1.5em" });

const amountText = (millis) => formatAmount(millisToNumber(millis), NFT_SYMBOL, NFT_DECIMALS);

// Never rejects, never hangs: null when the read fails or takes too long.
const settled = (read, ms) => new Promise((resolve) => {
    let done = false;
    const timer = setTimeout(() => { if (!done) { done = true; resolve(null); } }, ms);
    let promise;
    try { promise = read(); } catch (e) { promise = null; }
    Promise.resolve(promise).then(
        (v) => { if (!done) { done = true; clearTimeout(timer); resolve(v == null ? null : v); } },
        () => { if (!done) { done = true; clearTimeout(timer); resolve(null); } },
    );
});

const ACCOUNT_RE = /^[a-z][a-z0-9.-]{2,15}$/;

/**
 * What the chain's answer means for an action — one reading for the notice,
 * the facts and the button:
 *   { block, price, seller, next }
 * `block` is why the action cannot go ahead (null when it can): "reading",
 * "unreadable", "not_minted", "no_edition", "burned", "not_for_sale",
 * "own_edition", "not_owner", "empty_reserve". `price` is the chain's asking
 * price in thousandths (0 when there is none), `seller` who would be paid,
 * `next` the edition a buyer of the reserve gets.
 */
export const readAction = (action, viewer, read) => {
    const none = { block: "reading", price: 0, seller: "", next: 0 };
    if (!action || !read) return none;
    if (read.state === null) return { ...none, block: "unreadable" };
    const { nft, edition } = read.state;
    if (!nft) return { ...none, block: "not_minted" };
    const creator = nft.author;
    const reserve = action.edition === 0;

    if (reserve) {
        const price = nft.reserve_listed ? toMillis(nft.reserve_price) : 0;
        const base = { price, seller: creator, next: nft.reserve_next };
        if (action.kind === "buy") {
            if (!nft.reserve_listed || nft.reserve < 1 || price < 1) return { ...base, block: "not_for_sale" };
            if (viewer === creator) return { ...base, block: "own_edition" };
            return { ...base, block: null };
        }
        // Offering the reserve is the creator's alone.
        if (viewer !== creator) return { ...base, block: "not_owner" };
        if (nft.reserve < 1) return { ...base, block: "empty_reserve" };
        return { ...base, block: null };
    }

    if (!edition || action.edition > nft.editions) return { ...none, block: "no_edition" };
    const price = edition.listed ? toMillis(edition.price) : 0;
    const base = { price, seller: edition.owner, next: 0 };
    if (edition.burned) return { ...base, block: "burned" };
    if (action.kind === "buy") {
        if (!edition.listed || price < 1) return { ...base, block: "not_for_sale" };
        if (edition.owner === viewer) return { ...base, block: "own_edition" };
        return { ...base, block: null };
    }
    if (edition.owner !== viewer) return { ...base, block: "not_owner" };
    return { ...base, block: null };
};

function NftActionDialogInner({ classes, open, onClose, api, account, action, onDone }) {
    useLanguage();
    const { pxsUsdPrice, fiatRate, currency } = usePrices(api);

    const viewer = accountNameOf(account);
    const kind = (action && action.kind) || "";
    const author = accountNameOf(action && action.author);
    const permlink = (action && action.permlink) || "";
    const edition = action && Number.isInteger(action.edition) ? action.edition : -1;
    const reserve = edition === 0;

    const [price, setPrice] = useState("");
    const [to, setTo] = useState("");
    const [toProblem, setToProblem] = useState("");     // "", "invalid", "self", "unknown"
    const [ack, setAck] = useState(false);
    const [sending, setSending] = useState(false);
    const sentRef = useRef(false);
    // What the chain holds, read when the dialog opens, tagged with what it
    // was read for: { key, opening, state: { nft, edition } | null, balance }.
    const [chain, setChain] = useState(null);
    // Which opening this is. Counted while rendering, so the very first frame
    // of a new opening already ignores what the previous one read — the same
    // edition reopened must not show, even for a frame, a price that may have
    // changed. (While the dialog fades out the number stands, and so does
    // what it shows.)
    const openingRef = useRef(0);
    const wasOpenRef = useRef(false);
    if (open && !wasOpenRef.current) openingRef.current++;
    wasOpenRef.current = !!open;
    const opening = openingRef.current;

    const subject = viewer && author && permlink && edition >= 0 && kind ? `${viewer}|${kind}|${author}/${permlink}/${edition}` : "";
    useEffect(() => {
        if (!open || !subject) return undefined;
        let cancelled = false;
        setPrice("");
        setTo("");
        setToProblem("");
        setAck(false);
        setSending(false);
        setChain(null);
        sentRef.current = false;
        const has = (group, name) => !!(api && api[group] && typeof api[group][name] === "function");
        Promise.all([
            settled(() => (has("nft", "getChainState") ? api.nft.getChainState(author, permlink, edition) : null), READ_TIMEOUT_MS),
            settled(() => (kind === "buy" && has("accounts", "getAccounts") ? api.accounts.getAccounts([viewer], true) : null), READ_TIMEOUT_MS),
        ]).then(([state, accounts]) => {
            if (cancelled) return;
            const own = Array.isArray(accounts) ? accounts[0] : null;
            setChain({
                key: subject,
                opening: openingRef.current,
                state: state && typeof state === "object" ? state : null,
                balance: own && typeof own.pxs_balance === "string" ? toMillis(own.pxs_balance) : null,
            });
            // Changing the price of an offer starts from the price it has.
            if (kind === "sell" && state && typeof state === "object") {
                const current = edition === 0
                    ? (state.nft && state.nft.reserve_listed ? state.nft.reserve_price : null)
                    : (state.edition && state.edition.listed ? state.edition.price : null);
                if (current) setPrice(String(millisToNumber(toMillis(current))));
            }
        });
        return () => { cancelled = true; };
    }, [open, subject]); // eslint-disable-line react-hooks/exhaustive-deps

    const read = chain && chain.key === subject && chain.opening === opening ? chain : null;
    const view = useMemo(() => readAction(action, viewer, read), [action, viewer, read]);
    const nft = read && read.state ? read.state.nft : null;
    const creator = nft ? nft.author : author;
    const royaltyBps = nft ? nft.royalty : 0;
    const balance = read ? read.balance : null;
    const wasListed = view.price > 0;

    // ── What would be signed ────────────────────────────────────────────
    const typedIssue = kind === "sell" ? priceProblem(price) : null;
    const amount = kind === "buy" ? view.price : (kind === "sell" && typedIssue === null ? toMillis(price) : 0);
    // Who is paid what on a sale at `amount`: the seller is the creator for
    // the reserve and for an edition the creator holds.
    const sellerName = kind === "buy" ? view.seller : viewer;
    const split = saleSplitMillis(amount, royaltyBps, sellerName === creator);
    const overBalance = kind === "buy" && balance != null && amount > balance;
    // The tab's price was a block or two old: say so rather than fail.
    const expected = kind === "buy" && action && action.price ? toMillis(action.price) : 0;
    const priceChanged = kind === "buy" && view.block === null && expected > 0 && expected !== view.price;

    const receiver = accountNameOf(to);
    const receiverValid = ACCOUNT_RE.test(receiver) && receiver !== viewer && receiver !== NFT_BURN_ACCOUNT;

    const apiReady = !!(api && api.nft);
    let ready = !!open && view.block === null && !sending && apiReady;
    if (kind === "buy") ready = ready && amount > 0 && !overBalance;
    else if (kind === "sell") ready = ready && typedIssue === null && amount > 0 && !(wasListed && amount === view.price);
    else if (kind === "give") ready = ready && receiverValid && toProblem === "";
    else if (kind === "burn") ready = ready && ack;
    else ready = false;

    const handlePrice = useCallback((e) => {
        setPrice(showCleaned(e, cleanPriceInput(e && e.target ? e.target.value : "")));
    }, []);
    const handleTo = useCallback((e) => {
        setTo(showCleaned(e, String(e && e.target ? e.target.value : "").replace(/^@+/, "").toLowerCase().replace(/[^a-z0-9.-]/g, "").slice(0, 16)));
        setToProblem("");
    }, []);

    const handleConfirm = useCallback(async () => {
        if (!ready || sentRef.current) return;
        sentRef.current = true;
        setSending(true);
        const release = () => { sentRef.current = false; setSending(false); };
        const target = { account: viewer, author, permlink, edition };
        let result;
        let done = "";
        try {
            if (kind === "buy") {
                result = await api.nft.buy({ ...target, price: millisToAsset(amount) });
                done = t("components.nft_action_dialog.bought", { amount: amountText(amount) });
            } else if (kind === "sell") {
                result = await api.nft.list({ ...target, price: millisToAsset(amount) });
                done = t("components.nft_action_dialog.listed", { amount: amountText(amount) });
            } else if (kind === "give") {
                // The receiver has to exist: asked before the key is.
                const found = await settled(() => api.accounts.getAccounts([receiver], true), READ_TIMEOUT_MS);
                if (!Array.isArray(found) || !found[0]) {
                    setToProblem("unknown");
                    release();
                    return;
                }
                result = await api.nft.transfer({ ...target, to: receiver });
                done = t("components.nft_action_dialog.given", { edition, account: receiver });
            } else {
                result = await api.nft.burn(target);
                done = t("components.nft_action_dialog.burned", { edition });
            }
        } catch (e) {
            console.warn("[NftActionDialog] " + kind + " failed:", e && e.message);
            actions.trigger_snackbar(errorText(e, t("components.nft_action_dialog.failed")), 7000);
            release();
            return;
        }
        actions.trigger_snackbar(done, 5000);
        setSending(false);
        try { if (typeof onDone === "function") onDone(action, result); } catch (e) { console.warn("[NftActionDialog] onDone failed:", e && e.message); }
        if (typeof onClose === "function") onClose();
    }, [ready, api, viewer, author, permlink, edition, kind, amount, receiver, action, onDone, onClose]);

    const handleKeyDown = useCallback((e) => {
        if (e && e.key === "Enter") { e.preventDefault(); handleConfirm(); }
    }, [handleConfirm]);

    const priceInputProps = useMemo(() => ({
        inputProps: { inputMode: "decimal", autoComplete: "off", maxLength: 14, "data-nft-field": "price" },
        startAdornment: <PixaSupra style={STYLE_PRICE_ICON} />,
        endAdornment: <InputAdornment position="end">{NFT_SYMBOL}</InputAdornment>,
    }), []);

    // ── Wording ─────────────────────────────────────────────────────────
    let title = "";
    let intro = "";
    let confirm = "";
    if (kind === "buy") {
        title = reserve ? t("components.nft_action_dialog.buy_an_edition") : t("components.nft_action_dialog.buy_edition", { edition });
        intro = reserve ? t("components.nft_action_dialog.buy_reserve_intro") : t("components.nft_action_dialog.buy_intro");
        confirm = amount > 0 ? t("components.nft_action_dialog.buy_for", { amount: amountText(amount) }) : t("components.post_dialog.buy_now_2");
    } else if (kind === "sell") {
        title = reserve
            ? t("components.nft_action_dialog.sell_the_reserve")
            : (wasListed ? t("components.nft_action_dialog.change_price_of", { edition }) : t("components.nft_action_dialog.sell_edition", { edition }));
        intro = reserve ? t("components.nft_action_dialog.sell_reserve_intro") : t("components.nft_action_dialog.sell_intro");
        confirm = wasListed ? t("components.nft_action_dialog.change_price") : t("components.nft_action_dialog.put_on_sale");
    } else if (kind === "give") {
        title = t("components.nft_action_dialog.give_edition", { edition });
        intro = t("components.nft_action_dialog.give_intro");
        confirm = t("components.nft_action_dialog.give");
    } else if (kind === "burn") {
        title = t("components.nft_action_dialog.burn_edition", { edition });
        intro = t("components.nft_action_dialog.burn_intro");
        confirm = t("components.nft_action_dialog.burn");
    }

    let notice = "";
    switch (view.block) {
        case "unreadable": notice = t("components.nft_action_dialog.unreadable"); break;
        case "not_minted": notice = t("components.nft_action_dialog.not_minted"); break;
        case "no_edition": notice = t("components.nft_action_dialog.no_edition"); break;
        case "burned": notice = t("components.nft_action_dialog.is_burned"); break;
        case "not_for_sale": notice = t("components.nft_action_dialog.not_for_sale"); break;
        case "own_edition": notice = t("components.nft_action_dialog.own_edition"); break;
        case "not_owner": notice = t("components.nft_action_dialog.not_owner"); break;
        case "empty_reserve": notice = t("components.nft_action_dialog.empty_reserve"); break;
        default: break;
    }

    let priceHelper = "";
    let priceHelperIsError = false;
    if (kind === "sell") {
        const worth = amount > 0 ? formatWorth(millisToNumber(amount), pxsUsdPrice, fiatRate, currency) : "";
        if (typedIssue === "too_small") {
            priceHelper = t("components.mint_nft_dialog.price_invalid", { amount: amountText(1) });
            priceHelperIsError = true;
        } else if (worth) {
            priceHelper = "≈ " + worth;
        }
    }
    let toHelper = " ";
    if (toProblem === "unknown") toHelper = t("components.nft_action_dialog.account_not_found");
    else if (receiver !== "" && receiver === viewer) toHelper = t("components.nft_action_dialog.not_to_yourself");
    else if (receiver === NFT_BURN_ACCOUNT) toHelper = t("components.nft_action_dialog.use_burn");
    const toError = toProblem !== "" || (receiver !== "" && (receiver === viewer || receiver === NFT_BURN_ACCOUNT));

    // The split shown for a sale by someone other than the creator.
    const showSplit = amount > 0 && royaltyBps > 0 && sellerName !== creator;

    return (
        <Dialog
            open={!!open}
            onClose={sending ? undefined : onClose}
            maxWidth="xs"
            fullWidth
            classes={{ paper: classes.dialogPaper }}
        >
            <DialogTitle className={classes.dialogTitle} disableTypography>
                <Typography variant="h6">{title}</Typography>
                <Typography className={classes.subtitle}>{author && permlink && edition >= 0 ? nftIdOf(author, permlink, edition) : ""}</Typography>
            </DialogTitle>
            <DialogContent>
                <Typography variant="body2" className={classes.intro}>{intro}</Typography>

                {view.block === "reading" ? (
                    <div className={classes.loading}><CircularProgress thickness={3} size={32} style={{ color: "#666" }} /></div>
                ) : view.block !== null ? (
                    <Typography variant="body2" className={classes.notice}>{notice}</Typography>
                ) : (
                    <React.Fragment>
                        {kind === "sell" && (
                            <React.Fragment>
                                <TextField
                                    style={{ margin: "16px 0px 0px 0px" }}
                                    fullWidth
                                    variant="filled"
                                    label={reserve ? t("components.mint_nft_dialog.price_per_edition") : t("components.nft_action_dialog.price")}
                                    value={price}
                                    onChange={handlePrice}
                                    onKeyDown={handleKeyDown}
                                    disabled={sending}
                                    error={priceHelperIsError}
                                    InputProps={priceInputProps}
                                />
                                <div className={classes.helper + (priceHelperIsError ? " " + classes.helperError : "")}>{priceHelper}</div>
                            </React.Fragment>
                        )}

                        {kind === "give" && (
                            <TextField
                                style={{ margin: "16px 0px 0px 0px" }}
                                fullWidth
                                variant="filled"
                                label={t("words.recipient")}
                                placeholder={t("words.username_2")}
                                value={to}
                                onChange={handleTo}
                                onKeyDown={handleKeyDown}
                                disabled={sending}
                                error={toError}
                                helperText={toHelper}
                                inputProps={{ autoCapitalize: "none", autoCorrect: "off", spellCheck: false, "data-nft-field": "to" }}
                            />
                        )}

                        {(kind === "buy" || kind === "sell") && (
                            <div className={classes.facts}>
                                {kind === "buy" && (
                                    <div className={classes.fact}>
                                        <span className={classes.factLabel}>{t("components.nft_action_dialog.price")}</span>
                                        <span className={classes.factStrong}>{amountText(amount)}</span>
                                    </div>
                                )}
                                {kind === "buy" && reserve && view.next > 0 && (
                                    <div className={classes.fact}>
                                        <span className={classes.factLabel}>{t("components.nft_action_dialog.you_get")}</span>
                                        <span className={classes.factValue}>{t("components.post_dialog.edition_number", { edition: view.next })}</span>
                                    </div>
                                )}
                                {kind === "buy" && (
                                    <div className={classes.fact}>
                                        <span className={classes.factLabel}>{t("components.nft_action_dialog.seller")}</span>
                                        <span className={classes.factValue}>@{view.seller}</span>
                                    </div>
                                )}
                                {kind === "sell" && reserve && nft && (
                                    <div className={classes.fact}>
                                        <span className={classes.factLabel}>{t("components.nft_action_dialog.editions_offered")}</span>
                                        <span className={classes.factValue}>{t("components.post_dialog.edition_count", { edition: { edition: nft.reserve } })}</span>
                                    </div>
                                )}
                                {showSplit && (
                                    <div className={classes.fact}>
                                        <span className={classes.factLabel}>{t("components.nft_action_dialog.royalty_to_creator", { percent: royaltyTextOf(royaltyBps), creator })}</span>
                                        <span className={classes.factValue}>{amountText(split.royalty)}</span>
                                    </div>
                                )}
                                {kind === "sell" && amount > 0 && (
                                    <div className={classes.fact}>
                                        <span className={classes.factLabel}>{reserve ? t("components.nft_action_dialog.you_receive_per_edition") : t("components.nft_action_dialog.you_receive")}</span>
                                        <span className={classes.factValue}>{amountText(split.seller)}</span>
                                    </div>
                                )}
                                {kind === "buy" && (
                                    <div className={classes.fact}>
                                        <span className={classes.factLabel}>{t("components.mint_nft_dialog.your_balance")}</span>
                                        <span className={classes.factValue}>{balance == null ? "—" : amountText(balance)}</span>
                                    </div>
                                )}
                            </div>
                        )}
                        {kind === "buy" && overBalance && (
                            <div className={classes.helper + " " + classes.helperError}>{t("components.nft_action_dialog.price_over_balance")}</div>
                        )}
                        {priceChanged && (
                            <Typography variant="body2" className={classes.notice}>
                                {t("components.nft_action_dialog.price_changed", { amount: amountText(view.price) })}
                            </Typography>
                        )}
                        {kind === "burn" && (
                            <FormControlLabel
                                className={classes.ack}
                                control={<Checkbox checked={ack} onChange={(e) => setAck(!!(e && e.target && e.target.checked))} disabled={sending} inputProps={{ "data-nft-field": "ack" }} />}
                                label={t("components.nft_action_dialog.i_understand_burn")}
                            />
                        )}
                        <Typography variant="caption" className={classes.note}>
                            {kind === "sell"
                                ? t("components.nft_action_dialog.sell_note")
                                : kind === "buy"
                                    ? t("components.nft_action_dialog.buy_note")
                                    : t("components.nft_action_dialog.final_note")}
                        </Typography>
                    </React.Fragment>
                )}
            </DialogContent>
            <DialogActions style={{ padding: "8px 24px 16px" }}>
                <Button className={classes.cancelButton} onClick={onClose} disabled={sending}>
                    {view.block !== null && view.block !== "reading" ? t("words.close") : t("words.cancel")}
                </Button>
                {(view.block === null || view.block === "reading") && (
                    <Button
                        variant="contained"
                        className={classes.confirmButton}
                        startIcon={sending ? <CircularProgress color="inherit" size={16} /> : null}
                        onClick={handleConfirm}
                        disabled={!ready}
                        data-nft-confirm=""
                    >
                        {sending ? t("words.broadcasting") : confirm}
                    </Button>
                )}
            </DialogActions>
        </Dialog>
    );
}

export default withStyles(styles)(NftActionDialogInner);
