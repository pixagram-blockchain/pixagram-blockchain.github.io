import * as React from "preact/compat";
import withStyles from "@material-ui/core/styles/withStyles";
import Typography from "@material-ui/core/Typography";
import FormControl from "@material-ui/core/FormControl";
import FormGroup from "@material-ui/core/FormGroup";
import FormControlLabel from "@material-ui/core/FormControlLabel";
import Checkbox from "@material-ui/core/Checkbox";
import Button from "@material-ui/core/Button";
import ButtonBase from "@material-ui/core/ButtonBase";
import CircularProgress from "@material-ui/core/CircularProgress";
import LabelRounded from "@material-ui/icons/LabelRounded";

import CanvasImage, { CANVAS_IMAGE_STYLE } from "./CanvasImage";
import FadeAvatar from "./FadeAvatar";
import NftPill from "./NftPill";
import { FILTER_BAR_STYLES } from "./WalletHistory";
import PixaSupra from "../icons/PixaSupra";
import { useScrollParentWindowing, useEndReached } from "../hooks/useScrollParentWindowing";
import usePrices from "../hooks/usePrices";
import { t, tnode, getLocaleCode, useLanguage } from "../utils/text";
import { isPlainClick, link } from "../utils/link";
import { buildPostUrl, profilePath, POST_DRAWER_TAB_HASHES } from "../utils/constants";
import { NBSP, formatAmount, formatDateTime, formatInteger, formatNumber } from "../utils/numberFormat";
import { NFT_DECIMALS, NFT_SYMBOL, millisToNumber } from "../utils/nft";
import { CARD_FOOTER, CARD_HEADER, layOut, rowsFor } from "../utils/walletNfts";
import { xbrzF, hexF, crtF, triF } from "../utils/render-pool";
import { pngdby } from "../utils/png-db";
import { loadNsfwDetect, peekNsfw } from "../utils/nsfw_suggest";
import { get_cached_settings, subscribe as subscribe_settings } from "../utils/settings";
import { isStoreBuild } from "../utils/store";
import { safeCssImageUrl } from "../utils/safeUrl";
import { ByteLRU } from "../utils/memory-kit";
import { EASE } from "../theme/motion";

const { useState, useReducer, useEffect, useLayoutEffect, useCallback, useMemo, useRef } = React;

/* ════════════════════════════════════════════════════════════════════════
 * WalletNfts — what the wallet's NFTs tab shows under its header.
 *
 *   · the History tab's bar of checkboxes, with two of them, Owned and
 *     Created: an NFT shows when either that is checked holds for it. Both
 *     are, to begin with;
 *   · a masonry of cards made like the feed's (PaperCard):
 *       header   the author's picture, the title, and in the place of the date
 *                how the NFT got here: "@alice sold you the 5th edition", "…
 *                gave you …", or "Created by you · 10 editions";
 *       artwork  drawn by the same canvas, with the renderer of Settings. On
 *                it "Creator" when the account minted the NFT, and nothing
 *                when it only owns it;
 *       footer   what the account's editions are worth, set as the payout of a
 *                feed card is (PaperCardActions); across from it how many it
 *                holds, and what the value goes by.
 *     A click leads to the post, on the post's own NFTs tab; the names and the
 *     author's picture lead to the profiles.
 *
 * What it lists comes from utils/walletNfts: `holdings` is the snapshot, and
 * `source` the reader behind it. The dialog owns both, since the overview and
 * the headline need the total before this tab is ever shown. The first time it
 * is, what only the tab needs is read too.
 *
 * The masonry is computed (utils/walletNfts layOut): where every card goes is
 * known before a single artwork is. So only the cards in view are mounted —
 * the window follows the dialog's own scrollbar, as in the History tab — and
 * each one mounted reads its post for the artwork, a few at a time.
 *
 * Mature artworks follow the cards of the feed: blurred, and no way in, while
 * "show NSFW" is off, on the author's label or the on-device verdict (the
 * same cache, under the same id); a store build shows nothing instead.
 *
 * CreatedNfts, the second export, is the same masonry on the NFTs tab of a
 * profile: every NFT the account created, and no checkbox. That page is a
 * storefront and not a balance, so the footer of its cards says what an
 * edition can be bought at and how many are for sale, whoever sells them.
 * ════════════════════════════════════════════════════════════════════════ */

const STORE_HIDE = isStoreBuild();

// The window over the masonry, in steps of BAND px: OVERSCAN of them are kept
// mounted above and below what shows.
const BAND = 120;
const OVERSCAN = 5;
/** Bands left under the window when the next page of created NFTs is asked for. */
const NEXT_PAGE_BANDS = 8;

/** Two checkboxes, side by side: the theme spreads a row of them over the whole bar. */
const FILTERS_ROW = Object.freeze({ justifyContent: "flex-start", columnGap: 16 });

// ── Pictures ───────────────────────────────────────────────────────────────
// The indexer lists NFTs without their artwork: that is in the post. A card in
// view reads its post, READS_AT_ONCE of them at a time; one that scrolled away
// before its turn is skipped. What was found is kept a while, so scrolling
// back reads nothing again — and it cannot go stale: the chain refuses any
// edit of a minted post.

const READS_AT_ONCE = 6;
const pictures = new ByteLRU({
    maxBytes: 16 * 1024 * 1024,
    maxEntries: 600,
    sizeOf: (picture) => picture.src.length * 2 + 64,
});
const waiting = [];
let reading = 0;

/** The author's NSFW label, wherever the post carries it — the rule of the feed's cards. */
const isLabelledNsfw = (post) => {
    const isTag = (tag) => typeof tag === "string" && tag.toLowerCase() === "nsfw";
    if ((post._tags || []).some(isTag)) return true;
    let meta = null;
    try { meta = JSON.parse(post.json_metadata || "null"); } catch (e) { /* no label there */ }
    if (!meta || typeof meta !== "object") return false;
    return meta.nsfw === true || meta.nsfw === "true" || meta.nsfw === 1
        || (Array.isArray(meta.tags) && meta.tags.some(isTag));
};

const readNext = () => {
    while (reading < READS_AT_ONCE && waiting.length > 0) {
        const job = waiting.shift();
        if (job.dropped) continue;
        reading++;
        job.api.content.getContent(job.author, job.permlink).then((post) => {
            if (!post) return null;
            const first = Array.isArray(post._images) ? post._images[0] : null;
            const src = safeCssImageUrl(typeof first === "string" ? first : first && first.src) || "";
            const picture = { src, nsfw: isLabelledNsfw(post), category: post.category || "" };
            pictures.set(job.id, picture);
            return picture;
        }).catch(() => null).then((picture) => {
            reading--;
            if (!job.dropped) job.done(picture);
            readNext();
        });
    }
};

/**
 * The artwork of an NFT's post: undefined while it is being read, null when it
 * could not be, else { src ("" for a post without a picture), nsfw, category }.
 */
const usePicture = (api, row) => {
    const { id, author, permlink } = row;
    const [picture, setPicture] = useState(() => pictures.get(id));
    useEffect(() => {
        if (picture) return undefined;
        const job = { api, id, author, permlink, done: setPicture, dropped: false };
        waiting.push(job);
        readNext();
        return () => { job.dropped = true; };
    }, [api, id]);
    return picture;
};

/**
 * png-db's entry of an artwork — what CanvasImage draws, with its size in
 * pixels: undefined until it is known, null for what png-db does not read (a
 * picture kept somewhere else than in the post).
 */
const useArtwork = (src) => {
    const [artwork, setArtwork] = useState(undefined);
    useEffect(() => {
        if (!src) return undefined;
        let live = true;
        pngdby.get_new_img_obj(src).catch(() => null).then((entry) => { if (live) setArtwork(entry || null); });
        return () => { live = false; };
    }, [src]);
    return artwork;
};

/**
 * What the on-device detector says of an artwork, under the id the feed's
 * cards use: true or false; null while it is being classified; undefined until
 * the verdicts already known have been looked up. `skip`: nothing to ask.
 */
const useVerdict = (key, artwork, skip) => {
    const [verdict, setVerdict] = useState(() => peekNsfw(key));
    useEffect(() => {
        if (skip || artwork === undefined || typeof verdict === "boolean") return undefined;
        let live = true;
        const settle = (value) => { if (live) setVerdict(value === true); };
        loadNsfwDetect().then((detector) => {
            if (!live) return undefined;
            if (!detector || !artwork) return settle(false);   // as on the feed: shown when it cannot be classified
            detector.configure({ filterEnabled: true });
            const known = detector.getCached(key);
            if (known !== undefined) return settle(known);
            setVerdict(null);
            return detector.ensureNsfw({
                id: key,
                alreadyFlagged: false,
                getImgData: () => pngdby.get_new_img_data(artwork),
            }).then(settle);
        }).catch(() => settle(false));
        return () => { live = false; };
    }, [key, artwork, skip]);
    return verdict;
};

/** What Settings say about showing artworks, live: the renderer, its mode, and "show NSFW". */
const readView = () => {
    const settings = get_cached_settings();
    return { renderer: settings.renderer || "xbrz", mode: settings.mode, nsfw: settings.nsfw_enabled === true };
};
const useView = () => {
    const [view, setView] = useState(readView);
    useEffect(() => subscribe_settings(() => setView((before) => {
        const now = readView();
        return before.renderer === now.renderer && before.mode === now.mode && before.nsfw === now.nsfw ? before : now;
    })), []);
    return view;
};

// ── Authors' pictures ──────────────────────────────────────────────────────

const AVATARS_A_READ = 50;
/** name → the address of its profile picture, "" for an account that has none. */
const avatars = new ByteLRU({ maxBytes: 8 * 1024 * 1024, maxEntries: 500 });

/** Reads the profile pictures of the authors of `rows` not known yet; the caller renders again as they arrive. */
const useAvatars = (api, rows) => {
    const [, redraw] = useReducer((n) => n + 1, 0);
    useEffect(() => {
        const names = Array.from(new Set(rows.map((row) => row.author))).filter((name) => avatars.peek(name) === undefined);
        if (!api || names.length === 0) return undefined;
        let live = true;
        (async () => {
            for (let i = 0; live && i < names.length; i += AVATARS_A_READ) {
                const accounts = await api.accounts.getAccounts(names.slice(i, i + AVATARS_A_READ));
                for (const account of accounts || []) {
                    avatars.set(account.name, safeCssImageUrl(account._profile && account._profile.profile_image) || "");
                }
                if (live) redraw();
            }
        })().catch(() => { /* the cards keep the silhouette */ });
        return () => { live = false; };
    }, [api, rows]);
};

// ── A card ─────────────────────────────────────────────────────────────────

const ordinalRules = new Map();

/** "the 5th edition": the words, and the ending of the number, are the language's. */
const nthEdition = (n) => {
    const code = getLocaleCode();
    if (!ordinalRules.has(code)) {
        let rules = null;
        try { rules = new Intl.PluralRules(code, { type: "ordinal" }); } catch (e) { /* an unknown tag: the general form */ }
        ordinalRules.set(code, rules);
    }
    const rules = ordinalRules.get(code);
    // One entry with a form per ending: { one: "the {{n}}st edition", …, other }.
    const forms = t("components.pixa_wallet_dialog.nth_edition", { n: formatInteger(n) });
    if (!forms || typeof forms !== "object") return "#" + formatInteger(n);
    return forms[rules ? rules.select(n) : "other"] || forms.other;
};

/**
 * How the NFT got into this wallet. `origin`: utils/walletNfts origins of the
 * NFT; undefined until they are read, null when the history does not say.
 */
const Origin = ({ row, origin, account, own, name }) => {
    if (row.creator) {
        return (
            <React.Fragment>
                {own ? t("components.pixa_wallet_dialog.nft_created_by_you")
                    : tnode("components.pixa_wallet_dialog.nft_created_by", { account: name(account) })}
                {" · "}
                {t("components.post_dialog.edition_count", { edition: { edition: row.editions } })}
            </React.Fragment>
        );
    }
    if (!origin) return origin === undefined ? null : name(row.author);
    const edition = nthEdition(origin.edition);
    if (own) {
        return tnode(origin.gift ? "components.pixa_wallet_dialog.nft_gave_you" : "components.pixa_wallet_dialog.nft_sold_you",
            { from: name(origin.from), edition });
    }
    return tnode(origin.gift ? "components.pixa_wallet_dialog.nft_gave_account" : "components.pixa_wallet_dialog.nft_sold_account",
        { from: name(origin.from), account: name(account), edition });
};

const BASIS_KEYS = {
    last_sale: "components.post_dialog.last_sale",
    floor: "components.post_dialog.floor_price",
};

/** An amount of PXS, over what it is in the display currency: an empty line while there is no price. */
const Price = ({ classes, value, pxsUsd, fiatRate, currency }) => (
    <div className={classes.value}>
        <span className={classes.price + " monospace"}>
            {formatNumber(value, { min: 1, max: 3 })} <PixaSupra style={SUPRA_ICON} />
        </span>
        <span className={classes.fiat + " monospace"}>
            {pxsUsd > 0 && fiatRate > 0
                ? <React.Fragment><span className={classes.about}>≈</span> {formatNumber(value * pxsUsd * fiatRate, { min: 2, max: 2 })} {currency}</React.Fragment>
                : NBSP}
        </span>
    </div>
);

/** The footer: what the value goes by on the left, the value on the right. */
const Worth = ({ classes, row, pxsUsd, fiatRate, currency }) => {
    // What the account holds in all, as in the wallet's total. What is not in
    // that total — a price nobody has paid yet, an NFT made here and held by
    // others — is the price of one edition, and dimmer.
    const each = row.estimate.millis || row.asking;
    const value = millisToNumber(row.worth || each);
    const basis = t(BASIS_KEYS[row.estimate.basis]
        || (row.asking > 0 ? "components.pixa_wallet_dialog.nft_asking_price" : "components.pixa_wallet_dialog.nft_never_sold"));
    return (
        <div className={classes.footer + (row.worth > 0 ? "" : " " + classes.notCounted)}>
            <div className={classes.facts}>
                <span className={classes.editions}>
                    {t("components.pixa_wallet_dialog.nft_editions", {
                        held: formatInteger(row.held),
                        editions: formatInteger(row.editions),
                    })}
                </span>
                <span className={classes.basis}>
                    {basis}{row.worth > each ? " · " + formatAmount(millisToNumber(each), NFT_SYMBOL, NFT_DECIMALS) : ""}
                </span>
            </div>
            {each > 0 ? <Price classes={classes} value={value} pxsUsd={pxsUsd} fiatRate={fiatRate} currency={currency} /> : null}
        </div>
    );
};

/** The footer on a profile: how many editions are for sale, and the lowest price, else the last one paid. */
const Offer = ({ classes, row, pxsUsd, fiatRate, currency }) => {
    const price = row.floor || row.lastSale;
    const value = millisToNumber(price);
    const basis = row.floor > 0 ? t("components.post_dialog.floor_price")
        : row.lastSale > 0 ? t("components.post_dialog.last_sale") : t("components.pixa_wallet_dialog.nft_never_sold");
    return (
        <div className={classes.footer + (row.floor > 0 ? "" : " " + classes.notCounted)}>
            <div className={classes.facts}>
                <span className={classes.editions}>
                    {row.forSale > 0
                        ? t("components.post_dialog.for_sale_2", { availableEdition_count: formatInteger(row.forSale) })
                        : t("components.post_dialog.no_editions_for_sale_2")}
                </span>
                <span className={classes.basis}>{basis}</span>
            </div>
            {price > 0 ? <Price classes={classes} value={value} pxsUsd={pxsUsd} fiatRate={fiatRate} currency={currency} /> : null}
        </div>
    );
};

const SUPRA_ICON = Object.freeze({ width: 22, height: 22, verticalAlign: "middle", marginLeft: -6 });
/** On a link that leads nowhere (yet): the marker the theme leaves links of the app unstyled by. */
const NO_WAY_IN = Object.freeze({ "data-nav": "" });

const NftCard = React.memo(function NftCard({
    classes, api, row, cell, view, avatar, origin, account, own, market, pxsUsd, fiatRate, currency, onOpen, onOpenAuthor,
}) {
    useLanguage();
    const id = `${row.author}_${row.permlink}`;
    const picture = usePicture(api, row);
    const src = (picture && picture.src) || "";
    const artwork = useArtwork(src);
    const labelled = row.nsfw || !!(picture && picture.nsfw);
    const verdict = useVerdict(id, src ? artwork : undefined, view.nsfw || labelled);
    const mature = !view.nsfw && (labelled || verdict === true);
    const judged = view.nsfw || labelled || typeof verdict === "boolean";
    // A store build shows nothing of an artwork, and leads nowhere, before
    // there is a verdict; a post without a picture has none to wait for.
    const pending = STORE_HIDE && !judged && (picture === undefined || src !== "");
    const closed = mature || pending;
    // Elsewhere the artwork only waits for the verdicts already known to be
    // looked up, so that a mature one does not flash before its blur.
    const shown = src !== "" && artwork !== undefined && (judged || (!STORE_HIDE && verdict === null)) && !(mature && STORE_HIDE);

    const href = buildPostUrl({
        category: row.category || (picture && picture.category) || "",
        author: { username: row.author },
        permlink: row.permlink,
    }) + POST_DRAWER_TAB_HASHES[2];
    const open = () => onOpen(href);
    const post = closed ? NO_WAY_IN : link(href, open);
    // Between the links the card leads to the post as well, for a plain click.
    const onClick = (event) => { if (!closed && isPlainClick(event) && !event.target.closest("a, button")) open(); };
    const name = (username) => (
        <a className={classes.name} {...link(profilePath(username), () => onOpenAuthor(username))}>@{username}</a>
    );

    const Footer = market ? Offer : Worth;
    const getImgData = useCallback(async () => (artwork ? pngdby.get_new_img_data(artwork) : null), [artwork]);
    // As in PaperCard: the corners the renderer rounds.
    const corners = view.renderer === "xbrz" || view.renderer === "tri" ? 21 : 0;
    // The artwork whole in its box: they have the same proportions, except for
    // a very long one, or when the indexer had no size for it.
    const canvas = useMemo(() => {
        if (!artwork) return null;
        const scale = Math.min(cell.width / artwork.width, cell.artwork / artwork.height);
        const width = Math.max(1, Math.round(artwork.width * scale));
        const height = Math.max(1, Math.round(artwork.height * scale));
        return { width, height, style: { width, height, borderRadius: corners } };
    }, [artwork, cell.width, cell.artwork, corners]);

    return (
        <div
            className={classes.card + (closed ? " " + classes.closed : "")}
            style={{ width: cell.width, height: cell.height, transform: `translate(${cell.left}px, ${cell.top}px)` }}
            onClick={onClick}
            data-wallet-nft={row.id}
        >
            <div className={classes.header}>
                <FadeAvatar
                    component="a"
                    className={classes.avatar}
                    {...link(profilePath(row.author), () => onOpenAuthor(row.author))}
                    src={avatar}
                    title={"@" + row.author}
                />
                <div className={classes.heading}>
                    <a className={classes.title} {...post} title={row.title}>{row.title || row.permlink}</a>
                    <div className={classes.origin} title={origin && !row.creator ? formatDateTime(origin.time) : undefined}>
                        <Origin row={row} origin={origin} account={account} own={own} name={name} />
                    </div>
                </div>
            </div>
            <ButtonBase
                {...post}
                className={classes.artwork}
                style={{ height: cell.artwork, borderRadius: corners }}
                aria-label={row.title || row.permlink}
                disabled={closed}
                onContextMenu={(event) => event.preventDefault()}
            >
                {!shown ? (picture !== undefined && (src === "" || mature) ? <LabelRounded /> : null) : canvas ? (
                    <CanvasImage
                        // Not the feed card's own id: the pool keeps one waiting
                        // canvas per id, and that card may be on the page behind.
                        id={"wallet:" + id}
                        renderer={view.renderer}
                        mode={view.mode}
                        size={artwork}
                        column_width={canvas.width}
                        image_width={canvas.width}
                        image_height={canvas.height}
                        getImgData={getImgData}
                        renderHex={hexF}
                        renderXbrz={xbrzF}
                        renderCrt={crtF}
                        renderTri={triF}
                        className={classes.canvas + (view.renderer === "square" ? " pixelated" : "")}
                        style={canvas.style}
                        nsfwEnabled={view.nsfw}
                        nsfwFlag={mature}
                    />
                ) : (
                    <img src={src} alt="" decoding="async" draggable={false} style={{ filter: mature ? "blur(24px)" : "none" }} />
                )}
                {row.creator && !market ? <NftPill label={t("components.pixa_wallet_dialog.nft_creator")} /> : null}
            </ButtonBase>
            <Footer classes={classes} row={row} pxsUsd={pxsUsd} fiatRate={fiatRate} currency={currency} />
        </div>
    );
});

// ── The masonry ────────────────────────────────────────────────────────────

const Masonry = ({ rows, origins, more, onMore, columns, ...card }) => {
    const { classes } = card;
    useAvatars(card.api, rows);
    const box = useRef(null);
    const [width, setWidth] = useState(0);
    useLayoutEffect(() => {
        const el = box.current;
        if (!el) return undefined;
        const read = () => setWidth(el.clientWidth);
        read();
        if (typeof ResizeObserver !== "function") {
            window.addEventListener("resize", read);
            return () => window.removeEventListener("resize", read);
        }
        const observer = new ResizeObserver(read);
        observer.observe(el);
        return () => observer.disconnect();
    }, []);

    const layout = useMemo(() => layOut(rows, width, columns), [rows, width, columns]);
    const bands = Math.ceil(layout.height / BAND);
    const { listRef, start, end } = useScrollParentWindowing(bands, BAND, OVERSCAN);
    useEndReached({
        end,
        count: bands,
        enabled: more && bands > 0,
        onEndReached: onMore,
        threshold: NEXT_PAGE_BANDS,
        version: rows.length,
    });
    const setBox = useCallback((el) => { box.current = el; listRef.current = el; }, []);

    return (
        <div ref={setBox} className={classes.masonry} style={{ height: layout.height, marginTop: card.market ? 0 : undefined }} data-wallet-nfts="">
            {layout.cells.map((cell, i) => (
                cell.top < end * BAND && cell.top + cell.height > start * BAND
                    ? (
                        <NftCard
                            key={rows[i].id}
                            row={rows[i]}
                            cell={cell}
                            avatar={avatars.peek(rows[i].author) || undefined}
                            origin={origins ? origins[rows[i].id] || null : undefined}
                            {...card}
                        />
                    )
                    : null
            ))}
        </div>
    );
};

// ── The tab ────────────────────────────────────────────────────────────────

const waitingFor = (phase) => phase === "idle" || phase === "loading";

/**
 * @param {object}   props
 * @param {object}   props.source      createNftHoldings() of the account shown
 * @param {object}   props.holdings    its latest snapshot
 * @param {number}   props.pxsUsd      USD value of one PXS
 * @param {number}   props.fiatRate    units of `currency` for one USD
 * @param {string}   props.currency    the display currency's ISO code
 * @param {boolean}  props.own         the wallet is the viewer's own: "sold you …", not "sold @bob …"
 * @param {function} props.onOpenPost    (address) => void
 * @param {function} props.onOpenAuthor  (username) => void
 */
const WalletNfts = ({ classes, source, holdings, pxsUsd, fiatRate, currency, own, onOpenPost, onOpenAuthor }) => {
    useLanguage();
    const view = useView();
    const [owned, setOwned] = useState(true);
    const [created, setCreated] = useState(true);
    useEffect(() => { if (source) source.loadDetails(); }, [source]);
    const rows = useMemo(
        () => rowsFor(holdings, owned, created),
        [holdings.owned, holdings.created, owned, created],
    );

    const onMore = useCallback(() => { if (source) source.moreCreated(); }, [source]);
    const onRetry = useCallback(() => {
        if (!source) return;
        source.load();
        source.loadDetails();
    }, [source]);

    const loading = (owned && waitingFor(holdings.phase)) || (created && waitingFor(holdings.createdPhase));
    const failed = (owned && holdings.phase === "error") || (created && holdings.createdPhase === "error");
    const more = created && holdings.createdMore;

    return (
        <div>
            <FormControl component="fieldset" className={classes.filterBar}>
                <FormGroup row className={classes.filterGroup} style={FILTERS_ROW}>
                    <FormControlLabel
                        control={<Checkbox size="small" color="primary" checked={owned} onChange={(e) => setOwned(e.target.checked)} />}
                        label={t("components.pixa_wallet_dialog.nfts_owned")} labelPlacement="bottom"
                    />
                    <FormControlLabel
                        control={<Checkbox size="small" color="primary" checked={created} onChange={(e) => setCreated(e.target.checked)} />}
                        label={t("components.pixa_wallet_dialog.nfts_created")} labelPlacement="bottom"
                    />
                </FormGroup>
            </FormControl>
            {rows.length > 0 ? (
                <Masonry
                    classes={classes}
                    api={source && source.api}
                    rows={rows}
                    origins={holdings.origins}
                    more={more}
                    onMore={onMore}
                    view={view}
                    account={source && source.account}
                    own={own}
                    pxsUsd={pxsUsd}
                    fiatRate={fiatRate}
                    currency={currency}
                    onOpen={onOpenPost}
                    onOpenAuthor={onOpenAuthor}
                />
            ) : null}
            {failed ? (
                <div className={classes.foot}>
                    <Typography variant="body2" className={classes.note}>{t("components.pixa_wallet_dialog.nfts_not_loaded")}</Typography>
                    <Button variant="outlined" size="small" onClick={onRetry}>{t("components.search_results.try_again")}</Button>
                </div>
            ) : loading || more ? (
                <div className={classes.foot}><CircularProgress size={24} color="secondary" /></div>
            ) : rows.length === 0 ? (
                <Typography variant="body2" className={classes.empty}>{t("components.pixa_wallet_dialog.no_nfts_found")}</Typography>
            ) : null}
        </div>
    );
};

// ── The NFTs tab of a profile ──────────────────────────────────────────────

/**
 * Every NFT an account created, inside whatever scrolls around it. The page
 * shows its own empty state when there are none.
 *
 * @param {object}   props
 * @param {object}   props.source      the reader (hooks/useCreatedNfts), null until it started
 * @param {object}   props.holdings    its latest snapshot
 * @param {object[]} props.rows        what to list of holdings.created
 * @param {number}   props.columns     of the masonry — the posts grid's
 * @param {object}   props.api
 * @param {boolean}  props.own         the profile is the viewer's own: "Created by you"
 * @param {function} props.onOpenPost    (address) => void
 * @param {function} props.onOpenAuthor  (username) => void
 */
const CreatedNftsBase = ({ classes, source, holdings, rows, columns, api, own, onOpenPost, onOpenAuthor }) => {
    useLanguage();
    const view = useView();
    const { pxsUsdPrice, fiatRate, currency } = usePrices(api);
    const more = holdings.createdMore;
    const onMore = useCallback(() => { if (source) source.moreCreated(); }, [source]);
    // A page whose NFTs are all filtered out leaves nothing to scroll to.
    useEffect(() => { if (more && rows.length === 0) onMore(); }, [more, rows, onMore]);

    return (
        <div>
            {rows.length > 0 ? (
                <Masonry
                    classes={classes}
                    api={api}
                    rows={rows}
                    origins={null}
                    more={more}
                    onMore={onMore}
                    columns={columns}
                    view={view}
                    account={source && source.account}
                    own={own}
                    market
                    pxsUsd={pxsUsdPrice}
                    fiatRate={fiatRate}
                    currency={currency}
                    onOpen={onOpenPost}
                    onOpenAuthor={onOpenAuthor}
                />
            ) : null}
            {holdings.createdPhase === "error" ? (
                <div className={classes.foot}>
                    <Typography variant="body2" className={classes.note}>{t("components.pixa_wallet_dialog.nfts_not_loaded")}</Typography>
                    <Button variant="outlined" size="small" onClick={() => source && source.loadCreated(true)}>{t("components.search_results.try_again")}</Button>
                </div>
            ) : waitingFor(holdings.createdPhase) || more ? (
                <div className={classes.foot}><CircularProgress size={24} color="secondary" /></div>
            ) : null}
        </div>
    );
};

const REDUCED_MOTION = "@media (prefers-reduced-motion: reduce)";
const ONE_LINE = { overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" };

const styles = {
    ...FILTER_BAR_STYLES,

    masonry: {
        position: "relative",
        width: "100%",
        marginTop: 16,
    },
    // PaperCard's surface, and as there the whole card goes black on hover: the
    // box behind the artwork too, which shows through a transparent one and
    // around one that does not fill it. Placed by a transform, so a card that
    // stays when the filter changes glides to where it now goes.
    card: {
        position: "absolute",
        top: 0,
        left: 0,
        boxSizing: "border-box",
        overflow: "hidden",
        borderRadius: 21,
        backgroundColor: "#101010",
        cursor: "pointer",
        transition: `transform 260ms ${EASE}, background-color 225ms ${EASE}`,
        "&:hover, &:hover $artwork": {
            backgroundColor: "#000000",
        },
        [REDUCED_MOTION]: {
            transition: "none",
        },
    },
    // A mature artwork behind its blur: no way in, as on the feed.
    closed: {
        cursor: "default",
    },
    // The heights of the header and the footer are the ones the masonry counts.
    header: {
        display: "flex",
        alignItems: "center",
        boxSizing: "border-box",
        height: CARD_HEADER,
        padding: "0px 16px",
    },
    avatar: {
        flex: "0 0 auto",
        width: 48,
        height: 48,
        marginRight: 8,
        borderRadius: 14,
        cursor: "pointer",
    },
    heading: {
        flex: "1 1 auto",
        minWidth: 0,
        fontSize: 14,
        lineHeight: "18px",
    },
    title: {
        ...ONE_LINE,
        display: "block",
        lineHeight: "20px",
        fontWeight: "bold",
        fontFamily: '"Industry Book", "Normative Pro"',
        color: "#fff",
    },
    // Two lines at most: some languages say it at length.
    origin: {
        display: "-webkit-box",
        WebkitLineClamp: 2,
        WebkitBoxOrient: "vertical",
        overflow: "hidden",
        color: "#aaa",
    },
    name: {
        color: "#fff",
        cursor: "pointer",
    },
    artwork: {
        display: "flex",
        alignItems: "center",
        justifyContent: "center",
        width: "100%",
        overflow: "hidden",
        backgroundColor: "#0a0a0a",
        color: "#3a3a3a",
        transition: `background-color 225ms ${EASE}`,
        [REDUCED_MOTION]: {
            transition: "none",
        },
        "& > img": {
            display: "block",
            width: "100%",
            height: "100%",
            objectFit: "cover",
        },
        "& > svg": {
            fontSize: 48,
        },
    },
    canvas: {
        ...CANVAS_IMAGE_STYLE,
        cursor: "inherit",
    },
    footer: {
        display: "flex",
        alignItems: "center",
        justifyContent: "space-between",
        boxSizing: "border-box",
        height: CARD_FOOTER,
        padding: "0px 16px",
        gap: 12,
    },
    facts: {
        display: "flex",
        flexDirection: "column",
        minWidth: 0,
    },
    editions: {
        ...ONE_LINE,
        fontSize: 14,
        lineHeight: "20px",
        color: "#aaa",
    },
    // The price of one edition goes to a second line where the two do not fit.
    basis: {
        maxHeight: 32,
        overflow: "hidden",
        fontSize: 12,
        lineHeight: "16px",
        color: "#888",
    },
    // The payout of a feed card (PaperCardActions), a shade brighter: here it
    // is what the card is about.
    value: {
        flex: "0 0 auto",
        display: "flex",
        flexDirection: "column",
        alignItems: "flex-end",
        lineHeight: 1.1,
        whiteSpace: "nowrap",
    },
    price: {
        fontSize: 18,
        fontWeight: 500,
        color: "#aaa",
    },
    fiat: {
        marginTop: 2,
        marginRight: 3,
        fontSize: 12,
        color: "#ccc",
    },
    about: {
        opacity: 0.666,
    },
    // A price that is not in the wallet's total (see Worth).
    notCounted: {
        "& $price": {
            color: "#666",
        },
        "& $fiat": {
            color: "#888",
        },
    },
    foot: {
        display: "flex",
        flexDirection: "column",
        alignItems: "center",
        gap: 12,
        padding: "24px 0px",
    },
    note: {
        color: "#a5a5a5",
        textAlign: "center",
    },
    // As in the History tab.
    empty: { color: "#666", padding: 16 },
};

export const CreatedNfts = withStyles(styles)(CreatedNftsBase);

export default withStyles(styles)(WalletNfts);
