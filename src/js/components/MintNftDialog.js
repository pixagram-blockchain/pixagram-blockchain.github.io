import * as React from "preact/compat";
import withStyles from "@material-ui/core/styles/withStyles";
import Dialog from "@material-ui/core/Dialog";
import DialogTitle from "@material-ui/core/DialogTitle";
import DialogContent from "@material-ui/core/DialogContent";
import DialogActions from "@material-ui/core/DialogActions";
import Button from "@material-ui/core/Button";
import Checkbox from "@material-ui/core/Checkbox";
import Chip from "@material-ui/core/Chip";
import Collapse from "@material-ui/core/Collapse";
import FormControlLabel from "@material-ui/core/FormControlLabel";
import Switch from "@material-ui/core/Switch";
import TextField from "@material-ui/core/TextField";
import InputAdornment from "@material-ui/core/InputAdornment";
import Typography from "@material-ui/core/Typography";
import CircularProgress from "@material-ui/core/CircularProgress";
import LabelRounded from "@material-ui/icons/LabelRounded";
import PixaSupra from "../icons/PixaSupra";
import * as actions from "../actions/utils";
import { usePrices } from "../hooks/usePrices";
import { t, errorText, useLanguage } from "../utils/text";
import { NBSP, formatAmount, formatDateTime, formatInteger, formatNumber, formatWorth } from "../utils/numberFormat";
import { get_cached_settings as getCachedSettings } from "../utils/settings";
import { accountNameOf } from "../utils/reblog";
import { PIXA_LICENSE_BASE } from "../utils/pixa_license";
import { summarizeLicense } from "../utils/default_license";
import {
    NFT_SYMBOL, NFT_DECIMALS, NFT_LIMITS, NFT_HARDFORK,
    toMillis, millisToAsset, millisToNumber, nftIdOf,
    parseEditions, editionsProblem, mintFeeMillis,
    royaltyBpsOf, royaltyTextOf, royaltyProblem, cleanPriceInput, cleanRoyaltyInput, priceProblem, showCleaned,
    rememberMint, artworkUrlOf,
} from "../utils/nft";
import {
    GOVERNING_LAW_FIELDS, LICENSE_FIELD_MAX,
    cleanLicenseLine, licenseOfPost, licenseProblems, loadLicenseTranslator, compileNftLicense, utf8Bytes,
} from "../utils/nftLicense";

const { useState, useEffect, useCallback, useMemo, useRef } = React;

/* ════════════════════════════════════════════════════════════════════════
 * MintNftDialog — turn one's own artwork post into an NFT, from the card
 * menu's "Mint NFTs" (and from the NFTs tab of PostDialog).
 *
 * A mint is one `nft` operation (api.nft.mint): the post becomes an NFT with
 * 1 to 10,000 numbered editions, all of them the author's to begin with. It
 * costs 1 PXS per edition, burned, and it is for good — the number of
 * editions, the royalty and the license can never change, and the post can
 * no longer be edited or deleted. So everything is settled before the
 * button is enabled:
 *
 *   · the chain — read when the dialog opens: whether nft operations are
 *     live (hardfork 31; before it the dialog says when they will be), the
 *     mint fee and the limits in force, the author's PXS balance, the post
 *     itself and whether it is already minted. A post that cannot be minted
 *     gets a notice instead of a form.
 *   · the numbers — editions (a whole number within the limit), royalty (a
 *     percentage with two decimals at most, within the chain's ceiling: it
 *     goes on chain in basis points), and optionally a price: with one, the
 *     same transaction offers every edition for sale at once.
 *   · the license — what the chain stores is TEXT, in full, for good. The
 *     dialog compiles it (utils/nftLicense) from the post's license: every
 *     field has to be filled in first (the author's name, the artwork's
 *     title, the four governing-law fields — a post published with any of
 *     them empty is the usual case), every right is stated as granted or
 *     not, and the royalty in the wording is the royalty of the mint. The
 *     text shown under "Show the license text" is byte for byte what is
 *     signed. It is in English whatever the UI's language.
 *   · the cost — the fee is counted in integers and held to the balance.
 *   · an explicit "I understand", since nothing here can be taken back.
 *
 * The operation is signed with the ACTIVE key: the API asks for it, or for
 * the PIN, through the app's usual unlock dialog. Performs the broadcast
 * itself, like PromotePostDialog, so a page only mounts it with state:
 *
 *   <MintNftDialog open={…} data={card} api={api} account={viewer}
 *                  onClose={…} onMinted={(card, { editions, royalty, price }) => …} />
 *
 * `data` should outlive `open` (keep the card in state when closing), so the
 * dialog fades out on what it was showing.
 *
 * Once the mint is in a block the dialog records it (rememberMint): the
 * indexer says `nft_minted` on the post a block or two later, and until then
 * this session already knows — the card shows its pill, the menu stops
 * offering Mint, Edit and Delete. The API also emits `nft_minted`, which is
 * how the pages restate their cards (hooks/useNftMint).
 * ════════════════════════════════════════════════════════════════════════ */

// One-tap edition counts.
const EDITION_PRESETS = [1, 10, 100, 1000];
// The reads behind the dialog must not hold it forever: past this, a read
// counts as failed.
const READ_TIMEOUT_MS = 8000;

const EMPTY_LAW = Object.freeze({ jurisdiction: "", court: "", arbitrationLocation: "", arbitrationRules: "" });
const EMPTY_FORM = Object.freeze({
    editions: "1",
    royalty: "",
    sell: false,
    price: "",
    authorName: "",
    title: "",
    law: EMPTY_LAW,
    rights: null,       // rightsConfiguration of the license
    ack: false,
});

// Label and placeholder of each governing-law field: the License editor's own.
const LAW_FIELD_TEXT = Object.freeze({
    jurisdiction: ["components.license_customization_dialog.jurisdiction", "components.license_customization_dialog.e_g_switzerland"],
    court: ["components.license_customization_dialog.court", "components.license_customization_dialog.e_g_zug_switzerland"],
    arbitrationLocation: ["components.license_customization_dialog.arbitration_location", "components.license_customization_dialog.e_g_zug_switzerland"],
    arbitrationRules: ["components.license_customization_dialog.arbitration_rules", "components.license_customization_dialog.e_g_swiss_arbitration_centre"],
});

// The rights editor: NewPost's own, opened for the rights alone. Loaded when
// first asked for.
const loadRightsEditor = () => import("./LicenseCustomizationDialog");
const LazyRightsEditor = React.lazy(loadRightsEditor);

const styles = theme => ({
    dialogPaper: {
        backgroundColor: "#181818",
        borderRadius: "21px",
        color: "#fff",
        width: "100%",
        [theme.breakpoints.down("xs")]: {
            margin: 0,
            maxHeight: "100%",
            borderRadius: 0,
        },
    },
    dialogTitle: {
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
    loading: {
        display: "flex",
        justifyContent: "center",
        padding: theme.spacing(5, 0),
    },
    sectionTitle: {
        color: "#fff",
        fontWeight: "bold",
        fontFamily: '"Industry Book", "Normative Pro"',
        fontSize: "1rem",
        margin: theme.spacing(3, 0, 0.5, 0),
    },
    sectionIntro: { color: "#888", fontSize: "0.8rem", marginBottom: theme.spacing(1) },
    field: { margin: theme.spacing(1, 0, 0, 0) },
    fieldRow: {
        display: "grid",
        gridTemplateColumns: "1fr 1fr",
        gap: theme.spacing(0, 2),
        [theme.breakpoints.down("xs")]: { gridTemplateColumns: "1fr" },
    },
    helper: { color: "#888", fontSize: "0.75rem", marginTop: theme.spacing(0.5), marginLeft: theme.spacing(1.5), minHeight: "1.2em" },
    helperError: { color: "#ddd" },
    presets: {
        display: "flex",
        flexWrap: "wrap",
        gap: 8,
        marginTop: theme.spacing(0.5),
    },
    preset: {
        backgroundColor: "#242424",
        color: "#bbb",
        "&:hover, &:focus": { backgroundColor: "#2e2e2e" },
        "&.Mui-disabled": { opacity: 0.4 },
    },
    switchRow: {
        margin: theme.spacing(0.5, 0, 0, 0),
        "& .MuiFormControlLabel-label": { color: "#ddd", fontSize: "0.9rem" },
    },
    rightsRow: {
        display: "flex",
        alignItems: "center",
        justifyContent: "space-between",
        gap: 16,
        margin: theme.spacing(2, 0, 0, 0),
        padding: theme.spacing(1, 1, 1, 1.5),
        borderRadius: "21px",
        border: "1px solid #333",
    },
    rightsText: { color: "#ddd", fontSize: "0.8rem" },
    textButton: { color: "#bbb", textTransform: "none", borderRadius: "21px", flexShrink: 0 },
    licenseText: {
        margin: theme.spacing(1, 0, 0, 0),
        padding: theme.spacing(1.5),
        maxHeight: 280,
        overflowY: "auto",
        borderRadius: "16px",
        backgroundColor: "#101010",
        color: "#bbb",
        fontFamily: '"Geist Mono", monospace',
        fontSize: "0.72rem",
        lineHeight: 1.5,
        whiteSpace: "pre-wrap",
        wordBreak: "break-word",
        userSelect: "text",
    },
    facts: {
        margin: theme.spacing(3, 0, 1, 0),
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
    notice: {
        marginTop: theme.spacing(2),
        padding: theme.spacing(1.5),
        borderRadius: "21px",
        backgroundColor: "#242424",
        color: "#ddd",
    },
    finalNote: { color: "#888", display: "block", marginTop: theme.spacing(1.5) },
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
const sizeText = (bytes) => formatNumber(bytes / 1024, { min: 1, max: 1 }) + NBSP + "kB";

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

const displayNameOf = (accountEntity) => {
    const dn = accountEntity && accountEntity._profile && accountEntity._profile.display_name;
    return typeof dn === "string" ? dn.trim() : "";
};

/**
 * Why this post cannot be minted from here, or null when it can:
 *   "reading"         the chain's answers are not in yet
 *   "unavailable"     the node does not answer the NFT parameters
 *   "not_active"      hardfork 31 is not live yet
 *   "already_minted"  the post is an NFT already
 *   "not_author"      someone else's post
 *   "not_root"        a reply
 *   "no_address"      the post's address is not known (neither the chain's
 *                     post nor the card says its category): the license
 *                     states that address, so nothing is minted without it
 */
const blockOf = (read, viewer, author) => {
    if (!read) return "reading";
    const status = read.status;
    if (!status || !status.supported) return "unavailable";
    if (status.active === false) return "not_active";
    if (read.minted === true || (read.post && read.post.nft_minted === true)) return "already_minted";
    if (viewer !== author || (read.post && accountNameOf(read.post.author) !== viewer)) return "not_author";
    if (read.post && read.post.parent_author) return "not_root";
    if (!read.url) return "no_address";
    return null;
};

function MintNftDialogInner({ classes, open, onClose, api, account, data, onMinted }) {
    useLanguage();
    const { pxsUsdPrice, fiatRate, currency } = usePrices(api);

    const viewer = accountNameOf(account);
    const author = accountNameOf(data && data.author);
    const permlink = (data && data.permlink) || "";

    const [form, setForm] = useState(EMPTY_FORM);
    const [sending, setSending] = useState(false);
    const [showText, setShowText] = useState(false);
    const [rightsOpen, setRightsOpen] = useState(false);
    // The rights editor mounts the first time it opens and then stays, so its
    // close transition still plays.
    const rightsMountedRef = useRef(false);
    if (rightsOpen) rightsMountedRef.current = true;
    // One mint per opening, whatever the clicks: `sending` only disables the
    // button at the next render. Released by a failure or by the next
    // opening — never by a success.
    const sentRef = useRef(false);
    // What the chain says, read when the dialog opens, tagged with what it
    // was read for so an answer for the previous post is never shown for
    // this one: { key, status, balance, post, minted, tr }.
    const [chain, setChain] = useState(null);
    // Which opening this is. Counted while rendering, so the very first frame
    // of a new opening already ignores what the previous one read (and shows
    // the spinner, not the previous form): { …, opening } below. While the
    // dialog fades out the number stands, and so does what it shows.
    const openingRef = useRef(0);
    const wasOpenRef = useRef(false);
    if (open && !wasOpenRef.current) openingRef.current++;
    wasOpenRef.current = !!open;
    const opening = openingRef.current;

    const subject = viewer && author && permlink ? `${viewer}|${author}/${permlink}` : "";
    useEffect(() => {
        if (!open || !subject) return undefined;
        let cancelled = false;
        // A fresh start on every opening, the same post included.
        setForm(EMPTY_FORM);
        setSending(false);
        setShowText(false);
        setRightsOpen(false);
        setChain(null);
        sentRef.current = false;
        const has = (group, name) => !!(api && api[group] && typeof api[group][name] === "function");
        Promise.all([
            settled(() => (has("nft", "getStatus") ? api.nft.getStatus() : null), READ_TIMEOUT_MS),
            settled(() => (has("accounts", "getAccounts") ? api.accounts.getAccounts([viewer], true) : null), READ_TIMEOUT_MS),
            // Raw: the license is compiled from the post's own metadata and
            // title, to the letter — not from their sanitized-for-HTML form.
            // Everything taken from it is validated (licenseOfPost) or
            // cleaned (cleanLicenseLine), and only ever shown as text.
            settled(() => (has("content", "getContent") ? api.content.getContent(author, permlink, { raw: true }) : null), READ_TIMEOUT_MS),
            settled(() => (has("nft", "isMinted") ? api.nft.isMinted(author, permlink) : null), READ_TIMEOUT_MS),
            settled(() => loadLicenseTranslator(), READ_TIMEOUT_MS),
        ]).then(([status, accounts, post, minted, tr]) => {
            if (cancelled) return;
            const own = Array.isArray(accounts) ? accounts[0] : null;
            const chainPost = post && post.permlink ? post : null;
            // The chain's post when it could be read, the card otherwise.
            const source = chainPost || data || {};
            const license = licenseOfPost(source, getCachedSettings().default_license);
            const maxRoyalty = (status && status.params && status.params.max_royalty) || NFT_LIMITS.maxRoyalty;
            const licenseRoyalty = royaltyBpsOf(license.royaltyPercentage);
            const law = {};
            for (const field of GOVERNING_LAW_FIELDS) law[field] = cleanLicenseLine(license.governingLaw && license.governingLaw[field]);
            setChain({
                key: subject,
                opening: openingRef.current,
                status,
                balance: own && typeof own.pxs_balance === "string" ? toMillis(own.pxs_balance) : null,
                post: chainPost,
                minted,
                tr,
                url: artworkUrlOf(author, permlink, chainPost, data),
            });
            setForm({
                ...EMPTY_FORM,
                royalty: royaltyTextOf(Math.min(maxRoyalty, licenseRoyalty === null ? 0 : licenseRoyalty)),
                authorName: cleanLicenseLine(displayNameOf(own) || (data && data.author && data.author.name) || viewer),
                title: cleanLicenseLine(source.title, 256),
                law,
                rights: license.rightsConfiguration,
            });
        });
        return () => { cancelled = true; };
    }, [open, subject]); // eslint-disable-line react-hooks/exhaustive-deps

    const read = chain && chain.key === subject && chain.opening === opening ? chain : null;
    const block = open && subject ? blockOf(read, viewer, author) : "reading";
    const params = (read && read.status && read.status.params) || null;
    const maxEditions = (params && params.max_editions) || NFT_LIMITS.maxEditions;
    const maxRoyalty = (params && params.max_royalty) || NFT_LIMITS.maxRoyalty;
    const maxLicenseBytes = (params && params.max_license_length) || NFT_LIMITS.maxLicenseBytes;
    const feePerEdition = (params && toMillis(params.mint_fee_per_edition)) || NFT_LIMITS.feePerEditionMillis;
    const balance = read ? read.balance : null;
    const tr = read ? read.tr : null;

    // ── The numbers ─────────────────────────────────────────────────────
    const editionsIssue = editionsProblem(form.editions, maxEditions);
    const editions = editionsIssue === null ? parseEditions(form.editions) : 0;
    const royaltyIssue = royaltyProblem(form.royalty, maxRoyalty);
    const royaltyBps = royaltyIssue === null ? royaltyBpsOf(form.royalty) : null;
    const priceIssue = form.sell ? priceProblem(form.price) : null;
    const priceMillis = form.sell && priceIssue === null ? toMillis(form.price) : 0;
    const feeMillis = mintFeeMillis(editions, feePerEdition);
    const overBalance = balance != null && editions > 0 && feeMillis > balance;

    // ── The license ─────────────────────────────────────────────────────
    const missing = useMemo(
        () => licenseProblems({ authorName: form.authorName, title: form.title, governingLaw: form.law }),
        [form.authorName, form.title, form.law]
    );
    const customization = useMemo(
        () => ({ rightsConfiguration: form.rights || { holderRights: {}, visitorRights: {} }, governingLaw: form.law }),
        [form.rights, form.law]
    );
    // The text the mint will carry — null until every field it needs is in.
    const licenseText = useMemo(() => {
        if (!tr || missing.length > 0 || editions < 1 || royaltyBps === null) return null;
        try {
            return compileNftLicense(tr, {
                customization,
                author: { name: form.authorName, username: author },
                artwork: { title: form.title, url: (read && read.url) || "" },
                nftId: nftIdOf(author, permlink, 0),
                editions,
                royaltyBps,
            });
        } catch (e) {
            console.warn("[MintNftDialog] license not compiled:", e && e.message);
            return null;
        }
    }, [tr, read, missing, customization, form.authorName, form.title, author, permlink, editions, royaltyBps]);
    const licenseBytes = licenseText === null ? 0 : utf8Bytes(licenseText);
    const licenseTooLong = licenseBytes > maxLicenseBytes;
    const rightsSummary = useMemo(() => summarizeLicense(customization, PIXA_LICENSE_BASE), [customization]);

    const canSend = !!open && block === null && !sending
        && editionsIssue === null && royaltyIssue === null && priceIssue === null
        && licenseText !== null && !licenseTooLong && !overBalance && form.ack
        && !!(api && api.nft && typeof api.nft.mint === "function");

    // ── Handlers ────────────────────────────────────────────────────────
    const setField = useCallback((name, value) => {
        setForm((f) => (f[name] === value ? f : { ...f, [name]: value }));
    }, []);
    const handleEditions = useCallback((e) => {
        // Digits only, as typed: "1 000" or "1,000" pasted in is 1000.
        setField("editions", showCleaned(e, String(e && e.target ? e.target.value : "").replace(/[^\d]/g, "").replace(/^0+(?=\d)/, "").slice(0, 5)));
    }, [setField]);
    const handleRoyalty = useCallback((e) => {
        setField("royalty", showCleaned(e, cleanRoyaltyInput(e && e.target ? e.target.value : "")));
    }, [setField]);
    const handlePrice = useCallback((e) => {
        setField("price", showCleaned(e, cleanPriceInput(e && e.target ? e.target.value : "")));
    }, [setField]);
    const handleSell = useCallback((e) => { setField("sell", !!(e && e.target && e.target.checked)); }, [setField]);
    const handleAck = useCallback((e) => { setField("ack", !!(e && e.target && e.target.checked)); }, [setField]);
    const handleText = useCallback((name, max) => (e) => {
        setField(name, showCleaned(e, String(e && e.target ? e.target.value : "").slice(0, max)));
    }, [setField]);
    const handleLaw = useCallback((field) => (e) => {
        const value = showCleaned(e, String(e && e.target ? e.target.value : "").slice(0, LICENSE_FIELD_MAX));
        setForm((f) => (f.law[field] === value ? f : { ...f, law: { ...f.law, [field]: value } }));
    }, []);

    const openRights = useCallback(() => {
        loadRightsEditor().catch(() => {});   // start the chunk now; the render below joins it
        setRightsOpen(true);
    }, []);
    const closeRights = useCallback(() => { setRightsOpen(false); }, []);
    const saveRights = useCallback((saved) => {
        if (saved && saved.rightsConfiguration) setField("rights", saved.rightsConfiguration);
        setRightsOpen(false);
    }, [setField]);
    // What the rights editor edits: this dialog's rights, in its shape.
    const rightsDraft = useMemo(
        () => ({ isCustomized: true, rightsConfiguration: customization.rightsConfiguration, governingLaw: form.law }),
        [customization, form.law]
    );

    const handleConfirm = useCallback(async () => {
        if (!canSend || sentRef.current) return;
        sentRef.current = true;
        setSending(true);
        const price = priceMillis > 0 ? millisToAsset(priceMillis) : null;
        try {
            await api.nft.mint({
                account: viewer,
                permlink,
                editions,
                royalty: royaltyBps,
                license: licenseText,
                fee: millisToAsset(feeMillis),
                ...(price ? { price } : null),
            });
        } catch (e) {
            console.warn("[MintNftDialog] mint failed:", e && e.message);
            actions.trigger_snackbar(errorText(e, t("components.mint_nft_dialog.failed_to_mint")), 7000);
            sentRef.current = false;
            setSending(false);
            return;
        }
        // In a block. Known from here on, whatever the indexer still says.
        rememberMint(viewer, permlink);
        actions.trigger_snackbar(t("components.mint_nft_dialog.minted_editions", { edition: { edition: editions } }), 5000);
        setSending(false);
        try {
            if (typeof onMinted === "function") onMinted(data, { editions, royalty: royaltyBps, price });
        } catch (e) { console.warn("[MintNftDialog] onMinted failed:", e && e.message); }
        if (typeof onClose === "function") onClose();
    }, [canSend, api, viewer, permlink, editions, royaltyBps, licenseText, feeMillis, priceMillis, data, onMinted, onClose]);

    // ── Texts under the fields ──────────────────────────────────────────
    const priceInputProps = useMemo(() => ({
        // (TextField's own `inputProps` would be dropped: InputProps carries one.)
        inputProps: { inputMode: "decimal", autoComplete: "off", maxLength: 14, "data-mint-field": "price" },
        startAdornment: <PixaSupra style={STYLE_PRICE_ICON} />,
        endAdornment: <InputAdornment position="end">{NFT_SYMBOL}</InputAdornment>,
    }), []);

    const editionsError = editionsIssue !== null && editionsIssue !== "empty";
    const editionsHelper = editionsError
        ? t("components.mint_nft_dialog.editions_invalid", { max: formatInteger(maxEditions) })
        : t("components.mint_nft_dialog.editions_helper", { max: formatInteger(maxEditions), fee: amountText(feePerEdition) });
    const royaltyError = royaltyIssue !== null && royaltyIssue !== "empty";
    const royaltyHelper = royaltyError
        ? t("components.mint_nft_dialog.royalty_invalid", { max: royaltyTextOf(maxRoyalty) })
        : t("components.mint_nft_dialog.royalty_helper", { max: royaltyTextOf(maxRoyalty) });
    const priceError = priceIssue === "too_small";
    const priceWorth = priceMillis > 0 ? formatWorth(millisToNumber(priceMillis), pxsUsdPrice, fiatRate, currency) : "";
    let priceHelper = "";
    if (priceError) priceHelper = t("components.mint_nft_dialog.price_invalid", { amount: amountText(1) });
    else if (priceWorth) priceHelper = "≈ " + priceWorth;

    let notice = "";
    if (block === "unavailable") notice = t("components.mint_nft_dialog.unavailable");
    else if (block === "not_active") {
        const at = read && read.status ? read.status.activatesAt : 0;
        notice = at > 0
            ? t("components.mint_nft_dialog.opens_on", { hardfork: NFT_HARDFORK, date: formatDateTime(at) })
            : t("components.mint_nft_dialog.not_open_yet", { hardfork: NFT_HARDFORK });
    } else if (block === "already_minted") notice = t("components.mint_nft_dialog.already_minted");
    else if (block === "not_author") notice = t("components.mint_nft_dialog.only_the_author");
    else if (block === "not_root") notice = t("components.mint_nft_dialog.only_a_post");
    else if (block === "no_address") notice = t("components.mint_nft_dialog.no_address");

    const requiredHelper = (value) => (cleanLicenseLine(value) === "" ? t("components.mint_nft_dialog.required") : " ");

    return (
        <Dialog
            open={!!open}
            onClose={sending ? undefined : onClose}
            maxWidth="sm"
            fullWidth
            scroll="paper"
            classes={{ paper: classes.dialogPaper }}
        >
            <DialogTitle className={classes.dialogTitle} disableTypography>
                <Typography variant="h6">{t("components.mint_nft_dialog.mint_nfts")}</Typography>
                {data && data.title ? <Typography className={classes.postTitle}>{data.title}</Typography> : null}
                <Typography className={classes.subtitle}>@{author}/{permlink}</Typography>
            </DialogTitle>
            <DialogContent>
                <Typography variant="body2" className={classes.intro}>
                    {t("components.mint_nft_dialog.intro")}
                </Typography>

                {block === "reading" ? (
                    <div className={classes.loading}><CircularProgress thickness={3} size={32} style={{ color: "#666" }} /></div>
                ) : block !== null ? (
                    <Typography variant="body2" className={classes.notice}>{notice}</Typography>
                ) : (
                    <React.Fragment>
                        {/* ── Editions and royalty ── */}
                        <Typography className={classes.sectionTitle}>{t("components.mint_nft_dialog.editions_and_royalty")}</Typography>
                        <div className={classes.fieldRow}>
                            <div>
                                <TextField
                                    className={classes.field}
                                    fullWidth
                                    variant="filled"
                                    label={t("components.mint_nft_dialog.editions")}
                                    value={form.editions}
                                    onChange={handleEditions}
                                    disabled={sending}
                                    error={editionsError}
                                    inputProps={{ inputMode: "numeric", "data-mint-field": "editions" }}
                                />
                                <div className={classes.helper + (editionsError ? " " + classes.helperError : "")}>{editionsHelper}</div>
                            </div>
                            <div>
                                <TextField
                                    className={classes.field}
                                    fullWidth
                                    variant="filled"
                                    label={t("components.mint_nft_dialog.royalty")}
                                    value={form.royalty}
                                    onChange={handleRoyalty}
                                    disabled={sending}
                                    error={royaltyError}
                                    inputProps={{ inputMode: "decimal", "data-mint-field": "royalty" }}
                                />
                                <div className={classes.helper + (royaltyError ? " " + classes.helperError : "")}>{royaltyHelper}</div>
                            </div>
                        </div>
                        <div className={classes.presets}>
                            {EDITION_PRESETS.filter((n) => n <= maxEditions).map((n) => (
                                <Chip
                                    key={n}
                                    size="small"
                                    clickable
                                    className={classes.preset}
                                    label={formatInteger(n)}
                                    disabled={sending || (balance != null && mintFeeMillis(n, feePerEdition) > balance)}
                                    onClick={() => setField("editions", String(n))}
                                />
                            ))}
                        </div>

                        {/* ── Sale ── */}
                        <Typography className={classes.sectionTitle}>{t("components.mint_nft_dialog.sale")}</Typography>
                        <FormControlLabel
                            className={classes.switchRow}
                            control={<Switch color="primary" checked={form.sell} onChange={handleSell} disabled={sending} inputProps={{ "data-mint-field": "sell" }} />}
                            label={t("components.mint_nft_dialog.sell_now")}
                        />
                        <Typography className={classes.sectionIntro}>
                            {form.sell ? t("components.mint_nft_dialog.sell_now_on") : t("components.mint_nft_dialog.sell_now_off")}
                        </Typography>
                        <Collapse in={form.sell}>
                            <TextField
                                className={classes.field}
                                fullWidth
                                variant="filled"
                                label={t("components.mint_nft_dialog.price_per_edition")}
                                value={form.price}
                                onChange={handlePrice}
                                disabled={sending || !form.sell}
                                error={priceError}
                                InputProps={priceInputProps}
                            />
                            <div className={classes.helper + (priceError ? " " + classes.helperError : "")}>{priceHelper}</div>
                        </Collapse>

                        {/* ── License ── */}
                        <Typography className={classes.sectionTitle}>{t("components.mint_nft_dialog.license")}</Typography>
                        <Typography className={classes.sectionIntro}>{t("components.mint_nft_dialog.license_intro")}</Typography>
                        <div className={classes.fieldRow}>
                            <TextField
                                className={classes.field}
                                fullWidth
                                variant="filled"
                                label={t("components.mint_nft_dialog.author_name")}
                                value={form.authorName}
                                onChange={handleText("authorName", LICENSE_FIELD_MAX)}
                                disabled={sending}
                                error={missing.includes("authorName")}
                                helperText={requiredHelper(form.authorName)}
                                inputProps={{ "data-mint-field": "authorName" }}
                            />
                            <TextField
                                className={classes.field}
                                fullWidth
                                variant="filled"
                                label={t("components.mint_nft_dialog.artwork_title")}
                                value={form.title}
                                onChange={handleText("title", 256)}
                                disabled={sending}
                                error={missing.includes("title")}
                                helperText={requiredHelper(form.title)}
                                inputProps={{ "data-mint-field": "title" }}
                            />
                            {GOVERNING_LAW_FIELDS.map((field) => (
                                <TextField
                                    key={field}
                                    className={classes.field}
                                    fullWidth
                                    variant="filled"
                                    label={t(LAW_FIELD_TEXT[field][0])}
                                    placeholder={t(LAW_FIELD_TEXT[field][1])}
                                    value={form.law[field]}
                                    onChange={handleLaw(field)}
                                    disabled={sending}
                                    error={missing.includes(field)}
                                    helperText={requiredHelper(form.law[field])}
                                    inputProps={{ "data-mint-field": field }}
                                />
                            ))}
                        </div>
                        <div className={classes.rightsRow}>
                            <span className={classes.rightsText}>
                                {t("components.mint_nft_dialog.rights_summary", {
                                    holder: rightsSummary.holderGranted,
                                    holderTotal: rightsSummary.holderTotal,
                                    visitor: rightsSummary.visitorGranted,
                                    visitorTotal: rightsSummary.visitorTotal,
                                })}
                            </span>
                            <Button className={classes.textButton} onClick={openRights} disabled={sending}>
                                {t("components.mint_nft_dialog.edit_rights")}
                            </Button>
                        </div>
                        <div className={classes.rightsRow}>
                            <span className={classes.rightsText}>
                                {licenseText === null
                                    ? t("components.mint_nft_dialog.license_incomplete")
                                    : licenseTooLong
                                        ? t("components.mint_nft_dialog.license_too_long", { size: sizeText(licenseBytes), max: sizeText(maxLicenseBytes) })
                                        : t("components.mint_nft_dialog.license_size", { size: sizeText(licenseBytes), max: sizeText(maxLicenseBytes) })}
                            </span>
                            <Button className={classes.textButton} onClick={() => setShowText((v) => !v)} disabled={licenseText === null}>
                                {showText && licenseText !== null
                                    ? t("components.mint_nft_dialog.hide_license_text")
                                    : t("components.mint_nft_dialog.show_license_text")}
                            </Button>
                        </div>
                        <Collapse in={showText && licenseText !== null} mountOnEnter unmountOnExit>
                            <div className={classes.licenseText} data-mint-license="">{licenseText}</div>
                        </Collapse>

                        {/* ── Cost ── */}
                        <div className={classes.facts}>
                            <div className={classes.fact}>
                                <span className={classes.factLabel}>{t("components.mint_nft_dialog.mint_fee")}</span>
                                <span className={classes.factValue}>{editions > 0 ? amountText(feeMillis) : "—"}</span>
                            </div>
                            <div className={classes.fact}>
                                <span className={classes.factLabel}>{t("components.mint_nft_dialog.your_balance")}</span>
                                <span className={classes.factValue}>{balance == null ? "—" : amountText(balance)}</span>
                            </div>
                        </div>
                        {overBalance && (
                            <div className={classes.helper + " " + classes.helperError}>{t("components.mint_nft_dialog.fee_over_balance")}</div>
                        )}
                        <Typography variant="caption" className={classes.finalNote}>
                            {t("components.mint_nft_dialog.final_notice")}
                        </Typography>
                        <FormControlLabel
                            className={classes.ack}
                            control={<Checkbox checked={form.ack} onChange={handleAck} disabled={sending} inputProps={{ "data-mint-field": "ack" }} />}
                            label={t("components.mint_nft_dialog.i_understand")}
                        />
                    </React.Fragment>
                )}
            </DialogContent>
            <DialogActions style={{ padding: "8px 24px 16px" }}>
                <Button className={classes.cancelButton} onClick={onClose} disabled={sending}>
                    {block !== null && block !== "reading" ? t("words.close") : t("words.cancel")}
                </Button>
                {(block === null || block === "reading") && (
                    <Button
                        variant="contained"
                        className={classes.confirmButton}
                        startIcon={sending ? <CircularProgress color="inherit" size={16} /> : <LabelRounded />}
                        onClick={handleConfirm}
                        disabled={!canSend}
                        data-mint-confirm=""
                    >
                        {sending
                            ? t("words.broadcasting")
                            : editions > 0
                                ? t("components.mint_nft_dialog.mint_editions", { edition: { edition: editions } })
                                : t("components.mint_nft_dialog.mint_nfts")}
                    </Button>
                )}
            </DialogActions>

            {rightsMountedRef.current && (
                <React.Suspense fallback={null}>
                    <LazyRightsEditor
                        open={rightsOpen}
                        onClose={closeRights}
                        onSave={saveRights}
                        licenseBase={PIXA_LICENSE_BASE}
                        initialCustomization={rightsDraft}
                        rightsOnly
                    />
                </React.Suspense>
            )}
        </Dialog>
    );
}

export default withStyles(styles)(MintNftDialogInner);
