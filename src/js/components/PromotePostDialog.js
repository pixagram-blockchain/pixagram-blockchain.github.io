import * as React from "preact/compat";
import { NumericFormat } from "react-number-format";
import withStyles from "@material-ui/core/styles/withStyles";
import Dialog from "@material-ui/core/Dialog";
import DialogTitle from "@material-ui/core/DialogTitle";
import DialogContent from "@material-ui/core/DialogContent";
import DialogActions from "@material-ui/core/DialogActions";
import Button from "@material-ui/core/Button";
import Chip from "@material-ui/core/Chip";
import TextField from "@material-ui/core/TextField";
import Typography from "@material-ui/core/Typography";
import CircularProgress from "@material-ui/core/CircularProgress";
import MonetizationOnRounded from "@material-ui/icons/MonetizationOnRounded";
import PixaSupra from "../icons/PixaSupra";
import * as actions from "../actions/utils";
import { usePrices } from "../hooks/usePrices";
import { t, useLanguage } from "../utils/text";
import { formatAmount, formatDateTime, formatFiatFromUsd, numericInputProps, resolveLocale } from "../utils/numberFormat";
import { accountNameOf } from "../utils/reblog";
import {
    PROMOTION_SYMBOL, PROMOTION_DECIMALS, PROMOTION_MIN_MILLIS,
    toMillis, millisToAsset, millisToNumber, promotedMillisOf, promotionEndsAt, promotionAmountError,
    rememberPromotion,
} from "../utils/promotion";

const { useState, useEffect, useCallback, useMemo, useRef } = React;

/* ════════════════════════════════════════════════════════════════════════
 * PromotePostDialog — burn PXS for a post, from the card menu's "Promote".
 *
 * Promotion is Steem's, back on Pixa: PXS sent to `null` with the post's
 * address as memo — "/category/@author/permlink", the category being the one
 * it was posted in — is burned by the chain and added by the indexer to the
 * post's promoted total, which ranks the Promoted listing while the post
 * awaits its payout (utils/promotion has the rules). Anyone logged in can
 * promote any post, their own or someone else's, and burns add up.
 *
 * Two things cannot be undone here, so both are settled before the button
 * is enabled:
 *   · the target — the post is read back from the chain when the dialog
 *     opens (its payout time, what was already burned for it and the
 *     category it was posted in). A post that has been paid out takes the
 *     burn and is listed nowhere: the dialog says so and sends nothing. The
 *     memo that will name the post is under its title, as the API will
 *     write it (api.broadcast.promotionMemo): the address, or
 *     "@author/permlink" where the node's indexer counts only that one.
 *   · the amount — exact to the thousandth, counted in integers from the
 *     digits typed (never through a float), and held to the account's PXS
 *     balance, read at the same time.
 *
 * The transfer is signed with the ACTIVE key (api.broadcast.promote → a
 * transfer): the API asks for it, or for the PIN, through the app's usual
 * unlock dialog. Performs the broadcast itself, like DeletePostDialog, so a
 * page only mounts it with state:
 *
 *   <PromotePostDialog open={…} data={card} api={api} account={viewer}
 *                      onClose={…} onPromoted={(card, millis, total) => …} />
 *
 * `data` should outlive `open` (keep the card in state when closing), so the
 * dialog fades out on what it was showing.
 *
 * Once the transfer is in a block the dialog records the burn
 * (rememberPromotion): the indexer adds it to the post's total a block or
 * two later, and until then this session already counts it — in this
 * dialog's "promoted so far" and on the cards of a Promoted listing. Then
 * `onPromoted(card, millis, total)`, optional, for the page: a Promoted
 * listing restates the card (withKnownPromotion) and reloads; the other
 * pages show no total and need nothing. (The API also emits
 * `post_promoted`.)
 * ════════════════════════════════════════════════════════════════════════ */

// One-tap amounts, in PXS.
const PRESETS = [1, 2, 5, 10];
// The reads behind the dialog (balance, post) must not hold the button
// forever: past this, it goes on with what the card says.
const READ_TIMEOUT_MS = 6000;

const styles = theme => ({
    dialogPaper: {
        backgroundColor: "#181818",
        borderRadius: "21px",
        color: "#fff",
        width: "100%",
    },
    dialogTitle: {
        // The heading only: the post's title and its reference, below it,
        // keep their own quieter styles.
        "& .MuiTypography-h6": {
            color: "#fff",
            fontWeight: "bold",
            fontFamily: '"Industry Book", "Normative Pro"',
        },
        paddingBottom: 4,
    },
    postTitle: {
        color: "#ddd",
        fontSize: "0.9rem",
        marginTop: 4,
        overflow: "hidden",
        textOverflow: "ellipsis",
        whiteSpace: "nowrap",
    },
    subtitle: {
        color: "#888",
        fontSize: "0.8rem",
        marginTop: 2,
        wordBreak: "break-all",
    },
    intro: { color: "#aaa" },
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
    presets: {
        display: "flex",
        flexWrap: "wrap",
        gap: 8,
        marginTop: theme.spacing(1),
    },
    preset: {
        backgroundColor: "#242424",
        color: "#bbb",
        "&:hover, &:focus": { backgroundColor: "#2e2e2e" },
        "&.Mui-disabled": { opacity: 0.4 },
    },
    helper: { color: "#888", fontSize: "0.75rem", marginTop: theme.spacing(0.5), marginLeft: theme.spacing(1.5), minHeight: "1.2em" },
    helperError: { color: "#ddd" },
    notice: {
        marginTop: theme.spacing(2),
        padding: theme.spacing(1.5),
        borderRadius: "21px",
        backgroundColor: "#242424",
        color: "#ddd",
    },
    burnNote: { color: "#666", display: "block", marginTop: theme.spacing(1.5) },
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

// The amount field: grouping and decimal characters follow the Settings
// locale (numericInputProps); the value handed back stays a "." decimal
// string with at most three decimals. Same input as the wallet's dialogs.
const AmountInput = React.memo(
    React.forwardRef(function AmountInput(props, ref) {
        const { onChange, currency, locale, name, ...other } = props;
        return (
            <NumericFormat
                {...other}
                getInputRef={ref}
                onValueChange={(values) => {
                    if (onChange) onChange({ target: { name, value: values.value } });
                }}
                {...numericInputProps(locale)}
                thousandsGroupStyle="thousand"
                decimalScale={PROMOTION_DECIMALS}
                fixedDecimalScale={false}
                allowNegative={false}
                allowLeadingZeros={true}
                suffix={` ${currency}`}
            />
        );
    })
);

const amountText = (millis) => formatAmount(millisToNumber(millis), PROMOTION_SYMBOL, PROMOTION_DECIMALS);

// The category a post was posted in, for its address: the chain's word when
// the post was read back, the card's otherwise. Never a tag or a default in
// its place (buildPostUrl's "general" would make the address of another post):
// with none, the API writes the memo without a category.
const categoryOf = (post, card) => {
    const read = post && typeof post.category === "string" ? post.category : "";
    return read || (card && typeof card.category === "string" ? card.category : "");
};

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

function PromotePostDialogInner({ classes, open, onClose, api, account, data, onPromoted }) {
    useLanguage();
    const { pxsUsdPrice, fiatRate, currency } = usePrices(api);

    const viewer = accountNameOf(account);
    const author = accountNameOf(data && data.author);
    const permlink = (data && data.permlink) || "";

    const [amount, setAmount] = useState("");
    const [sending, setSending] = useState(false);
    // One burn per opening, whatever the clicks: `sending` only disables the
    // button at the next render, and a second click (or a held Enter) can
    // land before it. Set on the way out, released by a failure or by the
    // next opening — never by a success.
    const sentRef = useRef(false);
    // What the chain says, read when the dialog opens: the viewer's PXS
    // balance (thousandths, null when it could not be read), the post (null
    // likewise) and the memo the API will write for it. Tagged with what it
    // was read for, so an answer for the previous post is never shown for
    // this one.
    const [chain, setChain] = useState(null);

    const subject = viewer && author && permlink ? `${viewer}|${author}/${permlink}` : "";
    useEffect(() => {
        if (!open || !subject) return undefined;
        let cancelled = false;
        // A fresh start on every opening, the same post included: the
        // balance and the total may have moved since.
        setAmount("");
        setSending(false);
        setChain(null);
        sentRef.current = false;
        // The memo the API will write for a post in `category`: it decides the form.
        const askMemo = (category) => settled(() => (api && api.broadcast && typeof api.broadcast.promotionMemo === "function"
            ? api.broadcast.promotionMemo(author, permlink, { category }) : null), READ_TIMEOUT_MS);
        const cardCategory = categoryOf(null, data);
        Promise.all([
            settled(() => (api && api.accounts && typeof api.accounts.getAccounts === "function"
                ? api.accounts.getAccounts([viewer], true) : null), READ_TIMEOUT_MS),
            settled(() => (api && api.content && typeof api.content.getContent === "function"
                ? api.content.getContent(author, permlink) : null), READ_TIMEOUT_MS),
            askMemo(cardCategory),
        ]).then(async ([accounts, answer, cardMemo]) => {
            if (cancelled) return;
            const own = Array.isArray(accounts) ? accounts[0] : null;
            const post = answer && answer.permlink ? answer : null;
            // Asked with the card's category while the post was read; again
            // only if the chain names another one.
            const category = categoryOf(post, data);
            const memo = category === cardCategory ? cardMemo : await askMemo(category);
            if (cancelled) return;
            setChain({
                key: subject,
                balance: own && typeof own.pxs_balance === "string" ? toMillis(own.pxs_balance) : null,
                post,
                memo: typeof memo === "string" ? memo : "",
            });
        });
        return () => { cancelled = true; };
    }, [open, subject]); // eslint-disable-line react-hooks/exhaustive-deps

    const read = chain && chain.key === subject ? chain : null;
    const loading = !!open && !!subject && read === null;
    // The chain's answer when there is one, the card otherwise.
    const post = (read && read.post) || data || null;
    const balance = read ? read.balance : null;
    // What names the post under the title: the memo the API answered, and
    // until then (or without an answer) the short reference.
    const reference = (read && read.memo) || `@${author}/${permlink}`;

    // A total only ever grows: the highest of what the chain answered, what
    // the card states and what this session burned since (promotedMillisOf).
    const promotedSoFar = Math.max(promotedMillisOf(read && read.post), promotedMillisOf(data));
    const endsAt = promotionEndsAt(post);
    // A reply cannot be promoted either; the menu never offers it, but the
    // chain's answer has the last word on what the reference names.
    const isReply = !!(read && read.post && read.post.parent_author);
    const paidOut = endsAt > 0 && endsAt <= Date.now();
    const blocked = paidOut || isReply;

    const millis = toMillis(amount);
    const problem = promotionAmountError(amount, balance);
    const canSend = !!open && !!subject && !loading && !blocked && !sending && problem === null
        && !!(api && api.broadcast && typeof api.broadcast.promote === "function");

    const handleAmount = useCallback((e) => {
        setAmount(e && e.target && typeof e.target.value === "string" ? e.target.value : "");
    }, []);

    const handleConfirm = useCallback(async () => {
        if (!canSend || sentRef.current) return;
        sentRef.current = true;
        setSending(true);
        try {
            await api.broadcast.promote(viewer, author, permlink, millisToAsset(millis), {
                category: categoryOf(read && read.post, data),
            });
        } catch (e) {
            console.warn("[PromotePostDialog] promote failed:", e && e.message);
            actions.trigger_snackbar((e && e.message) || t("components.promote_post_dialog.failed_to_promote_post"), 6000);
            sentRef.current = false;
            setSending(false);
            return;
        }
        // In a block. Counted from here on, whatever the indexer still says.
        const total = rememberPromotion({ author, permlink, promoted: millisToAsset(promotedSoFar) }, millis);
        actions.trigger_snackbar(t("components.promote_post_dialog.promoted_with_amount", {
            amount: amountText(millis),
        }), 5000);
        setSending(false);
        try { if (typeof onPromoted === "function") onPromoted(data, millis, total); } catch (e) { console.warn("[PromotePostDialog] onPromoted failed:", e && e.message); }
        if (typeof onClose === "function") onClose();
    }, [canSend, api, viewer, author, permlink, millis, promotedSoFar, read, data, onPromoted, onClose]);

    const handleKeyDown = useCallback((e) => {
        if (e && e.key === "Enter") { e.preventDefault(); handleConfirm(); }
    }, [handleConfirm]);

    const locale = resolveLocale();
    const inputProps = useMemo(() => ({
        inputComponent: AmountInput,
        inputProps: { currency: PROMOTION_SYMBOL, locale, inputMode: "decimal" },
        startAdornment: <PixaSupra style={{ margin: "0px 8px -24px 0px", fontSize: "1.5em" }} />,
    }), [locale]);

    // Under the field: what is wrong with the amount, else what it is worth.
    let helper = "";
    let helperIsError = false;
    if (problem === "over_balance") {
        helper = t("components.promote_post_dialog.the_amount_is_above_your_balance");
        helperIsError = true;
    } else if (problem === "too_small") {
        helper = t("components.promote_post_dialog.the_minimum_is_amount", { amount: amountText(PROMOTION_MIN_MILLIS) });
        helperIsError = true;
    } else if (millis > 0 && pxsUsdPrice > 0) {
        helper = "≈ " + formatFiatFromUsd(millisToNumber(millis) * pxsUsdPrice, fiatRate, currency);
    }

    return (
        <Dialog
            open={!!open}
            onClose={sending ? undefined : onClose}
            maxWidth="xs"
            fullWidth
            classes={{ paper: classes.dialogPaper }}
        >
            <DialogTitle className={classes.dialogTitle} disableTypography>
                <Typography variant="h6">{t("components.promote_post_dialog.promote_this_post")}</Typography>
                {data && data.title ? <Typography className={classes.postTitle}>{data.title}</Typography> : null}
                <Typography className={classes.subtitle}>{reference}</Typography>
            </DialogTitle>
            <DialogContent>
                <Typography variant="body2" className={classes.intro}>
                    {t("components.promote_post_dialog.burn_pxs_to_list_this_post")}
                </Typography>

                <div className={classes.facts}>
                    <div className={classes.fact}>
                        <span className={classes.factLabel}>{t("components.promote_post_dialog.promoted_so_far")}</span>
                        <span className={classes.factValue}>{loading && promotedSoFar === 0 ? "…" : amountText(promotedSoFar)}</span>
                    </div>
                    {endsAt > 1 && !paidOut && (
                        <div className={classes.fact}>
                            <span className={classes.factLabel}>{t("components.promote_post_dialog.listed_until")}</span>
                            <span className={classes.factValue}>{formatDateTime(endsAt)}</span>
                        </div>
                    )}
                    <div className={classes.fact}>
                        <span className={classes.factLabel}>{t("components.promote_post_dialog.your_balance")}</span>
                        <span className={classes.factValue}>{balance == null ? (loading ? "…" : "—") : amountText(balance)}</span>
                    </div>
                </div>

                {blocked ? (
                    <Typography variant="body2" className={classes.notice}>
                        {t(isReply
                            ? "components.promote_post_dialog.only_a_post_can_be_promoted"
                            : "components.promote_post_dialog.this_post_has_been_paid_out")}
                    </Typography>
                ) : (
                    <React.Fragment>
                        <TextField
                            style={{ margin: "8px 0px 0px 0px" }}
                            fullWidth
                            variant="filled"
                            label={t("words.amount")}
                            value={amount}
                            onChange={handleAmount}
                            onKeyDown={handleKeyDown}
                            disabled={sending}
                            error={helperIsError}
                            InputProps={inputProps}
                        />
                        <div className={classes.helper + (helperIsError ? " " + classes.helperError : "")}>{helper}</div>
                        <div className={classes.presets}>
                            {PRESETS.map((pxs) => (
                                <Chip
                                    key={pxs}
                                    size="small"
                                    clickable
                                    className={classes.preset}
                                    label={formatAmount(pxs, PROMOTION_SYMBOL, 0)}
                                    disabled={sending || (balance != null && pxs * 1000 > balance)}
                                    onClick={() => setAmount(String(pxs))}
                                />
                            ))}
                        </div>
                        <Typography variant="caption" className={classes.burnNote}>
                            {t("components.promote_post_dialog.the_pxs_is_sent_to_null_and")}
                        </Typography>
                    </React.Fragment>
                )}
            </DialogContent>
            <DialogActions style={{ padding: "8px 24px 16px" }}>
                <Button className={classes.cancelButton} onClick={onClose} disabled={sending}>
                    {t("words.cancel")}
                </Button>
                <Button
                    variant="contained"
                    className={classes.confirmButton}
                    startIcon={sending ? <CircularProgress color="inherit" size={16} /> : <MonetizationOnRounded />}
                    onClick={handleConfirm}
                    disabled={!canSend}
                >
                    {sending ? t("words.broadcasting") : t("components.promote_post_dialog.promote")}
                </Button>
            </DialogActions>
        </Dialog>
    );
}

export default withStyles(styles)(PromotePostDialogInner);
