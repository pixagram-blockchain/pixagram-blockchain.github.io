import * as React from "preact/compat";
import Typography from "@material-ui/core/Typography";
import Card from "@material-ui/core/Card";
import CardContent from "@material-ui/core/CardContent";
import Button from "@material-ui/core/Button";
import Chip from "@material-ui/core/Chip";
import IconButton from "@material-ui/core/IconButton";
import CircularProgress from "@material-ui/core/CircularProgress";
import Menu from "@material-ui/core/Menu";
import MenuItem from "@material-ui/core/MenuItem";
import Grid from "@material-ui/core/Grid";
import Fade from "@material-ui/core/Fade";
import Tooltip from "@material-ui/core/Tooltip";
import LabelRounded from "@material-ui/icons/LabelRounded";
import RefreshRounded from "@material-ui/icons/RefreshRounded";
import MoreVertRounded from "@material-ui/icons/MoreVertRounded";
import VerifiedUserRounded from "@material-ui/icons/VerifiedUserRounded";
import ErrorOutlineRounded from "@material-ui/icons/ErrorOutlineRounded";
import useLiveTimeAgo from "../hooks/useLiveTimeAgo";
import { usePrices } from "../hooks/usePrices";
import * as actions from "../actions/utils";
import { t, errorText, tk, tx, useLanguage } from "../utils/text";
import { link } from "../utils/link";
import { profilePath } from "../utils/constants";
import { formatAmount, formatDate, formatDateTime, formatInteger, formatWorth } from "../utils/numberFormat";
import { accountNameOf } from "../utils/reblog";
import { NFT_SYMBOL, NFT_DECIMALS, NFT_HARDFORK, toMillis, millisToNumber, isNftPost, isMintable, royaltyTextOf, sha256Hex } from "../utils/nft";

const { useState, useEffect, useCallback, useMemo, useRef } = React;

/* ════════════════════════════════════════════════════════════════════════
 * PostNft — the NFTs tab of PostDialog.
 *
 * The tab used to be a mock-up: five invented editions, blurred, under a
 * "Coming soon" card. It now shows the NFT of the artwork on screen, as the
 * chain (hardfork 31) and its indexer hold it, and lets its people act on it:
 *
 *   · an artwork that is not minted says so; its author gets "Mint NFTs"
 *     (MintNftDialog), and before hardfork 31 is live the tab says when it
 *     opens;
 *   · a minted artwork shows its terms (editions, royalty, mint date, rarity),
 *     its market (floor, last sale, how many are for sale, the best price and
 *     a Buy button), the creator's reserve to its creator, its editions page
 *     by page (all / for sale / mine) with what each one's owner or a buyer
 *     can do with it, its history, and the license text its mint carried —
 *     checked against the SHA-256 the chain keeps of it.
 *
 * Three exports, wired by PostDialog:
 *
 *   usePostNft({ api, account, data, active, onMinted }) → { nft, nftDialogs }
 *       The tab's state. `nft` is one memoized object — what the view and the
 *       bottom bar show, and the callbacks they call — that changes only when
 *       something they show does (DrawerCardInner compares it by identity).
 *       `nftDialogs` are the dialogs an action opens (MintNftDialog,
 *       NftActionDialog), each loaded on first use.
 *   <NftView nft={nft} api={api} onOpenAuthor={…} />      the tab
 *   <NftBottomBar nft={nft} visible={…} barStyle={…} />   its bottom bar
 *
 * Where the numbers come from. Everything shown is the INDEXER's
 * (api.nft.getNft / listEditions / getHistory / getLicense): it is what a page
 * shows, and it trails the chain by a block or two. Nothing is read until the
 * tab is first shown for a post (`active`). An action never trusts it: the
 * dialogs read the chain's own state at head block before anyone signs
 * (NftActionDialog), so a price that moved since the list was read is caught
 * there. After any NFT action on this post — from the tab's dialogs or the
 * card menu's — the API emits an nft_* event carrying the block it landed in;
 * the tab waits for the indexer to reach that block and reads everything
 * again, so what it shows after an action is the action's result, never a
 * guess painted over the old state.
 *
 * Everything from the chain is printed as text: names, ids and the license
 * are never markup.
 * ════════════════════════════════════════════════════════════════════════ */

const LazyMintNftDialog = React.lazy(() => import("./MintNftDialog"));
const LazyNftActionDialog = React.lazy(() => import("./NftActionDialog"));

const PAGE_SIZE = 25;
const HISTORY_PAGE_SIZE = 10;
// A post that says it is minted while the indexer does not know its NFT yet
// was minted a block or two ago: ask again a few times before saying so.
const INDEX_RETRIES = 6;
const INDEX_RETRY_MS = 1500;
// How long an action's block is waited for before reading anyway.
const SYNC_TRIES = 12;
const SYNC_INTERVAL_MS = 1000;
// Where the indexer's head cannot be read at all: the time of a block or two.
const SYNC_BLIND_MS = 4000;
// A post opened straight from its address shows this tab while the API is
// still connecting (api.nft is set by initialize()): wait for it.
const API_WAIT_MS = 250;
const API_WAIT_TRIES = 80;

const NFT_EVENTS = Object.freeze(["nft_minted", "nft_listed", "nft_unlisted", "nft_sold", "nft_transferred", "nft_burned"]);
const FILTERS = Object.freeze(["all", "sale", "mine"]);

const NO_ROWS = Object.freeze([]);
const EMPTY_PAGE = Object.freeze({ rows: NO_ROWS, next: null, more: false, loading: false, loaded: false, failed: false });
const LICENSE_CLOSED = Object.freeze({ phase: "idle", open: false, text: "", sha256: "", verified: null });

/*  phase   "idle"         nothing read yet (the tab was never shown for this post)
 *          "loading"      the first read is on its way
 *          "ready"        `nft` is the NFT, or null for a post that is not minted
 *          "pending"      the post is minted but the indexer has no NFT for it yet
 *          "unsupported"  the node in use has no NFT API (a version before hardfork 31)
 *          "error"        the indexer could not be read                      */
const INITIAL = Object.freeze({
    key: "",
    phase: "idle",
    nft: null,
    market: null,           // api.nft.getStatus(), read for a post that is not minted
    filter: "all",
    all: EMPTY_PAGE,
    sale: EMPTY_PAGE,
    mine: EMPTY_PAGE,
    history: EMPTY_PAGE,
    license: LICENSE_CLOSED,
    busy: "",               // the direct action in flight: "unlist:3"
    refreshing: false,      // reading again (after an action, or on request)
});

const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

const amountText = (asset) => formatAmount(millisToNumber(toMillis(asset)), NFT_SYMBOL, NFT_DECIMALS);

// `more` rows appended to `rows`, an edition listed twice kept once (a page
// read while the list moved can repeat the last row of the previous one).
const appendRows = (rows, more, idOf) => {
    if (!rows.length) return more;
    const seen = new Set(rows.map(idOf));
    const fresh = more.filter((row) => !seen.has(idOf(row)));
    return fresh.length ? rows.concat(fresh) : rows;
};
const editionIdOf = (row) => row.nft_id;
const eventIdOf = (row) => row.id || `${row.block_num}:${row.type}:${row.edition}:${row.account}`;

/** Rarity by the number of editions — the tiers the tab always had. */
const rarityOf = (editions) => {
    if (editions === 1) return { label: tk("components.post_dialog.rarity_unique"), color: "#FFD700" };
    if (editions <= 10) return { label: tk("components.post_dialog.rarity_rare"), color: "#C0C0C0" };
    if (editions <= 100) return { label: tk("components.post_dialog.rarity_common"), color: "#CD7F32" };
    return { label: tk("components.post_dialog.rarity_standard"), color: "#888888" };
};

/* ════════════════════════════════════════════════════════════════════════
 * usePostNft
 * ════════════════════════════════════════════════════════════════════════ */

export function usePostNft({ api, account, data, active, onMinted }) {
    const viewer = accountNameOf(account);
    const author = accountNameOf(data && data.author);
    const permlink = (data && typeof data.permlink === "string" && data.permlink) || "";
    const key = author && permlink ? `${author}/${permlink}` : "";

    const [state, setState] = useState(INITIAL);
    const stateRef = useRef(state);
    stateRef.current = state;

    // What the callbacks read at call time, so they stay the same functions
    // from one post to the next (and the memoized drawer with them).
    const live = useRef(null);
    if (live.current === null) {
        live.current = { key: "", author: "", permlink: "", viewer: "", data: null, active: false, onMinted: null,
            run: 0, tokens: { all: 0, sale: 0, mine: 0, history: 0, license: 0 }, loadedKey: "", loadedApi: null, pendingBlock: 0 };
    }
    const L = live.current;
    L.key = key; L.author = author; L.permlink = permlink; L.viewer = viewer;
    L.data = data; L.active = !!active; L.onMinted = onMinted;

    // A change to the state of post `k` — dropped when the tab has moved on.
    const patch = useCallback((k, change) => {
        setState((s) => (s.key === k ? change(s) : s));
    }, []);

    // ── Reads ───────────────────────────────────────────────────────────
    const loadEditions = useCallback(async (name, reset) => {
        const k = L.key;
        if (!k || !api || !api.nft) return;
        if (name === "mine" && !L.viewer) return;
        const shown = stateRef.current.key === k ? stateRef.current[name] : EMPTY_PAGE;
        if (shown.loading && !reset) return;
        const token = ++L.tokens[name];
        const current = () => live.current.key === k && live.current.tokens[name] === token;
        patch(k, (s) => ({ ...s, [name]: { ...s[name], loading: true, failed: false } }));
        const options = { sort: name === "sale" ? "price" : "number", limit: PAGE_SIZE };
        if (name === "mine") options.owner = L.viewer;
        if (!reset && shown.next) options.start = shown.next;
        try {
            const page = await api.nft.listEditions(L.author, L.permlink, options);
            if (!current()) return;
            patch(k, (s) => ({
                ...s,
                [name]: {
                    rows: reset ? page.editions : appendRows(s[name].rows, page.editions, editionIdOf),
                    next: page.next_start, more: page.has_more, loading: false, loaded: true, failed: false,
                },
            }));
        } catch (e) {
            console.warn("[PostNft] editions not read:", e && e.message);
            if (current()) patch(k, (s) => ({ ...s, [name]: { ...s[name], loading: false, failed: true } }));
        }
    }, [api, patch]); // eslint-disable-line react-hooks/exhaustive-deps

    const loadHistory = useCallback(async (reset) => {
        const k = L.key;
        if (!k || !api || !api.nft) return;
        const shown = stateRef.current.key === k ? stateRef.current.history : EMPTY_PAGE;
        if (shown.loading && !reset) return;
        const token = ++L.tokens.history;
        const current = () => live.current.key === k && live.current.tokens.history === token;
        patch(k, (s) => ({ ...s, history: { ...s.history, loading: true, failed: false } }));
        const options = { limit: HISTORY_PAGE_SIZE };
        if (!reset && shown.next) options.start = shown.next;
        try {
            const page = await api.nft.getHistory(L.author, L.permlink, options);
            if (!current()) return;
            patch(k, (s) => ({
                ...s,
                history: {
                    rows: reset ? page.history : appendRows(s.history.rows, page.history, eventIdOf),
                    next: page.next_start, more: page.has_more, loading: false, loaded: true, failed: false,
                },
            }));
        } catch (e) {
            console.warn("[PostNft] history not read:", e && e.message);
            if (current()) patch(k, (s) => ({ ...s, history: { ...s.history, loading: false, failed: true } }));
        }
    }, [api, patch]); // eslint-disable-line react-hooks/exhaustive-deps

    // The NFT itself, then its lists. `quiet`: keep what is shown while the
    // new answers come in (a refresh), instead of going back to the spinner.
    const load = useCallback(async (quiet) => {
        const k = L.key;
        if (!k) return;
        const run = ++L.run;
        const current = () => live.current.run === run && live.current.key === k;
        L.loadedKey = k;
        L.loadedApi = api;
        const a = L.author, p = L.permlink;
        patch(k, (s) => ({ ...s, phase: quiet && (s.phase === "ready" || s.phase === "pending") ? s.phase : "loading", refreshing: true }));

        const ready = () => !!(api && api.nft && typeof api.nft.getNft === "function");
        for (let i = 0; i < API_WAIT_TRIES && !ready(); i++) {
            await wait(API_WAIT_MS);
            if (!current()) return;
        }
        if (!ready()) {
            patch(k, (s) => ({ ...s, phase: "error", refreshing: false }));
            return;
        }

        let summary = null;
        try {
            summary = await api.nft.getNft(a, p);
            for (let i = 0; !summary && i < INDEX_RETRIES && current() && isNftPost(live.current.data); i++) {
                await wait(INDEX_RETRY_MS);
                if (!current()) return;
                summary = await api.nft.getNft(a, p);
            }
        } catch (e) {
            console.warn("[PostNft] NFT not read:", e && e.message);
            if (!current()) return;
            // A node of a version before hardfork 31 has no NFT API at all:
            // not something to retry, something to say (getStatus never throws).
            let status = null;
            try { status = typeof api.nft.getStatus === "function" ? await api.nft.getStatus() : null; } catch (_) { status = null; }
            if (!current()) return;
            if (status && status.supported === false) {
                patch(k, (s) => ({ ...INITIAL, key: k, phase: "unsupported", filter: s.filter }));
                return;
            }
            // A refresh that fails leaves what was shown; a first read says so.
            patch(k, (s) => ({ ...s, phase: s.phase === "ready" && quiet ? "ready" : "error", refreshing: false }));
            return;
        }
        if (!current()) return;

        if (!summary) {
            if (isNftPost(live.current.data)) {
                patch(k, (s) => ({ ...s, phase: "pending", nft: null, refreshing: false }));
                return;
            }
            // Not minted: say whether NFTs are open at all (never throws).
            let market = null;
            try { market = typeof api.nft.getStatus === "function" ? await api.nft.getStatus() : null; } catch (e) { market = null; }
            if (!current()) return;
            patch(k, (s) => ({ ...INITIAL, key: k, phase: "ready", market, filter: s.filter }));
            return;
        }

        patch(k, (s) => ({ ...s, phase: "ready", nft: summary, market: null, refreshing: false }));
        const filter = stateRef.current.key === k ? stateRef.current.filter : "all";
        // "For sale" is always read: the best price and the Buy button are its first row.
        loadEditions("sale", true);
        if (filter !== "sale") loadEditions(filter, true);
        loadHistory(true);
    }, [api, patch, loadEditions, loadHistory]); // eslint-disable-line react-hooks/exhaustive-deps

    // After an action: wait for the indexer to have read its block, then read again.
    const sync = useCallback(async (blockNum) => {
        const k = L.key;
        if (!k) return;
        L.loadedKey = k;
        patch(k, (s) => ({ ...s, refreshing: true }));
        if (blockNum > 0) {
            let waited = null;
            if (api && api.nft && typeof api.nft.awaitIndexed === "function") {
                try { waited = await api.nft.awaitIndexed(blockNum, { tries: SYNC_TRIES, intervalMs: SYNC_INTERVAL_MS }); } catch (e) { waited = null; }
            }
            if (!waited || (!waited.indexed && waited.head === null)) await wait(SYNC_BLIND_MS);
        }
        if (live.current.key !== k) return;
        load(true);
    }, [api, patch, load]); // eslint-disable-line react-hooks/exhaustive-deps

    // ── Lifecycle ───────────────────────────────────────────────────────
    // Another post: start from nothing.
    useEffect(() => {
        L.run++;
        L.loadedKey = "";
        L.pendingBlock = 0;
        setState({ ...INITIAL, key });
    }, [key]); // eslint-disable-line react-hooks/exhaustive-deps

    // Another viewer (a login or a logout with the dialog open): "mine" is someone else's.
    useEffect(() => {
        setState((s) => (s.mine === EMPTY_PAGE && s.filter !== "mine" ? s : { ...s, mine: EMPTY_PAGE, filter: s.filter === "mine" ? "all" : s.filter }));
    }, [viewer]);

    // The tab is shown: read, unless this post is read already — through this
    // API object: the app builds a new one when it changes node — and nothing
    // happened since.
    useEffect(() => {
        if (!active || !key || (L.loadedKey === key && L.loadedApi === api)) return;
        const block = L.pendingBlock;
        L.pendingBlock = 0;
        if (block > 0) sync(block); else load(false);
    }, [active, key, api, load, sync]); // eslint-disable-line react-hooks/exhaustive-deps

    // An NFT action on this post is in a block — whoever sent it.
    useEffect(() => {
        const emitter = api && api.eventEmitter;
        if (!emitter || typeof emitter.on !== "function") return undefined;
        const handlers = NFT_EVENTS.map((name) => {
            const handler = (payload) => {
                const now = live.current;
                if (!payload || !now.key || `${accountNameOf(payload.author)}/${payload.permlink}` !== now.key) return;
                if (name === "nft_minted" && typeof now.onMinted === "function") {
                    try { now.onMinted(payload); } catch (e) { console.warn("[PostNft] onMinted failed:", e && e.message); }
                }
                const block = Number.isInteger(payload.blockNum) ? payload.blockNum : 0;
                if (now.active) sync(block);
                else { now.loadedKey = ""; now.pendingBlock = Math.max(now.pendingBlock, block); }
            };
            emitter.on(name, handler);
            return [name, handler];
        });
        return () => { handlers.forEach(([name, handler]) => emitter.off(name, handler)); };
    }, [api, sync]);

    // ── What the view calls ─────────────────────────────────────────────
    const reload = useCallback(() => { load(stateRef.current.phase === "ready"); }, [load]);

    const setFilter = useCallback((name) => {
        if (!FILTERS.includes(name)) return;
        const k = L.key;
        const s = stateRef.current;
        if (s.key !== k || s.filter === name) return;
        patch(k, (prev) => ({ ...prev, filter: name }));
        if (!s[name].loaded && !s[name].loading) loadEditions(name, true);
    }, [patch, loadEditions]); // eslint-disable-line react-hooks/exhaustive-deps

    const loadMore = useCallback(() => {
        const s = stateRef.current;
        if (s.key === L.key && s[s.filter].more) loadEditions(s.filter, false);
    }, [loadEditions]); // eslint-disable-line react-hooks/exhaustive-deps
    const retryList = useCallback(() => {
        const s = stateRef.current;
        if (s.key === L.key) loadEditions(s.filter, !s[s.filter].loaded);
    }, [loadEditions]); // eslint-disable-line react-hooks/exhaustive-deps
    const loadMoreHistory = useCallback(() => {
        const s = stateRef.current;
        if (s.key === L.key) loadHistory(!s.history.loaded);
    }, [loadHistory]); // eslint-disable-line react-hooks/exhaustive-deps

    // The license text: read on request, then checked against the hash the
    // CHAIN keeps of what the mint carried (the indexer only relays the text).
    const showLicense = useCallback(async () => {
        const k = L.key;
        const s = stateRef.current;
        if (!k || s.key !== k || !api || !api.nft) return;
        if (s.license.phase === "ready") { patch(k, (prev) => ({ ...prev, license: { ...prev.license, open: true } })); return; }
        if (s.license.phase === "loading") return;
        const token = ++L.tokens.license;
        const current = () => live.current.key === k && live.current.tokens.license === token;
        patch(k, (prev) => ({ ...prev, license: { ...LICENSE_CLOSED, phase: "loading", open: true } }));
        try {
            const [doc, chain] = await Promise.all([
                api.nft.getLicense(L.author, L.permlink),
                typeof api.nft.getChainState === "function" ? api.nft.getChainState(L.author, L.permlink, 0).catch(() => null) : null,
            ]);
            if (!current()) return;
            if (!doc) { patch(k, (prev) => ({ ...prev, license: { ...LICENSE_CLOSED, phase: "error", open: true } })); return; }
            const onChain = chain && chain.nft ? chain.nft.license_sha256 : "";
            const hash = await sha256Hex(doc.license);     // null where the browser cannot hash
            if (!current()) return;
            patch(k, (prev) => ({
                ...prev,
                license: { phase: "ready", open: true, text: doc.license, sha256: onChain, verified: hash && onChain ? hash === onChain : null },
            }));
        } catch (e) {
            console.warn("[PostNft] license not read:", e && e.message);
            if (current()) patch(k, (prev) => ({ ...prev, license: { ...LICENSE_CLOSED, phase: "error", open: true } }));
        }
    }, [api, patch]); // eslint-disable-line react-hooks/exhaustive-deps
    const hideLicense = useCallback(() => {
        patch(L.key, (prev) => ({ ...prev, license: { ...prev.license, open: false } }));
    }, [patch]); // eslint-disable-line react-hooks/exhaustive-deps

    // ── Actions ─────────────────────────────────────────────────────────
    const [mintDialog, setMintDialog] = useState({ open: false, data: null });
    const [actionDialog, setActionDialog] = useState({ open: false, action: null });

    const openMint = useCallback(() => {
        if (!L.viewer) { actions.trigger_login(); return; }
        setMintDialog({ open: true, data: L.data });
    }, []); // eslint-disable-line react-hooks/exhaustive-deps
    const closeMint = useCallback(() => { setMintDialog((d) => (d.open ? { open: false, data: d.data } : d)); }, []);

    // kind: "buy" | "sell" | "give" | "burn"; edition 0 is the creator's reserve (buy, sell).
    const act = useCallback((kind, edition, price) => {
        if (!L.key) return;
        if (!L.viewer) { actions.trigger_login(); return; }
        setActionDialog({ open: true, action: { kind, author: L.author, permlink: L.permlink, edition, price: price || null } });
    }, []); // eslint-disable-line react-hooks/exhaustive-deps
    const closeAction = useCallback(() => { setActionDialog((d) => (d.open ? { open: false, action: d.action } : d)); }, []);

    // Withdrawing an offer asks nothing: nothing is paid, and it can be offered again.
    const withdraw = useCallback(async (edition) => {
        const k = L.key;
        if (!k || !L.viewer || !api || !api.nft || stateRef.current.busy) return;
        patch(k, (s) => ({ ...s, busy: "unlist:" + edition }));
        try {
            await api.nft.unlist({ account: L.viewer, author: L.author, permlink: L.permlink, edition });
            actions.trigger_snackbar(edition === 0
                ? t("components.post_nft.reserve_withdrawn")
                : t("components.post_nft.edition_withdrawn", { edition }), 4000);
        } catch (e) {
            console.warn("[PostNft] unlist failed:", e && e.message);
            actions.trigger_snackbar(errorText(e, t("components.nft_action_dialog.failed")), 7000);
        }
        patch(k, (s) => ({ ...s, busy: "" }));
    }, [api, patch]); // eslint-disable-line react-hooks/exhaustive-deps

    // ── The one object the drawer gets ──────────────────────────────────
    const shown = state.key === key ? state : INITIAL;
    const isCreator = !!viewer && viewer === author;
    const canMint = isMintable(data, viewer);
    const saleRows = shown.sale.rows;
    // The best offer this viewer can take: the cheapest that is not their own
    // (the creator cannot buy from their own reserve either).
    const best = useMemo(() => {
        for (let i = 0; i < saleRows.length; i++) {
            const row = saleRows[i];
            if (row.listed && row.owner !== viewer) return row;
        }
        return null;
    }, [saleRows, viewer]);

    const nft = useMemo(() => ({
        key, viewer, author, permlink, isCreator, canMint,
        phase: shown.phase,
        summary: shown.nft,
        market: shown.market,
        filter: shown.filter,
        list: shown[shown.filter],
        sale: shown.sale,
        history: shown.history,
        license: shown.license,
        best,
        busy: shown.busy,
        refreshing: shown.refreshing,
        reload, setFilter, loadMore, retryList, loadMoreHistory, showLicense, hideLicense,
        openMint, act, withdraw,
    }), [key, viewer, author, permlink, isCreator, canMint, shown, best,
        reload, setFilter, loadMore, retryList, loadMoreHistory, showLicense, hideLicense, openMint, act, withdraw]);

    const nftDialogs = (mintDialog.data || actionDialog.action) ? (
        <React.Suspense fallback={null}>
            {mintDialog.data ? (
                <LazyMintNftDialog open={mintDialog.open} onClose={closeMint} api={api} account={account} data={mintDialog.data} />
            ) : null}
            {actionDialog.action ? (
                <LazyNftActionDialog open={actionDialog.open} onClose={closeAction} api={api} account={account} action={actionDialog.action} />
            ) : null}
        </React.Suspense>
    ) : null;

    return { nft, nftDialogs };
}

/* ════════════════════════════════════════════════════════════════════════
 * The view
 * ════════════════════════════════════════════════════════════════════════ */

const S = Object.freeze({
    wrap: Object.freeze({ paddingBottom: 96 }),
    center: Object.freeze({ display: "flex", flexDirection: "column", alignItems: "center", textAlign: "center", padding: "48px 16px" }),
    centerIconWrap: Object.freeze({ width: 72, height: 72, borderRadius: "50%", backgroundColor: "#1a1a1a", display: "flex", alignItems: "center", justifyContent: "center", marginBottom: 16 }),
    centerIcon: Object.freeze({ fontSize: 36, color: "#fff" }),
    centerTitle: Object.freeze({ color: "#fff", fontWeight: "bold", marginBottom: 8 }),
    centerText: Object.freeze({ color: "#888", maxWidth: 340 }),
    centerNote: Object.freeze({ color: "#ddd", maxWidth: 340, marginTop: 12 }),
    primaryButton: Object.freeze({ backgroundColor: "#fff", color: "#000", fontWeight: "bold", borderRadius: 21, padding: "6px 24px", marginTop: 20 }),
    header: Object.freeze({ background: "#0f0f0f", borderRadius: 16, padding: 21, margin: "8px 0px 16px" }),
    headerTop: Object.freeze({ display: "flex", justifyContent: "space-between", alignItems: "flex-start" }),
    headerTitle: Object.freeze({ color: "#fff", fontWeight: "bold", marginBottom: 8 }),
    headerChips: Object.freeze({ display: "flex", gap: 12, alignItems: "center", marginBottom: 12, flexWrap: "wrap" }),
    nftId: Object.freeze({ color: "#666", fontSize: "0.72rem", wordBreak: "break-all", display: "block", marginBottom: 12 }),
    stats: Object.freeze({ display: "flex", gap: 20, marginTop: 8, flexWrap: "wrap" }),
    statLabel: Object.freeze({ color: "#888", display: "block" }),
    statValue: Object.freeze({ color: "#fff", fontWeight: "bold" }),
    gray: Object.freeze({ color: "#aaa" }),
    iconGray: Object.freeze({ color: "#666" }),
    card: Object.freeze({ backgroundColor: "#1a1a1a", marginBottom: 20, borderRadius: 12 }),
    cardDark: Object.freeze({ backgroundColor: "#0f0f0f", marginBottom: 20, borderRadius: 12 }),
    cardHead: Object.freeze({ display: "flex", justifyContent: "space-between", alignItems: "center", marginBottom: 16, gap: 12 }),
    cardTitle: Object.freeze({ color: "#fff", fontWeight: "bold" }),
    white: Object.freeze({ color: "#fff" }),
    bestBox: Object.freeze({ backgroundColor: "#0f0f0f", borderRadius: 8, padding: 16, marginBottom: 16 }),
    bestLabel: Object.freeze({ color: "#fff", fontWeight: "bold" }),
    bestRow: Object.freeze({ display: "flex", justifyContent: "space-between", alignItems: "center", marginTop: 8, gap: 12 }),
    bestPrice: Object.freeze({ color: "#fff", fontWeight: "bold" }),
    fiat: Object.freeze({ color: "#666" }),
    muted: Object.freeze({ color: "#888" }),
    buyButton: Object.freeze({ backgroundColor: "#fff", color: "#000", fontWeight: "bold" }),
    outlined: Object.freeze({ borderColor: "#666", color: "#fff" }),
    buttonRow: Object.freeze({ display: "flex", gap: 8, flexWrap: "wrap", marginTop: 12 }),
    noSale: Object.freeze({ color: "#888", textAlign: "center", padding: "12px 0" }),
    chips: Object.freeze({ display: "flex", gap: 8, flexWrap: "wrap", marginBottom: 8 }),
    chipOn: Object.freeze({ backgroundColor: "#fff", color: "#000", fontWeight: "bold" }),
    chipOff: Object.freeze({ backgroundColor: "#2a2a2a", color: "#ccc" }),
    row: Object.freeze({ display: "flex", justifyContent: "space-between", alignItems: "center", padding: "12px 0", borderBottom: "1px solid #333", gap: 8 }),
    rowLeft: Object.freeze({ display: "flex", alignItems: "center", gap: 12, minWidth: 0, flexWrap: "wrap" }),
    rowNumber: Object.freeze({ color: "#fff", fontWeight: "bold", minWidth: 48 }),
    rowOwner: Object.freeze({ color: "#888", overflow: "hidden", textOverflow: "ellipsis" }),
    rowTag: Object.freeze({ color: "#aaa", border: "1px solid #444", borderRadius: 8, padding: "0 6px", fontSize: "0.68rem", lineHeight: "16px", whiteSpace: "nowrap" }),
    rowRight: Object.freeze({ display: "flex", alignItems: "center", gap: 4, flexShrink: 0 }),
    rowPriceBox: Object.freeze({ textAlign: "right" }),
    rowPrice: Object.freeze({ color: "#fff", fontWeight: "bold" }),
    rowCaption: Object.freeze({ color: "#666", display: "block" }),
    rowBuy: Object.freeze({ borderColor: "#666", color: "#fff", marginLeft: 8, minWidth: 56 }),
    rowMenuButton: Object.freeze({ color: "#888", padding: 6, marginLeft: 2 }),
    listFoot: Object.freeze({ display: "flex", justifyContent: "center", paddingTop: 12 }),
    empty: Object.freeze({ color: "#666", textAlign: "center", padding: "16px 0" }),
    timeline: Object.freeze({ borderLeft: "2px solid #333", marginLeft: 8, paddingLeft: 16 }),
    event: Object.freeze({ position: "relative", marginBottom: 16, paddingLeft: 8 }),
    eventBox: Object.freeze({ backgroundColor: "#0f0f0f", borderRadius: 8, padding: 12 }),
    eventHead: Object.freeze({ display: "flex", justifyContent: "space-between", marginBottom: 4, gap: 8 }),
    eventTime: Object.freeze({ color: "#666", whiteSpace: "nowrap" }),
    licenseText: Object.freeze({
        marginTop: 12, padding: 12, borderRadius: 8, backgroundColor: "#0f0f0f", color: "#ccc",
        fontFamily: "monospace", fontSize: "0.72rem", lineHeight: 1.5, whiteSpace: "pre-wrap", overflowWrap: "anywhere",
        userSelect: "text", WebkitUserSelect: "text",
    }),
    verifyRow: Object.freeze({ display: "flex", alignItems: "flex-start", gap: 8, marginTop: 12 }),
    verifyIconOk: Object.freeze({ color: "#fff", fontSize: 18, flexShrink: 0 }),
    verifyIconBad: Object.freeze({ color: "#ff6b6b", fontSize: 18, flexShrink: 0 }),
    verifyText: Object.freeze({ color: "#aaa", wordBreak: "break-all" }),
    barItems: Object.freeze({ display: "flex", alignItems: "center", gap: 12 }),
    barLabel: Object.freeze({ color: "#888", display: "block" }),
    barValue: Object.freeze({ color: "#fff", fontWeight: "bold" }),
    barButton: Object.freeze({ backgroundColor: "#fff", color: "#000", fontWeight: "bold", minWidth: 120 }),
});

const eventDot = (first) => ({
    position: "absolute", left: -23, top: 14, width: 10, height: 10, borderRadius: "50%",
    backgroundColor: first ? "#dadada" : "#666", border: "2px solid #1a1a1a",
});

const TimeAgo = React.memo(function TimeAgo({ date }) {
    return useLiveTimeAgo(date || Date.now());
});

/** "@name" as a link to the profile (a plain span when there is no way to open it). */
const Account = React.memo(function Account({ name, style, onOpenAuthor }) {
    const open = useCallback(() => { if (typeof onOpenAuthor === "function") onOpenAuthor(name); }, [name, onOpenAuthor]);
    const href = profilePath(name);
    if (!href || typeof onOpenAuthor !== "function") return <span style={style}>@{name}</span>;
    return <a style={style} {...link(href, open)}>@{name}</a>;
});

const Stat = React.memo(function Stat({ label, value }) {
    return (
        <div>
            <Typography variant="caption" style={S.statLabel}>{label}</Typography>
            <Typography variant="body2" style={S.statValue}>{value}</Typography>
        </div>
    );
});

const Centered = React.memo(function Centered({ icon, title, text, note, children }) {
    return (
        <div style={S.center}>
            {icon ? <div style={S.centerIconWrap}>{icon}</div> : null}
            {title ? <Typography variant="h6" style={S.centerTitle}>{title}</Typography> : null}
            {text ? <Typography variant="body2" style={S.centerText}>{text}</Typography> : null}
            {note ? <Typography variant="body2" style={S.centerNote}>{note}</Typography> : null}
            {children}
        </div>
    );
});

/* One edition — or, in the "for sale" list, the offer of the creator's
 * reserve (edition 0: `copies` editions at one price, the buyer getting the
 * lowest-numbered one). */
const EditionRow = React.memo(function EditionRow({ row, viewer, reservePrice, busy, onBuy, onMenu, onOpenAuthor }) {
    useLanguage();
    const isReserveOffer = row.edition === 0;
    const own = !!viewer && row.owner === viewer;
    const buy = useCallback(() => onBuy(row), [onBuy, row]);
    const menu = useCallback((e) => onMenu(e.currentTarget, row), [onMenu, row]);
    // An edition still in the reserve has no offer of its own: while the
    // reserve is offered it is bought through it, lowest number first — so
    // the row shows the reserve's price, and the Buy button is the reserve's.
    const viaReserve = !isReserveOffer && row.reserve && !row.listed && !!reservePrice;

    let right;
    if (row.burned) {
        right = <Typography variant="body2" style={S.fiat}>{t("components.post_nft.burned")}</Typography>;
    } else if (row.listed || viaReserve) {
        right = (
            <div style={S.rowPriceBox}>
                <Typography variant="body2" style={S.rowPrice}>{amountText(row.listed ? row.price : reservePrice)}</Typography>
                <Typography variant="caption" style={S.rowCaption}>
                    {isReserveOffer
                        ? t("components.post_nft.per_edition")
                        : viaReserve
                            ? t("components.post_nft.via_the_reserve")
                            : row.expiration > 0
                                ? t("components.post_nft.for_sale_until", { date: formatDate(row.expiration) })
                                : t("components.post_dialog.for_sale")}
                </Typography>
            </div>
        );
    } else if (row.last_sale_price) {
        right = (
            <div style={S.rowPriceBox}>
                {/* The catalogue's "Last: {{soldPrice}}{{currency}}": the amount comes whole, with its symbol. */}
                <Typography variant="body2" style={S.muted}>{t("components.post_dialog.last", { soldPrice: amountText(row.last_sale_price), currency: "" })}</Typography>
                <Typography variant="caption" style={S.rowCaption}><TimeAgo date={row.last_sale} /></Typography>
            </div>
        );
    } else {
        right = <Typography variant="body2" style={S.fiat}>{t("components.post_dialog.not_for_sale")}</Typography>;
    }

    return (
        <div style={S.row} data-nft-edition={row.edition}>
            <div style={S.rowLeft}>
                <Typography variant="body2" style={S.rowNumber}>
                    {isReserveOffer ? t("components.post_nft.reserve") : "#" + row.edition}
                </Typography>
                {isReserveOffer ? (
                    <Typography variant="body2" style={S.rowOwner}>
                        {t("components.post_dialog.edition_count", { edition: { edition: row.copies } })}
                    </Typography>
                ) : (
                    <Typography variant="body2" style={S.rowOwner} component="span">
                        <Account name={row.owner} onOpenAuthor={onOpenAuthor} />
                    </Typography>
                )}
                {own ? <span style={S.rowTag}>{t("components.post_nft.yours")}</span> : null}
                {!isReserveOffer && row.reserve ? (
                    <Tooltip title={t("components.post_nft.reserve_tooltip")}><span style={S.rowTag}>{t("components.post_nft.reserve")}</span></Tooltip>
                ) : null}
            </div>
            <div style={S.rowRight}>
                {right}
                {row.listed && !own && !row.burned ? (
                    <Button size="small" variant="outlined" style={S.rowBuy} onClick={buy} data-nft-buy={row.edition}>
                        {t("components.post_nft.buy")}
                    </Button>
                ) : null}
                {own && !row.burned ? (
                    busy
                        ? <CircularProgress size={18} thickness={4} style={{ color: "#888", margin: "0 9px" }} />
                        : (
                            <IconButton style={S.rowMenuButton} onClick={menu} aria-label={t("components.post_nft.edition_actions")} data-nft-menu={row.edition}>
                                <MoreVertRounded fontSize="small" />
                            </IconButton>
                        )
                ) : null}
            </div>
        </div>
    );
});

// One sentence per event, the amounts and names already in it.
const eventText = (event) => {
    const reserve = event.edition === 0;
    const price = event.price ? amountText(event.price) : "";
    switch (event.type) {
        case "mint":
            return t("components.post_nft.event_mint", { edition: { edition: event.editions }, royalty: royaltyTextOf(event.royalty_rate) });
        case "list":
            return reserve
                ? t("components.post_nft.event_list_reserve", { price })
                : t("components.post_nft.event_list", { edition: event.edition, price });
        case "unlist":
            return reserve
                ? t("components.post_nft.event_unlist_reserve")
                : t("components.post_nft.event_unlist", { edition: event.edition });
        case "sale":
            return t("components.post_nft.event_sale", { edition: event.edition, seller: event.seller, price });
        case "transfer":
            return t("components.post_nft.event_transfer", { edition: event.edition, to: event.to });
        case "burn":
            return t("components.post_nft.event_burn", { edition: event.edition });
        default:
            return "";
    }
};

const HistoryEvent = React.memo(function HistoryEvent({ event, first, onOpenAuthor }) {
    useLanguage();
    return (
        <div style={S.event}>
            <div style={eventDot(first)} />
            <div style={S.eventBox}>
                <div style={S.eventHead}>
                    <Typography variant="body2" style={S.white} component="span">
                        <Account name={event.account} onOpenAuthor={onOpenAuthor} />
                    </Typography>
                    <Tooltip title={formatDateTime(event.timestamp)}>
                        <Typography variant="caption" style={S.eventTime}><TimeAgo date={event.timestamp} /></Typography>
                    </Tooltip>
                </div>
                <Typography variant="caption" style={S.muted}>{eventText(event)}</Typography>
            </div>
        </div>
    );
});

// Title and text of the states that have nothing else to show.
const STATE_WORDS = Object.freeze({
    pending: ["components.post_nft.pending_title", "components.post_nft.pending_body"],
    unsupported: ["components.post_nft.unsupported_title", "components.post_nft.unsupported_body"],
    error: ["components.post_nft.error_title", "components.post_nft.error_body"],
});

const FILTER_LABELS = Object.freeze({
    all: "components.post_nft.filter_all",
    sale: "components.post_nft.filter_for_sale",
    mine: "components.post_nft.filter_mine",
});

export const NftView = React.memo(function NftView({ nft: c, api, onOpenAuthor }) {
    useLanguage();
    const { pxsUsdPrice, fiatRate, currency } = usePrices(api);
    // The owner menu of the edition list: one menu, aimed at the row clicked.
    const [menu, setMenu] = useState(null);     // { anchor, row }
    const openMenu = useCallback((anchor, row) => setMenu({ anchor, row }), []);
    const closeMenu = useCallback(() => setMenu(null), []);
    const { act, withdraw } = c;
    const buyRow = useCallback((row) => act("buy", row.edition, row.price), [act]);
    const menuRow = menu ? menu.row : null;
    const menuDo = (kind) => () => {
        const row = menuRow;
        setMenu(null);
        if (!row) return;
        if (kind === "withdraw") withdraw(row.edition); else act(kind, row.edition, row.price);
    };

    const fiatOf = (asset) => {
        const worth = formatWorth(millisToNumber(toMillis(asset)), pxsUsdPrice, fiatRate, currency);
        return worth && "≈ " + worth;
    };

    // ── Nothing to show yet ─────────────────────────────────────────────
    if (c.phase === "idle" || c.phase === "loading") {
        return <div style={S.wrap}><div style={S.center}><CircularProgress thickness={3} size={36} style={S.iconGray} /></div></div>;
    }
    if (c.phase === "error" || c.phase === "pending" || c.phase === "unsupported") {
        const words = STATE_WORDS[c.phase];
        return (
            <div style={S.wrap} data-nft-state={c.phase}>
                <Centered
                    icon={<LabelRounded style={S.centerIcon} />}
                    title={t(words[0])}
                    text={t(words[1])}
                >
                    <Button variant="outlined" style={{ ...S.outlined, marginTop: 20 }} onClick={c.reload} disabled={c.refreshing}
                            startIcon={c.refreshing ? <CircularProgress color="inherit" size={14} /> : null}>
                        {t("components.post_nft.try_again")}
                    </Button>
                </Centered>
            </div>
        );
    }

    // ── Not minted ──────────────────────────────────────────────────────
    const nft = c.summary;
    if (!nft) {
        const market = c.market;
        let note = "";
        if (market && !market.supported) note = t("components.mint_nft_dialog.unavailable");
        else if (market && market.active === false) {
            note = market.activatesAt > 0
                ? t("components.mint_nft_dialog.opens_on", { hardfork: NFT_HARDFORK, date: formatDateTime(market.activatesAt) })
                : t("components.mint_nft_dialog.not_open_yet", { hardfork: NFT_HARDFORK });
        }
        return (
            <div style={S.wrap} data-nft-state="not-minted">
                <Centered
                    icon={<LabelRounded style={S.centerIcon} />}
                    title={t("components.post_nft.not_minted_title")}
                    text={c.canMint ? t("components.post_nft.not_minted_owner") : t("components.post_nft.not_minted_body")}
                    note={note}
                >
                    {c.canMint ? (
                        <Button variant="contained" style={S.primaryButton} onClick={c.openMint} data-nft-mint="">
                            {t("components.paper_card_menu_option.mint_nfts")}
                        </Button>
                    ) : null}
                </Centered>
            </div>
        );
    }

    // ── The NFT ─────────────────────────────────────────────────────────
    const rarity = rarityOf(nft.editions);
    const best = c.best;
    const reserveOffer = nft.reserve_offer;
    const list = c.list;
    const busyEdition = c.busy.startsWith("unlist:") ? Number(c.busy.slice(7)) : -1;
    const license = c.license;
    const menuListed = !!(menuRow && menuRow.listed);
    // The offer of the reserve (edition 0) has a price and nothing else: an
    // edition is given or burned by its own number.
    const menuIsReserve = !!(menuRow && menuRow.edition === 0);

    return (
        <div style={S.wrap} data-nft-state="minted">
            {/* Terms and market summary */}
            <div style={S.header}>
                <div style={S.headerTop}>
                    <div style={{ minWidth: 0 }}>
                        <Typography variant="h6" style={S.headerTitle}>{t("components.post_nft.nft")}</Typography>
                        <div style={S.headerChips}>
                            <Chip label={tx(rarity.label)} style={{ color: rarity.color, fontWeight: "bold" }} />
                            <Typography variant="body2" style={S.gray}>
                                {t("components.post_dialog.edition_count", { edition: { edition: nft.editions } })}
                            </Typography>
                        </div>
                        <span style={S.nftId}>{nft.nft_id}</span>
                    </div>
                    <Tooltip title={t("components.post_nft.refresh")}>
                        <span>
                            <IconButton style={S.iconGray} onClick={c.reload} disabled={c.refreshing} aria-label={t("components.post_nft.refresh")}>
                                {c.refreshing ? <CircularProgress color="inherit" size={20} /> : <RefreshRounded />}
                            </IconButton>
                        </span>
                    </Tooltip>
                </div>
                <div style={S.stats}>
                    <Stat label={t("components.post_dialog.floor_price")}
                          value={nft.floor ? amountText(nft.floor.price) : t("components.post_dialog.no_offers")} />
                    <Stat label={t("components.post_dialog.last_sale")}
                          value={nft.last_sale ? amountText(nft.last_sale.price) : "—"} />
                    <Stat label={t("components.post_dialog.available")}
                          value={formatInteger(nft.for_sale) + "/" + formatInteger(nft.editions)} />
                </div>
                <div style={S.stats}>
                    <Stat label={t("components.post_nft.royalty")} value={royaltyTextOf(nft.royalty) + " %"} />
                    <Stat label={t("components.post_nft.minted")} value={nft.minted ? formatDate(nft.minted) : "—"} />
                    {nft.sales > 0 ? <Stat label={t("components.post_nft.volume")} value={amountText(nft.volume)} /> : null}
                    {nft.burned > 0 ? <Stat label={t("components.post_nft.burned_count")} value={formatInteger(nft.burned)} /> : null}
                </div>
            </div>

            {/* Market */}
            {best ? (
                <Card style={S.card}>
                    <CardContent>
                        <div style={S.cardHead}>
                            <Typography variant="subtitle1" style={S.cardTitle}>{t("components.post_dialog.available_editions")}</Typography>
                            <Typography variant="body2" style={S.white}>
                                {t("components.post_dialog.for_sale_2", { availableEdition_count: formatInteger(nft.for_sale) })}
                            </Typography>
                        </div>
                        <div style={S.bestBox}>
                            <Typography variant="caption" style={S.bestLabel}>{t("components.post_dialog.best_price")}</Typography>
                            <div style={S.bestRow}>
                                <div>
                                    <Typography variant="h5" style={S.bestPrice}>{amountText(best.price)}</Typography>
                                    <Typography variant="body2" style={S.fiat}>{fiatOf(best.price)}</Typography>
                                </div>
                                <Typography variant="body2" style={S.muted}>
                                    {best.edition === 0
                                        ? t("components.post_nft.from_the_reserve")
                                        : t("components.post_dialog.edition_number", { edition: best.edition })}
                                </Typography>
                            </div>
                        </div>
                        <Button variant="contained" fullWidth style={S.buyButton} onClick={() => buyRow(best)} data-nft-buy-best="">
                            {t("components.post_dialog.buy_now", { floorPrice: amountText(best.price), currency: "" })}
                        </Button>
                    </CardContent>
                </Card>
            ) : (
                <Card style={S.cardDark}>
                    <CardContent>
                        {/* Nothing this viewer can buy: nothing is offered, or every offer is their own. */}
                        {nft.for_sale > 0 ? (
                            <div style={S.cardHead}>
                                <Typography variant="subtitle1" style={S.cardTitle}>{t("components.post_dialog.available_editions")}</Typography>
                                <Typography variant="body2" style={S.white}>
                                    {t("components.post_dialog.for_sale_2", { availableEdition_count: formatInteger(nft.for_sale) })}
                                </Typography>
                            </div>
                        ) : (
                            <Typography variant="subtitle1" style={S.cardTitle}>{t("components.post_dialog.no_editions_for_sale")}</Typography>
                        )}
                        <Typography variant="body2" style={S.noSale}>
                            {c.sale.loading && !c.sale.loaded
                                ? t("components.post_nft.loading")
                                : nft.for_sale > 0
                                    ? t("components.post_nft.only_yours_for_sale")
                                    : t("components.post_nft.none_for_sale")}
                        </Typography>
                    </CardContent>
                </Card>
            )}

            {/* The creator's reserve, shown to the creator */}
            {c.isCreator && nft.reserve > 0 ? (
                <Card style={S.card} data-nft-reserve="">
                    <CardContent>
                        <div style={S.cardHead}>
                            <Typography variant="subtitle1" style={S.cardTitle}>{t("components.post_nft.your_reserve")}</Typography>
                            <Typography variant="body2" style={S.white}>
                                {t("components.post_dialog.edition_count", { edition: { edition: nft.reserve } })}
                            </Typography>
                        </div>
                        <Typography variant="body2" style={S.muted}>
                            {reserveOffer
                                ? t("components.post_nft.reserve_offered", { price: amountText(reserveOffer.price) })
                                : t("components.post_nft.reserve_not_offered")}
                        </Typography>
                        <div style={S.buttonRow}>
                            <Button variant="contained" style={S.buyButton} onClick={() => act("sell", 0, reserveOffer ? reserveOffer.price : null)}
                                    disabled={busyEdition === 0} data-nft-reserve-sell="">
                                {reserveOffer ? t("components.nft_action_dialog.change_price") : t("components.nft_action_dialog.sell_the_reserve")}
                            </Button>
                            {reserveOffer ? (
                                <Button variant="outlined" style={S.outlined} onClick={() => withdraw(0)} disabled={busyEdition === 0}
                                        startIcon={busyEdition === 0 ? <CircularProgress color="inherit" size={14} /> : null}
                                        data-nft-reserve-withdraw="">
                                    {t("components.post_nft.withdraw_from_sale")}
                                </Button>
                            ) : null}
                        </div>
                    </CardContent>
                </Card>
            ) : null}

            {/* Editions */}
            <Card style={S.card}>
                <CardContent>
                    <div style={S.cardHead}>
                        <Typography variant="subtitle1" style={S.cardTitle}>{t("components.post_dialog.all_editions")}</Typography>
                    </div>
                    <div style={S.chips}>
                        {FILTERS.map((name) => (name === "mine" && !c.viewer ? null : (
                            <Chip key={name} size="small" clickable label={t(FILTER_LABELS[name])}
                                  style={c.filter === name ? S.chipOn : S.chipOff}
                                  onClick={() => c.setFilter(name)} data-nft-filter={name} />
                        )))}
                    </div>
                    {list.rows.map((row) => (
                        <EditionRow key={row.nft_id} row={row} viewer={c.viewer}
                                    reservePrice={reserveOffer ? reserveOffer.price : null}
                                    busy={busyEdition === row.edition}
                                    onBuy={buyRow} onMenu={openMenu} onOpenAuthor={onOpenAuthor} />
                    ))}
                    {list.rows.length === 0 && list.loaded && !list.loading && !list.failed ? (
                        <Typography variant="body2" style={S.empty}>
                            {c.filter === "sale" ? t("components.post_nft.none_for_sale")
                                : c.filter === "mine" ? t("components.post_nft.none_of_yours")
                                    : t("components.post_nft.no_editions")}
                        </Typography>
                    ) : null}
                    {list.failed ? (
                        <div style={S.listFoot}>
                            <Button size="small" style={S.white} onClick={c.retryList}>{t("components.post_nft.try_again")}</Button>
                        </div>
                    ) : list.loading ? (
                        <div style={S.listFoot}><CircularProgress thickness={3} size={24} style={S.iconGray} /></div>
                    ) : list.more ? (
                        <div style={S.listFoot}>
                            <Button size="small" style={S.white} onClick={c.loadMore} data-nft-more="">{t("components.post_nft.show_more")}</Button>
                        </div>
                    ) : null}
                </CardContent>
            </Card>

            {/* History */}
            <Card style={S.card}>
                <CardContent>
                    <div style={S.cardHead}>
                        <Typography variant="subtitle1" style={S.cardTitle}>{t("components.post_dialog.ownership_history")}</Typography>
                    </div>
                    {c.history.rows.length > 0 ? (
                        <div style={S.timeline}>
                            {c.history.rows.map((event, index) => (
                                <HistoryEvent key={eventIdOf(event)} event={event} first={index === 0} onOpenAuthor={onOpenAuthor} />
                            ))}
                        </div>
                    ) : null}
                    {c.history.failed ? (
                        <div style={S.listFoot}>
                            <Button size="small" style={S.white} onClick={c.loadMoreHistory}>{t("components.post_nft.try_again")}</Button>
                        </div>
                    ) : c.history.loading ? (
                        <div style={S.listFoot}><CircularProgress thickness={3} size={24} style={S.iconGray} /></div>
                    ) : c.history.more ? (
                        <div style={S.listFoot}>
                            <Button size="small" style={S.white} onClick={c.loadMoreHistory}>{t("components.post_nft.show_more")}</Button>
                        </div>
                    ) : null}
                </CardContent>
            </Card>

            {/* License */}
            <Card style={S.card} data-nft-license-card="">
                <CardContent>
                    <div style={S.cardHead}>
                        <Typography variant="subtitle1" style={S.cardTitle}>{t("components.mint_nft_dialog.license")}</Typography>
                        <Typography variant="body2" style={S.muted}>{t("components.post_nft.license_bytes", { size: formatInteger(nft.license_size) })}</Typography>
                    </div>
                    <Typography variant="body2" style={S.muted}>{t("components.post_nft.license_intro")}</Typography>
                    <div style={S.buttonRow}>
                        <Button variant="outlined" style={S.outlined} onClick={license.open ? c.hideLicense : c.showLicense}
                                disabled={license.phase === "loading"}
                                startIcon={license.phase === "loading" ? <CircularProgress color="inherit" size={14} /> : null}
                                data-nft-license-toggle="">
                            {license.open && license.phase !== "error"
                                ? t("components.mint_nft_dialog.hide_license_text")
                                : t("components.mint_nft_dialog.show_license_text")}
                        </Button>
                    </div>
                    {license.open && license.phase === "error" ? (
                        <Typography variant="body2" style={{ ...S.muted, marginTop: 12 }}>{t("components.post_nft.license_error")}</Typography>
                    ) : null}
                    {license.open && license.phase === "ready" ? (
                        <React.Fragment>
                            <div style={S.verifyRow}>
                                {license.verified === false
                                    ? <ErrorOutlineRounded style={S.verifyIconBad} />
                                    : <VerifiedUserRounded style={S.verifyIconOk} />}
                                <Typography variant="caption" style={S.verifyText}>
                                    {license.verified === true
                                        ? t("components.post_nft.license_verified", { hash: license.sha256 })
                                        : license.verified === false
                                            ? t("components.post_nft.license_mismatch", { hash: license.sha256 })
                                            : t("components.post_nft.license_unverified")}
                                </Typography>
                            </div>
                            <div style={S.licenseText} data-nft-license="">{license.text}</div>
                        </React.Fragment>
                    ) : null}
                </CardContent>
            </Card>

            {/* What the owner of an edition can do with it */}
            <Menu anchorEl={menu ? menu.anchor : null} open={!!menu} onClose={closeMenu} keepMounted={false}>
                <MenuItem onClick={menuDo("sell")} data-nft-action="sell">
                    {menuListed ? t("components.nft_action_dialog.change_price") : t("components.post_nft.sell")}
                </MenuItem>
                {menuListed ? (
                    <MenuItem onClick={menuDo("withdraw")} data-nft-action="withdraw">{t("components.post_nft.withdraw_from_sale")}</MenuItem>
                ) : null}
                {menuIsReserve ? null : (
                    <MenuItem onClick={menuDo("give")} data-nft-action="give">{t("components.nft_action_dialog.give")}</MenuItem>
                )}
                {menuIsReserve ? null : (
                    <MenuItem onClick={menuDo("burn")} data-nft-action="burn">{t("components.nft_action_dialog.burn")}</MenuItem>
                )}
            </Menu>
        </div>
    );
});

/* ════════════════════════════════════════════════════════════════════════
 * The bottom bar of the tab
 * ════════════════════════════════════════════════════════════════════════ */

export const NftBottomBar = React.memo(function NftBottomBar({ visible, barStyle, nft: c }) {
    useLanguage();
    const rootStyle = useMemo(() => ({ ...barStyle, padding: "12px 16px" }), [barStyle]);
    const nft = c.summary;
    const best = c.best;
    const ready = c.phase === "ready";

    let left = null;
    let button = null;
    if (ready && nft && best) {
        left = (
            <div style={S.barItems}>
                <div>
                    <Typography variant="caption" style={S.barLabel}>{t("components.post_dialog.best_price_2")}</Typography>
                    <Typography variant="h6" style={S.barValue}>{amountText(best.price)}</Typography>
                </div>
                <div>
                    <Typography variant="caption" style={S.barLabel}>{t("components.post_dialog.available")}</Typography>
                    <Typography variant="body2" style={S.white}>
                        {t("components.post_dialog.edition_count", { edition: { edition: nft.for_sale } })}
                    </Typography>
                </div>
            </div>
        );
        button = (
            <Button variant="contained" style={S.barButton} onClick={() => c.act("buy", best.edition, best.price)} data-nft-bar-buy="">
                {t("components.post_dialog.buy_now_2")}
            </Button>
        );
    } else if (ready && nft) {
        // Nothing this viewer can buy: nothing is offered, or every offer is their own.
        left = (
            <Typography variant="body2" style={S.muted}>
                {nft.for_sale > 0
                    ? t("components.post_dialog.for_sale_2", { availableEdition_count: formatInteger(nft.for_sale) })
                    : t("components.post_dialog.no_editions_for_sale_2")}
            </Typography>
        );
        // The creator can put the reserve on sale from here.
        if (c.isCreator && nft.reserve > 0 && !nft.reserve_offer) {
            button = (
                <Button variant="contained" style={S.barButton} onClick={() => c.act("sell", 0, null)}>
                    {t("components.nft_action_dialog.sell_the_reserve")}
                </Button>
            );
        }
    } else if (ready && c.canMint) {
        left = <Typography variant="body2" style={S.muted}>{t("components.post_nft.not_minted_title")}</Typography>;
        button = (
            <Button variant="contained" style={S.barButton} onClick={c.openMint} data-nft-bar-mint="">
                {t("components.paper_card_menu_option.mint_nfts")}
            </Button>
        );
    }

    // Nothing to offer (loading, or someone else's artwork that is not minted): no bar.
    return (
        <Fade in={visible && left !== null} timeout={400} unmountOnExit>
            <div style={rootStyle} data-nft-bar="">
                <Grid container spacing={1} alignItems="center">
                    <Grid item xs>{left}</Grid>
                    {button ? <Grid item>{button}</Grid> : null}
                </Grid>
            </div>
        </Fade>
    );
});
