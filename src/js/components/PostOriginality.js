"use strict";
import React, { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "preact/compat";
import withStyles from "@material-ui/core/styles/withStyles";
import ListSubheader from "@material-ui/core/ListSubheader";
import ListItem from "@material-ui/core/ListItem";
import ListItemIcon from "@material-ui/core/ListItemIcon";
import ListItemText from "@material-ui/core/ListItemText";
import Collapse from "@material-ui/core/Collapse";
import Tooltip from "@material-ui/core/Tooltip";
import CircularProgress from "@material-ui/core/CircularProgress";
import VerifiedUserRounded from "@material-ui/icons/VerifiedUserRounded";
import WarningRounded from "@material-ui/icons/WarningRounded";
import HourglassEmptyRounded from "@material-ui/icons/HourglassEmptyRounded";
import InfoOutlined from "@material-ui/icons/InfoOutlined";
import HelpOutlineRounded from "@material-ui/icons/HelpOutlineRounded";
import BrokenImageRounded from "@material-ui/icons/BrokenImageRounded";
import ExpandMoreRounded from "@material-ui/icons/ExpandMoreRounded";
import CollectionsRounded from "@material-ui/icons/CollectionsRounded";
import EmojiObjectsRounded from "@material-ui/icons/EmojiObjectsRounded";

import { ORIGINALITY, MATCH, fetchOriginality, fetchSimilar, timeline } from "./search/originalityApi";
import { searchImage } from "./search/searchApi";
import timeAgo from "../utils/TimeAgo";
import { t, useLanguage } from "../utils/text";
import { T } from "../utils/T";
import { buildPostUrl, profilePath } from "../utils/constants";
import { link } from "../utils/link";
import ButtonBase from "@material-ui/core/ButtonBase";

// ── PostOriginality ───────────────────────────────────────────────────────────
// The last section of the post drawer's Details tab, after Actions:
//
//   Originality   one status line, asked of the search Worker when the section scrolls into
//                 view: original, copied by others later, re-posted by its artist, loose
//                 matches only, a possible fake (another artist published a matching artwork
//                 earlier), or matches whose order the chain history cannot settle (an image
//                 the Worker could only date from below). The matching artworks are NOT
//                 shown until asked for: "Show
//                 matches" expands a single horizontally scrolling row, a timeline oldest image
//                 first with this artwork outlined in it, and the thumbnails only start loading
//                 once the expand has finished, each fading in as it arrives.
//   Inspiration   "Reveal artworks with similar themes": up to eight of the Worker's SigLIP
//                 neighbours (copies left out), fetched on the first reveal, laid out in masonry
//                 columns — two in the desktop side panel, three on phones — and faded in the
//                 same way. On desktop, reaching the bottom of the drawer reveals it by itself.
//
// The parent keys this component by post, so every post starts collapsed. Opening a thumbnail
// goes through `onOpenArtwork(item)` (the dialog swaps the post in place). While the Inspiration
// results are on screen, `onInspirationShown(true)` tells the dialog, which widens its desktop
// panel for them; `false` when they leave (or this post's section goes).

const NS = "components.post_originality.";

const COLLAPSE_TIMEOUT = Object.freeze({ enter: 360, exit: 260 });
const TILE_H = 96;            // matches row: every thumbnail this tall...
const TILE_MIN_W = 72;        // ...and this wide at least (room for the verdict badge),
const TILE_MAX_W = 168;       // ...at most (very wide or very tall works are letterboxed)
const COLUMNS = 3;            // inspiration masonry on phones...
const COLUMNS_DESKTOP = 2;    // ...and at most two in the desktop side panel
const GRID_GAP = 8;           // masonry gutter, between the columns and within them
const CELL_SETTLE_MS = 160;   // a new column width must hold this long before the tiles re-check their scale
const STAGGER_MS = 55;        // fade-in delay between consecutive thumbnails
const STAGGER_MAX = 8;
const DATE_OPTIONS = Object.freeze({ year: "numeric", month: "long", day: "numeric", hour: "numeric", minute: "numeric" });
const SKELETON = [[1, 0.8], [1.25, 0.75], [0.85, 1.1]]; // height / width of the placeholder cells, per column
// The drawer is the desktop side panel from here up — the same edge as PostDialog's
// theme.breakpoints.up("md") (its mobile sheet is everything below).
const DESKTOP_QUERY = "(min-width: 960px)";
// "Reached the bottom" (desktop auto-reveal): the end of this section — the last thing in the
// Details tab — is in view.
const BOTTOM_MARGIN = "0px";
// "On screen" (onInspirationShown): a real strip of the grid above the drawer's bottom bar, not a
// sliver at the edge — the viewport's bottom 160 px don't count.
const SHOWN_MARGIN = "0px 0px -160px 0px";

const stagger = (index) => Math.min(index, STAGGER_MAX) * STAGGER_MS + "ms";
const stopPropagation = (e) => e.stopPropagation();

// The address of a related artwork's post — the one the dialog swaps in when
// its tile is clicked (PostDialog, openRelatedArtwork builds it the same way).
// The tiles print it as their href (utils/link): a Ctrl/Cmd+click, the middle
// button or the browser's menu opens that artwork in another tab and leaves
// this one where it is; a plain click is onOpen, the in-place swap, as before.
const relatedHref = (item) => (item ? buildPostUrl({
    category: item.category, tags: item.tags,
    author: { username: item.author }, permlink: item.permlink,
}) : null);
const activateOnKey = (fn) => (e) => {
    if (e.key === "Enter" || e.key === " ") { e.preventDefault(); fn(); }
};

/** Width of a row thumbnail: the artwork's aspect at TILE_H, clamped. */
function tileWidth(item) {
    if (!(item.width > 0 && item.height > 0)) return TILE_H;
    return Math.round(Math.min(TILE_MAX_W, Math.max(TILE_MIN_W, (TILE_H * item.width) / item.height)));
}

function verdictLabel(m) {
    if (m.state === MATCH.IDENTICAL) return t(NS + "identical");
    if (m.state === MATCH.COPY) return m.mirrored ? t(NS + "mirrored") : t(NS + "copy");
    return t(NS + "possible");
}

const relationLabel = (m) => t(NS + (m.relation === "earlier" ? "earlier" : m.relation === "later" ? "later" : "order_unknown"));

function formatDate(seconds, locales) {
    if (!seconds) return "";
    try {
        return new Date(seconds * 1000).toLocaleDateString(locales, DATE_OPTIONS);
    } catch (e) {
        return new Date(seconds * 1000).toLocaleDateString();
    }
}

/** Shortest-column-first, in display order; each entry keeps its rank for the fade-in stagger. */
function distribute(items, columns) {
    const cols = Array.from({ length: columns }, () => ({ items: [], height: 0 }));
    items.forEach((item, index) => {
        let target = cols[0];
        for (const c of cols) if (c.height < target.height) target = c;
        target.items.push({ item, index });
        target.height += cellRatio(item) + 0.06;
    });
    return cols.map((c) => c.items);
}

/** Height / width of an inspiration cell: the artwork's own, kept between 1:2 and 2:1. */
function cellRatio(item) {
    if (!(item.width > 0 && item.height > 0)) return 1;
    return Math.min(2, Math.max(0.5, item.height / item.width));
}

/**
 * Whether an inspiration cell `cellWidth` px wide shows the artwork at or above its own size
 * (object-fit: contain in a cell of cellRatio): nearest-neighbour then, a reduced one reads better
 * smooth — the row's rule. Until the grid has been measured, the narrowest column a phone gives.
 */
function enlarges(item, cellWidth) {
    if (!(item.width > 0 && item.height > 0)) return false;
    const w = cellWidth || 128;
    return Math.min(w / item.width, (w * cellRatio(item)) / item.height) >= 1;
}

/** The drawer is the desktop side panel (DESKTOP_QUERY). Read synchronously on mount, so the
 *  first paint already lays out the right number of columns. */
function useDesktop() {
    const [desktop, setDesktop] = useState(() => typeof window !== "undefined"
        && typeof window.matchMedia === "function" && window.matchMedia(DESKTOP_QUERY).matches);
    useEffect(() => {
        if (typeof window === "undefined" || typeof window.matchMedia !== "function") return undefined;
        const mq = window.matchMedia(DESKTOP_QUERY);
        const update = () => setDesktop(mq.matches);
        update();
        if (mq.addEventListener) {
            mq.addEventListener("change", update);
            return () => mq.removeEventListener("change", update);
        }
        mq.addListener(update); // Safari < 14
        return () => mq.removeListener(update);
    }, []);
    return desktop;
}

/**
 * One masonry column's width in CSS px. Measured, because it moves with the drawer — the desktop
 * panel widens while the grid is on screen — and settled before it is handed on, so a width
 * transition makes the tiles re-check their scale once, after it, not on every frame of it.
 * The first reading goes through at once.
 */
function useColumnWidth(ref, columns) {
    const [width, setWidth] = useState(0);
    useEffect(() => {
        const el = ref.current;
        if (!el || typeof ResizeObserver === "undefined") return undefined;
        let timer = null;
        let first = true;
        const ro = new ResizeObserver((entries) => {
            const inner = entries[entries.length - 1].contentRect.width;
            const w = Math.max(0, Math.round((inner - (columns - 1) * GRID_GAP) / columns));
            clearTimeout(timer);
            if (first) { first = false; setWidth(w); }
            else timer = setTimeout(() => setWidth(w), CELL_SETTLE_MS);
        });
        ro.observe(el);
        return () => { clearTimeout(timer); ro.disconnect(); };
    }, [ref, columns]);
    return width;
}

/**
 * Tells `onVisible` whether the element is on screen in the drawer (SHOWN_MARGIN). The drawer's
 * scroller and the tab slider clip it like they clip everything — a swiped-away Details tab is
 * not on screen. False again when the element goes.
 */
function useOnScreen(ref, onVisible) {
    useEffect(() => {
        const el = ref.current;
        if (!el || !onVisible || typeof IntersectionObserver === "undefined") return undefined;
        const io = new IntersectionObserver((entries) => onVisible(entries[entries.length - 1].isIntersecting),
            { rootMargin: SHOWN_MARGIN });
        io.observe(el);
        return () => { io.disconnect(); onVisible(false); };
    }, [ref, onVisible]);
}

// ── thumbnails ────────────────────────────────────────────────────────────────

const TIP_TITLE = { display: "block", fontWeight: "bold", marginBottom: 2, overflowWrap: "anywhere" };
const TIP_LINE = { display: "block", opacity: 0.85 };

function MatchTip({ item, locales }) {
    const facts = item.isSelf
        ? [t(NS + "this_artwork")]
        : [verdictLabel(item), relationLabel(item), item.sameAuthor ? t(NS + "same_artist") : null].filter(Boolean);
    const date = formatDate(item.publishedAt, locales);
    return (
        <React.Fragment>
            {item.title ? <span style={TIP_TITLE}>{item.title}</span> : null}
            <span style={TIP_LINE}>@{item.author}{date ? " · " + date : ""}</span>
            <span style={TIP_LINE}>{facts.join(" · ")}</span>
        </React.Fragment>
    );
}

const MatchTile = React.memo(function MatchTile({ item, index, classes, reveal, nsfw, locales, lang, onOpen }) {
    // A match the Worker has no image URL for still shows its author, date and verdict.
    const [loaded, setLoaded] = useState(!item.src);
    const done = useCallback(() => setLoaded(true), []);
    // Blurred NSFW opens nothing, like a blurred card in the feed.
    const blurred = item.nsfw && !nsfw;
    const openable = !item.isSelf && !blurred;
    const open = useCallback(() => { if (openable && onOpen) onOpen(item); }, [openable, item, onOpen]);
    const width = tileWidth(item);
    const delay = { animationDelay: stagger(index) };
    const shown = loaded ? " loaded" : "";
    const meta = item.isSelf
        ? t(NS + "this_artwork")
        : (item.sameAuthor ? t(NS + "same_artist") : relationLabel(item)) + " · " + timeAgo.format(item.publishedAt * 1000, { labels: "short" });
    // Nearest-neighbour only when the box enlarges the artwork; a reduced one reads better smooth.
    const scale = item.width > 0 && item.height > 0 ? Math.min(width / item.width, TILE_H / item.height) : 0;
    const imgClass = classes.tileImg + shown
        + (scale >= 1 ? " pixelated" : "")
        + (blurred ? " nsfw" : "");
    // An openable tile is a link (see relatedHref); this artwork's own tile
    // and a blurred one stay the inert <div>s they were. Inside a link the
    // ripple box is a <span>: a <button> there would take the click's
    // activation, and Ctrl+click on the picture would then open nothing. (The
    // theme gives that <span> a button's typography — theme/overrides.js.)
    const Tile = openable ? "a" : "div";
    return (
        <Tooltip arrow placement="top" enterDelay={300} title={<MatchTip item={item} locales={locales} />}>
            <Tile
                className={classes.tile + (item.isSelf ? " self" : "") + (openable ? "" : " inert")}
                data-self={item.isSelf ? "" : undefined}
                style={{ width }}
                aria-label={openable ? (item.title ? item.title + " — " : "") + "@" + item.author : undefined}
                {...(openable ? link(relatedHref(item), open) : null)}
            >
                <ButtonBase component={openable ? "span" : undefined} tabIndex={openable ? -1 : undefined} className={classes.tileBox} style={{ height: TILE_H }}>
                    {reveal && item.src ? (
                        <img {...searchImage(item.src)} alt={item.title || ""} decoding="async" draggable={false}
                             onLoad={done} onError={done} className={imgClass} style={delay} />
                    ) : null}
                    {reveal && !item.src ? <BrokenImageRounded className={classes.noImage} /> : null}
                    {item.isSelf ? null : <span className={classes.badge + shown} style={delay}>{verdictLabel(item)}</span>}
                </ButtonBase>
                <div className={classes.caption + shown} style={delay}>
                    <span className={classes.captionAuthor}>@{item.author}</span>
                    <span className={classes.captionMeta}>{meta}</span>
                </div>
            </Tile>
        </Tooltip>
    );
});

/**
 * The matches as one scrolling row, oldest image first. The row keeps horizontal touch gestures
 * to itself: the drawer's tabs (SwipeableViews, which runs with ignoreNativeScroll) would
 * otherwise read a sideways scroll here as a swipe to the comments.
 */
const MatchRow = React.memo(function MatchRow({ items, classes, reveal, nsfw, locales, lang, onOpen }) {
    const rowRef = useRef(null);
    // Start with this artwork in view: with many earlier matches it would sit off to the right.
    // When it already shows from the start, the row stays where it begins.
    useLayoutEffect(() => {
        const row = rowRef.current;
        const self = row && row.querySelector("[data-self]");
        if (!self || self.offsetLeft + self.offsetWidth <= row.clientWidth - 16) return;
        row.scrollLeft = Math.max(0, self.offsetLeft - (row.clientWidth - self.offsetWidth) / 2);
    }, []);
    return (
        <div ref={rowRef} className={classes.row} role="group" onTouchStart={stopPropagation} onTouchMove={stopPropagation}>
            {items.map((item, i) => (
                <MatchTile key={item.isSelf ? "self" : item.id} item={item} index={i} classes={classes}
                           reveal={reveal} nsfw={nsfw} locales={locales} lang={lang} onOpen={onOpen} />
            ))}
        </div>
    );
});

/** `pixelated`: the cell enlarges the artwork (enlarges(), from the grid's measured column). */
const IdeaTile = React.memo(function IdeaTile({ item, index, classes, reveal, nsfw, pixelated, onOpen }) {
    const [loaded, setLoaded] = useState(false);
    const done = useCallback(() => setLoaded(true), []);
    const blurred = item.nsfw && !nsfw;
    const open = useCallback(() => { if (!blurred && onOpen) onOpen(item); }, [blurred, item, onOpen]);
    const imgClass = classes.tileImg + (loaded ? " loaded" : "")
        + (pixelated ? " pixelated" : "")
        + (blurred ? " nsfw" : "");
    const tip = (
        <React.Fragment>
            {item.title ? <span style={TIP_TITLE}>{item.title}</span> : null}
            <span style={TIP_LINE}>@{item.author}</span>
        </React.Fragment>
    );
    return (
        <Tooltip arrow placement="top" enterDelay={300} title={tip}>
            <ButtonBase className={classes.cell} style={{ aspectRatio: "1 / " + cellRatio(item) }}
                        aria-label={(item.title ? item.title + " — " : "") + "@" + item.author}
                        {...(blurred
                            ? { role: "link", tabIndex: 0, onClick: open, onKeyDown: activateOnKey(open) }
                            : link(relatedHref(item), open))}>
                {reveal ? (
                    <img {...searchImage(item.src)} alt={item.title || ""} decoding="async" draggable={false}
                         onLoad={done} onError={done} className={imgClass} style={{ animationDelay: stagger(index) }} />
                ) : null}
            </ButtonBase>
        </Tooltip>
    );
});

/**
 * The masonry. It only exists once results are in, so it is also what reports them on screen
 * (`onVisible`, desktop only — see PostOriginality). The column width it measures decides, tile
 * by tile, whether the artwork is enlarged.
 */
const IdeaGrid = React.memo(function IdeaGrid({ items, columns, classes, reveal, nsfw, onOpen, onVisible }) {
    const ref = useRef(null);
    const cols = useMemo(() => distribute(items, columns), [items, columns]);
    const cellWidth = useColumnWidth(ref, columns);
    useOnScreen(ref, onVisible);
    return (
        <div ref={ref} className={classes.grid}>
            {cols.map((col, c) => (
                <div key={c} className={classes.column}>
                    {col.map(({ item, index }) => (
                        <IdeaTile key={item.id} item={item} index={index} classes={classes} reveal={reveal} nsfw={nsfw}
                                  pixelated={enlarges(item, cellWidth)} onOpen={onOpen} />
                    ))}
                </div>
            ))}
        </div>
    );
});

const IdeaSkeleton = React.memo(function IdeaSkeleton({ classes, columns }) {
    return (
        <div className={classes.grid} aria-hidden="true">
            {SKELETON.slice(0, columns).map((col, c) => (
                <div key={c} className={classes.column}>
                    {col.map((r, i) => <div key={i} className={classes.cell + " " + classes.skeleton} style={{ aspectRatio: "1 / " + r }} />)}
                </div>
            ))}
        </div>
    );
});

// ── the section's parts ───────────────────────────────────────────────────────
// The section's own state moves several times per use: the Worker's answer,
// each reveal, each "entered" flag at the end of a Collapse, the similar fetch
// starting and landing. Every one of those used to re-render the whole section
// — the status line, both reveal rows (ButtonBase + ripple each), both panels.
// Each part below is a memo hoisted to module scope (stable identity, never
// recreated by the parent) and renders only for its own props. The parts that
// print text subscribe to the language themselves, so a memo bail-out can't
// leave them in the previous language.

const SectionHeader = React.memo(function SectionHeader({ label }) {
    return <ListSubheader disableSticky>{label}</ListSubheader>;
});

/** The verdict line: re-renders when the Worker's answer changes, and only then. */
const OriginalityStatus = React.memo(function OriginalityStatus({ classes, data, onOpenAuthor, onRetry }) {
    useLanguage();
    const sourceAuthor = data && data.source ? data.source.author : undefined;
    const openSource = useCallback(() => { if (onOpenAuthor) onOpenAuthor(sourceAuthor); }, [onOpenAuthor, sourceAuthor]);
    const retryOnKey = useMemo(() => activateOnKey(onRetry), [onRetry]);

    let icon, title, body = null, warn = false;
    const status = data ? data.status : null;
    if (!data) {
        icon = <CircularProgress size={20} thickness={4} className={classes.spinner} />;
        title = t(NS + "checking");
    } else if (status === ORIGINALITY.FAKE) {
        warn = true;
        icon = <WarningRounded />;
        title = t(NS + "fake_title");
        const who = (
            <a className={classes.author} {...link(profilePath(sourceAuthor), openSource)}>@{sourceAuthor}</a>
        );
        body = <T k={NS + (data.identical ? "fake_identical_body" : "fake_copy_body")} vars={{ author: who }} />;
    } else if (status === ORIGINALITY.UNDETERMINED) {
        icon = <HelpOutlineRounded />;
        title = t(NS + "undetermined_title");
        body = t(NS + "undetermined_body");
    } else if (status === ORIGINALITY.COPIED) {
        icon = <VerifiedUserRounded />;
        title = t(NS + "copied_title");
        body = t(NS + "copied_body");
    } else if (status === ORIGINALITY.ORIGINAL || status === ORIGINALITY.POSSIBLE || status === ORIGINALITY.REPOSTED) {
        icon = <VerifiedUserRounded />;
        title = t(NS + "original_title");
        body = t(NS + (status === ORIGINALITY.ORIGINAL ? "original_body" : status === ORIGINALITY.POSSIBLE ? "possible_body" : "reposted_body"));
    } else if (status === ORIGINALITY.PENDING) {
        icon = <HourglassEmptyRounded />;
        title = t(NS + "pending_title");
        body = t(NS + "pending_body");
    } else {
        icon = <InfoOutlined />;
        title = t(NS + "unavailable_title");
        body = (
            <span className={classes.link} role="button" tabIndex={0} onClick={onRetry} onKeyDown={retryOnKey}>
                {t(NS + "retry")}
            </span>
        );
    }

    return (
        <div role="status" aria-live="polite">
            <ListItem className={classes.status + (warn ? " " + classes.warn : "")}>
                <ListItemText primary={title} secondary={body} />
                <ListItemIcon className={classes.statusIcon}>{icon}</ListItemIcon>
            </ListItem>
        </div>
    );
});

/** A "Show …" row. The icon comes in as a component type, not an element, so
 *  the props stay comparable from one parent render to the next. */
const RevealToggle = React.memo(function RevealToggle({ classes, Icon, label, open, onToggle }) {
    return (
        <ListItem button onClick={onToggle} aria-expanded={open} className={classes.reveal}>
            <ListItemIcon><Icon /></ListItemIcon>
            <ListItemText primary={label} />
            <ExpandMoreRounded className={classes.chevron + (open ? " open" : "")} />
        </ListItem>
    );
});

/** Inspiration's body: the right note, the skeleton, or the masonry. */
const InspirationPanel = React.memo(function InspirationPanel({
                                                                  classes, settled, unavailable, selfId, similar, reveal, nsfw, columns, onOpen, onRetry, onRetrySimilar, onVisible,
                                                              }) {
    useLanguage();
    const retryOnKey = useMemo(() => activateOnKey(onRetry), [onRetry]);
    const retrySimilarOnKey = useMemo(() => activateOnKey(onRetrySimilar), [onRetrySimilar]);
    if (settled && !selfId && unavailable) {
        // The Worker did not answer for the artwork itself: its neighbours cannot be asked.
        return (
            <div className={classes.note}>
                {t(NS + "inspiration_error")}{" "}
                <span className={classes.link} role="button" tabIndex={0} onClick={onRetry} onKeyDown={retryOnKey}>
                    {t(NS + "retry")}
                </span>
            </div>
        );
    }
    if (settled && !selfId) return <div className={classes.note}>{t(NS + "inspiration_unindexed")}</div>;
    if (!similar || similar.status === "loading") return <IdeaSkeleton classes={classes} columns={columns} />;
    if (similar.status === "error") {
        return (
            <div className={classes.note}>
                {t(NS + "inspiration_error")}{" "}
                <span className={classes.link} role="button" tabIndex={0} onClick={onRetrySimilar} onKeyDown={retrySimilarOnKey}>
                    {t(NS + "retry")}
                </span>
            </div>
        );
    }
    if (!similar.items.length) return <div className={classes.note}>{t(NS + "no_inspiration")}</div>;
    return <IdeaGrid items={similar.items} columns={columns} classes={classes} reveal={reveal} nsfw={nsfw}
                     onOpen={onOpen} onVisible={onVisible} />;
});

// ── the section ───────────────────────────────────────────────────────────────

function PostOriginality({ classes, author, permlink, nsfw, locales, onOpenArtwork, onOpenAuthor, onInspirationShown }) {
    const lang = useLanguage();
    const rootRef = useRef(null);
    const bottomRef = useRef(null);
    const mounted = useRef(true);
    useEffect(() => () => { mounted.current = false; }, []);

    // Desktop side panel: two masonry columns, the bottom-of-drawer reveal, the shown report.
    const desktop = useDesktop();
    const columns = desktop ? COLUMNS_DESKTOP : COLUMNS;

    const [visible, setVisible] = useState(false);
    const [attempt, setAttempt] = useState(0);
    const [data, setData] = useState(null);

    const [matchesOpen, setMatchesOpen] = useState(false);
    const [matchesMounted, setMatchesMounted] = useState(false);
    const [matchesEntered, setMatchesEntered] = useState(false);

    const [ideasOpen, setIdeasOpen] = useState(false);
    const [ideasEntered, setIdeasEntered] = useState(false);
    const [similar, setSimilar] = useState(null); // null | { status: "loading" | "ready" | "error", items }
    const [gridOnScreen, setGridOnScreen] = useState(false); // the masonry, on screen in the drawer (desktop)
    const ideasTouched = useRef(false); // Inspiration was revealed once, by hand or by reaching the bottom

    // Ask the Worker only once the section is (nearly) on screen: most views never scroll here.
    useEffect(() => {
        if (visible) return undefined;
        const el = rootRef.current;
        if (!el || typeof IntersectionObserver === "undefined") { setVisible(true); return undefined; }
        const io = new IntersectionObserver((entries) => {
            for (let i = 0; i < entries.length; i++) {
                if (entries[i].isIntersecting) { io.disconnect(); setVisible(true); return; }
            }
        }, { rootMargin: "160px 0px" });
        io.observe(el);
        return () => io.disconnect();
    }, [visible]);

    useEffect(() => {
        if (!visible) return undefined;
        let cancelled = false;
        fetchOriginality(author, permlink).then((r) => { if (!cancelled) setData(r); });
        return () => { cancelled = true; };
    }, [visible, author, permlink, attempt]);

    const retry = useCallback(() => { setData(null); setAttempt((n) => n + 1); }, []);

    const self = data ? data.self : null;
    const matches = data ? data.matches : null;
    const items = useMemo(() => (self && matches && matches.length ? timeline(self, matches) : null), [self, matches]);

    const toggleMatches = useCallback(() => {
        setMatchesMounted(true);
        setMatchesOpen((o) => !o);
    }, []);
    const onMatchesEntered = useCallback(() => setMatchesEntered(true), []);

    // Inspiration: fetched on the first reveal (once the artwork's id is known), never before.
    const selfId = self ? self.id : 0;
    const exclude = useMemo(() => (matches ? matches.map((m) => m.id) : []), [matches]);
    const loadSimilar = useCallback(() => {
        if (!selfId) return;
        setSimilar({ status: "loading", items: null });
        fetchSimilar(selfId, { nsfw: !!nsfw, exclude }).then((list) => {
            if (!mounted.current) return;
            setSimilar(list ? { status: "ready", items: list } : { status: "error", items: null });
        });
    }, [selfId, nsfw, exclude]);
    useEffect(() => {
        if (ideasOpen && selfId && !similar) loadSimilar();
    }, [ideasOpen, selfId, similar, loadSimilar]);
    // A reader's own toggle ends the automatic reveal for this post: hidden by hand stays hidden.
    const toggleIdeas = useCallback(() => { ideasTouched.current = true; setIdeasOpen((o) => !o); }, []);
    const onIdeasEntered = useCallback(() => setIdeasEntered(true), []);

    // Desktop: reaching the bottom of the drawer — the end of this section, the last thing in the
    // Details tab — reveals Inspiration by itself, once per post (the parent keys us by post).
    // Before that the Worker is not asked: most views never scroll this far.
    useEffect(() => {
        if (!desktop || ideasOpen || ideasTouched.current) return undefined;
        const el = bottomRef.current;
        if (!el || typeof IntersectionObserver === "undefined") return undefined;
        const io = new IntersectionObserver((entries) => {
            if (!entries[entries.length - 1].isIntersecting || ideasTouched.current) return;
            io.disconnect();
            ideasTouched.current = true;
            setIdeasOpen(true);
        }, { rootMargin: BOTTOM_MARGIN });
        io.observe(el);
        return () => io.disconnect();
    }, [desktop, ideasOpen]);

    // The dialog widens its desktop panel while the Inspiration results are on screen: revealed,
    // the expand finished, and the masonry — which only exists once results are in — in view.
    // Reported on change; withdrawn when this post's section goes (a thumbnail opened, the dialog
    // moved on), so the panel never stays wide for a section that isn't there.
    const shown = ideasOpen && ideasEntered && gridOnScreen;
    const reportShown = useRef(onInspirationShown);
    reportShown.current = onInspirationShown;
    const reported = useRef(false);
    useEffect(() => {
        if (reported.current === shown) return;
        reported.current = shown;
        if (reportShown.current) reportShown.current(shown);
    }, [shown]);
    useEffect(() => () => {
        if (reported.current && reportShown.current) reportShown.current(false);
    }, []);

    const status = data ? data.status : null;

    return (
        <div ref={rootRef} className={classes.root}>
            <SectionHeader label={t(NS + "originality")} />
            <OriginalityStatus classes={classes} data={data} onOpenAuthor={onOpenAuthor} onRetry={retry} />
            {items ? (
                <React.Fragment>
                    <RevealToggle classes={classes} Icon={CollectionsRounded} open={matchesOpen} onToggle={toggleMatches}
                                  label={matchesOpen ? t(NS + "hide_matches") : t(NS + "show_matches", { count: data.truncated ? matches.length + "+" : matches.length })} />
                    <Collapse in={matchesOpen} timeout={COLLAPSE_TIMEOUT} onEntered={onMatchesEntered}>
                        {matchesMounted ? (
                            <MatchRow items={items} classes={classes} reveal={matchesEntered} nsfw={!!nsfw}
                                      locales={locales} lang={lang} onOpen={onOpenArtwork} />
                        ) : null}
                    </Collapse>
                </React.Fragment>
            ) : null}

            <SectionHeader label={t(NS + "inspiration")} />
            <RevealToggle classes={classes} Icon={EmojiObjectsRounded} open={ideasOpen} onToggle={toggleIdeas}
                          label={ideasOpen ? t(NS + "hide_inspiration") : t(NS + "show_inspiration")} />
            <Collapse in={ideasOpen} timeout={COLLAPSE_TIMEOUT} onEntered={onIdeasEntered}>
                {ideasOpen || ideasEntered ? (
                    <InspirationPanel classes={classes} settled={!!data} unavailable={status === ORIGINALITY.UNAVAILABLE}
                                      selfId={selfId} similar={similar} reveal={ideasEntered} nsfw={!!nsfw} columns={columns}
                                      onOpen={onOpenArtwork} onRetry={retry} onRetrySimilar={loadSimilar}
                                      onVisible={desktop ? setGridOnScreen : null} />
                ) : null}
            </Collapse>
            {/* The bottom of the drawer (see the desktop auto-reveal above). */}
            <div ref={bottomRef} className={classes.bottom} aria-hidden="true" />
        </div>
    );
}

// Strictly greyscale, like the rest of the drawer: the warning is told by its icon, a brighter
// line and a faint plate behind it (the same treatment as the login dialog's warnings).
const styles = {
    root: {
        paddingBottom: 8,
    },
    status: {
        alignItems: "flex-start",
        borderRadius: 21,
        backgroundColor: "#101010",
        marginBottom: 8,
        transition: "background-color 240ms cubic-bezier(0.4, 0, 0.2, 1)",
        "& .MuiListItemText-multiline": {
            textAlign: "right"
        },
        "& .MuiListItemText-primary": {
            fontFamily: "'Industry Book'",
        },
        "& .MuiListItemText-secondary": {
            color: "rgba(255, 255, 255, 0.5)",
            lineHeight: 1.4,
            fontFamily: "'Normative Pro'",
            fontSize: "1rem"
        },
        "&:hover": {
            backgroundColor: "#171717",
        }
    },
    statusIcon: {
        margin: "auto 12px auto 12px",
        minWidth: 0,
        backgroundColor: "#fff",
        padding: 8,
        borderRadius: "8px",
        color: "#000",
    },
    warn: {
        backgroundColor: "rgba(250, 250, 250, 0.06)",
        "& $statusIcon": { color: "#e1e1e1" },
        "& .MuiListItemText-secondary": { color: "#c8c8c8" },
    },
    spinner: {
        color: "#666",
        marginLeft: 2,
    },
    author: {
        color: "#fff",
        cursor: "pointer",
        outline: "none",
        "&:hover, &:focus-visible": { textDecoration: "underline" },
    },
    link: {
        color: "#ddd",
        cursor: "pointer",
        textDecoration: "underline",
        outline: "none",
        "&:hover, &:focus-visible": { color: "#fff" },
    },
    reveal: {
        cursor: "pointer",
    },
    chevron: {
        color: "#666",
        marginLeft: 8,
        flexShrink: 0,
        transition: "transform 240ms cubic-bezier(0.4, 0, 0.2, 1)",
        "&.open": { transform: "rotate(180deg)" },
    },
    note: {
        padding: "4px 16px 16px 72px",
        fontSize: 14,
        lineHeight: 1.4,
        color: "rgba(255, 255, 255, 0.5)",
    },
    // matches row
    row: {
        position: "relative",
        display: "flex",
        gap: 12,
        overflowX: "auto",
        overflowY: "hidden",
        padding: "8px 16px 14px 16px",
        scrollSnapType: "x proximity",
        overscrollBehaviorX: "contain",
        // One row per post, mounted on the first "Show matches": hint a composited
        // scroller so the sideways scroll (and its snap) stays off the main thread.
        willChange: "scroll-position",
        scrollbarWidth: "thin",
        scrollbarColor: "#3a3a3a transparent",
        "&::-webkit-scrollbar": { height: 6 },
        "&::-webkit-scrollbar-track": { background: "transparent" },
        "&::-webkit-scrollbar-thumb": { background: "#3a3a3a", borderRadius: 3 },
        "&::-webkit-scrollbar-thumb:hover": { background: "#555" },
    },
    tile: {
        flex: "0 0 auto",
        scrollSnapAlign: "start",
        cursor: "pointer",
        outline: "none",
        "&.self, &.inert": { cursor: "default" },
        "&.self $tileBox": { boxShadow: "0 0 0 2px #e1e1e1" },
        "&:focus-visible $tileBox": { boxShadow: "0 0 0 2px #fff" },
        "&:hover $tileImg.loaded": { transform: "scale(1.0)" },
    },
    tileBox: {
        position: "relative",
        width: "100%",
        borderRadius: 12,
        overflow: "hidden",
        backgroundColor: "#161616",
    },
    noImage: {
        position: "absolute",
        top: "50%",
        left: "50%",
        transform: "translate(-50%, -50%)",
        color: "#3a3a3a",
    },
    tileImg: {
        display: "block",
        width: "100%",
        height: "100%",
        objectFit: "contain",
        userSelect: "none",
        opacity: 0,
        transition: "transform 220ms cubic-bezier(0.4, 0, 0.2, 1)",
        "&.loaded": { animation: "$fadeIn 460ms cubic-bezier(0.2, 0.9, 0.3, 1) both" },
        "&.pixelated": { imageRendering: "pixelated" },
        "&.nsfw": { filter: "blur(10px)" },
    },
    badge: {
        position: "absolute",
        top: 5,
        left: 5,
        fontWeight: "500",
        maxWidth: "calc(100% - 10px)",
        padding: "1px 6px",
        borderRadius: 10,
        backgroundColor: "rgba(0, 0, 0, 0.72)",
        color: "#e1e1e1",
        fontFamily: '"Industry Book", "Normative Pro"',
        fontSize: 10,
        lineHeight: "14px",
        letterSpacing: 0.2,
        textTransform: "uppercase",
        whiteSpace: "nowrap",
        overflow: "hidden",
        textOverflow: "ellipsis",
        pointerEvents: "none",
        opacity: 0,
        "&.loaded": { animation: "$fadeIn 460ms cubic-bezier(0.2, 0.9, 0.3, 1) both" },
    },
    caption: {
        marginTop: 6,
        opacity: 0,
        "&.loaded": { animation: "$rise 460ms cubic-bezier(0.2, 0.9, 0.3, 1) both" },
    },
    captionAuthor: {
        display: "block",
        fontSize: 12,
        lineHeight: "16px",
        color: "#ddd",
        whiteSpace: "nowrap",
        overflow: "hidden",
        textOverflow: "ellipsis",
        fontFamily: "'Industry Book'"
    },
    captionMeta: {
        display: "block",
        fontSize: 11,
        lineHeight: "15px",
        color: "#7a7a7a",
        whiteSpace: "nowrap",
        overflow: "hidden",
        textOverflow: "ellipsis",
    },
    // inspiration masonry (useColumnWidth reads the gutter back from GRID_GAP)
    grid: {
        display: "flex",
        gap: GRID_GAP,
        alignItems: "flex-start",
        padding: "8px 16px 16px 16px",
    },
    column: {
        flex: "1 1 0",
        minWidth: 0,
        display: "flex",
        flexDirection: "column",
        gap: GRID_GAP,
    },
    // the section's last pixel: the desktop auto-reveal watches it come into view
    bottom: {
        height: 1,
        pointerEvents: "none",
    },
    cell: {
        position: "relative",
        width: "100%",
        borderRadius: 12,
        overflow: "hidden",
        backgroundColor: "#161616",
        cursor: "pointer",
        outline: "none",
        "&:focus-visible": { boxShadow: "0 0 0 2px #fff" },
        "&:hover $tileImg.loaded": { transform: "scale(1.0)" },
    },
    skeleton: {
        cursor: "default",
        animation: "$pulse 1.4s ease-in-out infinite",
    },
    "@keyframes fadeIn": {
        "0%": { opacity: 0 },
        "100%": { opacity: 1 },
    },
    "@keyframes rise": {
        "0%": { opacity: 0, transform: "translateY(4px)" },
        "100%": { opacity: 1, transform: "none" },
    },
    "@keyframes pulse": {
        "0%": { opacity: 0.55 },
        "50%": { opacity: 1 },
        "100%": { opacity: 0.55 },
    },
};

export default React.memo(withStyles(styles)(PostOriginality));