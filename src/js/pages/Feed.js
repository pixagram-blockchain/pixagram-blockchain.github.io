import * as React from "preact/compat";
import { useState, useEffect, useLayoutEffect, useCallback, useMemo, useRef, memo } from "preact/compat";
// Coalesce co-arriving setState calls into one render. Preact auto-batches
// inside event handlers but NOT across an `await` (each setState in a promise
// continuation would otherwise re-render separately).
import { unstable_batchedUpdates as batch } from "preact/compat";
import { HISTORY, BROWSE_PATH, buildPostUrl, isPostUrl, parsePostUrl, isDeletedPost, POST_DRAWER_TAB_HASHES } from "../utils/constants";
import { linkClick } from "../utils/link";
import { getFeedSort } from "../utils/feedSort";
import withStyles from "@material-ui/core/styles/withStyles";
import * as actions from "../actions/utils";
import { CellMeasurer } from "@pixagram/virtualized/dist/es/index";
import MasonryExtended from "../components/MasonryExtended";
import useWindowDimensions from "../hooks/useWindowDimensions";
import useMasonryGrid, { useCellExit, DELETE_EXIT_DELAY_MS } from "../hooks/useMasonryGrid";
import { idle, cancelIdle } from "../utils/idle";
import viewCache, { postsSignature, sameAuthors } from "../utils/viewCache";
import { loadAvatars } from "../utils/avatarCache";
import useVoteSync from "../hooks/useVoteSync";
import useActiveAccount from "../hooks/useActiveAccount";
import usePullToRefresh from "../hooks/usePullToRefresh";
import { applyOptimisticVote, overlayPendingVote, overlayPendingVotes, mergeFreshVoteDataInto, votesSignature } from "../utils/voteSync";
import { countUpvotes, countDownvotes } from "../utils/voteValue";
import { EASE, RAINBOW_RIPPLE } from "../theme/motion";
import ImageMeasurer from "../components/ImageMeasurer";

import PaperCard, { isArtworkBlurred, paperCardLayoutKey } from "../components/PaperCard";
import DiscoveryCard from "../components/DiscoveryCard";
import useFeedDiscovery, { isDiscoveryCard, discoveryCardLayoutKey, discoveryEntryOf } from "../hooks/useFeedDiscovery";
import Tab from "@material-ui/core/Tab";
import Tabs from "@material-ui/core/Tabs";
import PaperCardMenuOption from "../components/PaperCardMenuOption";
import PromotedEmptyState from "../components/PromotedEmptyState";
import { promotionFieldsOf, promotedMillisOf, withKnownPromotion } from "../utils/promotion";
import { nftFieldsOf } from "../utils/nft";
import { historyFieldsOf } from "../utils/postHistory";
import { useMintNftDialog, useMintedCards } from "../hooks/useNftMint";
import { ProfileHoverCardLayer } from "../components/ProfileHoverCard";
import CreateFab from "../components/CreateFab";
import MonetizationOnRounded from "@material-ui/icons/MonetizationOnRounded";
import Community from "../icons/Community";
import NewBox from "../icons/NewBox";
import Fire from "../icons/Fire";
import TrendingUp from "../icons/TrendingUp";

import { t, useLanguage } from "../utils/text";

// ── Deferred create dialog ───────────────────────────────────────────────
// Single loader shared by React.lazy and the idle prefetch below, so both
// resolve the SAME dynamic-import module-cache entry. NewPost is the heaviest
// dialog (the full artwork editor) and is only needed on the CREATE action,
// so it's split out of the feed chunk and loaded on demand.
const loadNewPost = () => import("../components/NewPost");
const LazyNewPost = React.lazy(loadNewPost);

// PostDialog is the full post viewer (recursive comment threads, vote lists,
// artwork rendering) — the most common thing opened after the feed, but not
// needed to PAINT the feed. Feed is the default landing surface after Home
// (`/trending/` and every non-community post deep-link cold-mounts here — see
// Index's OVERLAY_HOSTS_BY_POST_KIND), so keeping the viewer out of this
// chunk directly shrinks the app's main entry path. Warmed on idle for
// everyone (see effect in the component) so the open-from-card animation
// isn't gated on a cold chunk fetch. Mirrors FeedPersonal / Profile, which
// already lazy-load it; Feed was the last page chaining it in statically.
const loadPostDialog = () => import("../components/PostDialog");
const LazyPostDialog = React.lazy(loadPostDialog);

// Edit / delete share one module and are reached only from the card menu on
// your own posts — warmed on idle for logged-in users only. Same split as
// FeedPersonal / Profile.
const loadOwnPostDialogs = () => import("../components/EditPostDialog");
const LazyEditPostDialog = React.lazy(loadOwnPostDialogs);
const LazyDeletePostDialog = React.lazy(() => loadOwnPostDialogs().then(m => ({ default: m.DeletePostDialog })));

// The card menu's "Promote" (burn PXS for a post): loads on first use and
// stays mounted afterwards.
const LazyPromotePostDialog = React.lazy(() => import("../components/PromotePostDialog"));
// The promote dialog before its first use: not mounted at all.
const PROMOTE_CLOSED = Object.freeze({ open: false, data: null });

// Suspense fallback for a lazily-loaded dialog. Shown ONLY on a cold open —
// when the dialog's chunk isn't cached yet because idle-prefetch hasn't run.
// A dim backdrop appears instantly so the tap reads as "opening…" instead of
// a blank frame; the real dialog (with its own backdrop + open animation)
// replaces it the moment the chunk resolves. Warm opens never hit this.
const DIALOG_FALLBACK = (
    <div style={{ position: "fixed", inset: 0, background: "rgba(0,0,0,0.5)", zIndex: 1300 }} />
);


// ╔══════════════════════════════════════════════════════════════════════╗
// ║  1. STYLES                                                          ║
// ╚══════════════════════════════════════════════════════════════════════╝

const styles = theme => ({
    mainTab: {
        animation: `$slideInFromTop 300ms ${EASE} 0ms`,
        "@global": {
            "@keyframes slideInFromTop": {
                "0%": { transform: "translateY(-96px)", filter: "opacity(0)" },
                "100%": { transform: "translateY(0px)", filter: "opacity(1)" },
            },
        },
        backgroundColor: "#101010",
        "& .MuiTab-textColorPrimary.Mui-selected": { backgroundColor: "transparent" },
        "& .MuiTab-textColorPrimary.Mui-selected .MuiTab-wrapper": { color: "#101010 !important" },
        "& .MuiTab-fullWidth": {
            backgroundColor: "transparent", color: "#989898",
            transition: `all 225ms ${EASE} 0ms`, borderRadius: "21px",
        },
        "& .MuiTab-fullWidth:hover": { backgroundColor: "rgba(255,255,255,0.06)" },
        "& span.MuiTabs-indicator": {
            zIndex: "-1", height: "48px", backgroundColor: "#c7c7c7",
            borderRadius: "21px", transform: "scale3d(0.875, 0.75, 1)",
        },
        margin: "21px 16px", width: "calc(100% - 32px)", borderRadius: "21px",
        position: "absolute", top: 0, left: 0, zIndex: 1,
        transition: `transform 225ms ${EASE} 75ms`,
    },
    mainFab: {
        animation: `$slideInFromBottom 300ms ${EASE} 0ms`,
        "@global": {
            "@keyframes slideInFromBottom": {
                "0%": { transform: "translateY(160px)", filter: "opacity(0)" },
                "100%": { transform: "translateY(0px)", filter: "opacity(1)" },
            },
        },
        // env() lifts the FAB above the Android gesture nav bar when Chrome
        // draws edge-to-edge (Android 15+); resolves to 0px everywhere else.
        position: "fixed", right: 16, bottom: "calc(16px + env(safe-area-inset-bottom, 0px))",
        transition: `transform 225ms ${EASE} 75ms`,
        "& .MuiButtonBase-root": {
            borderRadius: "32px", background: "#f6f6f6", transform: "scale(1)",
            animationName: "$bounce-feed", animationTimingFunction: EASE,
            animationDuration: "3.2s", animationFillMode: "both",
            animationDelay: "1s", animationIterationCount: "infinite",
            boxShadow: "0 0 8px #ffffff88, 0 0 16px #ffffffcc",
            "@global": {
                // transform only: the compositor runs it. Animating the glow
                // (boxShadow) repainted the button on every frame, forever.
                "@keyframes bounce-feed": {
                    "0%": { transform: "scale(1)" },
                    "3%": { transform: "scale(1.05)" },
                    "6%": { transform: "scale(0.975)" },
                    "9%": { transform: "scale(1)" },
                },
            },
            transition: `background 225ms ${EASE} 75ms`,
            "& .MuiTouchRipple-root": {
                filter: "opacity(1)",
                "& .MuiTouchRipple-child": {
                    backgroundImage: `radial-gradient(circle at 50% 50%,
                        magenta 0%, blue 20%, cyan 40%, green 60%, yellow 80%, red 100%)`,
                },
            },
        },
        "& .MuiButtonBase-root:hover": {
            background: "#ffffff", boxShadow: "0 0 8px #ffffff88, 0 0 16px #ffffffcc",
        },
        "& .MuiTouchRipple-child": { backgroundImage: RAINBOW_RIPPLE },
        "& .MuiFab-extended": { padding: "0 24px", height: 64, fontSize: "1.125rem" },
        "& .MuiFab-extended .MuiSvgIcon-root": { fontSize: "1.75rem" },
    },
    masonry: {
        overflow: "hidden overlay !important", contain: "style layout",
        "& > .ReactVirtualized__Masonry": {
            // No will-change: scroll-position: Chrome composites scrollers anyway.
            zIndex: 0, position: "absolute", margin: 0, scrollBehavior: "smooth",
            overscrollBehavior: "none",
            contentVisibility: "auto", boxSizing: "content-box !important",
            touchAction: "pan-y", overflow: "hidden overlay !important",
            padding: "86px 12px 32px 16px", contain: "style layout size",
            "& > .ReactVirtualized__Masonry__innerScrollContainer": {
                top: "auto !important", left: "auto !important",
                overflow: "initial !important", position: "absolute !important",
                paddingBottom: "160px", boxSizing: "content-box",
                contain: "style layout size",
                // Cell wrappers only. On every div it made each element of
                // every card a stacking context, which can promote extra
                // layers where they overlap the positioned cells.
                "& > div": { contain: "style layout" },
            },
        },
    },
});


// ╔══════════════════════════════════════════════════════════════════════╗
// ║  2. PURE HELPERS                                                    ║
// ╚══════════════════════════════════════════════════════════════════════╝

const SORT_METHODS = ['created', 'hot', 'trending', 'promoted'];

// ── The Promoted listing ───────────────────────────────────────────────
// The fourth sort lists the posts PXS was burned for (utils/promotion), by
// what was burned, for as long as they await their payout. Two things set
// it apart from the other three on this page: its cards say what was burned
// for them — the figure that ranks them — and it can be genuinely empty.

// Whether a list key ("feed|promoted|tag", see cacheKeyFor) names it.
const isPromotedListKey = (key) => typeof key === 'string' && key.split('|')[1] === 'promoted';

// What fetchAndEnrichPosts answers when the listing could NOT BE READ: no
// rows, like an empty listing, so every caller carries on as before — and
// loadPage tells the two apart by identity. Only an empty listing that was
// read may be shown as "nothing is promoted right now".
const ROWS_NOT_READ = Object.freeze([]);

// Fingerprint of a list's promoted totals. A reload that returns the same
// posts in the same order with new totals still has to be committed.
const promotedSignature = (cards) => {
    let s = '';
    for (const c of (cards || [])) s += promotedMillisOf(c) + ';';
    return s;
};

// ImageMeasurer accessors — hoisted so they're referentially stable across
// renders. Inline `item => item.image` lambdas handed ImageMeasurer a fresh
// prop identity on every render (every 380 ms scroll tick included), defeating
// any shallow-compare bail-out inside it.
const GET_ITEM_IMAGE = (item) => item.image;
const GET_ITEM_ID = (item) => item.id;

// ── Blur-aware sibling walk (dialog prev/next) ─────────────────────────
// PaperCard owns the "is this card blurred" truth (author/server NSFW flag
// OR the on-device detector's cached verdict, honoured only while the
// user's "show NSFW" toggle is off). The dialog's prev/next must skip
// exactly those cards, and an arrow only renders when this walk can land
// somewhere.
const isSamePost = (p, cur) => !!p && !!cur
    && p.permlink === cur.permlink
    && (p.author?.username || p.author) === (cur.author?.username || cur.author);

// First index after `from` (exclusive) in direction `dir` (+1/-1) whose
// artwork is NOT blurred on its card; -1 when the walk exhausts the list.
// `getPost` adapts the entry shape (Masonry's {item,size} vs plain post
// objects) — the card id equals the post id (GET_ITEM_ID feeds the
// measurer), so the detector cache is keyed the same either way.
// The Masonry's entries also hold the discovery cards threaded between the
// posts (see withDiscovery in the component): not posts, so never a sibling.
const findNavigableIndex = (list, from, dir, nsfwEnabled, getPost) => {
    for (let i = from + dir; i >= 0 && i < list.length; i += dir) {
        const p = getPost ? getPost(list[i]) : list[i];
        if (p && !isDiscoveryCard(p) && !isArtworkBlurred(p, p.id, nsfwEnabled)) return i;
    }
    return -1;
};

// Sorting-tab faces — hoisted vnodes (same rationale as the accessors above).
// Mobile keeps the bare icons; desktop pairs each icon with a text label so
// the tabs say what they sort by. Order mirrors SORT_METHODS.
//
// Only the ICONS can be hoisted to module scope: they carry no text. The
// labelled faces used to live here too, which froze them in whichever locale
// was live when this chunk was parsed — switching language in Settings left
// the tabs reading the old one until a full reload, and the first-visit tour
// (which names these four tabs in its copy) would then disagree with them.
// They are built per-render inside the component instead, memoised on the
// resolved strings so identity still stays stable across scroll ticks.
const LABEL_ROW = { display: "inline-flex", alignItems: "center" };
const LABEL_TEXT = { marginLeft: 8 };
const SORT_TAB_ICONS = [<NewBox />, <Fire />, <TrendingUp />, <MonetizationOnRounded />];

// Initial value for the Masonry key-mapper ref, before ImageMeasurer has
// handed over its first `itemsWithSizes` (see renderMasonry in the component).
const EMPTY_ITEMS = [];

// Two lists of Masonry entries holding the very same entries, in the same
// order (withDiscovery keeps its previous output then).
const sameEntries = (a, b) => {
    if (!a || !b || a.length !== b.length) return false;
    for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) return false;
    return true;
};

// ── Page chrome, isolated from the feed render ─────────────────────────
// The sort tabs used to be inlined in Feed's JSX with a fresh `style` object
// each render. Feed re-renders on every scroll tick (useMasonryGrid's 500 ms
// poll), so every tick re-rendered MUI's <Tabs>, whose indicator effect has
// no dependency list — a pair of forced layouts (getBoundingClientRect) per
// tick, right after the Masonry's DOM patch. This takes primitives / stable
// references only and builds its style object inside, so a tick on which
// `hidden` didn't flip costs it nothing at all. (The create FAB is the
// shared <CreateFab>, built the same way — FeedPersonal renders it too.)
//
// Each tab is a link to the address its click writes (utils/link): `hrefs[i]`
// is sortPath() for that sort. Ctrl/Cmd+click, the middle button and the
// browser's menu open the sort in another tab; a plain click is onChange,
// exactly as before (the feed swaps in place and the entry is replaced).
const sortTabLink = (hrefs, i) => (hrefs && hrefs[i]
    ? { component: "a", href: hrefs[i], "data-nav": "", draggable: false }
    : null);

const SortTabs = memo(function SortTabs({ className, hidden, value, isMobile, labels, hrefs, onChange }) {
    const style = useMemo(() => ({ transform: `translateY(${hidden ? -72 : 0}px)` }), [hidden]);
    // The click rule of a link: a modified click is the browser's.
    const handleChange = useMemo(() => linkClick(onChange), [onChange]);
    return (
        <Tabs
            style={style}
            className={className}
            value={value}
            variant="fullWidth"
            indicatorColor="primary"
            textColor="primary"
            onChange={handleChange}
            fullwidth={true}
            data-tour="feed-tabs"
        >
            <Tab {...sortTabLink(hrefs, 0)} icon={isMobile ? SORT_TAB_ICONS[0] : undefined} label={isMobile ? undefined : labels[0]} />
            <Tab {...sortTabLink(hrefs, 1)} icon={isMobile ? SORT_TAB_ICONS[1] : undefined} label={isMobile ? undefined : labels[1]} />
            <Tab {...sortTabLink(hrefs, 2)} icon={isMobile ? SORT_TAB_ICONS[2] : undefined} label={isMobile ? undefined : labels[2]} />
            <Tab {...sortTabLink(hrefs, 3)} icon={isMobile ? SORT_TAB_ICONS[3] : undefined} label={isMobile ? undefined : labels[3]} />
        </Tabs>
    );
});

// The sort a feed address names. An address without one — a post deep-link,
// which cold-mounts this page — opens the listing beneath the post in the
// sort the reader is browsing: trending until they pick another
// (utils/feedSort), where it used to be created.
const parseSortFromPathname = (pathname) => {
    const match = (pathname || '').match(/^\/(created|hot|trending|promoted)(?:\/|$)/);
    return Math.max(0, SORT_METHODS.indexOf(match ? match[1] : getFeedSort()));
};

// The tag a feed address names, with the feed route's characters (PAGE_ROUTES:
// [a-z0-9-]). Digits were missing, so "/trending/web3" read as no tag at all
// and showed the untagged feed.
const parseTagFromPathname = (pathname) => {
    const match = (pathname || '').match(/^\/(?:created|hot|trending|promoted)\/([a-z0-9\-]+)(?:\/|$)/);
    return match ? match[1] : '';
};

// The address of sort `sortIndex` for the tag `pathname` shows ("/hot/gaming/",
// or "/hot/" without one): what a sort tab's click writes, and what the tab
// prints as its href — one builder, so the two cannot differ.
const sortPath = (sortIndex, pathname) => {
    const tag = parseTagFromPathname(pathname);
    const sortName = SORT_METHODS[sortIndex] || 'created';
    return tag ? `/${sortName}/${tag}/` : `/${sortName}/`;
};

const resolveDisplayName = (account, fallback) => {
    const dn = account._profile && account._profile.display_name;
    return (typeof dn === 'string' && dn.trim()) || account.name || fallback || '';
};

const parsePayoutValue = (raw) => parseFloat((raw || '0').replace(/[^0-9.\-]/g, '')) || 0;

// ── Parsed-metadata cache ───────────────────────────────────────────────
// json_metadata is consulted by several consumers per post (NSFW resolution
// here, the deleted flag, hydration) and AGAIN in phase 2 of the two-phase
// enrichment, which re-maps the SAME raw post objects to patch avatars in.
// Parsing a multi-KB string 3-6× per card is pure repeated main-thread work
// on every load and refetch. One WeakMap-cached parse per raw post object;
// an edited post arrives as a NEW object from the node, so staleness is
// impossible, and the map holds no reference once the post is dropped.
const JSON_META_CACHE = new WeakMap();
const getJsonMeta = (post) => {
    if (!post || typeof post !== 'object') return {};
    const raw = post.json_metadata;
    if (!raw) return {};
    if (typeof raw !== 'string') return raw;
    let meta = JSON_META_CACHE.get(post);
    if (meta === undefined) {
        // `|| {}` also absorbs a valid-JSON `null` payload, which the old
        // per-call parses handed straight to `.tags` readers.
        try { meta = JSON.parse(raw) || {}; } catch { meta = {}; }
        JSON_META_CACHE.set(post, meta);
    }
    return meta;
};

// ── NSFW resolution ─────────────────────────────────────────────────────
// A post can declare NSFW two ways: as the literal "nsfw" tag in its tags
// array, or as a top-level boolean property in json_metadata
// (e.g. { nsfw: true }). The feed pipeline only flattens the tags array,
// so consumers must consult both signals or NSFW posts using the metadata
// property slip through unblurred. Tag matching is case-insensitive
// because third-party clients don't always normalize.
const isNsfwPost = (post) => {
    const tags = post?._tags || [];
    if (tags.some(t => typeof t === 'string' && t.toLowerCase() === 'nsfw')) return true;
    const meta = getJsonMeta(post);
    if (meta && (meta.nsfw === true || meta.nsfw === 'true' || meta.nsfw === 1)) return true;
    const metaTags = (meta && Array.isArray(meta.tags)) ? meta.tags : [];
    return metaTags.some(t => typeof t === 'string' && t.toLowerCase() === 'nsfw');
};

// Soft-deleted content: the author re-broadcast the post with meta.deleted
// set via the edit flow. The flag lives ONLY in metadata — never as a tag,
// so deleted posts can't be enumerated through a browsable tag page. Posts
// with votes can never be hard-deleted on chain, so this is the platform's
// delete semantics — every listing filters it out unconditionally. The tag
// checks below are a defensive fallback only.
// isDeletedPost now lives in utils/constants. Feed, FeedPersonal, Profile and
// Community each carried a byte-identical private copy, and the two full-view
// dialogs need the same predicate against the enriched card shape. One
// definition, no drift.

// ── Content hydration for direct-URL (orphan) posts ────────────────────
// getContent from the chain returns a raw discussion; the feed pipeline
// normally populates derived fields (_images, _tags, _summary,
// _content_type) during enrichPostsList. For a single orphan fetch we
// replicate that here so the card renders consistently with feed posts.
const hydrateContent = (content) => {
    if (content._images && content._tags) return content;
    const meta = getJsonMeta(content);
    if (!content._images) {
        const body = content.body || '', imgs = [];
        let m; const re1 = /<img[^>]+src=["']([^"']+)["'][^>]*>/gi;
        while ((m = re1.exec(body)) !== null) imgs.push({ src: m[1], alt: '', is_base64: m[1].startsWith('data:'), index: imgs.length });
        if (!imgs.length) { const re2 = /!\[([^\]]*)\]\(([^)]+)\)/g; while ((m = re2.exec(body)) !== null) imgs.push({ src: m[2], alt: m[1]||'', is_base64: m[2].startsWith('data:'), index: imgs.length }); }
        if (!imgs.length) (meta.image||[]).forEach((src, i) => { if (src) imgs.push({ src, alt: '', is_base64: src.startsWith('data:'), index: i }); });
        content._images = imgs;
    }
    if (!content._tags) content._tags = meta.tags || [];
    if (!content._description_html && !content._summary) {
        const s = (content.body||'').replace(/<img[^>]*>/gi,'').replace(/!\[[^\]]*\]\([^)]+\)/g,'').replace(/<[^>]+>/g,'').trim();
        if (s.length) content._summary = s.length > 300 ? s.slice(0,300)+'…' : s;
    }
    if (!content._content_type) content._content_type = 'pixel_art';
    return content;
};

const enrichPostForCard = (post, account, voterProfiles) => {
    const pendingPayout = parsePayoutValue(post.pending_payout_value);
    const totalPayout = parsePayoutValue(post.total_payout_value);
    const curatorPayout = parsePayoutValue(post.curator_payout_value);
    const payout = pendingPayout > 0 ? pendingPayout : totalPayout + curatorPayout;

    const tags = post._tags || [];
    const images = post._images || [];
    const firstImage = images[0] ?? null;
    const imageSrc = firstImage ? (typeof firstImage === 'string' ? firstImage : firstImage.src) : null;
    const activeVotes = post.active_votes || [];

    return {
        id: post._entity_id || post.id || `${post.author}_${post.permlink}`,
        author: {
            // The chain author is the source of truth. A sanitized account
            // entity can come back keyed by `_entity_id` with no top-level
            // `name` (buildMaps already tolerates that) — falling through to
            // '' here silently broke every consumer that reads
            // `author.username`, including the load-more cursor below.
            username: account.name || account._entity_id || post.author || '',
            name: resolveDisplayName(account, post.author),
            image: account.image || account._profile?.profile_image || '',
        },
        title: post.root_title || post.title || '',
        image: imageSrc,
        date: post.created ? new Date(post.created).getTime() : Date.now(),
        payout: `$${payout.toFixed(2)}`,
        // Count by vote sign (rshares/percent), never by `weight`: the curation
        // weight is always >= 0, so it cannot distinguish a downvote from an
        // upvote. `net_votes` is ups - downs, not an upvote count either.
        upVotesNumber: countUpvotes(activeVotes),
        downVotesNumber: countDownvotes(activeVotes),
        active_votes: activeVotes,
        // Post-level rshares as the chain saw them — lets the card price its
        // own pending vote on the fund's reward curve (useVotePayoutEstimate).
        net_rshares: post.net_rshares != null ? String(post.net_rshares) : '0',
        // Who shares the author reward ([{ account, weight }], basis points):
        // REWARD_BENEFICIARY on everything published from the app, other front
        // ends' on theirs. The payout tooltip (PayoutSankey) splits the
        // creators' part with them; without this field it showed the author
        // at 100 %. The other card builders (FeedPersonal, Profile,
        // utils/blogCard) carry it the same way.
        beneficiaries: Array.isArray(post.beneficiaries) ? post.beneficiaries : [],
        _voter_profiles: voterProfiles || {},
        nsfw: isNsfwPost(post),
        deleted: isDeletedPost(post),
        tags,
        permlink: post.permlink || '',
        category: post.category || '',
        _content_type: post._content_type || 'pixel_art',
        _description_html: post._description_html || '',
        _summary: post._summary || '',
        json_metadata: post.json_metadata || '',
        children: post.children ?? 0,
        commentsNumber: post.children ?? 0,
        // What was burned for the post and when it is paid out: the
        // "Promoted · …" line of the Promoted listing, the card menu's
        // "Promote" (utils/promotion). The other card builders carry them
        // the same way.
        ...promotionFieldsOf(post),
        // Whether the post is minted as an NFT (utils/nft): the card's
        // "Is a NFT" pill, the menu's "Mint NFTs", the dialog's NFTs tab.
        ...nftFieldsOf(post),
        // When the post was last edited (utils/postHistory): the menu's
        // "Edit History" and the dialog's "Edited" mark. The other card
        // builders carry it the same way.
        ...historyFieldsOf(post),
    };
};

// Fetch a single post by author/permlink and return an enriched post card
// object, or null if unreachable. Used when the user deep-links to a post
// that isn't in the currently loaded feed (e.g. an older post, a post from
// a different tag). Returns null on any failure so callers degrade silently.
// Sentinel telling a failed content read apart from an empty one. A rejected
// getContent is a transient condition (node down, timeout) and must NOT be
// reported to the user as a deletion.
const CONTENT_READ_FAILED = Symbol('content_read_failed');

// Returns one of:
//   • an enriched post-card object — hydrated post (soft-deleted ones carry
//     `deleted: true` straight out of enrichPostForCard)
//   • a `_deleted` marker — the post is gone from the chain but its author
//     exists, so the link was plausibly valid and the post was deleted
//   • null — nothing we can resolve; the caller flips the stub to _notFound
const fetchOrphanPost = async (api, author, permlink) => {
    if (!api?.content?.getContent || !author || !permlink) return null;
    try {
        // Both inputs (author, permlink) are known up front, so the content
        // and the author-account reads are independent — run them in ONE
        // round-trip window instead of two. The account read carries its own
        // catch so a lookup failure still degrades to the stub account
        // (same fallback the serial version had) without failing the post.
        // The content read now carries its own catch too, so a node error
        // can't be mistaken for "this post no longer exists".
        const [content, accs] = await Promise.all([
            api.content.getContent(author, permlink).catch((e) => {
                console.warn('[Feed] getContent failed:', e && e.message);
                return CONTENT_READ_FAILED;
            }),
            api.accounts?.getAccounts?.([author]).catch(() => null) ?? null,
        ]);
        if (content === CONTENT_READ_FAILED) return null;

        let authorAccount = { name: author, _profile: {}, image: '' };
        let authorExists = false;
        if (Array.isArray(accs) && accs[0]) {
            const a = accs[0];
            a.image = a.image || a._profile?.profile_image || '';
            authorAccount = a;
            authorExists = true;
        }

        if (!content?.permlink) {
            // The chain answered, but with nothing. get_content returns the
            // same empty shell for a hard-deleted post (delete_comment, only
            // possible while a post has no votes and no replies) as for one
            // that never existed, so the two are indistinguishable from the
            // content read alone. Discriminate on the AUTHOR instead: if the
            // account exists the link was plausibly valid once and the post
            // is gone — report a deletion. If it doesn't, the URL is simply
            // wrong and the caller falls through to _notFound.
            if (!authorExists) return null;
            return {
                _deleted: true,
                _hard_deleted: true,
                permlink,
                author: {
                    username: author,
                    name: resolveDisplayName(authorAccount, author),
                    image: authorAccount.image || '',
                },
                _content_type: 'pixel_art',
            };
        }

        hydrateContent(content);
        return overlayPendingVote(enrichPostForCard(content, authorAccount, {}));
    } catch (e) {
        console.warn('[Feed] fetchOrphanPost failed:', e && e.message);
        return null;
    }
};

// onAvatars (optional): when provided, the function returns text-ready cards
// immediately (one round-trip sooner) and invokes onAvatars(enrichedWithAvatars)
// later, once author/voter accounts resolve. Omit it for the original
// single-phase behavior (used by pagination).
const fetchAndEnrichPosts = async (api, sort, tag, existingPosts, pagination, onAvatars) => {
    // Source selection:
    //  - sort='created': use the database API (client.database.getDiscussions)
    //    via api.tags.getDiscussionsByCreated. This returns posts ordered by
    //    head-block creation time, which is the right semantics for "latest"
    //    on the Feed and is what dpixa documents as the canonical path.
    //  - ranked sorts ('hot' / 'trending' / 'promoted'): rankings are computed
    //    by hivemind SQL and have no database-API equivalent, so we route
    //    through bridge get_ranked_posts (api.communities.getRankedPosts).
    //    A bridge fallback is also used if the database call fails or returns
    //    empty so a transient node hiccup doesn't blank the feed.
    const limit = 20;
    const dbQuery = {
        tag: tag || '',
        limit,
        ...(pagination?.start_author ? { start_author: pagination.start_author } : {}),
        ...(pagination?.start_permlink ? { start_permlink: pagination.start_permlink } : {}),
    };

    let posts = null;

    // Same id derivation as enrichPostForCard, so a raw page can be checked
    // against the already-enriched list before the account round-trip.
    const rawId = (p) => p._entity_id || p.id || `${p.author}_${p.permlink}`;
    const existingIds = existingPosts?.length ? new Set(existingPosts.map(p => p.id)) : null;
    // "Nothing past the cursor" — every row is already on screen (or the
    // page is just the cursor row itself).
    const hasNothingNew = (rows) =>
        !!existingIds && rows.length > 0 && rows.every(p => existingIds.has(rawId(p)));

    if (sort === 'created' && api?.tags?.getDiscussionsByCreated) {
        posts = await api.tags.getDiscussionsByCreated(dbQuery).catch(e => {
            console.warn('[Feed] database.getDiscussions(created) failed:', e.message);
            return null;
        });
    }

    // A paginated database page that contains nothing past the cursor means
    // the cursor was not honoured — a cached first page (the proxy's
    // _fetchDiscussionsWithCache) or start_author/start_permlink dropped from
    // the query. Left alone, loadMorePosts read that as "end of feed"
    // (setHasMore(false)) and pagination silently stopped after page one.
    // Treat it exactly like an empty page: fall through to the bridge with
    // the same cursor, and only conclude "end" if that comes back empty too.
    const staleDbPage = Array.isArray(posts) && pagination?.start_author && hasNothingNew(posts);
    if (staleDbPage) {
        console.warn('[Feed] database.getDiscussions(created) ignored the pagination cursor — retrying via bridge');
    }

    // `strict`: the bridge read throws where it would answer [] for a
    // listing it could not read, so "no rows" can be told from "not read"
    // (ROWS_NOT_READ). Nothing else changes for the callers: both are empty.
    let notRead = false;
    if (!Array.isArray(posts) || posts.length === 0 || staleDbPage) {
        const rankedOpts = {
            sort,
            tag: tag || null,
            limit,
            ...(pagination || {}),
            strict: true,
        };
        posts = await api.communities.getRankedPosts(rankedOpts).catch(e => {
            console.warn(`[Feed] getRankedPosts(${sort}) failed:`, e.message);
            notRead = true;
            return [];
        });
    }

    posts = Array.isArray(posts) ? posts : [];

    // Skip duplicate start post when paginating
    if (pagination?.start_author && posts.length > 0
        && posts[0].author === pagination.start_author
        && posts[0].permlink === pagination.start_permlink) {
        posts = posts.slice(1);
    }
    if (!posts.length) return notRead ? ROWS_NOT_READ : [];

    // Build the card list from a (possibly empty) account map. Dedup against
    // the existing list happens here so phase 1 and phase 2 agree on
    // membership/order — they differ ONLY in avatars.
    const buildEnriched = (accountsMap, voterProfiles) => {
        const enriched = posts.map(p => {
            const authorAcc = accountsMap[p.author] || { name: p.author || '', _profile: {} };
            return enrichPostForCard(p, authorAcc, voterProfiles);
        });
        if (existingIds) {
            return enriched.filter(p => !existingIds.has(p.id));
        }
        return enriched;
    };

    // Author names needed for avatars. Voters are no longer fetched here: the
    // page used to load the account of EVERY voter of every post (~150 per
    // 20-post page) and keep each avatar in the card list (0.75-2.25 MB per
    // page, kept again by viewCache), only for the voting list, which already
    // fetches the voters it is missing when it opens (VotingListModal).
    const collectNames = () => [...new Set(posts.map(p => p.author).filter(Boolean))];
    const buildMaps = (accs) => {
        const voterProfiles = {}, accountsMap = {};
        if (Array.isArray(accs)) {
            for (const a of accs) {
                if (!a) continue;
                const n = a.name || a._entity_id;
                if (n) {
                    const img = a._profile?.profile_image || '';
                    voterProfiles[n] = img; a.image = img; accountsMap[n] = a;
                }
            }
        }
        return { accountsMap, voterProfiles };
    };

    // ── Two-phase path (onAvatars provided, e.g. initial page load) ────────
    // Return the text-ready cards NOW — gated on the post fetch alone, one
    // round-trip sooner — and fetch the avatar accounts in the background,
    // handing the avatar-enriched list back through onAvatars. The names-only
    // card is the SAME shape the single-phase path falls back to when an
    // account lookup fails, so cards render identically minus the avatar image.
    if (onAvatars) {
        const uniqueNames = collectNames();
        if (uniqueNames.length > 0 && api?.accounts) {
            loadAvatars(api, uniqueNames)
                .then(accs => {
                    const { accountsMap, voterProfiles } = buildMaps(accs);
                    onAvatars(buildEnriched(accountsMap, voterProfiles));
                })
                .catch(() => {}); // avatars are non-critical; cards already shown
        }
        return buildEnriched({}, {});
    }

    // ── Single-phase path (pagination / callers wanting avatars inline) ────
    const uniqueNames = collectNames();
    let accountsMap = {}, voterProfiles = {};
    if (uniqueNames.length > 0 && api?.accounts) {
        const accs = await loadAvatars(api, uniqueNames);
        ({ accountsMap, voterProfiles } = buildMaps(accs));
    }
    return buildEnriched(accountsMap, voterProfiles);
};

// Optimistic vote application lives in utils/voteSync now (one copy for
// Feed / FeedPersonal / Community / Profile). Besides patching the card with a
// placeholder row it registers the vote as PENDING, so every later hydration
// of this post — cache-served return visit, revalidation, sort switch, the
// 6 s chain refresh — re-applies it until the chain actually shows it. That
// is what kept "disappearing" before: the vote lived only in React state.
const applyVoteToPost = (post, permlink, voter, weight) => applyOptimisticVote(post, permlink, voter, weight);


// ╔══════════════════════════════════════════════════════════════════════╗
// ║  4. HOOKS                                                           ║
// ╚══════════════════════════════════════════════════════════════════════╝

// ── useFeedData ────────────────────────────────────────────────────────
// `gridBridgeRef.current` is the page's grid (getScrollTop / scrollTo) — the
// grid is built after this hook (it needs loadMorePosts), so it is reached
// through a ref the page fills in during render.
const useFeedData = (api, pathname, gridBridgeRef) => {
    // Lazy initializer: the argument form re-ran the regex on EVERY render
    // (scroll ticks included) just to be discarded after mount.
    const [sorting, setSorting] = useState(() => parseSortFromPathname(pathname));
    const [posts, setPosts] = useState([]);
    // A post minted as an NFT from here (the card menu, or the post dialog's
    // NFTs tab): its card is restated at once, pill included.
    useMintedCards(api, setPosts);
    const [isLoading, setIsLoading] = useState(false);
    const [loadingMore, setLoadingMore] = useState(false);
    const [hasMore, setHasMore] = useState(true);
    // The logged-in account comes from one place (useActiveAccount) with a
    // newest-read-wins guard. It used to be written by loadPage AND by a
    // session listener, unordered: a page fetch that started before the
    // session was restored committed its stale `null` AFTER the listener had
    // set the real account, and the vote buttons stayed inert. The view
    // cache also replayed a stored loggedInUser — gone too.
    // `resolved` — false until the first real answer — is for the discovery
    // cards, one of which is about the reader (useFeedDiscovery).
    const { user: loggedInUser, resolved: accountResolved } = useActiveAccount(api);
    const [dataVersion, setDataVersion] = useState(0);
    // Bumped when a different listing — or the first one — is committed:
    // the page resets the masonry for it. A refresh of the listing on screen
    // doesn't move it; MasonryExtended re-flows just the rows that changed.
    const [layoutEpoch, setLayoutEpoch] = useState(0);

    const prevPathnameRef = useRef(pathname);
    const postsRef = useRef(posts); // shadow ref for infinite scroll closure
    postsRef.current = posts;

    // Live feed identity (sort index + listing pathname) for the event-driven
    // refetch effect below. That effect used to capture `pathname` directly —
    // but the pathname prop ALSO becomes the post URL while the PostDialog
    // overlay is open (Index feeds livePathname down), so a post_published
    // event landing then re-subscribed the listeners with currentTag = ''
    // and refetched loadPage(sorting, <postUrl>): on a tagged feed that
    // swapped the masonry to an untagged query beneath the dialog. This ref
    // only ever advances on a REAL feed-identity change (mount, the pathname
    // effect's non-post branch, a tab click), so the handlers always see the
    // listing the user is actually browsing — and the listeners re-subscribe
    // only when api/loadPage change instead of on every overlay open/close.
    const feedIdRef = useRef(null);
    if (feedIdRef.current === null) {
        feedIdRef.current = {
            sortIndex: parseSortFromPathname(pathname),
            path: isPostUrl(pathname) ? '' : pathname,
        };
    }

    // ── View cache (stale-while-revalidate) ────────────────────────────
    // Index.js tears the whole page down on cross-page navigation (keyed
    // Suspense), so without this every feed → profile → back round trip
    // refetched, re-enriched and re-measured everything from scratch and
    // dumped the user at the top. The module-level viewCache keeps the
    // last list per `feed|sort|tag` so the return paint is instant; the
    // network fetch below still runs and refreshes it.
    const cacheKeyRef = useRef("");
    const pendingScrollRef = useRef(0);
    const cacheKeyFor = (sortIndex, path) =>
        `feed|${SORT_METHODS[sortIndex] || 'created'}|${parseTagFromPathname(path) || ''}`;
    // Cache key the CURRENT `posts` list was loaded for. During a sort/tag
    // switch without a cache hit, cacheKeyRef already points at the new key
    // while `posts` still holds the old list; the mirror effect below uses
    // this to avoid writing that old list under the new key.
    const postsKeyRef = useRef("");
    // Whether that list was READ — false for the empty list a failed read
    // leaves. Moves with postsKeyRef, in the same commits: an empty list is
    // only "nothing is promoted right now" when the listing said so.
    const postsReadRef = useRef(false);
    // The debounced reload of the listing on screen, while the refetch
    // effect below is subscribed (it owns the timer).
    const scheduleRefetchRef = useRef(null);

    // Pathname changes
    useEffect(() => {
        const prev = prevPathnameRef.current;
        prevPathnameRef.current = pathname;
        if (prev === pathname) return;

        // A post URL is the overlay's business (usePostNavigation subscribes
        // to HISTORY directly). Opening / closing PostDialog (and in-dialog
        // next/prev navigation) only adds, swaps or removes a
        // `/@author/permlink` URL on top of the listing, and the listing must
        // be left alone: parseTagFromPathname can't even read the tag off a
        // post URL (`[a-z0-9\-]+` rejects the `@`, so `/trending/some-tag`
        // opening a post reads as untagged), and a reload there wiped scroll
        // position, the `hasMore` flag and any already-paginated pages, then
        // forced a full Masonry reset — and did it all again on close.
        if (isPostUrl(pathname)) return;

        // A listing URL: reload only when it names a different listing than
        // the one on screen (sort + tag, kept in feedIdRef). Closing the
        // dialog back onto the same listing stays a no-op, as before. A
        // listing reached FROM a post URL — a tag link inside PostDialog —
        // now loads: the old `isPostUrl(prev)` skip left the previous
        // listing on screen under the new URL.
        const newSorting = parseSortFromPathname(pathname);
        const cur = feedIdRef.current;
        if (cur && cur.sortIndex === newSorting
            && parseTagFromPathname(cur.path) === parseTagFromPathname(pathname)) return;

        // A different listing under the mounted page (a tag link, back /
        // forward between listings): bank the outgoing listing's offset and
        // start the new one at its top — what a tab click already does
        // (handleSortingChangeWithScroll). The new list used to re-pack under
        // the old offset, landing the reader mid-list (or on a clamped
        // bottom that set off load-more at once) of a listing they had just
        // opened. A cache-served list restores its own saved offset after.
        const bridge = gridBridgeRef && gridBridgeRef.current;
        if (bridge) {
            if (cacheKeyRef.current) viewCache.patch(cacheKeyRef.current, { scrollTop: bridge.getScrollTop() });
            bridge.scrollTo(0, 'instant'); // a jump, not a glide — see handleSortingChangeWithScroll
        }

        feedIdRef.current = { sortIndex: newSorting, path: pathname };
        setSorting(newSorting);
        loadPage(newSorting, pathname);
    }, [pathname]); // eslint-disable-line react-hooks/exhaustive-deps

    // Initial load. The 300 ms loading-bar tick is cancelled on unmount so a
    // quick page switch can't fire a stale progress update onto the next page.
    useEffect(() => {
        actions.trigger_page_render_complete();
        actions.trigger_loading_update(0);
        const loadingTimer = setTimeout(() => actions.trigger_loading_update(100), 300);
        loadPage(sorting, pathname);
        return () => clearTimeout(loadingTimer);
    }, []); // eslint-disable-line react-hooks/exhaustive-deps

    const loadPage = useCallback(async (sortIndex, path) => {
        if (!api?.initialized) {
            setTimeout(() => loadPage(sortIndex, path), 250);
            return;
        }

        const cacheKey = cacheKeyFor(sortIndex, path);
        const keyChanged = cacheKey !== cacheKeyRef.current;
        cacheKeyRef.current = cacheKey;
        // The first list committed for a new feed identity lays out from
        // scratch (layoutEpoch); later commits for it are re-flowed in place.
        let freshLayout = keyChanged || (postsRef.current || []).length === 0;

        // Serve the last known list for this feed identity instantly —
        // but only on a cold mount or a genuine sort/tag change. Event-
        // driven refetches of the SAME key keep the live list on screen
        // and just revalidate underneath (re-serving the stale entry
        // there would force a pointless Masonry reset).
        let servedFromCache = false;
        if (keyChanged || (postsRef.current || []).length === 0) {
            const cached = viewCache.get(cacheKey);
            if (cached?.posts?.length) {
                servedFromCache = true;
                pendingScrollRef.current = cached.scrollTop || 0;
                // A vote cast since this list was cached is re-applied from
                // the pending registry — the cached rows predate it.
                postsKeyRef.current = cacheKey;
                postsReadRef.current = true;
                setPosts(overlayPendingVotes(cached.posts));
                setDataVersion(v => v + 1);
                if (freshLayout) { setLayoutEpoch(e => e + 1); freshLayout = false; }
            }
        }
        setIsLoading(!servedFromCache);
        setLoadingMore(false);
        setHasMore(true);

        try {
            const sort = SORT_METHODS[sortIndex] || 'created';
            const tag = parseTagFromPathname(path);

            // The active account and the post page are independent reads — run
            // them concurrently rather than awaiting the account first, so the
            // post fetch starts immediately instead of one round-trip late
            // (the account lookup can touch the session/vault on a cold start).
            //
            // Single-phase: `enriched` here already carries author avatars
            // (onAvatars omitted → fetchAndEnrichPosts awaits getAccounts and
            // folds the profile images into the cards before returning). The
            // card therefore paints once, image and profile together, instead
            // of a names-only first pass followed by an avatar patch. Cost is
            // one extra round-trip, for the authors utils/avatarCache does not
            // hold yet; viewCache serves return visits instantly.
            const fetched = await fetchAndEnrichPosts(api, sort, tag, null, null, null);
            // A newer loadPage for another listing (tab click mid-fetch)
            // owns the screen now: don't paint this one over it.
            if (cacheKeyRef.current !== cacheKey) return fetched;
            // The listing could not be read (not: it is empty). Rows of this
            // very listing already on screen — a cache-served list, or the
            // one a refresh was meant to renew — are worth more than the
            // blank a failed read would leave: they stay.
            const wasRead = fetched !== ROWS_NOT_READ;
            if (!wasRead && postsKeyRef.current === cacheKey && (postsRef.current || []).length > 0) {
                setIsLoading(false);
                return postsRef.current;
            }
            // hivemind lags the head block by a block or two: a vote cast a
            // moment ago is not in `fetched` yet. The pending registry puts it
            // back (and drops the record once the chain does show it).
            const enriched = overlayPendingVotes(wasRead ? fetched : []);
            const replaced = postsSignature(enriched) !== postsSignature(postsRef.current);
            batch(() => {
                // Only commit when the content is genuinely new. A
                // cache-served list of the SAME membership is already on
                // screen with avatars, so keep it rather than repainting an
                // identical list. A new list for the feed already on screen
                // (a publish, edit or delete refetched) is re-flowed in place
                // by MasonryExtended; only a new feed identity bumps
                // layoutEpoch, the full reset.
                if (!servedFromCache || replaced) {
                    postsKeyRef.current = cacheKey;
                    postsReadRef.current = wasRead;
                    setPosts(enriched);
                    viewCache.set(cacheKey, { posts: enriched });
                    setDataVersion(v => v + 1);
                    if (freshLayout) setLayoutEpoch(e => e + 1);
                } else if (votesSignature(enriched) !== votesSignature(postsRef.current)
                    || (sort === 'promoted' && promotedSignature(enriched) !== promotedSignature(postsRef.current))
                    || !sameAuthors(enriched, postsRef.current)) {
                    // Same membership, fresher vote/payout data — a vote (ours
                    // or anyone's) landed since the cached list was stored.
                    // Commit it as is: card heights don't depend on votes.
                    // Previously this branch kept the stale cached rows, so a
                    // vote shown optimistically vanished on the next sort
                    // round-trip and never came back.
                    // The Promoted listing's totals likewise: more burned for
                    // a post that keeps its rank changes no height either. And
                    // an author's new name or picture, which is of one size.
                    postsKeyRef.current = cacheKey;
                    postsReadRef.current = wasRead;
                    setPosts(enriched);
                    viewCache.patch(cacheKey, { posts: enriched });
                }
                setIsLoading(false);
            });
            return enriched; // for initial post URL matching
        } catch (e) {
            console.error('[Feed] _update_page error:', e);
            setIsLoading(false);
            return [];
        }
    }, [api]);

    // ── Keep the view cache in step with vote patches ───────────────────
    // handleVoteChange (optimistic) and onVoteSynced (chain refresh) only
    // touch React state; without this the SWR entry kept the pre-vote rows
    // and served them straight back on the next sort round-trip. Guarded by
    // postsKeyRef so a list still belonging to the previous key is never
    // written under the key being switched to.
    useEffect(() => {
        if (!posts.length) return;
        const key = cacheKeyRef.current;
        if (!key || postsKeyRef.current !== key) return;
        viewCache.patch(key, { posts });
    }, [posts]);

    // ── Chain refresh after a vote ─────────────────────────────────────
    // useVoteSync listens for `vote_done` (any surface — card, PostDialog),
    // registers the vote as pending and, VOTE_REFRESH_DELAY_MS (6 s: the
    // vote's block plus one for the indexer) later, re-reads the post with
    // getContent. The refreshed rows carry the REAL rshares and
    // pending_payout_value, replacing the optimistic placeholder and the
    // estimated payout on the card. Retries while the vote isn't visible yet.
    const onVoteSynced = useCallback(({ content }) => {
        setPosts(prev => mergeFreshVoteDataInto(prev, content));
    }, []);
    useVoteSync(api, onVoteSynced);

    // Glue for the component: hand over a cached scroll offset exactly
    // once, and let unmount / sort-switch persist the live offset back.
    const consumePendingScrollRestore = useCallback(() => {
        const top = pendingScrollRef.current;
        pendingScrollRef.current = 0;
        return top;
    }, []);

    const saveScrollPosition = useCallback((top) => {
        viewCache.patch(cacheKeyRef.current, { scrollTop: top });
    }, []);

    // ── Refresh on new content ─────────────────────────────────────────
    // The API fires `post_published` after a successful top-level comment
    // broadcast and `content_deleted` after a delete_comment. The feed must
    // show the new post (or remove the deleted one) without the user having
    // to reload. We only react when the published post belongs in this feed:
    // - No tag filter active → any new post is relevant (it lands in /created/).
    // - Tag filter active → only refresh if the published post's parent_permlink
    //   matches the current tag (community tag), OR if its tags include the
    //   current tag. This prevents an unrelated portal-1 post from forcing a
    //   refetch on a /created/portal-7/ feed.
    //
    // A second-guard debounce coalesces back-to-back broadcasts (the editor
    // often follows up `comment` with `comment_options`) into a single
    // refetch. Three-second timeout matches the typical chain confirmation
    // window so the refetch sees the new content in the bridge index.
    //
    // Sort + tag are read from feedIdRef at EVENT time rather than captured
    // here — see the ref's comment: the captured pathname was the post URL
    // whenever the overlay was open, which made a tagged feed refetch as an
    // untagged one. Subscribes once per api/loadPage instead of on every
    // pathname change (each overlay open/close used to tear down and re-add
    // the three listeners).
    useEffect(() => {
        if (!api?.eventEmitter) return;

        let refetchTimer = null;
        const scheduleRefetch = () => {
            if (refetchTimer) clearTimeout(refetchTimer);
            refetchTimer = setTimeout(() => {
                refetchTimer = null;
                const { sortIndex, path } = feedIdRef.current;
                loadPage(sortIndex, path);
            }, 5500);
        };
        // Also for a promotion sent from this page (handlePostPromoted).
        scheduleRefetchRef.current = scheduleRefetch;

        const isRelevantToFeed = (payload) => {
            const currentTag = parseTagFromPathname(feedIdRef.current.path);
            if (!currentTag) return true;
            if (payload?.parentPermlink === currentTag) return true;
            const tags = payload?.jsonMetadata?.tags;
            if (Array.isArray(tags) && tags.some(t => typeof t === 'string' && t.toLowerCase() === currentTag)) {
                return true;
            }
            return false;
        };

        const onPostPublished = (payload) => {
            if (isRelevantToFeed(payload)) scheduleRefetch();
        };
        // Deleted content is only known by author+permlink, not by tag. If the
        // deleted post is in the current view, it'll vanish on next refetch;
        // if it isn't, the refetch is a tiny wasted query — acceptable cost
        // for not having to track deletes per-tag.
        const onContentDeleted = (payload) => {
            const exists = (postsRef.current || []).some(
                p => p.permlink === payload?.permlink
                    && (p.author?.username || p.author) === payload?.author
            );
            if (exists) scheduleRefetch();
        };

        // Edits reuse the deleted-content semantics: if the edited post is in
        // view (title/tags/nsfw changed, or it just gained the `deleted` tag),
        // refetch so the cards and the deleted-filter reflect the new state.
        const onContentUpdated = (payload) => {
            const exists = (postsRef.current || []).some(
                p => p.permlink === payload?.permlink
                    && (p.author?.username || p.author) === payload?.author
            );
            const turnedDeleted = payload?.jsonMetadata?.deleted === true;
            if (exists || turnedDeleted) scheduleRefetch();
        };

        api.eventEmitter.on('post_published', onPostPublished);
        api.eventEmitter.on('content_deleted', onContentDeleted);
        api.eventEmitter.on('content_updated', onContentUpdated);
        return () => {
            if (refetchTimer) clearTimeout(refetchTimer);
            if (scheduleRefetchRef.current === scheduleRefetch) scheduleRefetchRef.current = null;
            api.eventEmitter.off('post_published', onPostPublished);
            api.eventEmitter.off('content_deleted', onContentDeleted);
            api.eventEmitter.off('content_updated', onContentUpdated);
        };
    }, [api, loadPage]);

    // (Session changes — login, unlock, account switch — are followed by
    // useActiveAccount above. The post list is viewer-independent, so they
    // need no refetch: the cards only re-derive which vote is "mine".)

    const loadMorePosts = useCallback(async () => {
        const currentPosts = postsRef.current;
        if (loadingMore || isLoading || !hasMore || !currentPosts?.length || !api?.initialized) return;

        // Cursor = the last card. `author` is the enriched {username,…}
        // object; the old `last.author?.username || last.author` fell
        // through to that OBJECT whenever username was '' (see
        // enrichPostForCard), so the node got `start_author: [object]`
        // and pagination died silently. Only ever hand it a string.
        const last = currentPosts[currentPosts.length - 1];
        const startAuthor = typeof last.author === 'string'
            ? last.author
            : (last.author?.username || '');
        const startPermlink = last.permlink || '';
        if (!startAuthor || !startPermlink) {
            console.warn('[Feed] load-more: last card has no usable cursor', { startAuthor, startPermlink });
            return;
        }

        setLoadingMore(true);
        try {
            // Feed identity from feedIdRef, not the pathname prop: with the
            // post overlay open the prop is the post URL, whose tag parses
            // as '' — paginating a tagged feed then appended untagged rows.
            const { sortIndex, path } = feedIdRef.current;
            const sort = SORT_METHODS[sortIndex] || 'created';
            const tag = parseTagFromPathname(path);
            const newPosts = overlayPendingVotes(await fetchAndEnrichPosts(api, sort, tag, currentPosts, {
                start_author: startAuthor, start_permlink: startPermlink,
            }));
            if (newPosts.length > 0) {
                setPosts(prev => [...prev, ...newPosts]);
                // Mirror the append into the view cache (patch keeps the
                // original fetch timestamp — pagination doesn't make the
                // entry fresher) so a return visit restores the full
                // scrolled-through list, not just page one.
                viewCache.patch(cacheKeyRef.current, { posts: [...currentPosts, ...newPosts] });
            } else {
                console.info(`[Feed] load-more: no rows past @${startAuthor}/${startPermlink} — end of ${sort} feed`);
                setHasMore(false);
            }
        } catch (e) {
            console.warn('[Feed] _load_more_posts failed:', e.message);
        }
        setLoadingMore(false);
    }, [api, loadingMore, isLoading, hasMore]);

    const handleSortingChange = useCallback((e, newSorting) => {
        if (sorting === newSorting) return;

        const newPath = sortPath(newSorting, pathname);

        // Drive state + fetch directly. Don't rely on a history → parent →
        // pathname-prop round trip: if the parent doesn't re-render Feed on
        // HISTORY.replace, the tab silently becomes unreachable. The Tabs
        // indicator also moves immediately this way, even before the URL
        // change has propagated.
        feedIdRef.current = { sortIndex: newSorting, path: newPath };
        setSorting(newSorting);
        loadPage(newSorting, newPath);

        // Pre-set the ref so the pathname-change effect skips a redundant
        // loadPage when the parent eventually re-renders us with newPath.
        // Then update the URL for shareability + back-button.
        prevPathnameRef.current = newPath;
        HISTORY.replace(newPath);
    }, [sorting, pathname, loadPage]);

    const handleVoteChange = useCallback((permlink, voter, weight) => {
        setPosts(prev => prev.map(p => applyVoteToPost(p, permlink, voter, weight)));
    }, []);

    // A promotion sent from this page (PromotePostDialog → onPromoted). The
    // dialog has recorded the burn (rememberPromotion), so the post's total
    // is known here before the indexer has it: restate the card — a new
    // object, so the memoized card repaints its "Promoted · …" line — and,
    // in the Promoted listing, read the listing again once the indexer has
    // caught up: the burn may have moved the post up, or brought it in.
    const handlePostPromoted = useCallback((card) => {
        if (!card) return;
        setPosts(prev => {
            let hit = false;
            const next = prev.map(p => {
                if (p.id !== card.id) return p;
                const restated = withKnownPromotion(p);
                if (restated !== p) hit = true;
                return restated;
            });
            return hit ? next : prev;
        });
        if (SORT_METHODS[feedIdRef.current.sortIndex] === 'promoted' && scheduleRefetchRef.current) {
            scheduleRefetchRef.current();
        }
    }, []);

    // Pull-to-refresh: revalidate the listing on screen (same feed identity,
    // so no masonry reset — MasonryExtended re-flows what changed). Resolves
    // once the fetch has landed, which is what the spinner waits for.
    const refresh = useCallback(() => {
        const { sortIndex, path } = feedIdRef.current;
        return loadPage(sortIndex, path);
    }, [loadPage]);

    // A post deleted from this page, once its exit animation has played:
    // flagged the way a soft delete is, so the visible list drops it and
    // the view cache (mirror effect above) keeps it dropped.
    const markPostDeleted = useCallback((id) => {
        setPosts(prev => {
            let hit = false;
            const next = prev.map(p => {
                if (p.id !== id || p.deleted) return p;
                hit = true;
                return { ...p, deleted: true };
            });
            return hit ? next : prev;
        });
    }, []);

    return {
        sorting, posts, isLoading, loadingMore, loggedInUser, accountResolved, dataVersion, layoutEpoch,
        // The listing `posts` was loaded for ("feed|trending|gaming"), '' before
        // the first one. It only moves together with a setPosts (see
        // postsKeyRef), so reading the ref while rendering is in step with
        // the list — unlike the pathname prop, which is the post's address
        // while the overlay is open.
        listKey: postsKeyRef.current,
        // Whether that listing was read (false: the empty list a failed read
        // leaves) — in step with the list the same way.
        listRead: postsReadRef.current,
        // Whether it is also the listing the reader asked for last. False
        // from a tab click (or a tag link) until that listing's own rows are
        // committed: the rows of the previous one stay on screen meanwhile.
        listCurrent: postsKeyRef.current !== "" && postsKeyRef.current === cacheKeyRef.current,
        handleSortingChange, handleVoteChange, handlePostPromoted, loadMorePosts, markPostDeleted, refresh,
        consumePendingScrollRestore, saveScrollPosition,
    };
};

// ── Grid configuration (shared hook in ../hooks/useMasonryGrid) ───────
// Module-level so the option functions stay referentially stable across
// renders (the hook treats them as static).
//
// Two columns hold down to a 600 px window (was 768): with the mobile
// layout's 32 px side gutters and the 16 px spacer that still leaves a
// ≥ 260 px column at the low end, wide enough for a pixel-art card; only
// narrower phones fall back to the single column.
const FEED_COLUMN_COUNT = (width) => {
    if (width >= 1920) return 4;
    if (width >= 1280) return 3;
    if (width >= 600) return 2;
    return 1;
};

// Scroll-driven chrome: the two flags this page reads off the scroll
// position. The grid hook keeps the position in refs and re-renders the
// page only when one of these flips (see the note in useMasonryGrid).
const FEED_CHROME = (scrollTop, scrollY) => ({
    hideTab: scrollY < 0 && scrollTop > 72,
    hideFab: scrollY > 0 && scrollTop > 512,
});

const useFeedGrid = ({ windowWidth, windowHeight, isMobile, overscanByPixels, artworkAheadPx, loadMoreThreshold, loadMorePosts, loadingMore }) => {
    const core = useMasonryGrid({
        windowWidth, windowHeight, isMobile, overscanByPixels, artworkAheadPx,
        loadMoreThreshold, loadMorePosts, loadingMore,
        getColumnCount: FEED_COLUMN_COUNT,
        fallbackColumnWidth: 356,
        defaultHeight: 600,
        deriveChrome: FEED_CHROME,
    });

    // Page layout derived from the viewport — Feed-specific, so it lives
    // here rather than in the shared hook.
    const pageWidth = isMobile ? windowWidth - 32 : windowWidth - 284 - 28;
    const postListHeight = windowHeight - (isMobile ? 64 : 96);
    const { hideTab, hideFab } = core.chrome;

    return { ...core, pageWidth, postListHeight, hideTab, hideFab };
};

// ── usePostNavigation (Feed-specific: uses itemsWithSizes) ─────────────
const usePostNavigation = ({ api, posts, masonryRef, scrollToIndex, scrollTo, setSelectedPostIndex, fallbackUrl, nsfwEnabled }) => {
    const [artworkOpen, setArtworkOpen] = useState(false);
    const [currentPost, setCurrentPost] = useState({});
    const [originRect, setOriginRect] = useState(null);
    const [createDialogOpen, setCreateDialogOpen] = useState(false);
    // `isOrphan` = the open post wasn't found in `posts` and was fetched
    // on-demand. The feed grid has no neighbours for it, so prev/next must
    // be unavailable (surfaced as undefined props so the dialog can hide
    // or disable its arrows).
    const [isOrphan, setIsOrphan] = useState(false);
    const historyDepthRef = useRef(0);
    const postClosedAtRef = useRef(0);
    // One-shot guard for the cold-entry history seed (see the URL effect).
    const seededRef = useRef(false);

    // Refs mirroring props/state so the URL listener can read fresh values
    // without re-subscribing on every change (which would drop events).
    const postsRef = useRef(posts);
    useEffect(() => { postsRef.current = posts; }, [posts]);
    const currentPostRef = useRef(currentPost);
    useEffect(() => { currentPostRef.current = currentPost; }, [currentPost]);

    // Keep the OPEN post in step with the live list. Its card object is
    // replaced when a vote is applied (applyVoteToPost → placeholder row) and
    // again when the 6 s chain refresh lands (mergeFreshVoteDataInto → real
    // rshares + payout). PostDialog reads votes and payout from props.data, so
    // without this it kept showing the snapshot taken at open time — payout
    // frozen, voter list without the new vote. Identity check only: the
    // dialog keys its heavy work on the post id and treats a same-id data
    // swap as a vote resync.
    useEffect(() => {
        if (!artworkOpen) return;
        const cur = currentPostRef.current;
        if (!cur || !cur.permlink) return;
        const live = (posts || []).find(p => isSamePost(p, cur));
        if (live && live !== cur) setCurrentPost(live);
    }, [posts, artworkOpen]);
    const apiRef = useRef(api);
    useEffect(() => { apiRef.current = api; }, [api]);
    // Track the in-flight orphan fetch so a newer URL change can invalidate
    // an older one (prevents a stale fetch from overwriting the visible
    // post if the user navigates again before the first fetch resolves).
    const orphanFetchTokenRef = useRef(0);

    // ── URL-driven open/close/swap ─────────────────────────────────────
    // Single source of truth: the URL decides whether the dialog is open and
    // which post it shows. This handles (a) direct URL entry, (b) browser
    // back/forward between posts and non-post URLs, (c) post-to-post URL
    // transitions from in-dialog links, and (d) closePost's HISTORY.go(-1).
    // It's idempotent — calling openPost/closePost also triggers this path
    // via their HISTORY.push, so state updates converge regardless of who
    // caused the URL change.
    //
    // API-readiness handling lives inside the orphan-fetch dispatch (a
    // setTimeout polling loop), not in this effect's deps. The PixaProxyAPI
    // instance is constructed once and mutated in place — same reference
    // before and after `initialize()` resolves — and Profile/Feed/Community
    // are wrapped in `memo`, so React's shallow prop compare suppresses the
    // re-render even when Index rebuilds the page element on apiReady. The
    // existing codebase pattern (loadPage / loadProfile / loadCommunity) is
    // a setTimeout polling loop on `api?.initialized`; we adopt the same.
    useEffect(() => {
        // ── Cold-entry seed: native-app Back behaviour ───────────────────
        // If we mounted directly on a post URL (a shared link, or a refresh
        // while a post was open) there is no feed entry beneath the overlay
        // for Back to land on — Back would leave the site, and closePost has
        // nothing to pop. Seat the feed beneath the post: rewrite the current
        // entry to the feed identity, then re-push the post on top. Now Back
        // (and closePost) returns to the feed and dismisses the overlay, just
        // like a mobile app. Same-page only — `fallbackUrl` is this page's own
        // listing URL (the post URL minus its /@author/permlink suffix), so it
        // never hands off to another page, and the pathname-reload guard
        // (isPostUrl(prev)) absorbs the two synchronous URL writes.
        if (!seededRef.current) {
            seededRef.current = true;
            const seedPath = HISTORY.location.pathname;
            const seedHash = HISTORY.location.hash || "";
            const seedBack = fallbackUrl;
            if (isPostUrl(seedPath) && historyDepthRef.current === 0
                && seedBack && !isPostUrl(seedBack)) {
                HISTORY.replace(seedBack);
                HISTORY.push(seedPath + seedHash);
                historyDepthRef.current = 1;
            }
        }
        const syncFromUrl = (pathname) => {
            const parsed = parsePostUrl(pathname);
            if (!parsed) {
                // Leaving post-URL space — tear down the dialog if it's open.
                orphanFetchTokenRef.current += 1; // invalidate any in-flight fetch
                setArtworkOpen(prev => {
                    if (!prev) return prev;
                    setCurrentPost({});
                    setIsOrphan(false);
                    historyDepthRef.current = 0;
                    return false;
                });
                return;
            }
            const cur = currentPostRef.current;
            const sameUrl =
                cur && cur.permlink === parsed.permlink
                && (cur.author?.username || cur.author) === parsed.author;
            // Bail early ONLY if the dialog already shows fully-hydrated
            // content for this URL. A pending stub (_loading) or a failed
            // fetch (_notFound) for the same URL must fall through so a
            // newly-ready api can retry — that's the cold-entry path.
            if (sameUrl && !cur._loading && !cur._notFound) return;
            // postsRef holds the UNFILTERED batch — the `!p.deleted` filter is
            // applied at render, in the visible-posts memo — so a soft-deleted
            // post still in the loaded batch is matched here and handed to the
            // dialog directly. That's fine: the dialog reads `deleted` off the
            // card and renders the "deleted by its author" state. (Community.js
            // filters inside its enrichment instead, so there the deleted post
            // always falls through to the orphan fetch below.)
            const match = (postsRef.current || []).find(p =>
                p.permlink === parsed.permlink && p.author?.username === parsed.author
            );
            if (match) {
                setIsOrphan(false);
                setCurrentPost(match);
                setArtworkOpen(true);
                return;
            }
            // No match in the current feed — fetch on demand so deep-links
            // to arbitrary posts still work. Open the dialog *immediately*
            // with a stub built from the URL so the transition isn't gated
            // on the network round-trip; the dialog renders its loading
            // state from _loading until the fetch resolves and hydrates the
            // real content. If the fetch fails we surface _notFound rather
            // than silently swallowing the navigation and stranding the
            // user on a bare page.
            const token = ++orphanFetchTokenRef.current;
            setIsOrphan(true);
            // Only install the stub when we don't already have one for this
            // URL — re-installing it on every api change would flicker the
            // dialog back to the loading state when we already had a stub.
            if (!sameUrl) {
                setCurrentPost({
                    author: { username: parsed.author },
                    permlink: parsed.permlink,
                    _loading: true,
                });
                setArtworkOpen(true);
            } else if (cur._notFound) {
                // Coming off a failed attempt — flip the stub back to loading
                // so the dialog shows the spinner during the retry instead of
                // staying in the "not found" UI while the new fetch is in flight.
                setCurrentPost({
                    author: { username: parsed.author },
                    permlink: parsed.permlink,
                    _loading: true,
                });
            }
            // Dispatch the orphan fetch via a small polling loop that waits
            // for `apiRef.current?.initialized` to flip true. This matches the
            // pattern `loadPage` (and `loadProfile`, `loadCommunity`) use for
            // the same problem: the PixaProxyAPI instance is constructed once
            // and mutated in place (its `initialized` boolean flips after
            // `initialize()` resolves), so the `api` prop reference doesn't
            // change. React lifecycle hooks can't catch the mutation, and
            // Feed is wrapped in `memo` so even Index's apiReady-rebuild
            // dispatching a new page element doesn't trigger a Feed re-
            // render when the api reference and other props are unchanged
            // (the memo shallow-compare passes). Polling sidesteps all of
            // that and works regardless of whether/when React re-renders.
            // The token guard inside still discards stale fetches if the URL
            // changes mid-poll.
            let tries = 0;
            const attemptFetch = async () => {
                // Discard if a newer navigation invalidated this fetch — saves
                // a pointless poll tick and prevents the eventual fetch from
                // racing a newer one.
                if (token !== orphanFetchTokenRef.current) return;
                const apiNow = apiRef.current;
                if (!apiNow?.initialized || !apiNow?.content?.getContent) {
                    // Give up after ~10 s (40 × 250 ms) so a permanently-broken
                    // api doesn't keep the timer chain alive for hours. The
                    // dialog falls back to its _notFound UI in that case.
                    if (++tries > 40) {
                        setCurrentPost(prev => ({ ...prev, _loading: false, _notFound: true }));
                        return;
                    }
                    setTimeout(attemptFetch, 250);
                    return;
                }
                const enriched = await fetchOrphanPost(apiNow, parsed.author, parsed.permlink);
                if (token !== orphanFetchTokenRef.current) return;
                if (!enriched) {
                    setCurrentPost(prev => ({ ...prev, _loading: false, _notFound: true }));
                    return;
                }
                setCurrentPost(enriched);
            };
            attemptFetch();
        };
        // Initial sync on mount and on every `posts` change. We don't depend
        // on `api` here — readiness is handled by the polling loop inside the
        // orphan-fetch dispatch, not by re-running the effect.
        syncFromUrl(HISTORY.location.pathname);
        const unlisten = HISTORY.listen(h => syncFromUrl(h.location.pathname));
        return unlisten;
    }, [posts]);

    // ── Keyboard navigation (2D grid) ──────────────────────────────────
    useEffect(() => {
        // Captured via ref to avoid stale closure on selectedPostIndex
        let selectedIdx = 0;
        const unsubIdx = { current: null };

        const handleKeydown = (event) => {
            if (postClosedAtRef.current + 300 > Date.now()) return;

            const masonry = masonryRef.current;
            if (!masonry?.props?.itemsWithSizes) return;
            const items = masonry.props.itemsWithSizes;
            const colCount = masonry.props.cellPositioner?._columnCount || 1;

            const colIdx = selectedIdx % colCount;
            const rowIdx = (selectedIdx - colIdx) / colCount;
            let newCol = colIdx, newRow = rowIdx;

            switch (event.keyCode) {
                case 40: newRow += 1; event.preventDefault(); break;
                case 38: newRow -= 1; event.preventDefault(); break;
                case 37: newCol -= 1; break;
                case 39: newCol += 1; break;
                default: return;
            }

            // We don't have xyByIndex here; use simple index math
            let newIdx = newRow * colCount + newCol;
            newIdx = Math.max(0, Math.min(items.length - 1, newIdx));

            if (newIdx !== selectedIdx) {
                selectedIdx = newIdx;
                setSelectedPostIndex?.(newIdx);
            }
        };

        document.addEventListener("keydown", handleKeydown);
        return () => document.removeEventListener("keydown", handleKeydown);
    }, [masonryRef, setSelectedPostIndex]);

    // ── Open / Close ───────────────────────────────────────────────────
    // Push the post URL (optionally suffixed with a "#…" drawer-tab hash)
    // and seat the dialog. The hash must ride the SAME history entry as the
    // post URL: PostDialog adopts HISTORY.location.hash when its `open`/
    // `data` props land, and the cold-entry seed above re-pushes pathname +
    // hash together, so appending it here is the whole contract (same shape
    // as Community's pushAndOpen).
    const pushAndOpen = useCallback((data, rect, hash) => {
        const postUrl = buildPostUrl(data);
        if (postUrl) HISTORY.push(hash ? postUrl + hash : postUrl);
        // Invalidate any in-flight orphan fetch — a card click is never an
        // orphan by definition (data came from the feed grid).
        orphanFetchTokenRef.current += 1;
        setIsOrphan(false);
        setArtworkOpen(true);
        setCurrentPost(data);
        setOriginRect(rect || null);
        historyDepthRef.current = 1;
    }, []);

    // Plain open — card title / image click.
    const openPost = useCallback((data, rect) => pushAndOpen(data, rect), [pushAndOpen]);

    // Comment-button open — same navigation, but the pushed URL carries the
    // "#replies" tab hash so PostDialog opens straight on the comments. Same
    // deep-link scheme as Profile's comment/reply links ("#replies&focus=
    // <b64>" pins one reply; the bare hash just selects the tab).
    const openPostComments = useCallback(
        (data, rect) => pushAndOpen(data, rect, POST_DRAWER_TAB_HASHES[1]),
        [pushAndOpen],
    );

    const closePost = useCallback(() => {
        const depth = historyDepthRef.current;
        setArtworkOpen(false);
        setCurrentPost({});
        setOriginRect(null);
        setIsOrphan(false);
        postClosedAtRef.current = Date.now();
        historyDepthRef.current = 0;

        if (!isPostUrl(HISTORY.location.pathname)) return;
        if (depth > 0) HISTORY.go(-depth);
            // depth === 0 means the dialog was opened straight from the URL
            // (deep-link/refresh, or a back→forward re-open) rather than via
            // openPost, so there's no tracked entry to rewind. REPLACE the post
            // URL with the fallback instead of pushing on top of it — pushing
            // would leave the post URL sitting behind us in history, and the very
            // next browser Back would land on it and re-open the dialog. Replace
        // swaps it out entirely, so Back goes to whatever preceded the post.
        else HISTORY.replace(fallbackUrl || BROWSE_PATH);
    }, [fallbackUrl]);

    // Counter-bump for PostDialog's drawer-hash push (mobile-only, when the
    // user opens the drawer). The drawer push adds an entry on top of the
    // post-URL push, so closePost has to pop that extra step too. (Sibling
    // arrow-nav, by contrast, uses replace and does NOT bump the counter —
    // it's a lateral swap, not a new level.)
    const onDrawerPush = useCallback(() => {
        historyDepthRef.current += 1;
    }, []);

    // Mirror image: when goBack pops the drawer push, decrement so closePost
    // doesn't over-pop on a subsequent close.
    const onDrawerPop = useCallback(() => {
        if (historyDepthRef.current > 0) historyDepthRef.current -= 1;
    }, []);

    // ── Next / Previous (uses itemsWithSizes from Masonry) ─────────────
    const navigatePost = useCallback((direction) => {
        const masonry = masonryRef.current;
        if (!masonry?.props?.itemsWithSizes?.length) return false;

        const items = masonry.props.itemsWithSizes;
        const currentIndex = items.findIndex(({ item }) => isSamePost(item, currentPost));

        // Walk past artworks whose card is blurred (author NSFW flag or
        // on-device verdict while the "show NSFW" toggle is off) — the
        // dialog must never land on a blurred artwork. Returning `false`
        // (no clean sibling left in that direction) tells the dialog to
        // bounce the current artwork back instead of dead-ending; the
        // arrow is normally hidden already (canGoNext/canGoPrev below run
        // the same walk), so this only covers the race where a detector
        // verdict landed after the last render.
        const newIndex = findNavigableIndex(items, currentIndex, direction, nsfwEnabled, (e) => e.item);
        if (newIndex === -1) return false;

        const { item } = items[newIndex];
        const postUrl = buildPostUrl(item);
        // Sibling navigation is a LATERAL swap, not a new history level: use
        // replace so the viewer stays exactly one entry deep. Back (and
        // closePost) then returns to the feed instead of walking back through
        // every sibling you arrowed past, and a deep-linked post you arrow
        // away from won't sit in the back stack waiting to re-open. (Mirrors
        // the dialog's own "use replace on a cross-pathname render" rule.)
        if (postUrl) HISTORY.replace(postUrl);
        setCurrentPost(item);
        setSelectedPostIndex?.(newIndex);
        scrollToIndex?.(newIndex);
        return true;
    }, [masonryRef, currentPost, scrollToIndex, setSelectedPostIndex, nsfwEnabled]);

    const nextPost = useCallback(() => navigatePost(1), [navigatePost]);
    const previousPost = useCallback(() => navigatePost(-1), [navigatePost]);

    // ── Arrow availability ─────────────────────────────────────────────
    // Runs the SAME blur-skipping walk navigatePost performs, but over
    // `posts` (the filtered array the masonry measures, in identical
    // order) so it can run during render. A direction with no clean
    // sibling surfaces its callback as `undefined` — the convention the
    // orphan case already uses — and the dialog unmounts that arrow.
    // Detector verdicts landing between renders are caught at click time
    // by navigatePost's own walk (which then returns false).
    const canGoNext = useMemo(() => {
        if (!artworkOpen || isOrphan) return false;
        const list = posts || [];
        if (!list.length) return false;
        const ci = list.findIndex((p) => isSamePost(p, currentPost));
        return findNavigableIndex(list, ci, 1, nsfwEnabled) !== -1;
    }, [artworkOpen, isOrphan, posts, currentPost, nsfwEnabled]);

    const canGoPrev = useMemo(() => {
        if (!artworkOpen || isOrphan) return false;
        const list = posts || [];
        if (!list.length) return false;
        const ci = list.findIndex((p) => isSamePost(p, currentPost));
        return findNavigableIndex(list, ci, -1, nsfwEnabled) !== -1;
    }, [artworkOpen, isOrphan, posts, currentPost, nsfwEnabled]);

    // ── Reverse-hero target (PostDialog close) ─────────────────────────
    // Resolve the LIVE on-screen rect of the card canvas backing the open
    // post (cards stamp data-artwork-id — see PaperCard). Sibling
    // navigation keeps the masonry scrolled to the current artwork, so
    // when the card is rendered it sits at (or near) the viewport.
    // Virtualized-away, filtered-out or orphaned posts yield null, as do
    // rects fully outside the viewport (overscan cells) — flying the
    // artwork off-screen would read as a glitch, not a return — and the
    // dialog then falls back to its plain fade-out close.
    const getReturnRect = useCallback(() => {
        const cur = currentPostRef.current;
        const id = cur && cur.id;
        if (id == null) return null;
        let el = null;
        try {
            el = document.querySelector(`canvas[data-artwork-id="${CSS.escape(String(id))}"]`);
        } catch (e) { return null; }
        if (!el || !el.isConnected) return null;
        const r = el.getBoundingClientRect();
        if (!r.width || !r.height) return null;
        const vw = window.innerWidth || 0, vh = window.innerHeight || 0;
        if (r.bottom < 0 || r.top > vh || r.right < 0 || r.left > vw) return null;
        return r;
    }, []);

    // When the dialog is showing an orphan (deep-linked post not in the
    // loaded feed), there are no siblings to navigate to — surface the
    // arrows as undefined so the dialog can hide or disable them. The same
    // convention now covers an exhausted direction: nothing but blurred
    // cards (or the list edge) left that way → undefined → no arrow.
    //
    // Stable return identity: re-allocate only when a field actually changes.
    // This object was previously a fresh literal every render, so every
    // downstream hook keyed on `postNav` (the cell renderer, dialog props)
    // recomputed on every parent render — scroll ticks included. Memoizing
    // lets those bail when nothing here moved. setCreateDialogOpen is a
    // stable useState setter, so it's intentionally not a dep.
    return useMemo(() => ({
        artworkOpen, currentPost, originRect, isOrphan,
        createDialogOpen, setCreateDialogOpen,
        openPost, openPostComments, closePost, onDrawerPush, onDrawerPop, getReturnRect,
        nextPost: (isOrphan || !canGoNext) ? undefined : nextPost,
        previousPost: (isOrphan || !canGoPrev) ? undefined : previousPost,
    }), [artworkOpen, currentPost, originRect, isOrphan, createDialogOpen,
        openPost, openPostComments, closePost, onDrawerPush, onDrawerPop, getReturnRect,
        nextPost, previousPost, canGoNext, canGoPrev]);
};


// ╔══════════════════════════════════════════════════════════════════════╗
// ║  5. MAIN COMPONENT                                                  ║
// ╚══════════════════════════════════════════════════════════════════════╝

const Feed = ({ classes, settings, pathname, api }) => {
    useLanguage();
    const { windowWidth, windowHeight, isMobile, overscanByPixels, artworkAheadPx, loadMoreThreshold } = useWindowDimensions();

    // Resolved every render (four cheap catalogue lookups); the vnodes rebuild
    // only when a label actually changes, so <Tabs> keeps a stable child
    // identity between renders exactly as the old module-scope array did.
    const newerLabel = t("words.newer");
    const hottestLabel = t("words.hottest");
    const trendingLabel = t("words.trending");
    const promotedLabel = t("words.promoted");
    const sortTabLabels = useMemo(() => [
        <span style={LABEL_ROW}><NewBox /><span style={LABEL_TEXT}>{newerLabel}</span></span>,
        <span style={LABEL_ROW}><Fire /><span style={LABEL_TEXT}>{hottestLabel}</span></span>,
        <span style={LABEL_ROW}><TrendingUp /><span style={LABEL_TEXT}>{trendingLabel}</span></span>,
        <span style={LABEL_ROW}><MonetizationOnRounded /><span style={LABEL_TEXT}>{promotedLabel}</span></span>,
    ], [newerLabel, hottestLabel, trendingLabel, promotedLabel]);
    const createLabel = t("words.create", { TUC: true });

    // The data hook reaches the grid's scroll position through this ref (the
    // grid is built after it), set right after useFeedGrid below.
    const gridBridgeRef = useRef(null);
    const {
        sorting, posts, loggedInUser, accountResolved, listKey, listRead, listCurrent, dataVersion, layoutEpoch,
        handleSortingChange, handleVoteChange, handlePostPromoted, loadMorePosts, loadingMore,
        consumePendingScrollRestore, saveScrollPosition, markPostDeleted, refresh,
    } = useFeedData(api, pathname, gridBridgeRef);

    // The Promoted listing is the one on screen: its cards say what was
    // burned for them. From listKey, which moves with the list — not from
    // the tab or the URL, which name the listing still being fetched.
    const promotedListing = isPromotedListKey(listKey);
    const promotedListingRef = useRef(promotedListing);
    promotedListingRef.current = promotedListing;

    // Delete animation (useCellExit): `exitingKeys` makes the masonry scale
    // the leaving card down and fade it out; `exitedKeys` keeps it out of
    // the list afterwards, whatever a lagging refetch still returns.
    const { exitingKeys, exitedKeys, exitCell } = useCellExit();

    // NSFW filtering: when the filter is ON (_nsfw_filter truthy) drop posts
    // flagged nsfw so they never enter the masonry. Blurring of shown posts is
    // handled by PaperCard via the separate _nsfw_enabled (blur) setting.
    const visiblePosts = useMemo(
        () => (posts || []).filter((p) => !p.deleted && !exitedKeys.has(p.id) && (!settings._nsfw_filter || !p.nsfw)),
        [posts, settings._nsfw_filter, exitedKeys]
    );

    // ── Discovery cards ────────────────────────────────────────────────
    // One special card for every 15 posts, at a random place between the
    // 5th and the 15th of them: artists who interacted with the reader or
    // just posted, trending categories, trending portals. The hook says
    // where each card goes (counted in visiblePosts) and what is on it;
    // withDiscovery, further down, threads them between the measured posts.
    // This page only: FeedPersonal, Community and Profile have none.
    const discovery = useFeedDiscovery({
        api,
        viewer: loggedInUser,
        viewerResolved: accountResolved,
        feedKey: listKey,
        postCount: visiblePosts.length,
    });

    const grid = useFeedGrid({
        windowWidth, windowHeight, isMobile, overscanByPixels, artworkAheadPx,
        loadMoreThreshold, loadMorePosts, loadingMore,
    });
    gridBridgeRef.current = grid;

    // Fallback URL when closing the post overlay with no browsable history
    // to step back into (e.g. the user landed here directly on the post URL).
    // Reflects the active sort + tag so closing drops you back onto the feed
    // you were logically browsing, not unconditionally `/created/`.
    const feedFallbackUrl = useMemo(() => {
        const sortName = SORT_METHODS[sorting] || 'created';
        const tag = parseTagFromPathname(pathname);
        return tag ? `/${sortName}/${tag}/` : `/${sortName}/`;
    }, [sorting, pathname]);

    const postNav = usePostNavigation({
        api,
        posts: visiblePosts,
        masonryRef: grid.masonryRef,
        scrollToIndex: grid.scrollToIndex,
        scrollTo: grid.scrollTo,
        setSelectedPostIndex: grid.setSelectedPostIndex,
        fallbackUrl: feedFallbackUrl,
        // Blur state feeds the prev/next walk + arrow availability: with
        // the "show NSFW" toggle on nothing is blurred, so nothing skips.
        nsfwEnabled: settings._nsfw_enabled,
    });

    // ── Local UI state ─────────────────────────────────────────────────
    const [menuCardXY, setMenuCardXY] = useState([]);
    const [menuCardData, setMenuCardData] = useState({});
    // Own-post management dialogs (opened from the card ⋮ menu)
    const [editPostData, setEditPostData] = useState(null);
    const [deletePostData, setDeletePostData] = useState(null);
    // "Promote" on a post's menu opens PromotePostDialog, which owns the
    // amount, the checks and the broadcast. Mounted on first use and kept;
    // the post stays in state past the close, so the dialog fades out on
    // what it was showing.
    const [promotePost, setPromotePost] = useState(PROMOTE_CLOSED);
    const onPromotePost = useCallback((data) => { setPromotePost({ open: true, data }); }, []);
    const closePromotePost = useCallback(() => { setPromotePost((s) => (s.open ? { open: false, data: s.data } : s)); }, []);
    // "Mint NFTs" on the menu of one's own artwork opens MintNftDialog, which
    // owns the form, the checks and the broadcast (hooks/useNftMint).
    const { onMintNft, mintNftDialog } = useMintNftDialog({ api, account: loggedInUser, fallback: DIALOG_FALLBACK });

    // Full masonry reset when another listing replaces the one on screen
    // (another sort or tag, a cache-served list): its rows share nothing
    // with the previous ones. Everything else — a refetch after a publish,
    // edit or delete, a vote, the NSFW filter flipping — is re-flowed in
    // place by MasonryExtended: only the rows past the first change move,
    // and nothing already measured is measured again. A layout effect (as
    // FeedPersonal's re-pack): the flush lands before the commit paints,
    // and before the passive scroll restore below.
    useLayoutEffect(() => {
        grid.resetMasonry();
    }, [layoutEpoch]); // eslint-disable-line react-hooks/exhaustive-deps

    // ── View-cache scroll persistence ───────────────────────────────────
    // Restore the saved offset when a cache-served list lands (runs on the
    // dataVersion bump; restoreScrollTop retries until the masonry has
    // measured enough height for the target to stick, and the consume-once
    // semantics make the no-cache bumps a no-op) …
    useEffect(() => {
        const pending = consumePendingScrollRestore();
        if (pending > 0) return grid.restoreScrollTop(pending);
    }, [dataVersion]); // eslint-disable-line react-hooks/exhaustive-deps

    // … and persist the live offset when the page unmounts (cross-page
    // navigation tears the whole subtree down — keyed Suspense in
    // Index.js). getScrollTop reads the container directly, so this is
    // safe in a cleanup where state would be stale.
    useEffect(() => () => {
        saveScrollPosition(grid.getScrollTop());
    }, []); // eslint-disable-line react-hooks/exhaustive-deps

    // The account resolved (login / unlock / switch while the feed is up):
    // re-render the mounted cells so every card gets the new `voter`.
    // cellRenderer already depends on loggedInUser; this makes sure the
    // virtualized Masonry actually calls it again for the cells on screen.
    useEffect(() => {
        const masonry = grid.masonryRef.current;
        if (masonry) masonry.forceUpdate();
    }, [loggedInUser]); // eslint-disable-line react-hooks/exhaustive-deps

    // Pull-to-refresh at the top of the grid (touch drag / wheel past top).
    const getScrollContainer = useCallback(
        () => (grid.masonryRef.current && grid.masonryRef.current._scrollingContainer) || null,
        [grid.masonryRef]
    );
    usePullToRefresh({
        getContainer: getScrollContainer,
        onRefresh: refresh,
        enabled: !postNav.artworkOpen && !postNav.createDialogOpen,
    });

    // Lighter re-render for incremental changes (infinite scroll append, vote
    // update, the discovery cards filling in).
    // @pixagram/virtualized's Masonry doesn't auto-update when cellCount changes.
    useEffect(() => {
        const masonry = grid.masonryRef.current;
        if (masonry) masonry.forceUpdate();
    }, [posts, discovery]);

    // Mount the (now-lazy) create dialog on first open and keep it mounted —
    // matching NewPost's original always-rendered wiring — while deferring its
    // chunk until the user actually opens it. The prefetch below warms the
    // chunk on idle so the first open is instant.
    const [newPostMounted, setNewPostMounted] = useState(false);
    useEffect(() => {
        if (postNav.createDialogOpen) setNewPostMounted(true);
    }, [postNav.createDialogOpen]);

    // Warm the create-dialog chunk on idle, but only for a logged-in user —
    // the only one who can post — so logged-out visitors never fetch it.
    // Skipped once the dialog is open (React.lazy is loading it anyway).
    useEffect(() => {
        if (postNav.createDialogOpen || !loggedInUser) return;
        const id = idle(() => { loadNewPost().catch(() => {}); });
        return () => cancelIdle(id);
    }, [postNav.createDialogOpen, loggedInUser]);

    // Mount the (now-lazy) post viewer on first open and keep it mounted so
    // close/reopen and in-dialog next/prev stay instant. On a deep-link entry
    // (cold-entry post URL — Index cold-mounts Feed for every non-community
    // post URL) artworkOpen is already true on the first effects pass, so this
    // mounts on the first commit while the orphan fetch runs in parallel.
    const [postDialogMounted, setPostDialogMounted] = useState(false);
    useEffect(() => {
        if (postNav.artworkOpen) setPostDialogMounted(true);
    }, [postNav.artworkOpen]);

    // Warm the post-viewer chunk on idle for EVERYONE (anyone can open a post),
    // so the open-from-card transition isn't gated on a cold chunk fetch.
    // Skipped once mounted (React.lazy is fetching it anyway).
    useEffect(() => {
        if (postDialogMounted) return;
        const id = idle(() => { loadPostDialog().catch(() => {}); });
        return () => cancelIdle(id);
    }, [postDialogMounted]);

    // Mount the (now-lazy) edit/delete dialogs on first use and keep them
    // mounted (both come from one chunk). Warmed on idle for logged-in users
    // only — they're the only ones who can edit or delete their own posts.
    const [ownPostDialogsMounted, setOwnPostDialogsMounted] = useState(false);
    useEffect(() => {
        if (editPostData || deletePostData) setOwnPostDialogsMounted(true);
    }, [editPostData, deletePostData]);
    useEffect(() => {
        if (ownPostDialogsMounted || !loggedInUser) return;
        const id = idle(() => { loadOwnPostDialogs().catch(() => {}); });
        return () => cancelIdle(id);
    }, [ownPostDialogsMounted, loggedInUser]);

    const locales = settings._selected_locales_code;

    // One address per sort tab, for SortTabs' hrefs: the very address
    // handleSortingChange writes for that tab (sortPath).
    const sortTabHrefs = useMemo(() => SORT_METHODS.map((_, i) => sortPath(i, pathname)), [pathname]);

    // ── Callbacks ──────────────────────────────────────────────────────
    const handleSortingChangeWithScroll = useCallback((e, value) => {
        // Bank the outgoing sort's offset (cacheKeyRef still points at it —
        // loadPage swaps the key synchronously right after) so tabbing back
        // restores position too.
        saveScrollPosition(grid.getScrollTop());
        // A new sort jumps to the top instead of the container's smooth
        // glide: its list replaces this one — on a cache hit within the same
        // render, while the glide would still be travelling, and then fight
        // the cached view's own offset restore. The current sort's tab keeps
        // the glide back to its top.
        grid.scrollTo(0, value !== sorting ? 'instant' : undefined);
        handleSortingChange(e, value);
        // Depend on the two stable grid functions, not the whole grid object
        // (whose identity changes with every chrome flip) — keeps the Tabs
        // onChange prop from churning while scrolling.
    }, [handleSortingChange, sorting, grid.getScrollTop, grid.scrollTo, saveScrollPosition]);

    const openCardMenu = useCallback((event, data) => {
        setMenuCardXY(Int32Array.of(event.x - 24, event.y - 24));
        setMenuCardData(data);
    }, []);
    const closeCardMenu = useCallback(() => {
        setMenuCardXY(Int32Array.of(0, 0));
        setMenuCardData({});
    }, []);

    // Stable create-dialog open/close: the previous inline `() =>
    // postNav.setCreateDialogOpen(true/false)` lambdas re-created both
    // closures every render (scroll ticks included), churning the FAB's and
    // NewPost's props. setCreateDialogOpen is a stable useState setter, so
    // both callbacks below are created exactly once.
    const openCreateDialog = useCallback(() => postNav.setCreateDialogOpen(true), [postNav.setCreateDialogOpen]);
    const closeCreateDialog = useCallback(() => postNav.setCreateDialogOpen(false), [postNav.setCreateDialogOpen]);

    // ── Delete animation ───────────────────────────────────────────────
    // A post deleted while this page is up — from the card menu's dialog,
    // or anywhere else that broadcasts it (the API's content_deleted, or a
    // content_updated carrying the `deleted` flag) — scales down and fades
    // out on the grid, then leaves the list, and the cards past it glide
    // into its place. The refetch the data hook schedules for the same
    // event confirms it later without moving anything.
    const visiblePostsRef = useRef(visiblePosts);
    visiblePostsRef.current = visiblePosts;
    const exitPost = useCallback((post) => {
        if (post && post.id != null) exitCell(post.id, markPostDeleted, DELETE_EXIT_DELAY_MS);
    }, [exitCell, markPostDeleted]);
    useEffect(() => {
        if (!api?.eventEmitter) return;
        const exitByRef = (payload) => {
            if (!payload?.permlink) return;
            exitPost((visiblePostsRef.current || []).find((p) => isSamePost(p, payload)));
        };
        const onContentDeleted = (payload) => exitByRef(payload);
        const onContentUpdated = (payload) => {
            if (payload?.jsonMetadata?.deleted === true) exitByRef(payload);
        };
        api.eventEmitter.on('content_deleted', onContentDeleted);
        api.eventEmitter.on('content_updated', onContentUpdated);
        return () => {
            api.eventEmitter.off('content_deleted', onContentDeleted);
            api.eventEmitter.off('content_updated', onContentUpdated);
        };
    }, [api, exitPost]);

    // ── Own-post management (card menu → page-level dialogs) ───────────
    // The post the delete dialog was opened for, kept past the dialog's
    // close for a success callback that arrives after it.
    const deleteTargetRef = useRef(null);
    const onEditPost = useCallback((data) => { setEditPostData(data); }, []);
    const onDeletePost = useCallback((data) => { deleteTargetRef.current = data; setDeletePostData(data); }, []);
    const closeEditPost = useCallback(() => { setEditPostData(null); }, []);
    const closeDeletePost = useCallback(() => { setDeletePostData(null); }, []);
    // The broadcast emits `content_updated`, which the listener above turns
    // into a debounced refetch — nothing else to do here.
    const handlePostEdited = useCallback(() => {}, []);
    // The broadcast's content event usually starts the exit first; this
    // covers a delete that reports success without one. It runs once either
    // way (useCellExit ignores a key it already has).
    const handlePostDeleted = useCallback((deleted) => {
        exitPost(deleted && deleted.id != null ? deleted : deleteTargetRef.current);
    }, [exitPost]);

    // Sync vote into currently open post
    const onVoteChange = useCallback((permlink, voter, weight) => {
        handleVoteChange(permlink, voter, weight);
    }, [handleVoteChange]);

    // ── Cell renderer ──────────────────────────────────────────────────
    // Depend on the SPECIFIC grid fields the renderer reads, not the whole
    // `grid` object: the page rebuilds it on every render — every chrome
    // flip, and every scroll tick back when scrollTop/scrollY lived in it —
    // which used to re-create this renderer and hand MasonryExtended a new
    // cellRenderer prop each time. The fields below are all referentially
    // stable between layout changes.
    //
    // `posts` is deliberately NOT a dependency either: the renderer reads its
    // rows from parent.props.itemsWithSizes, and the forceUpdate effect on
    // [posts] above already re-runs it for appends and vote patches. Keying
    // it on `posts` handed MasonryExtended a new cellRenderer on every list
    // change for nothing.
    const {
        columnCount, columnWidth, trackElementPosition, cellMeasurerCache,
        selectedPostIndex, postListHeight, pageWidth,
    } = grid;
    const { openPost, openPostComments } = postNav;
    const cellRenderer = useCallback((data) => {
        const { index, key, parent, style, top: placedTop } = data;
        if (!parent?.props?.itemsWithSizes?.[index | 0]) return null;

        const { item, size } = parent.props.itemsWithSizes[index | 0];
        if (!size.height) return null;

        const colIdx = index % columnCount;
        const rowIdx = (index - colIdx) / columnCount;
        const imageHeight = Math.ceil(columnWidth * (size.height / size.width)) || 0;
        style.width = columnWidth;

        // Where the cell sits: the Masonry's `top` param (under useTransform
        // the style's `top` is 0 and the position is a transform). NaN on the
        // measurement pass, where the cell has no position yet — the tracker
        // ignores that, and the band below reads it as not visible.
        // `style.top` is the fallback for a Masonry build without the param.
        const top = placedTop !== undefined ? +placedTop : +style.top;
        trackElementPosition(index, top, +style.height, rowIdx, colIdx);

        // Artwork band — the card draws its artwork once it comes within
        // `artworkAheadPx` of the viewport, on either side (sticky: once
        // drawn, a card stays drawn). useWindowDimensions sizes the band
        // against the Masonry's mount window, so a card is always measured
        // and placed well before it is asked to draw. Viewport height comes
        // from the scroll container itself, NOT rootDimensions (the root div
        // has height≈0 because Masonry is position:absolute).
        const container = parent._scrollingContainer;
        const st = container ? container.scrollTop : 0;
        const viewH = container ? container.clientHeight : postListHeight;
        const bottom = top + (+style.height);
        const visible = artworkAheadPx + bottom > st && top < st + viewH + artworkAheadPx;
        cellMeasurerCache.visible_ids[size.id] = visible || (cellMeasurerCache.visible_ids[size.id] || false);

        // A discovery card: same cell, same band — its rows read their
        // pictures once it is `visible` — and its own component. Its height
        // is its layout's, so CellMeasurer measures it like any card.
        if (isDiscoveryCard(item)) {
            return (
                <CellMeasurer cache={cellMeasurerCache} index={index} key={key} parent={parent}>
                    <DiscoveryCard
                        data={item}
                        api={api}
                        locales={locales}
                        nsfw={settings._nsfw_enabled}
                        visible={cellMeasurerCache.visible_ids[size.id]}
                        key={size.id}
                        style={style}
                    />
                </CellMeasurer>
            );
        }

        return (
            <CellMeasurer cache={cellMeasurerCache} index={index} key={key} parent={parent}>
                <PaperCard
                    onOpen={openPost}
                    onCommentsClick={openPostComments}
                    locales={locales}
                    nsfw={settings._nsfw_enabled}
                    data={item}
                    renderer={settings._renderer}
                    mode={settings._mode}
                    onMenuClick={openCardMenu}
                    api={api}
                    voter={loggedInUser}
                    onVoteChange={onVoteChange}
                    selected={selectedPostIndex === index}
                    size={size}
                    visible={cellMeasurerCache.visible_ids[size.id]}
                    column_width={columnWidth}
                    image_height={imageHeight}
                    image_width={columnWidth}
                    id={size.id}
                    key={size.id}
                    rowIndex={rowIdx}
                    columnIndex={colIdx}
                    style={style}
                    showPromoted={promotedListing}
                />
            </CellMeasurer>
        );
    }, [columnCount, columnWidth, trackElementPosition, cellMeasurerCache,
        selectedPostIndex, postListHeight, artworkAheadPx, openPost, openPostComments,
        locales, settings, openCardMenu, api, loggedInUser, onVoteChange, promotedListing]);

    // ── Masonry render-prop ────────────────────────────────────────────
    // Two things here used to be fresh closures on every Feed render:
    //   • the Masonry `keyMapper` (`index => itemsWithSizes[index]…`), which
    //     alone was enough to fail MasonryExtended's shallow prop compare;
    //   • the ImageMeasurer render-prop itself, which fails ImageMeasurer's
    //     PureComponent compare — so it re-rendered, rebuilt (now: reused) its
    //     output, and re-rendered the Masonry — on every tick.
    // The key-mapper reads the latest `itemsWithSizes` through a ref that the
    // render-prop refreshes synchronously before the Masonry vnode is created,
    // so it is created once and never goes stale. The render-prop is memoized
    // on the grid fields it forwards — all of which only change on a layout
    // change, so it is stable across scroll ticks — and on the discovery
    // merge (withDiscovery), which follows the posts list like the measurer's
    // own `items`: a render that changes it re-renders the measurer anyway.
    //
    // No `scrollTop` prop: the Masonry is uncontrolled and tracks its own
    // scroll events (see the note in MasonryExtended).
    const itemsRef = useRef(EMPTY_ITEMS);
    const masonryKeyMapper = useCallback((index) => itemsRef.current[index]?.size?.id, []);
    // What each card's height depends on (paperCardLayoutKey): an edit that
    // changes it gets the card re-measured in place and the cards past it
    // re-flowed. Read through the same ref as the key-mapper. A discovery
    // card's is its row count (discoveryCardLayoutKey): it measures the same
    // as a placeholder and filled in. In the Promoted listing a card also
    // has its "Promoted · …" line (the same flag the card is handed).
    const masonryLayoutKey = useCallback((index) => {
        const entry = itemsRef.current[index];
        if (!entry) return undefined;
        return isDiscoveryCard(entry.item)
            ? discoveryCardLayoutKey(entry.item)
            : paperCardLayoutKey(entry, promotedListingRef.current);
    }, []);

    // ── Masonry entries: measured posts + discovery cards ──────────────
    // ImageMeasurer only knows the posts; this threads the discovery cards
    // in, each right after the post its slot names (`slots[k]`, counted from
    // 1 in visiblePosts — not in the measured list, whose rows arrive as
    // their images resolve: a card anchored there would slide every time a
    // slower image above it landed). A post the measurer has not sized yet
    // stays out, as it always has on this page, and takes its place before
    // the card when it is; MasonryExtended re-flows from there. A card never
    // leads the feed: it waits for a sized post before it.
    // The output keeps its identity while nothing changed, so the Masonry is
    // not handed a fresh itemsWithSizes for nothing; with no card to place
    // the measurer's own list passes through untouched. (Same idea as the
    // blog-card merge of FeedPersonal and Profile.)
    const mergeCacheRef = useRef({ sized: null, visible: null, discovery: null, out: null });
    const withDiscovery = useCallback((sized) => {
        if (!discovery) return sized;
        const cache = mergeCacheRef.current;
        if (cache.sized === sized && cache.visible === visiblePosts && cache.discovery === discovery) return cache.out;
        const byId = new Map();
        for (const entry of (sized || [])) {
            const id = entry && entry.size ? entry.size.id : undefined;
            if (id != null) byId.set(id, entry);
        }
        const { slots, cards } = discovery;
        const next = [];
        let k = 0;
        for (let i = 0; i < visiblePosts.length; i++) {
            const entry = byId.get(visiblePosts[i].id);
            if (entry) next.push(entry);
            // The card that follows post number i + 1, if any.
            while (k < slots.length && slots[k] <= i + 1) {
                if (slots[k] === i + 1 && cards[k] && next.length > 0) next.push(discoveryEntryOf(cards[k]));
                k++;
            }
        }
        const out = sameEntries(cache.out, next) ? cache.out : next;
        mergeCacheRef.current = { sized, visible: visiblePosts, discovery, out };
        return out;
    }, [visiblePosts, discovery]);
    // (overscanByPixels is the useWindowDimensions value already in scope —
    // the grid hook passes it through unchanged.)
    const { scrollingResetTimeInterval, cellPositioner, setMasonryElement, onRelayout } = grid;
    const renderMasonry = useCallback((measured) => {
        const itemsWithSizes = withDiscovery(measured);
        itemsRef.current = itemsWithSizes || EMPTY_ITEMS;
        return (
            <MasonryExtended
                key="masonry-extended-feed"
                scrollingResetTimeInterval={scrollingResetTimeInterval}
                height={postListHeight}
                cellCount={(itemsWithSizes || []).length | 0}
                itemsWithSizes={itemsWithSizes}
                keyMapper={masonryKeyMapper}
                cellLayoutKey={masonryLayoutKey}
                exitingKeys={exitingKeys}
                onRelayout={onRelayout}
                cellMeasurerCache={cellMeasurerCache}
                cellPositioner={cellPositioner}
                cellRenderer={cellRenderer}
                overscanByPixels={overscanByPixels}
                ref={setMasonryElement}
                width={pageWidth}
            />
        );
    }, [withDiscovery, scrollingResetTimeInterval, postListHeight, masonryKeyMapper, masonryLayoutKey,
        exitingKeys, onRelayout, cellMeasurerCache, cellPositioner, cellRenderer,
        overscanByPixels, setMasonryElement, pageWidth]);

    // ── Render ─────────────────────────────────────────────────────────
    return (
        <React.Fragment>
            <SortTabs
                className={classes.mainTab}
                hidden={grid.hideTab}
                value={sorting}
                isMobile={isMobile}
                labels={sortTabLabels}
                hrefs={sortTabHrefs}
                onChange={handleSortingChangeWithScroll}
            />

            <div ref={grid.setRootElement}>
                <ImageMeasurer
                    className={classes.masonry}
                    items={visiblePosts}
                    image={GET_ITEM_IMAGE}
                    keyMapper={GET_ITEM_ID}
                >
                    {renderMasonry}
                </ImageMeasurer>
            </div>

            {/* The Promoted listing, read and empty: nobody is burning PXS
                for a post right now. Says so, and where promoting starts.
                Not while another listing is on its way (listCurrent): the
                tab has moved on, and this would sit under its name. */}
            {promotedListing && listRead && listCurrent && visiblePosts.length === 0 && <PromotedEmptyState />}

            <CreateFab
                className={classes.mainFab}
                hidden={grid.hideFab}
                label={createLabel}
                onClick={openCreateDialog}
            />

            {/* `api`: the menu's Reblog entry reads and broadcasts through it. */}
            <PaperCardMenuOption xy={menuCardXY} data={menuCardData} onClose={closeCardMenu}
                                 api={api}
                                 viewer={loggedInUser} onEditPost={onEditPost} onDeletePost={onDeletePost}
                                 onPromotePost={onPromotePost} onMintNft={onMintNft} />

            {/* The one author hover card for every card on this page — the
                cards' <ProfileHoverAnchor>s only carry listeners. Renders
                nothing until a name is hovered; unmounts with the page. */}
            <ProfileHoverCardLayer />

            {ownPostDialogsMounted && (
                <React.Suspense fallback={DIALOG_FALLBACK}>
                    <LazyEditPostDialog
                        open={Boolean(editPostData)}
                        onClose={closeEditPost}
                        api={api}
                        account={loggedInUser}
                        data={editPostData || {}}
                        onUpdated={handlePostEdited}
                    />
                    <LazyDeletePostDialog
                        open={Boolean(deletePostData)}
                        onClose={closeDeletePost}
                        api={api}
                        data={deletePostData || {}}
                        onDeleted={handlePostDeleted}
                    />
                </React.Suspense>
            )}

            {/* Promote a post (card menu) — burns PXS for it */}
            {promotePost.data && (
                <React.Suspense fallback={DIALOG_FALLBACK}>
                    <LazyPromotePostDialog
                        open={promotePost.open}
                        onClose={closePromotePost}
                        api={api}
                        account={loggedInUser}
                        data={promotePost.data}
                        onPromoted={handlePostPromoted}
                    />
                </React.Suspense>
            )}

            {/* Mint one's own artwork as an NFT (card menu) */}
            {mintNftDialog}

            {newPostMounted && (
                <React.Suspense fallback={DIALOG_FALLBACK}>
                    <LazyNewPost
                        keepMounted={false}
                        open={postNav.createDialogOpen}
                        onClose={closeCreateDialog}
                        api={api}
                    />
                </React.Suspense>
            )}

            {postDialogMounted && (
                <React.Suspense fallback={DIALOG_FALLBACK}>
                    <LazyPostDialog
                        renderer={settings._renderer}
                        mode={settings._mode}
                        nsfw={settings._nsfw_enabled}
                        format={settings._format}
                        data={postNav.currentPost}
                        open={postNav.artworkOpen}
                        locales={locales}
                        api={api}
                        account={loggedInUser}
                        originRect={postNav.originRect}
                        onVoteChange={onVoteChange}
                        onClose={postNav.closePost}
                        getReturnRect={postNav.getReturnRect}
                        onDrawerPush={postNav.onDrawerPush}
                        onDrawerPop={postNav.onDrawerPop}
                        onPrevious={postNav.previousPost}
                        onNext={postNav.nextPost}
                    />
                </React.Suspense>
            )}
        </React.Fragment>
    );
};

// memo comparator: these four props are referentially stable when unchanged
// (classes from withStyles, settings from Index's processedSettings, pathname
// a primitive, api the shared apiRef value), matching the default shallow
// check while documenting intent — consistent with Profile/Community/Index.
export default withStyles(styles)(
    memo(Feed, (prev, next) =>
        prev.classes === next.classes &&
        prev.settings === next.settings &&
        prev.pathname === next.pathname &&
        prev.api === next.api,
    ),
);