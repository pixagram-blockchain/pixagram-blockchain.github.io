import * as React from "preact/compat";
import { useState, useEffect, useLayoutEffect, useCallback, useMemo, useReducer, useRef, memo } from "preact/compat";
// Coalesce co-arriving setState calls after an await into one render (Preact
// doesn't auto-batch in promise continuations).
import { unstable_batchedUpdates as batch } from "preact/compat";
import { HISTORY, buildPostUrl, buildCommentFocusHash, isPostUrl, parsePostUrl, isDeletedPost, isCommunityPostUrl, COMMUNITY_TAG_REGEX, POST_DRAWER_TAB_HASHES } from "../utils/constants";
import withStyles from "@material-ui/core/styles/withStyles";
import * as actions from "../actions/utils";
import { CellMeasurer, CellMeasurerCache } from "@pixagram/virtualized/dist/es/index";
// The positioner comes from MasonryExtended: same library positioner, but it
// remembers its config, which the Masonry's relayout needs to replay it.
import MasonryExtended, { createMasonryCellPositioner } from "../components/MasonryExtended";
import useWindowDimensions from "../hooks/useWindowDimensions";
import { BAND_REFRESH_FRACTION, useCellExit, DELETE_EXIT_DELAY_MS } from "../hooks/useMasonryGrid";
import useVoteSync from "../hooks/useVoteSync";
import useActiveAccount from "../hooks/useActiveAccount";
import usePullToRefresh from "../hooks/usePullToRefresh";
import { usePictureDialog } from "../hooks/usePictureDialog";
import { applyOptimisticVote, overlayPendingVote, overlayPendingVotes, mergeFreshVoteDataInto } from "../utils/voteSync";
import { countUpvotes, countDownvotes } from "../utils/voteValue";
import { idle, cancelIdle } from "../utils/idle";
import { loadAvatars, rememberAccounts } from "../utils/avatarCache";
import {
    EASE as E, TRANSITION_FAST as TF, TRANSITION_MEDIUM as TM,
    TRANSITION_ENTRY as TE, RAINBOW_RIPPLE as RIPPLE, slideKF,
} from "../theme/motion";
import PaperCard, { isArtworkBlurred, paperCardLayoutKey } from "../components/PaperCard";
import PaperCardBlog, { paperCardBlogLayoutKey } from "../components/PaperCardBlog";
import { enrichPostForBlogCard, isPortalBlogPost, isBlogCard, postUrlOf } from "../utils/blogCard";
import { blogRowsToCards, reblogAuthorsOf } from "../utils/reblog";
import { promotionFieldsOf } from "../utils/promotion";
import { nftFieldsOf } from "../utils/nft";
import { historyFieldsOf } from "../utils/postHistory";
import useCreatedNfts from "../hooks/useCreatedNfts";
import { useMintNftDialog, useMintedCards } from "../hooks/useNftMint";
import { pendingNavigation } from "../utils/link";
import { resolveThreadRoot, resolveThreadUrl } from "../utils/threadRoot";
import PaperCardMenuOption from "../components/PaperCardMenuOption";
import { ProfileHoverCardLayer } from "../components/ProfileHoverCard";
import Button from "@material-ui/core/Button";
import Typography from "@material-ui/core/Typography";
import CircularProgress from "@material-ui/core/CircularProgress";
import ImageMeasurer from "../components/ImageMeasurer";
import PaperCardComment from "../components/PaperCardComment";
import timeAgo from "../utils/TimeAgo";
import ProfileTabs from "../components/ProfileTabs";
import ProfileMobileCard from "../components/ProfileMobileCard";
import ProfileSidebar from "../components/ProfileSidebar";
import TimelineEvent, { TimelineHeading, parseTimestamp, getTimelineEventIcon } from "../components/TimelineEvent";
import EditProfileDialog from "../components/EditProfileDialog";
import DeleteCommentModal from "../components/DeleteCommentModal";
import Fab from "@material-ui/core/Fab";
import PhotoCameraRounded from "@material-ui/icons/PhotoCameraRounded";

import { t, useLanguage, getLocaleCode } from "../utils/text";
import { toHistoryRecord, ownString } from "../utils/chainOps";
import { nftEventOf, nftTitleOf } from "../utils/nftHistory";
import { timelineSideOf, createTimelinePositioner, COMMITTED } from "../utils/timelineColumns";

// ── Deferred wallet import ─────────────────────────────────────────────
// Single loader shared by React.lazy and the idle prefetch below, so both
// resolve the SAME dynamic-import module-cache entry: warming the chunk on
// idle means the first real open hydrates instantly instead of suspending.
const loadWalletDialog = () => import("../components/PixaWalletDialog");
const LazyPixaWalletDialog = React.lazy(loadWalletDialog);

// ── Deferred create-post import ────────────────────────────────────────
// Same pattern as the wallet: NewPost (editor, uploader, AI pipeline UI)
// was the one heavyweight component still statically imported here, which
// chained it into Profile's chunk for every visitor — Feed/FeedPersonal
// already lazy-load it. One loader shared by React.lazy and the idle
// prefetch below keeps the first open instant on the user's own profile.
const loadNewPost = () => import("../components/NewPost");
const LazyNewPost = React.lazy(loadNewPost);

// ── Deferred post viewer + own-post dialogs ────────────────────────────
// PostDialog (recursive comment threads, vote lists, artwork rendering) was
// statically imported AND always mounted, so it sat in Profile's chunk and
// instantiated on every render even though most visits just browse the grid.
// Split it out and warm it on idle for everyone (opening a post is the most
// common next action) so the open-from-card transition isn't gated on a cold
// chunk fetch. Edit/Delete share one module, reached only from the card menu.
const loadPostDialog = () => import("../components/PostDialog");
const LazyPostDialog = React.lazy(loadPostDialog);
const loadOwnPostDialogs = () => import("../components/EditPostDialog");
const LazyEditPostDialog = React.lazy(loadOwnPostDialogs);
const LazyDeletePostDialog = React.lazy(() => loadOwnPostDialogs().then(m => ({ default: m.DeletePostDialog })));

// BlogPostDialog is the portal-post viewer — the one Community and
// FeedPersonal host. The posts tab mixes the profile's portal blog posts in
// between its artworks, and Index lets this page host their
// /portal-N/@author/permlink URLs (OVERLAY_HOSTS_BY_POST_KIND), so a blog
// card opens over the profile instead of switching to the portal page.
// Warmed on idle only once a blog card is actually loaded.
const loadBlogPostDialog = () => import("../components/BlogPostDialog");
const LazyBlogPostDialog = React.lazy(loadBlogPostDialog);

// What the viewer that is NOT holding the current post receives, so
// PostDialog never sees a blog card and BlogPostDialog never sees an artwork.
const NO_POST = Object.freeze({});
// The promote dialog before its first use: not mounted at all.
const PROMOTE_CLOSED = Object.freeze({ open: false, data: null });

// ── Deferred NFTs tab ──────────────────────────────────────────────────
// The market cards are the wallet's (WalletNfts): loaded with the tab's first
// showing, so a visit that stays on the posts never fetches them.
const LazyCreatedNfts = React.lazy(() => import("../components/WalletNfts").then(m => ({ default: m.CreatedNfts })));

// ── Deferred profile-picture viewer ────────────────────────────────────
// PictureDialog is PostDialog's image half (render pool, hero animation) —
// split out the same way and warmed on idle, so the first click on the
// profile picture isn't gated on a cold chunk fetch. The page-side state
// (the "#picture" history entry, the clicked element) lives in the light
// usePictureDialog hook, imported statically above.
const loadPictureDialog = () => import("../components/PictureDialog");
const LazyPictureDialog = React.lazy(loadPictureDialog);

// ── Deferred transaction inspector ─────────────────────────────────────
// One dialog for the whole History tab: a row's dot opens it on that
// event's chain record. Split out like the viewers above and warmed on idle
// once the History tab is shown, so the first click isn't gated on a fetch.
const loadTxInspector = () => import("../components/TransactionInspector");
const LazyTxInspector = React.lazy(loadTxInspector);

// ── Deferred follower list and community creation ──────────────────────
// Both were static imports, so every profile visit (and the idle page
// prefetch) loaded them. CreateCommunityDialog chained in BackUpWallet3:
// the bip39 WebAssembly module, svg2pdf and the base64 fonts. Each loads on
// first open and stays mounted afterwards, like the dialogs above.
const LazyFollowListModal = React.lazy(() => import("../components/FollowListModal"));
const LazyCreateCommunityDialog = React.lazy(() => import("../components/CreateCommunityDialog"));
// The card menu's "Promote" (burn PXS for a post): loads on first use and
// stays mounted afterwards, like the dialogs above.
const LazyPromotePostDialog = React.lazy(() => import("../components/PromotePostDialog"));

// The transaction inspector closed, and the timeline dot's colours (see the
// timelineDot style): the inspector draws its icon like the dot it opened from.
const TX_INSPECT_CLOSED = { open: false, record: null, originRect: null, icon: null };
const TIMELINE_DOT_COLOR = "#999999";
const TIMELINE_DOT_BACKGROUND = "#000000";

// Suspense fallback for a lazily-loaded dialog — shown only on a cold open
// (chunk not yet cached, before idle-prefetch ran). A dim backdrop appears
// instantly so the action reads as "opening…" instead of a blank frame; the
// real dialog (with its own backdrop + open animation) replaces it the moment
// its chunk resolves. Warm opens never hit this.
const DIALOG_FALLBACK = (
    <div style={{ position: "fixed", inset: 0, background: "rgba(0,0,0,0.5)", zIndex: 1300 }} />
);


// ╔══════════════════════════════════════════════════════════════════════╗
// ║  1. STYLES                                                          ║
// ╚══════════════════════════════════════════════════════════════════════╝

// ── Wallet FAB "make way" choreography for the picture viewer ───────────
// The desktop FAB straddles the profile picture's left edge (its right half
// hovers over it); while the picture flies to the viewer and back it steps
// aside: left by FAB_AWAY_SHIFT px and down to FAB_AWAY_SCALE — the card
// clips at its left edge and leaves only 74px beside the picture, so the
// 80px button also shrinks a little to clear the picture without leaving
// the card. The dialog holds the take-off for FAB_AWAY_MS (+ a beat) so
// the slide always completes first.
const FAB_AWAY_MS = 220;
const FAB_AWAY_SHIFT = 37;
const FAB_AWAY_SCALE = 0.85;
// After the viewer closes: the reverse hero has landed before `open` flips
// false, then the Backdrop fades for ~195ms — the FAB comes back after that.
const FAB_RETURN_DELAY_MS = 260;

// ── Bottom bar: the create bulge (mobile, own profile) ──────────────────
// The tab bar swells into a circle at its centre — the create button — and
// the two are ONE outline: where the circle leaves the bar's straight edge a
// concave arc joins them, tangent to both, so the silhouette has no corner
// anywhere. The circle is melted into the bar, not laid on it: it is drawn
// in the bar's own colour UNDER everything the bar holds, so the white area
// (the tab indicator) travels over it like over the rest of the bar — and
// comes to rest ON it, as a circle, for as long as the new-post dialog is
// open (mainTabCreateActive below).
// BULGE_PATH is the centre piece, as a clip-path for a BULGE_D square centred
// on the bar: the circle's caps above and below the bar, the four joining
// arcs, and the stretch of bar between them.
const TAB_BAR_H = 48;   // the bar's height (MUI Tabs' min-height)
const BULGE_D = 64;     // the circle: 8px proud of the bar, above and below (ProfileTabs tucks the hidden bar far enough for up to 80)
const BULGE_JOIN = 21;  // radius of the joining arcs — the bar's own corner radius
const BULGE_SPOT = BULGE_D - 12;   // the white area at rest on the circle: 6px in from its edge, as the tabs' pill is from the bar's
const BULGE_PATH = (() => {
    const R = BULGE_D / 2, h = TAB_BAR_H / 2, r = BULGE_JOIN;
    // A joining arc is part of a circle of radius r resting on the bar's edge
    // from outside and touching the big circle: its centre lies r beyond the
    // edge and R + r from the middle. xf is where the outline leaves the
    // edge, (tx, ty) where the arc hands over to the circle. The joins stay
    // inside the square as long as r ≤ h² / 2(R − h) — 36 with these sizes.
    const xf = Math.sqrt((R + r) * (R + r) - (h + r) * (h + r));
    const k = R / (R + r), tx = k * xf, ty = k * (h + r);
    const n = (v) => +(R + v).toFixed(3);   // centre origin → box coordinates
    // s = 1: the top cap, left to right; s = -1: the bottom cap, right to left.
    const cap = (s) => `A${r},${r} 0 0 0 ${n(-s * tx)},${n(-s * ty)} A${R},${R} 0 0 1 ${n(s * tx)},${n(-s * ty)} A${r},${r} 0 0 0 ${n(s * xf)},${n(-s * h)}`;
    // Between the caps the piece runs straight through the bar, so the two
    // OVERLAP along the bar's edges instead of sharing them: a shared edge is
    // where a hairline of the page behind shows through on screens with a
    // fractional pixel ratio.
    return `path("M${n(-xf)},${n(-h)} ${cap(1)} V${n(h)} ${cap(-1)} Z")`;
})();

const styles = theme => ({
    root: { position: "absolute", width: "100%", height: "100%", display: "flex", overflow: "hidden" },
    viewLeft: { width: "100%", marginRight: "396px", position: "relative", [theme.breakpoints.down("sm")]: { marginRight: "0px" } },
    viewMobile: {
        display: "none",
        [theme.breakpoints.down("sm")]: {
            "& div.MuiPaper-rounded": { borderRadius: "0px", backgroundColor: "#151515" },
            zIndex: 9, display: "inline-block", transition: `transform ${TM}`, position: "fixed",
            width: "100%", minHeight: "72px", margin: "0px", animation: `$slideInFromTop ${TE}`,
            "@global": { "@keyframes slideInFromTop": slideKF('Y', -160) },
        },
    },
    mobileBackdrop: {
        display: "none",
        [theme.breakpoints.down("sm")]: {
            display: "block", position: "fixed", top: 0, left: 0, width: "100%", height: "100%",
            backgroundColor: "rgba(0, 0, 0, 0.55)", backdropFilter: "blur(2px)", WebkitBackdropFilter: "blur(2px)",
            zIndex: 8, pointerEvents: "auto", transition: `opacity ${TE}, filter ${TE}`,
        },
    },
    mobileBackdropHidden: { filter: "opacity(0)", pointerEvents: "none" },
    mobileBackdropVisible: { filter: "opacity(1)" },
    viewMobileCard: {
        borderRadius: "21px", boxShadow: "none", transition: `all ${TF}`,
        "& .MuiCardHeader-avatar": { margin: "-16px 16px -16px -16px" },
        "& .MuiCardHeader-title": { transition: `all ${TF}` },
        "& .MuiCardHeader-content": { width: "calc(100% - 104px)", transition: `all ${TF}` },
        "& .MuiCardHeader-subheader": { filter: "opacity(1)", transition: `all ${TF}`, whiteSpace: "nowrap", overflow: "hidden", textOverflow: "ellipsis" },
        "& svg": { transition: `transform ${TF}` },
    },
    // The create FAB — desktop only. On mobile the create action is the circle
    // at the centre of the bottom tab bar (mainTabWithCreate / mainTabCreate
    // below), so this class no longer carries a mobile variant.
    mainFab: {
        animation: `$slideInFromBottom ${TE}`,
        "@global": { "@keyframes slideInFromBottom": slideKF('Y', 160) },
        // Inset raises shown AND hidden states equally (0px off gesture-nav),
        // so the translateY choreography below needs no changes.
        position: "fixed", right: 380+32+8, bottom: "calc(env(safe-area-inset-bottom, 0px) - 64px)", zIndex: 1, transition: `transform ${TM}`,
        "& .MuiButtonBase-root": {
            borderRadius: "32px", background: "#f6f6f6", transform: "scale(1)",
            animationName: "$bounce-feed", animationTimingFunction: E, animationDuration: "3.2s",
            animationFillMode: "both", animationDelay: "1s", animationIterationCount: "infinite",
            boxShadow: "0 0 8px #ffffff88, 0 0 16px #ffffffcc",
            // transform only (compositor); an animated boxShadow repainted every frame
            "@global": { "@keyframes bounce-feed": {
                    "0%": { transform: "scale(1)" },
                    "3%": { transform: "scale(1.05)" },
                    "6%": { transform: "scale(0.975)" },
                    "9%": { transform: "scale(1)" },
                }},
            transition: `background ${TM}`,
            "& .MuiTouchRipple-root": { filter: "opacity(1)", "& .MuiTouchRipple-child": { backgroundImage: `radial-gradient(circle at 50% 50%, magenta 0%, blue 20%, cyan 40%, green 60%, yellow 80%, red 100%)` } },
        },
        "& .MuiButtonBase-root:hover": { background: "#ffffff", boxShadow: "0 0 8px #ffffff88, 0 0 16px #ffffffcc" },
        "& .MuiTouchRipple-child": { backgroundImage: RIPPLE },
        "& .MuiFab-extended": { padding: "0 24px", height: 64, fontSize: "1.125rem" },
        "& .MuiFab-extended .MuiSvgIcon-root": { fontSize: "1.75rem" },
    },
    viewMobileCardOpened: {
        borderRadius: "0px 0px 21px 21px", boxShadow: "0px 0px 16px 4px black", transition: `all ${TF}`, overflow: "visible",
        "& .MuiCardHeader-avatar": { margin: "-16px 16px -16px -16px" },
        "& .MuiCardHeader-title": { fontSize: "1.225rem", transition: `all ${TF}`, "& > span > span:last-child": { display: "block" } },
        "& .MuiCardHeader-content": { width: "calc(100% - 40px)", transition: `all ${TF}` },
        "& .MuiCardHeader-subheader": { filter: "opacity(0)", height: 0, transition: `all ${TF}`, whiteSpace: "nowrap", overflow: "hidden", textOverflow: "ellipsis" },
        "& svg": { transition: `transform ${TF}` },
    },
    viewRight: {
        zIndex: 1, width: "374px", margin: "21px 16px", position: "absolute", right: 0, top: 0,
        height: "calc(100% - 42px)", boxSizing: "border-box", animation: `$slideInFromRight ${TE}`,
        "@global": { "@keyframes slideInFromRight": { "0%": { transform: "translateX(384px)", filter: "opacity(0)" }, "100%": { transform: "translateY(0px)", filter: "opacity(1)" } } },
        [theme.breakpoints.down("sm")]: { display: "none" }, display: "flex", flexDirection: "column", gap: "21px",
    },
    viewRightTopCard: { width: "100%", borderRadius: "32px", background: "#101010" },
    viewRightBottomCard: { paddingTop: 0, position: "relative", width: "100%", borderRadius: "32px", background: "#101010", flex: "1", display: "flex", flexDirection: "column", minHeight: 64 },
    profileImage: { borderRadius: "56px 0px 0px 56px", display: "block", width: "300px", height: "300px", backgroundPosition: "50% 50%", backgroundSize: "cover", transition: `height ${TF}` },
    profileImageMobile: { borderRadius: "0px 12px 12px 0px", display: "block", width: "72px", height: "72px", backgroundPosition: "50% 50%", backgroundSize: "cover", transition: `all ${TF}` },
    profileImageMobileOpened: { borderRadius: "8px", display: "block", width: "40px", height: "40px", margin: "-18px 16px -16px -72px", backgroundPosition: "50% 50%", backgroundSize: "cover", transition: `all ${TF}` },
    profileImageMobileBig: { borderRadius: "24px", display: "block", width: "160px", height: "160px", margin: "0px", backgroundPosition: "50% 50%", backgroundSize: "cover", transition: `all ${TF}` },
    // The tab bar: the top bar on desktop, the bottom bar on mobile — where, on
    // your own profile, it swells into the create button at its centre (the
    // three classes after this one). Tabs and button are one element
    // (ProfileTabs renders the button inside this root) and one outline: it
    // enters, slides and hides as a whole, and nothing floats over it. The
    // white area — the indicator — marks the tab, or the create circle while
    // the new-post dialog is open.
    mainTab: {
        animation: `$slideInFromTop ${TE}`, "@global": { "@keyframes slideInFromTop": slideKF('Y', -160) },
        [theme.breakpoints.down("sm")]: {
            animation: `$slideInFromBottom ${TE}`, "@global": { "@keyframes slideInFromBottom": slideKF('Y', 160) },
            // With the create slot in its middle the bottom bar leaves each
            // tab 54px on a 320px screen, so the 72px floor below must not
            // apply here: it already pushed the last tab past the bar's edge
            // on a 360px screen. `&&` outranks that rule whatever their order.
            "&& .MuiTab-root": { minWidth: "0px !important" },
        },
        backgroundColor: "#101010", "& .MuiTab-root": { minWidth: "72px !important" },
        "& .MuiTab-textColorPrimary.Mui-selected": { backgroundColor: "transparent" },
        "& .MuiTab-textColorPrimary.Mui-selected .MuiTab-wrapper": { color: "#101010 !important" },
        "& .MuiTab-fullWidth": { backgroundColor: "transparent", color: "#989898", transition: `all 225ms ${E} 0ms`, borderRadius: "21px" },
        "& .MuiTab-fullWidth:hover": { backgroundColor: "rgba(255,255,255,0.06)" },
        "& span.MuiTabs-indicator": { zIndex: "-1", height: "48px", backgroundColor: "#c7c7c7", borderRadius: "21px", transform: "scale3d(0.875, 0.75, 1)" },
        // The third and fourth tab ALWAYS sit in a later flex `order` group
        // than the first two. On its own that moves nothing; it is what lets
        // mainTabWithCreate (next) slot a spacer between the two pairs without
        // touching the tabs. Set together with the spacer it would not be
        // instant: `order` is an animatable integer, the tabs' `transition:
        // all` above eases it in over 225ms, and MUI — which measures the
        // indicator right after the render — would park it on the cell the
        // tab was about to leave.
        "& .MuiTab-root:nth-child(n+3)": { order: 2 },
        margin: "21px 16px 16px 16px", width: "calc(100% - 32px)", borderRadius: "21px", position: "absolute", left: 0, zIndex: 1, transition: `transform ${TM}`,
    },
    // Own profile on mobile: the bar swells into the create button at its
    // centre (geometry: BULGE_PATH, above the styles).
    //  · Bulge — `::before` paints the centre piece in the bar's own colour,
    //    which it inherits, and the root stops clipping so the circle's caps
    //    can stand proud of it. z-index -1 puts it in the indicator's layer
    //    and, coming first in the tree, UNDER it: the bulge is bar, and the
    //    white area passes over it as it does over the rest of the bar. It
    //    grows out of the bar when it appears (scaled to the bar's height it
    //    is flush with it). Without clip-path: path() it is the plain circle.
    //  · Slot — the middle of the tab row is kept free by a pseudo-element,
    //    `order` 1, between the two tab pairs (see mainTab), where margins on
    //    the middle tabs used to: the row's DOM stays tabs only, and the
    //    space opens in a single layout pass, so the indicator MUI measures
    //    right after is the final one. A fifth of the bar, and never less
    //    than the circle plus 4px either side (that floor alone where max()
    //    is unknown).
    //  · The tab row stops clipping too: at rest on the circle the white
    //    area is taller than the row (mainTabCreateActive). MUI sets that
    //    clip inline on the scroller, hence the `!important`.
    //  · A tab's icon turns dark as the white area reaches it — a 200ms fade
    //    from the idle grey — not the instant the tab is picked, when it
    //    would sit dark on the dark bar until the white area got there. That
    //    wait shows every time the white area comes back from the circle.
    mainTabWithCreate: {
        "&&": { overflow: "visible" },
        "& .MuiTabs-scroller": { overflow: "visible !important" },
        "& .MuiTab-textColorPrimary.Mui-selected .MuiTab-wrapper": { transition: "color 200ms linear 60ms" },
        "&::before": {
            content: '""', position: "absolute", left: "50%", top: "50%", zIndex: -1, width: BULGE_D, height: BULGE_D, margin: `${-BULGE_D / 2}px 0 0 ${-BULGE_D / 2}px`,
            backgroundColor: "inherit", borderRadius: "50%", pointerEvents: "none",
            animation: `$profileTabBulgeIn 225ms ${E} 0ms`,
            "@supports (clip-path: path('M0 0'))": { borderRadius: 0, clipPath: BULGE_PATH },
        },
        "@global": { "@keyframes profileTabBulgeIn": { "0%": { transform: `scaleY(${TAB_BAR_H / BULGE_D})` }, "100%": { transform: "scaleY(1)" } } },
        "& .MuiTabs-flexContainer::after": { content: '""', order: 1, flex: `0 0 max(20%, ${BULGE_D + 8}px)`, fallbacks: { flex: `0 0 ${BULGE_D + 8}px` } },
    },
    // The create button: the circle's hit area, hover tint and ripple, centred
    // on the bulge. It paints nothing of its own at rest — no fill, no glow —
    // so nothing lies over the white area when that comes to the circle: only
    // the icon, light on the bar and dark on the white area (below). The tint
    // is for pointer devices only (on touch it would stick after the tap).
    mainTabCreate: {
        position: "absolute", left: "50%", top: "50%", width: BULGE_D, height: BULGE_D, margin: `${-BULGE_D / 2}px 0 0 ${-BULGE_D / 2}px`, borderRadius: "50%", color: "#f6f6f6",
        transition: `background-color 225ms ${E} 0ms, color 200ms linear 0ms`,
        animation: `$profileTabCreateIn 225ms ${E} 0ms`,
        "@global": { "@keyframes profileTabCreateIn": { "0%": { filter: "opacity(0)", transform: "scale(0.6)" }, "100%": { filter: "opacity(1)", transform: "scale(1)" } } },
        "& .MuiSvgIcon-root": { fontSize: "1.75rem" },
        "&:hover": { backgroundColor: "rgba(255,255,255,0.06)" },
        "@media (hover: none)": { "&:hover": { backgroundColor: "transparent" } },
        "& .MuiTouchRipple-child": { backgroundImage: RIPPLE },
    },
    // While the new-post dialog is open the white area is in the middle: the
    // tab indicator itself leaves its tab, travels to the circle and settles
    // on it as a BULGE_SPOT circle — one element, so it slides and reshapes in
    // a single 300ms move (MUI's own transition on the indicator), and goes
    // back the same way when the dialog closes. `!important` is what beats the
    // inline left/width MUI measured for the tab; those stay untouched, which
    // is why the way back needs no measuring. The tab keeps its selected
    // state (its panel is still the one behind the dialog) but hands the dark
    // icon over to the create button: its own returns to the idle grey at
    // once, as a tab's does when another is picked. The button's icon fades
    // through mid-grey — legible on bar and white alike — while the white
    // area arrives under it.
    mainTabCreateActive: {
        "&& span.MuiTabs-indicator": {
            left: `calc(50% - ${BULGE_SPOT / 2}px) !important`, width: `${BULGE_SPOT}px !important`,
            height: BULGE_SPOT, bottom: (TAB_BAR_H - BULGE_SPOT) / 2, transform: "none", borderRadius: BULGE_SPOT / 2,
        },
        "&& .MuiTab-textColorPrimary.Mui-selected .MuiTab-wrapper": { color: "#989898 !important", transition: "none" },
        "& $mainTabCreate": { color: "#101010", transition: `background-color 225ms ${E} 0ms, color 200ms linear 60ms` },
    },
    followButtons: { display: "flex", gap: "16px", justifyContent: "center", padding: "16px 32px", "& .MuiButtonGroup-groupedContainedHorizontal:not(:last-child)": { borderRight: "1px solid #000" }, "& .MuiButtonGroup-groupedHorizontal": { borderRadius: "32px", color: "rgb(183 183 183)", backgroundColor: "#1e1e1e", "&:hover": { color: "rgb(220 220 220)", backgroundColor: "#212121" } } },
    followButtonsMobile: { width: "100%", display: "flex", flexFlow: "column", gap: "16px", justifyContent: "center", padding: "16px 16px", "& .MuiButtonGroup-groupedContainedHorizontal:not(:last-child)": { borderRight: "1px solid #000" }, "& .MuiButtonGroup-root": { display: "block" }, "& .MuiButtonGroup-groupedHorizontal": { borderRadius: "32px", marginBottom: "12px", color: "rgb(183 183 183)", backgroundColor: "#1e1e1e", "&:hover": { color: "rgb(220 220 220)", backgroundColor: "#212121" } } },
    communityListItem: { "& .MuiListItemAvatar-root": { minWidth: 64 }, "& .MuiAvatar-root": { width: 48, height: 48, borderRadius: "14px" } },
    communityBadge: { "& .MuiBadge-badge": { right: "24px !important" } },
    communityChip: { opacity: "0.75", height: "21px", backgroundColor: "#2b2b2b", color: "#aaa", "& > svg.MuiChip-iconSmall": { color: "#777", width: "15px", height: "15px" }, "& > span.MuiChip-labelSmall": { fontSize: "12px" } },
    votingPower: { width: "100%", display: "flex", flexWrap: "nowrap", gap: "16px", justifyContent: "center", padding: "0px 16px 0px 16px", userSelect: "none", [theme.breakpoints.down("sm")]: { width: "100%" }, "& .MuiBox-root > .MuiBox-root ~.MuiTypography-colorTextSecondary": { marginTop: "8px" }, "& .MuiBox-root > .MuiBox-root > .MuiCircularProgress-colorPrimary": { color: "#333", transition: `color 175ms ${E} 0ms`, cursor: "pointer" }, "& .MuiBox-root:hover > .MuiBox-root > .MuiBox-root > .MuiCircularProgress-colorPrimary": { color: "#ccc", transition: `color 175ms ${E} 175ms` }, "& .MuiTypography-colorTextSecondary": { fontSize: "11.5px !important", color: "#fff !important", textAlign: "center" } },
    walletMobileButton: { width: 72, height: 72, marginTop: -32, "& svg": { width: "1.125em", height: "1.125em" }, transition: `color ${TF}, background-color ${TF}`, color: "#101010", backgroundColor: "#c7c7c7", "&:hover": { color: "#000", backgroundColor: "#fff", transition: `color 225ms ${E} 125ms, background-color 225ms ${E} 125ms` }, "& .MuiTouchRipple-child": { backgroundImage: RIPPLE } },
    whiteButton: { "&.MuiIconButton-root": { color: "#b5b5b5", background: "#1e1e1e", transition: `background-color 250ms ${E} 0ms, box-shadow 250ms ${E} 0ms, border 250ms ${E} 0ms, color 250ms ${E} 0ms` }, "&.MuiIconButton-root:hover": { color: "#c7c7c7", background: "#212121" } },
    whiteDiscreteButton: { "&.MuiButton-contained": { backgroundColor: "#D0D0D010", color: "#999999", transition: `background-color 250ms ${E} 0ms, box-shadow 250ms ${E} 0ms, border 250ms ${E} 0ms, color 250ms ${E} 0ms` }, "&.MuiButton-contained:hover": { backgroundColor: "#D0D0D016", color: "#ffffff" } },
    // Anchor box for the wallet FAB: a stretched flex item, so its box spans
    // exactly the profile image's height (same 16px top/bottom margins as the
    // image's ButtonBase). The FAB is positioned against it — see menuButton.
    walletButtons: { position: "relative", flex: "0 0 42px", width: 42, margin: "16px 0px 16px 16px" },
    walletMobileButtons: { height: 0, padding: "0px 16px", backgroundColor: "transparent", borderRadius: "0px 0px 16px 16px", textAlign: "center" },
    // The History tab: rows as wide as the page, whose cards sit left
    // (received) or right (committed) of the line down the middle. The line
    // is one element behind them all; `--tl-width`, the rows' width, says
    // where the middle is.
    masonryTimeline: {
        paddingTop: "16px !important",
        "& > .ReactVirtualized__Masonry": {
            [theme.breakpoints.up("md")]: { paddingLeft: "0px !important", paddingRight: "396px !important" },
            "& > .ReactVirtualized__Masonry__innerScrollContainer::before": {
                content: '""', position: "absolute", top: 8, bottom: 144, left: "calc(var(--tl-width) / 2 - 3px)",
                width: 6, borderRadius: 3, backgroundColor: "#000",
            },
        },
    },
    masonry: { overflow: "hidden overlay !important", contain: "style layout", "& > .ReactVirtualized__Masonry": { zIndex: 0, position: "absolute", margin: 0, scrollBehavior: "smooth", overscrollBehavior: "none", boxSizing: "content-box !important", touchAction: "pan-y", overflow: "hidden overlay !important", padding: "86px 380px 32px 16px", [theme.breakpoints.down("sm")]: { padding: "100px 16px 32px 16px", width: "calc(100% - 32px)" }, contain: "style layout size", "& > .ReactVirtualized__Masonry__innerScrollContainer": { top: "auto !important", left: "auto !important", overflow: "initial !important", position: "absolute !important", paddingBottom: "144px", boxSizing: "content-box", contain: "style layout size", "& > div": { contain: "style layout" } } } }, // containment on the cell wrappers only (see Feed.js); no will-change: scroll-position
    // The NFTs tab lays its own masonry out (WalletNfts): this is the box that
    // scrolls it, where the cards of the grids above are.
    nftsScroller: {
        zIndex: 0, position: "absolute", boxSizing: "content-box", scrollBehavior: "smooth", overscrollBehavior: "none", touchAction: "pan-y",
        overflow: "hidden overlay", contain: "strict", padding: "86px 412px 32px 16px",
        [theme.breakpoints.down("sm")]: { padding: "100px 16px 32px 16px" },
        "& > div": { paddingBottom: 144 },
    },
    inline: { display: 'inline' },
    emptyState: { display: "flex", flexDirection: "column", alignItems: "center", justifyContent: "center", height: "100%", minHeight: "calc(var(--app-h, 100vh) - 200px)", padding: "48px 24px", textAlign: "center", userSelect: "none", animation: `$fadeIn 600ms ${E} 0ms`, "@global": { "@keyframes fadeIn": { "0%": { filter: "opacity(0)", transform: "translateY(24px)" }, "100%": { filter: "opacity(1)", transform: "translateY(0px)" } } } },
    emptyStateIcon: { width: 96, height: 96, borderRadius: "32px", backgroundColor: "#1a1a1a", display: "flex", alignItems: "center", justifyContent: "center", marginBottom: 24, "& svg": { width: 48, height: 48, color: "#444" } },
    emptyStateTitle: { fontFamily: '"Industry Book", "Normative Pro", sans-serif', fontSize: "1.375rem", fontWeight: "bold", color: "#c7c7c7", marginBottom: 8 },
    emptyStateSubtitle: { fontSize: "0.925rem", color: "#666", maxWidth: 360, lineHeight: 1.5 },
    // Explicitly anchored: centred on the image's inner edge (17px past the
    // anchor's right edge) and half-way down the image. It used to be
    // position:fixed with no offsets, i.e. placed by its static position, which
    // Chrome centred (align-content on the anchor) and WebKit put at the top.
    // display: flex, not block: the FAB is a link to the wallet (utils/link),
    // and only a <button> centres its content by itself. ButtonBase's own
    // align-items / justify-content do it for both.
    menuButton: { display: "flex", position: "absolute", top: "50%", left: "100%", zIndex: 1, width: 80, height: 80, transform: "translate(calc(-50% + 17px), -50%) scale(1)", transition: `color ${TF}, background-color ${TF}, transform ${FAB_AWAY_MS}ms ${E}`, color: "#101010", backgroundColor: "#c7c7c7", boxShadow: "0 0 8px #c7c7c788, 0 0 16px #c7c7c7cc", "&:hover": { color: "#101010", backgroundColor: "#fff", boxShadow: "0 0 8px #ffffff88, 0 0 16px #ffffffcc" }, "& svg": { width: "1.375em", height: "1.375em" }, "& .MuiTouchRipple-child": { backgroundImage: RIPPLE } },
    // Picture viewer open (and until the dialog has faded out after closing):
    // the FAB's right half hovers over the picture, and the flying picture is
    // a layer above the page that would seem to slice through it at take-off
    // and landing — so it steps LEFT, out from under the picture's edge,
    // before the picture moves. The card clips at its left edge and leaves
    // only 74px beside the picture, so the 80px button also shrinks a little
    // to clear the picture (2px) without leaving the card (4px).
    menuButtonAway: { transform: `translate(calc(-50% + 17px - ${FAB_AWAY_SHIFT}px), -50%) scale(${FAB_AWAY_SCALE})` },
    menuButtonEdit: { position: "absolute", top: 16, right: 16, backgroundColor: "#000", color: "#fff", transition: `color 175ms ${E} 5ms, background-color 175ms ${E} 5ms`, "&:hover": { backgroundColor: "#171717", color: "#c7c7c7" } },
    cardTabs: { backgroundColor: "#1e1e1e", "& .MuiTab-root": { minWidth: "72px !important" }, "& .MuiTab-textColorPrimary.Mui-selected": { backgroundColor: "transparent" }, "& .MuiTab-textColorPrimary.Mui-selected .MuiTab-wrapper": { color: "#171717 !important" }, "& .MuiTab-fullWidth": { backgroundColor: "transparent", color: "#989898", transition: `all 225ms ${E} 0ms`, borderRadius: "21px" }, "& .MuiTab-fullWidth:hover": { backgroundColor: "rgba(255,255,255,0.06)" }, "& span.MuiTabs-indicator": { zIndex: "-1", height: "48px", backgroundColor: "#c7c7c7", borderRadius: "21px", transform: "scale3d(0.875, 0.75, 1)" }, margin: "16px 16px 0px 16px", width: "calc(100% - 32px)", borderRadius: "21px", position: "absolute", top: 0, left: 0, zIndex: 1, transition: `transform 300ms ${E} 0ms` },
    metadataSwipeableViews: { padding: "72px 16px 4px 16px", overflow: "overlay", height: "100%", [theme.breakpoints.down("sm")]: { paddingTop: "0px !important" } },
    communitiesTitle: {}, communitiesDescription: {},
    metaListHeader: { color: "#ebebeb", backgroundColor: "#66666630", borderRadius: "21px", marginTop: 8, marginBottom: 8 },
    // A row overlaps the empty half of its neighbours, whose cards must stay
    // clickable: only its own card and dot take the pointer.
    timelineRow: {
        display: "flex", alignItems: "flex-start", boxSizing: "border-box", padding: "0 16px", pointerEvents: "none",
        "& $timelineEventPaper, & $timelineDot": { pointerEvents: "auto" },
    },
    timelineRowCommitted: {
        flexDirection: "row-reverse",
        "& $timelineHalf": { textAlign: "start" },
        "& $timelineDot::before": { right: "auto", left: "100%" },
    },
    timelineRowCompact: {
        padding: 0,
        "& $timelineEventPaper": { padding: "10px 12px", borderRadius: "16px" },
        "& $timelineEventTime": { margin: "4px 12px" },
        "& $timelineDot": { width: 28, height: 28, margin: "6px 8px" },
        "& $timelineDot::before": { width: 8, top: 11 },
        "& $timelineDot .MuiSvgIcon-root": { fontSize: "1rem" },
    },
    timelineHalf: { flex: "1 1 0", minWidth: 0, textAlign: "end" },
    timelineHeading: { fontFamily: '"Industry Book"', fontSize: "14px", fontWeight: "bold", color: "#989898", padding: "0 16px 12px 16px" },
    timelineEventPaper: { padding: '12px 16px', backgroundColor: "#1a1a1a", borderRadius: "21px", display: "inline-block", maxWidth: "100%", boxSizing: "border-box", textAlign: "start", overflowWrap: "anywhere" },
    timelineEventTitle: { fontFamily: '"Industry Book"', fontSize: "14px", fontWeight: "bold", color: "#ccc", marginBottom: "4px" },
    timelineEventDescription: { fontSize: "12px", color: "#aaa", lineHeight: "1.4" },
    timelineEventTime: { fontSize: "11px", color: "#777", margin: "4px 16px" },
    timelineDot: {
        position: "relative",
        flex: "none",
        display: "flex",
        alignItems: "center",
        justifyContent: "center",
        width: 40,
        height: 40,
        margin: "4px 16px",
        backgroundColor: TIMELINE_DOT_BACKGROUND,
        boxShadow: "0 0 8px #0000004d",
        color: TIMELINE_DOT_COLOR,
        borderRadius: "50%",
        // The dot opens the transaction inspector (TimelineEvent makes it a
        // button when Profile passes onInspect).
        cursor: "pointer",
        transition: "color 160ms cubic-bezier(0.4, 0, 0.2, 1)",
        "&[role=button]:hover": { color: "#e8e8e8" },
        "&:focus-visible": { outline: "2px solid rgba(255,255,255,0.6)", outlineOffset: "2px" },
        // The short "ear" that bridges the dot to its card, as thick as the
        // line down the middle.
        "&::before": { content: '""', position: "absolute", top: 17, right: "100%", width: 16, height: 6, backgroundColor: TIMELINE_DOT_BACKGROUND },
        "& .MuiSvgIcon-root": { fill: "currentColor", fontSize: "1.25rem" },
    },
    // Inline clickable username inside a timeline title. Mirrors the link
    // affordance used elsewhere in the profile (cursor pointer + subtle hover).
    timelineUsername: { cursor: "pointer", color: "#fff", "&:hover": { textDecoration: "underline" } },
    // Inline clickable post reference (permlink/title) inside the description.
    timelinePostLink: { cursor: "pointer", color: "#ccc", "&:hover": { textDecoration: "underline", color: "#fff" } },
});


// ╔══════════════════════════════════════════════════════════════════════╗
// ║  2. PURE HELPERS (unchanged logic)                                  ║
// ╚══════════════════════════════════════════════════════════════════════╝

// The tabs in the order the bar shows them, by the name each has in the URL.
// Everything kept per tab (lists, flags, grids) is indexed by the place here.
const TAB_NAMES = ['posts', 'nfts', 'comments', 'history'];
const [TAB_POSTS, TAB_NFTS, TAB_COMMENTS, TAB_HISTORY] = TAB_NAMES.keys();
const perTab = (value) => TAB_NAMES.map(() => value);
// Addresses of tabs that no longer exist → the tab that holds their rows.
const TAB_ALIASES = { replies: 'comments' };
// The wallet's tabs, in order: a view's place here is its tab's value.
const WALLET_VIEW_NAMES = ['power', 'pixa', 'supra', 'nfts', 'history'];

const parseProfilePathname = (pathname) => {
    let s = String(pathname || '').trim();
    try { s = decodeURIComponent(s); } catch {}
    s = s.replace(/^[a-z][a-z0-9+.-]*:\/\/[^/]+/i, '');
    const qi = s.indexOf('?'); if (qi !== -1) s = s.slice(0, qi);
    const hi = s.indexOf('#'); if (hi !== -1) s = s.slice(0, hi);
    s = s.replace(/\/{2,}/g, '/');
    if (!s.startsWith('/')) s = '/' + s;
    const m = s.match(/^\/@([a-z0-9\.\-]+)(\/(posts|nfts|comments|replies|history))?(\/(followers|following|wallet)(\/(overview|power|pixa|supra|nfts|history))?)?/);
    if (m) return { username: m[1] || '', tab: TAB_ALIASES[m[3]] || m[3] || 'posts', modal: m[5] || '', walletView: m[7] || 'overview' };
    // The loose `/@<name>/` match is the source of truth for username
    // extraction on community-post URLs and any other URL that mentions an
    // account. It runs BEFORE `parsePostUrl` — that helper is owned by
    // ../utils/constants and is allowed to throw, return null, or return a
    // shape we don't expect; the loose regex is local, deterministic, and
    // can't fail. If neither matches, fall back to parsePostUrl as a last
    // resort (wrapped in try/catch so an exception there never strands the
    // username at '').
    const loose = s.match(/\/@([a-z0-9\.\-]+)(?:\/|$)/);
    if (loose) return { username: loose[1], tab: 'posts', modal: '', walletView: 'overview' };
    try {
        const p = parsePostUrl(s);
        if (p && p.author) return { username: p.author, tab: 'posts', modal: '', walletView: 'overview' };
    } catch {}
    return { username: '', tab: 'posts', modal: '', walletView: 'overview' };
};

const walletViewToTabValue = (v) => { const i = WALLET_VIEW_NAMES.indexOf(v); return i === -1 ? false : i; };
const tabValueToWalletView = (v) => WALLET_VIEW_NAMES[v] || 'overview';

const buildProfileUrl = (username, tab, modal, walletView) => {
    // No username → don't build a broken URL like `/@` or `/@/comments`.
    // Returning null lets callers detect this and bail (skip the navigation
    // rather than push a URL that won't parse back to anything resolvable,
    // which would strand the user on a route that no PAGE_ROUTES regex
    // matches and leaves `parsed.username` empty for every subsequent render).
    if (!username) return null;
    let url = `/@${username}`;
    if (tab && tab !== 'posts') url += `/${tab}`;
    if (modal) { url += `/${modal}`; if (modal === 'wallet' && walletView && walletView !== 'overview') url += `/${walletView}`; }
    return url;
};

const parsePayout = (raw) => parseFloat((raw || '0').replace(/[^0-9.\-]/g, '')) || 0;
const resolveDisplayName = (account, fallback) => { const dn = account._profile && account._profile.display_name; return (typeof dn === 'string' && dn.trim()) || account.name || fallback || ''; };

// ── Blur-aware sibling walk (dialog prev/next) — see Feed.js ───────────
// PaperCard owns the "is this card blurred" truth (author/server NSFW flag
// OR the on-device detector's cached verdict, honoured only while the
// user's "show NSFW" toggle is off); prev/next skips exactly those cards
// and an arrow only renders when the walk can land somewhere. The posts
// grid's measurer is keyed by item.id, so the card id equals the post id.
const isSamePost = (p, cur) => !!p && !!cur
    && p.permlink === cur.permlink
    && (p.author?.username || p.author) === (cur.author?.username || cur.author);

const findNavigableIndex = (list, from, dir, nsfwEnabled, getPost) => {
    for (let i = from + dir; i >= 0 && i < list.length; i += dir) {
        const p = getPost ? getPost(list[i]) : list[i];
        // Blog cards open in BlogPostDialog, never in PostDialog — step over.
        if (p && !isBlogCard(p) && !isArtworkBlurred(p, p.id, nsfwEnabled)) return i;
    }
    return -1;
};

// ── Portal blog posts in the posts tab ─────────────────────────────────
// The account's blog (get_discussions_by_blog) returns its portal blog posts
// alongside its artworks. They used to go through the artwork path: no body
// image → ImageMeasurer never sized them → the cell rendered nothing, so they
// were missing from the grid (and one with an image in its body would have
// shown up as a bogus artwork card). They now render as PaperCardBlog, as in
// FeedPersonal. Their height is the card's own layout, not an image, so they
// bypass ImageMeasurer: each gets a fixed placeholder entry (stable per card
// object, so identity holds across renders) and CellMeasurer measures the
// real card.
const BLOG_ENTRY_CACHE = new WeakMap();
const blogEntryOf = (card) => {
    let entry = BLOG_ENTRY_CACHE.get(card);
    if (!entry) {
        entry = { item: card, size: { id: card.id, width: 1, height: 1 } };
        BLOG_ENTRY_CACHE.set(card, entry);
    }
    return entry;
};
// An artwork the measurer hasn't listed yet: same "not sized" shape the
// cell renderer already skips (`!size.height`), so it keeps its place in the
// grid. MasonryExtended holds it as a zero-height hole — the blog cards
// behind it are placed meanwhile — and opens the space once it is sized.
const PENDING_ENTRY_CACHE = new WeakMap();
const pendingEntryOf = (post) => {
    let entry = PENDING_ENTRY_CACHE.get(post);
    if (!entry) {
        entry = { item: post, size: { id: post.id, width: 0, height: 0 } };
        PENDING_ENTRY_CACHE.set(post, entry);
    }
    return entry;
};

// A blog card can't blur its cover the way PaperCard blurs an artwork, so
// while "show NSFW" is off an nsfw-flagged blog card is shown without it.
// Cached per card object for the same identity reason.
const COVERLESS_CACHE = new WeakMap();
const withoutCover = (card) => {
    let copy = COVERLESS_CACHE.get(card);
    if (!copy) { copy = { ...card, image: null }; COVERLESS_CACHE.set(card, copy); }
    return copy;
};

const sameEntries = (a, b) => {
    if (!a || !b || a.length !== b.length) return false;
    for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) return false;
    return true;
};

// Which viewer a post URL opens in. The URL decides, exactly as it decides
// the host page in Index (hostPageForPostUrl): a community-post URL
// (/portal-N/@author/permlink) is a blog post → BlogPostDialog; any other
// post URL is an artwork → PostDialog.
const POST_KIND_ARTWORK = "artwork";
const POST_KIND_BLOG = "blog";
const postKindOfUrl = (pathname) => (isCommunityPostUrl(pathname) ? POST_KIND_BLOG : POST_KIND_ARTWORK);

// The URL a card pushes when opened is postUrlOf (utils/blogCard): blog
// cards build theirs from the portal slug they were classified with, so it
// always parses as a community post. The cards print the same address in
// their links' href.

// ── Parsed-metadata cache ───────────────────────────────────────────────
// json_metadata is consulted several times per post (NSFW here, the deleted
// flag, hydration) and AGAIN in the deferred voter-profile pass of every
// tab loader, which re-maps the SAME raw objects to patch avatars in. One
// WeakMap-cached parse per raw object; an edited post arrives as a NEW
// object from the node, so staleness is impossible. See Feed.js.
const JSON_META_CACHE = new WeakMap();
const getJsonMeta = (post) => {
    if (!post || typeof post !== 'object') return {};
    const raw = post.json_metadata;
    if (!raw) return {};
    if (typeof raw !== 'string') return raw;
    let meta = JSON_META_CACHE.get(post);
    if (meta === undefined) {
        try { meta = JSON.parse(raw) || {}; } catch { meta = {}; }
        JSON_META_CACHE.set(post, meta);
    }
    return meta;
};

// A post can declare NSFW via the "nsfw" tag or a top-level json_metadata
// boolean. Consumers must consult both signals or metadata-only NSFW posts
// slip through unblurred. Tag matching is case-insensitive.
const isNsfwPost = (post) => {
    const tags = post?._tags || [];
    if (tags.some(t => typeof t === 'string' && t.toLowerCase() === 'nsfw')) return true;
    const meta = getJsonMeta(post);
    if (meta && (meta.nsfw === true || meta.nsfw === 'true' || meta.nsfw === 1)) return true;
    const metaTags = (meta && Array.isArray(meta.tags)) ? meta.tags : [];
    return metaTags.some(t => typeof t === 'string' && t.toLowerCase() === 'nsfw');
};

// Soft-deleted content (meta.deleted set by the edit flow — a metadata
// flag, never a tag). Filtered out unconditionally — see Feed.js.
// isDeletedPost now lives in utils/constants. Feed, FeedPersonal, Profile and
// Community each carried a byte-identical private copy, and the two full-view
// dialogs need the same predicate against the enriched card shape. One
// definition, no drift.

// ── Root category / content type ───────────────────────────────────────
// A post's URL segment is NOT cosmetic: `hostPageForPostUrl` in constants
// routes `/portal-N/@a/p` to <Community> + <BlogPostDialog> and everything
// else to <Feed>/<Profile> + <PostDialog>. Get the segment wrong and a blog
// post opens in the artwork viewer — or, when nothing resolves at all,
// `buildPostUrl` falls through to its "general" placeholder and the link
// lands nowhere.
//
// On chain the category of a ROOT post is its `parent_permlink` (the
// community for a blog post, the first tag for a pixel art), and every
// comment beneath it inherits that same `category`. Both are read here so a
// blank `category` on a sanitised payload can't silently degrade to
// "general".
//
// NOTE the deliberate divergence from `isCommunityPermlink` below, which
// also accepts `pixa-N`: only `portal-N` is a routable community segment
// (COMMUNITY_TAG_REGEX is what the router itself tests), so URL decisions
// use the regex and the timeline's cosmetic blog/art labelling keeps its
// wider match.
const isCommunityCategory = (s) => COMMUNITY_TAG_REGEX.test(typeof s === 'string' ? s : '');

// resolveThreadRoot — the walk from a comment up to its thread root, for the
// timeline's references — lives in utils/threadRoot now: the comment cards
// and their menu need the same answer.

// Category of the root post a raw chain object belongs to. Read in order:
//
//   1. `category` — a root post's own, and the one every comment beneath it
//      inherits. Authoritative whenever it survives the payload.
//   2. the leading segment of `url` (`/category/@rootAuthor/rootPermlink…`,
//      with the commenter's own anchor appended on a comment). Validated
//      rather than split blindly, because pixaproxyapi's sanitizer fabricates
//      a segment-less `/@author/permlink` when it can't verify the real one —
//      the same shape that broke stored favorites.
//   3. `parent_permlink`, but ONLY on a root post.
//
// That last restriction is the whole point. `parent_permlink` is the category
// exclusively when `parent_author` is empty, i.e. the object IS a root post.
// On a comment it is the PARENT's permlink: the post's permlink for a
// top-level comment, the parent comment's for a nested reply. Reading it
// unconditionally makes every comment on a blog post resolve to a permlink
// instead of `portal-N` — which reads back as an artwork, and would build a
// URL pointing at nothing.
//
// A `portal-N` parent_permlink is accepted regardless: only a root post can
// have one, so its presence is proof on its own.
const resolveRootCategory = (raw) => {
    if (!raw) return '';
    if (raw.category) return raw.category;
    const m = typeof raw.url === 'string' ? raw.url.match(/^\/([a-z0-9\-]+)\/@/) : null;
    if (m) return m[1];
    const pp = raw.parent_permlink || '';
    if (COMMUNITY_TAG_REGEX.test(pp)) return pp;
    return raw.parent_author ? '' : pp;
};

// The rule, in full: anything inside a portal is a blog post, everything else
// is an artwork. The third state matters — '' means the payload carried no
// resolvable category at all, and a card that can't tell shows no chip rather
// than asserting the wrong one.
const resolveContentType = (raw) => {
    const cat = resolveRootCategory(raw);
    if (!cat) return '';
    return isCommunityCategory(cat) ? 'blog' : 'pixel_art';
};

// Portal blog post → the portal's own card shape (shared with Community and
// FeedPersonal), with this page's NSFW / soft-delete predicates so filtering
// stays uniform across both card kinds.
const enrichProfileBlogCard = (post, account, voterProfiles) => ({
    ...enrichPostForBlogCard(post, account, voterProfiles),
    nsfw: isNsfwPost(post), deleted: isDeletedPost(post), children: post.children ?? 0,
});

const enrichPostForCard = (post, account, voterProfiles) => {
    if (isPortalBlogPost(post)) return enrichProfileBlogCard(post, account, voterProfiles);
    const pp = parsePayout(post.pending_payout_value), tp = parsePayout(post.total_payout_value), cp = parsePayout(post.curator_payout_value);
    const payout = pp > 0 ? pp : tp + cp;
    const tags = post._tags || [], images = post._images || [], activeVotes = post.active_votes || [];
    const fi = images[0] ?? null;
    return {
        id: post._entity_id || post.id || `${post.author}_${post.permlink}`,
        author: { username: account.name || '', name: resolveDisplayName(account), image: account.image || account._profile?.profile_image || '' },
        title: post.root_title || post.title || '', image: fi ? (typeof fi === 'string' ? fi : fi.src) : null,
        date: post.created ? new Date(post.created).getTime() : Date.now(), payout: `$${payout.toFixed(2)}`,
        // Count by vote sign (rshares/percent), never by `weight` (curation weight is always >= 0).
        upVotesNumber: countUpvotes(activeVotes),
        downVotesNumber: countDownvotes(activeVotes),
        active_votes: activeVotes, net_rshares: post.net_rshares != null ? String(post.net_rshares) : '0',
        // Who shares the author reward, for the payout tooltip (PayoutSankey) — see Feed.js.
        beneficiaries: Array.isArray(post.beneficiaries) ? post.beneficiaries : [],
        _voter_profiles: voterProfiles || {}, nsfw: isNsfwPost(post), deleted: isDeletedPost(post), tags,
        permlink: post.permlink || '', category: resolveRootCategory(post), _content_type: post._content_type || resolveContentType(post) || 'pixel_art',
        _description_html: post._description_html || '', _summary: post._summary || '', json_metadata: post.json_metadata || '',
        children: post.children ?? 0, commentsNumber: post.children ?? 0,
        // What was burned for the post and when it is paid out — the card
        // menu's "Promote" reads them (utils/promotion).
        ...promotionFieldsOf(post),
        // Whether the post is minted as an NFT — see Feed.js.
        ...nftFieldsOf(post),
        // When the post was last edited — see Feed.js.
        ...historyFieldsOf(post),
    };
};

// ── Blog rows → cards ──────────────────────────────────────────────────
// An account's blog is NOT a list of its own posts: it also holds the posts
// the account reblogged, at the place and date of the reblog. Those are
// someone else's posts, and a reblog is told apart by one thing only — its
// `author` is not the blog's account (utils/reblog has the whole story, and
// blogRowsToCards the rule).
//
// The posts tab used to hand every row to enrichPostForCard with the
// profile's account, so a reblogged post was shown as the profile owner's:
// their name and avatar, a link to /category/@owner/permlink (a post that
// does not exist), votes cast on that same wrong reference, Edit / Delete
// in its menu on the owner's own profile, and an infinite scroll that ended
// whenever a reblog was the last row of a page (the cursor named the wrong
// author). Here a reblog keeps its real author — `authors` maps a name to
// its account once read (readReblogAuthors); until then the card shows the
// name with a blank avatar, which changes no height — and says who reblogged
// it (`reblogged_by`, printed by the card: "Reblogged by …").
const blogCardsOf = (rows, owner, authors, voterProfiles) =>
    blogRowsToCards(rows, owner, authors, (row, account) => enrichPostForCard(row, account, voterProfiles));

const enrichCommentForCard = (comment, account, index, voterProfiles) => {
    const pp = parsePayout(comment.pending_payout_value), tp = parsePayout(comment.total_payout_value), cp = parsePayout(comment.curator_payout_value);
    const payout = pp > 0 ? pp : tp + cp;
    const activeVotes = comment.active_votes || [];
    return {
        id: comment._entity_id || comment.id || `comment_${index}`,
        date: comment.created ? new Date(comment.created).getTime() : Date.now(), body: comment.body || '',
        title: comment.root_title || comment.parent_permlink || '',
        author: { username: account.name || '', name: resolveDisplayName(account), image: account.image || account._profile?.profile_image || '' },
        payout: `$${payout.toFixed(2)}`,
        upVotesNumber: countUpvotes(activeVotes),
        downVotesNumber: countDownvotes(activeVotes),
        active_votes: activeVotes, net_rshares: comment.net_rshares != null ? String(comment.net_rshares) : '0', _voter_profiles: voterProfiles || {},
        // Who shares the author reward, for the payout tooltip (PayoutSankey) —
        // see Feed.js. Comment entities carry it from pixaproxyapi v4.9.1.
        beneficiaries: Array.isArray(comment.beneficiaries) ? comment.beneficiaries : [],
        permlink: comment.permlink || '', parent_author: comment.parent_author || '', parent_permlink: comment.parent_permlink || '',
        root_author: comment.root_author || '', root_permlink: comment.root_permlink || '', category: resolveRootCategory(comment),
        // Type of the ROOT this comment hangs under — what the title links to,
        // and what the card's chip announces.
        _content_type: resolveContentType(comment),
        children: comment.children ?? 0, commentsNumber: comment.children ?? 0,
        // When the comment was last edited (utils/postHistory): the card
        // menu's "Edit History".
        ...historyFieldsOf(comment),
    };
};

const transformRepliesToCardFormat = (rawReplies, profileOwnerAccount, voterProfiles, fetchedAccounts) => {
    if (!Array.isArray(rawReplies)) return [];
    const accountByName = {};
    if (profileOwnerAccount?.name) accountByName[profileOwnerAccount.name] = profileOwnerAccount;
    if (Array.isArray(fetchedAccounts)) fetchedAccounts.forEach(a => { if (!a) return; const n = a.name || a._entity_id; if (n) { a.image = a.image || a._profile?.profile_image || ''; accountByName[n] = a; } });
    const resolve = (u) => accountByName[u] || { name: u, image: '', _profile: null };
    return rawReplies.map((r, i) => {
        const pp = parsePayout(r.pending_payout_value), tp = parsePayout(r.total_payout_value), cp = parsePayout(r.curator_payout_value);
        const payout = pp > 0 ? pp : tp + cp; const activeVotes = r.active_votes || [];
        const ra = resolve(r.author || ''), pa = resolve(r.parent_author || '');
        return {
            id: r._entity_id || r.id || `reply_${i}`, date: r.created ? new Date(r.created).getTime() : Date.now(),
            body: r.body || '', title: r.root_title || r.parent_permlink || '',
            author: { username: ra.name || r.author, name: resolveDisplayName(ra, r.author), image: ra.image || ra._profile?.profile_image || '' },
            replyTo: { username: pa.name || r.parent_author, name: resolveDisplayName(pa, r.parent_author), image: pa.image || pa._profile?.profile_image || '' },
            payout: `$${payout.toFixed(2)}`,
            upVotesNumber: countUpvotes(activeVotes),
            downVotesNumber: countDownvotes(activeVotes),
            active_votes: activeVotes, net_rshares: r.net_rshares != null ? String(r.net_rshares) : '0', _voter_profiles: voterProfiles || {}, originalComment: '',
            // Who shares the author reward, for the payout tooltip (PayoutSankey) —
            // see Feed.js. Comment entities carry it from pixaproxyapi v4.9.1.
            beneficiaries: Array.isArray(r.beneficiaries) ? r.beneficiaries : [],
            permlink: r.permlink || '', parent_author: r.parent_author || '', parent_permlink: r.parent_permlink || '',
            root_author: r.root_author || '', root_permlink: r.root_permlink || '', category: resolveRootCategory(r),
            _content_type: resolveContentType(r),
            // When the reply was last edited — see enrichCommentForCard.
            ...historyFieldsOf(r),
        };
    }).sort((a, b) => b.date - a.date);
};

// ── Timeline parser ────────────────────────────────────────────────────
// Detect if a parent_permlink is a community (pixa-NNN or portal-NNN style) vs a
// plain tag/category (e.g. "woman", "space", "clown"). Community → blog post;
// plain tag → pixel-art post. The leading 'hive-' style numeric-suffix community
// convention is preserved here under the 'pixa-'/'portal-' prefixes.
const isCommunityPermlink = (s) => typeof s === 'string' && /^(pixa|portal)-\d+$/.test(s);

// ── Fonts the list rows use ────────────────────────────────────────────
// Families of one mounted row of a list tab (rows of a tab share their
// component, so one stands for all), lower-cased and unquoted.
const FONT_EPOCH_DEBOUNCE_MS = 250;
const normalizeFamily = (f) => String(f || "").trim().replace(/^["']|["']$/g, "").toLowerCase();
const familiesUsedBy = (masonry) => {
    const root = masonry && masonry._scrollingContainer;
    const row = root && root.querySelector(".ReactVirtualized__Masonry__innerScrollContainer > *");
    if (!row) return null;
    const out = new Set();
    const nodes = [row, ...row.querySelectorAll("*")];
    for (let i = 0; i < nodes.length && i < 60; i++) {
        const fam = window.getComputedStyle(nodes[i]).fontFamily || "";
        fam.split(",").forEach((f) => out.add(normalizeFamily(f)));
    }
    return out;
};

// A comment op carries the whole post body (base64 images included) and a
// deep timeline keeps a record per event: the inspector gets the first few
// thousand characters of any string field, and says so.
const TIMELINE_RECORD_CLIP = 4096;

const parseAccountHistoryToTimeline = (historyOps, username) => {
    if (!Array.isArray(historyOps)) return [];
    const events = [];
    for (let i = 0; i < historyOps.length; i++) {
        const entry = historyOps[i]; if (!entry || !Array.isArray(entry) || entry.length < 2) continue;
        const [opIndex, trx] = entry; if (!trx?.op || !Array.isArray(trx.op) || trx.op.length < 2) continue;
        // Stable globally-unique id. Block coordinates alone are NOT unique:
        // virtual ops (curation/author rewards, payout updates, account_created,
        // fill_order…) share trx_in_block (0xFFFFFFFF) and op_in_trx (0) inside
        // a block and are only told apart by `virtual_op` — and the previous
        // timestamp tiebreaker was dead code (`trx.timestamp | 0` on a string
        // is always 0) — so every same-block virtual-op burst collapsed to a
        // single id: duplicate Masonry React keys (misplaced / overlapping
        // rows) and false dedup hits in loadMoreTimeline. The account-history
        // sequence number (opIndex) is unique and stable per account, so
        // including it makes collisions impossible. Sorting still happens by
        // timestamp; the id is only for React keys + dedup. _histIndex stays
        // as the sort tiebreaker and the fallback pagination cursor.
        const blk = trx.block|0, tib = trx.trx_in_block|0, oit = trx.op_in_trx|0, vop = trx.virtual_op|0;
        const evId = `b${blk}_t${tib}_o${oit}_v${vop}_h${opIndex|0}`;
        const [opType, d] = trx.op; let ev = { id: evId, _histIndex: opIndex|0, timestamp: trx.timestamp || '' };
        switch (opType) {
            case 'vote':
                // For incoming votes the post is by the profile owner. For outgoing
                // votes the post is by d.author. In either case carry postAuthor +
                // postPermlink so the UI can navigate to the post on click.
                if (d.voter === username) {
                    ev.type = "outgoing_vote";
                    ev.author = d.author||''; ev.postAuthor = d.author||''; ev.postPermlink = d.permlink||'';
                    ev.postTitle = d.permlink||''; ev.strength = Math.abs(d.weight||0)/100;
                    ev.voteType = (d.weight||0)<0?"down":"up";
                } else {
                    ev.type = "incoming_vote";
                    ev.voter = d.voter||''; ev.postAuthor = username; ev.postPermlink = d.permlink||'';
                    ev.postTitle = d.permlink||''; ev.strength = Math.abs(d.weight||0)/100;
                    ev.voteType = (d.weight||0)<0?"down":"up";
                }
                break;
            case 'comment':
                if (!d.parent_author || d.parent_author === '') {
                    // Top-level post by the profile owner. The title field on a
                    // comment_operation is the human-readable title — we keep it
                    // alongside the permlink (used for the URL) so the timeline
                    // can show the title but still navigate to the post.
                    ev.type = "post_created";
                    ev.title = d.title || d.permlink || '';
                    ev.postAuthor = d.author||username;
                    ev.postPermlink = d.permlink||'';
                    // parent_permlink for a top-level post is the community
                    // ("pixa-…") for a blog post, or a tag ("woman", "space") for
                    // a pixel-art post — see isCommunityPermlink.
                    ev.community = d.parent_permlink || '';
                    ev.isBlog = isCommunityPermlink(d.parent_permlink);
                    ev.contentType = ev.isBlog ? "blog" : "art";
                } else if (d.author !== username) {
                    // Someone's reply to this account. The link opens the
                    // reply itself, in its thread.
                    ev.type = "reply_received";
                    ev.author = d.author||''; ev.postAuthor = d.author||''; ev.postPermlink = d.permlink||'';
                    ev.postTitle = d.parent_permlink||'';
                    ev.commentPreview = ownString((d.body||'').slice(0,120));
                } else {
                    ev.type = "comment_created";
                    ev.author = d.parent_author||''; ev.postAuthor = d.parent_author||''; ev.postPermlink = d.parent_permlink||'';
                    ev.postTitle = d.parent_permlink||'';
                    // An owned copy: a bare slice would keep the whole body alive.
                    ev.commentPreview = ownString((d.body||'').slice(0,120));
                }
                break;
            case 'transfer': if (d.from === username) { ev.type = "outgoing_transfer"; ev.to = d.to||''; } else { ev.type = "incoming_transfer"; ev.from = d.from||''; } ev.amount = d.amount||'0'; ev.currency = (d.amount||'').includes('PXS')?'PXS':'PIXA'; ev.memo = d.memo||''; break;
            case 'curation_reward': ev.type = "curation_reward"; ev.pxp = d.reward||'0'; ev.pxs = '0'; ev.usdValue = '0'; ev.postAuthor = d.comment_author||''; ev.postPermlink = d.comment_permlink||''; ev.postTitle = d.comment_permlink||''; break;
            case 'author_reward': ev.type = "author_reward"; ev.pxp = d.vesting_payout||'0'; ev.pxs = d.pxs_payout||d.sbd_payout||'0'; ev.usdValue = '0'; ev.postAuthor = d.author||username; ev.postPermlink = d.permlink||''; ev.postTitle = d.permlink||''; break;
            case 'limit_order_create': case 'fill_order': ev.type = "market_order"; ev.fromCurrency = (d.amount_to_sell||'').includes('PXS')?'PXS':'PIXA'; ev.toCurrency = ev.fromCurrency==='PIXA'?'PXS':'PIXA'; ev.fromAmount = d.amount_to_sell||d.current_pays||'0'; ev.toAmount = d.min_to_receive||d.open_pays||'0'; break;
            case 'claim_reward_balance': ev.type = "curation_reward"; ev.pxp = d.reward_vests||d.reward_pixa||'0'; ev.pxs = d.reward_pxs||'0'; ev.usdValue = '0'; ev.postTitle = 'Reward claim'; break;
            case 'transfer_to_vesting': if (d.from && d.from !== username) { ev.type = "incoming_transfer"; ev.from = d.from; } else { ev.type = "outgoing_transfer"; ev.to = d.to||username; } ev.amount = d.amount||'0'; ev.currency = 'PIXA'; ev.memo = 'Power Up'; break;
            case 'account_create': ev.type = "account_create"; ev.creator = d.creator||''; ev.newAccount = d.new_account_name||''; ev.fee = d.fee||'0'; ev.memo = d.json_metadata||''; break;
            case 'account_created': ev.type = "account_created"; ev.creator = d.creator||''; ev.newAccount = d.new_account_name||''; ev.initialDelegation = d.initial_delegation||'0'; ev.initialVestingShares = d.initial_vesting_shares||'0'; break;
            case 'account_update2': ev.type = "profile_update"; ev.account = d.account||username; ev.postingJsonMetadata = d.posting_json_metadata||''; ev.jsonMetadata = d.json_metadata||''; break;
            case 'comment_payout_update': ev.type = "payout_update"; ev.author = d.author||''; ev.postAuthor = d.author||''; ev.postPermlink = d.permlink||''; ev.postTitle = d.permlink||''; ev.title = d.permlink||''; break;
            case 'delegate_vesting_shares':
                // The amount field on a delegate_vesting_shares op already includes
                // its unit (e.g. "50.000000 VESTS"). Renderer used to print
                // `${amount} ${currency}` which produced "VESTS VESTS". Strip the
                // numeric portion into `amount`, leave currency empty so the
                // renderer just prints "Sent 50 VESTS".
                if (d.delegator === username) { ev.type = "outgoing_transfer"; ev.to = d.delegatee||''; }
                else { ev.type = "incoming_transfer"; ev.from = d.delegator||''; }
                ev.amount = d.vesting_shares||'0';
                ev.currency = ''; // amount already carries the unit
                ev.memo = 'Delegation';
                break;
            case 'nft': case 'nft_sold': case 'nft_royalty': {
                // NFTs (hardfork 31). One purchase is up to three entries of a
                // history — the buyer's own operation, nft_sold, nft_royalty:
                // utils/nftHistory says what each is for this account, and
                // the ones that only repeat another are left out.
                const nft = nftEventOf(opType, d, username);
                if (!nft || nft.repeated || !nftTitleOf(nft)) continue;
                ev.type = "nft"; ev.nft = nft;
                ev.postAuthor = nft.author; ev.postPermlink = nft.permlink; ev.postTitle = nft.permlink;
                break;
            }
            default: continue;
        }
        ev.side = timelineSideOf(ev, username);
        // The chain view of the event — op, payload, transaction and block —
        // for the transaction inspector. Long strings are clipped (see
        // TIMELINE_RECORD_CLIP).
        ev._record = toHistoryRecord(opIndex, trx, { clip: TIMELINE_RECORD_CLIP });
        events.push(ev);
    }
    // Primary key: timestamp (newest first). Secondary key: account-history
    // index (newest = higher index). When two ops share a timestamp (e.g. a
    // vote → unvote → revote burst in one block, or virtual ops backfilled
    // at the same chain time), the _histIndex tiebreaker keeps the order
    // deterministic and consistent with chain-time ordering.
    return events.sort((a, b) => {
        const dt = parseTimestamp(b.timestamp) - parseTimestamp(a.timestamp);
        if (dt !== 0) return dt;
        return (b._histIndex|0) - (a._histIndex|0);
    });
};

// Only the profile owner's own avatar is seeded. Every voter's account used
// to be fetched here and its avatar kept in the card list for the whole visit,
// only for the voting list, which already fetches the voters it is missing
// when it opens (VotingListModal). Kept async with the same signature so the
// call sites stay as they are.
const fetchVoterProfiles = async (items, account, api) => {
    const profiles = {}; if (account?.name) profiles[account.name] = account.image;
    return profiles;
};

// Shared with Feed / FeedPersonal / Community (utils/voteSync): patches the
// card AND registers the vote as pending, so the tab-switch refetch — which
// hits hivemind before it has indexed the vote's block — re-applies it instead
// of dropping it. See Feed.js for the full story.
const applyVoteToPost = (post, permlink, voter, weight) => applyOptimisticVote(post, permlink, voter, weight);

// ── Content hydration for comments ─────────────────────────────────────
const hydrateContent = (content) => {
    if (content._images && content._tags) return content;
    const meta = getJsonMeta(content);
    if (!content._images) {
        const body = content.body || '', imgs = [];
        let m; const re1 = /<img[^>]+src=["']([^"']+)["'][^>]*>/gi;
        while ((m = re1.exec(body)) !== null) imgs.push({ src: m[1], alt: '', is_base64: m[1].startsWith('data:'), index: imgs.length });
        if (!imgs.length) { const re2 = /!\[([^\]]*)\]\(([^)]+)\)/g; while ((m = re2.exec(body)) !== null) imgs.push({ src: m[2], alt: m[1]||'', is_base64: m[2].startsWith('data:'), index: imgs.length }); }
        // Array only: a blog post's meta.image is a string (its cover), and
        // `.forEach` on it threw — orphan blog posts resolve through here too.
        if (!imgs.length && Array.isArray(meta.image)) meta.image.forEach((src, i) => { if (typeof src === 'string' && src) imgs.push({ src, alt: '', is_base64: src.startsWith('data:'), index: i }); });
        content._images = imgs;
    }
    if (!content._tags) content._tags = meta.tags || [];
    if (!content._description_html && !content._summary) { const s = (content.body||'').replace(/<img[^>]*>/gi,'').replace(/!\[[^\]]*\]\([^)]+\)/g,'').replace(/<[^>]+>/g,'').trim(); if (s.length) content._summary = s.length > 300 ? s.slice(0,300)+'…' : s; }
    // Was hardcoded to 'pixel_art', which made every root loaded from a
    // comment an artwork regardless of where it actually lives — including
    // the blog posts this function exists to hydrate.
    if (!content._content_type) content._content_type = resolveContentType(content) || 'pixel_art';
    return content;
};

// Fetch a single post by author/permlink for direct-URL (orphan) loads.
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
// `kind` is the URL's post kind: a community-post URL is always handed the
// blog-card shape (what BlogPostDialog reads — Community and FeedPersonal do
// the same for every post they resolve by URL), anything else goes through
// the card classifier as usual.
const fetchOrphanPost = async (api, author, permlink, kind = POST_KIND_ARTWORK) => {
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
                console.warn('[Profile] getContent failed:', e && e.message);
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
                _content_type: kind === POST_KIND_BLOG ? 'blog' : 'pixel_art',
            };
        }

        // hydrateContent derives a missing type from the category; a post
        // reached through a community-post URL is a blog post regardless.
        if (kind === POST_KIND_BLOG && !content._content_type) content._content_type = 'blog';
        hydrateContent(content);
        return overlayPendingVote(kind === POST_KIND_BLOG
            ? enrichProfileBlogCard(content, authorAccount, {})
            : enrichPostForCard(content, authorAccount, {}));
    } catch (e) {
        console.warn('[Profile] fetchOrphanPost failed:', e && e.message);
        return null;
    }
};


// ╔══════════════════════════════════════════════════════════════════════╗
// ║  4. HOOKS                                                           ║
// ╚══════════════════════════════════════════════════════════════════════╝

// ── Bounded reads ──────────────────────────────────────────────────────
// A node call that never answers used to hold the whole page: the profile
// header waited on a 4-way Promise.all, the post grid waited on the header
// (readyName), and a tab whose fetch hung kept its in-flight counter up
// forever, which also blocked its load-more. Every read on the profile's
// load path is now capped. TIMED_OUT / READ_FAILED are told apart from a
// genuine empty answer, so a failure is retried instead of being shown as
// "no posts yet".
const TIMED_OUT = Symbol('timed_out');
const READ_FAILED = Symbol('read_failed');
const PROFILE_READ_TIMEOUT_MS = 10000;
const TAB_READ_TIMEOUT_MS = 12000;
const bounded = (promiseOrFn, ms) => new Promise((resolve) => {
    let settled = false;
    const t = setTimeout(() => { if (!settled) { settled = true; resolve(TIMED_OUT); } }, ms);
    let p;
    try { p = typeof promiseOrFn === 'function' ? promiseOrFn() : promiseOrFn; } catch (e) { p = Promise.reject(e); }
    Promise.resolve(p).then(
        (v) => { if (!settled) { settled = true; clearTimeout(t); resolve(v); } },
        (e) => { if (!settled) { settled = true; clearTimeout(t); console.warn('[Profile] read failed:', e && e.message); resolve(READ_FAILED); } },
    );
});
const isFailure = (v) => v === TIMED_OUT || v === READ_FAILED;
// Retry schedule for a tab whose fetch failed (or came back empty for an
// account the chain says has content): 1.5 s, 4 s, 9 s — then it stops and
// the empty state shows (pull to refresh retries again).
const TAB_RETRY_DELAYS_MS = [1500, 4000, 9000];

// ── useProfileData ─────────────────────────────────────────────────────
const useProfileData = (api, pathname) => {
    const [account, setAccount] = useState({});
    const [isOwnProfile, setIsOwnProfile] = useState(false);
    // Logged-in account: one source (useActiveAccount — newest read wins,
    // session events, focus). It used to be read INSIDE loadProfile, as the
    // second of four parallel reads that the profile header — and through
    // readyName the whole post grid — waited on; a slow session read (vault
    // restoring) delayed the posts, and a login landing mid-load could be
    // overwritten by the stale answer. Own-profile / follow state are now
    // derived from it in an effect below, off the load path.
    const { user: loggedInUser, refresh: refreshActiveAccount } = useActiveAccount(api);
    const [following, setFollowing] = useState(false);
    const [subscriptions, setSubscriptions] = useState([]);
    const [vpMana, setVpMana] = useState(null);
    const [rcMana, setRcMana] = useState(null);
    const [isLoading, setIsLoading] = useState(false);
    // Name of the profile whose real fetch has completed (found or not).
    // The `{ name }` placeholder committed while the API initializes does
    // NOT count: the tab loader waits for this, because its own effect only
    // re-runs on a NAME change — the placeholder already carries the name,
    // so the tabs used to try once against a cold API, bail, and never
    // retry (an empty "no posts yet" profile after a refresh).
    const [readyName, setReadyName] = useState('');

    const prevUsernameRef = useRef('');
    // Name a load chain is currently running for (its API-readiness poll
    // included), so the URL sync's cold-entry recovery below doesn't start a
    // second, identical chain next to the mount's — two full profile fetches
    // and an isLoading flip-flop on every cold entry.
    const loadingNameRef = useRef('');
    // Live api ref — `loadProfile` schedules a recursive setTimeout to poll
    // for api.initialized, and the original implementation closed over the
    // `api` prop value via useCallback's closure. On cold-entry, the api
    // prop is null at first mount (setPageComponent fires in the same effect
    // tick as the proxy API's dynamic import, so apiRef.current in Index is
    // still null when Profile's element is created). The original closure
    // therefore polled `null?.initialized` forever; when Index later
    // dispatched a rebuilt element with `api=pixaAPI`, useCallback created a
    // NEW loadProfile with the right api, but the recursive setTimeout chain
    // from the first mount kept invoking the OLD function. Reading the api
    // through a ref decouples polling from the closure: each tick reads the
    // current api, so as soon as Index's apiRef-sync useEffect runs with the
    // new prop, this poll picks up the ready instance and proceeds.
    const apiRef = useRef(api);
    useEffect(() => { apiRef.current = api; }, [api]);

    const loadProfile = useCallback(async (name) => {
        // A newer navigation took over (prevUsernameRef is always set before
        // a load is requested): drop this call — including a 250 ms
        // API-readiness poll still running for a profile the reader left.
        if (name && prevUsernameRef.current !== name) return;
        if (name) loadingNameRef.current = name;
        const api = apiRef.current;
        if (!name || !api?.initialized) {
            if (name && !api?.initialized) {
                // Eagerly populate the account with the name we know from
                // the URL so the sidebar / mobile card show the username
                // immediately, even while we wait for the API to initialize.
                // Without this, cold-entry to a post URL shows an empty
                // profile shell behind the dialog until api init completes
                // (which can be several seconds on slow connections, or
                // forever if api init silently fails). We only set it if
                // the current account is empty OR for a different name so
                // we don't clobber a richer account already in state.
                setAccount(prev => {
                    if (!prev?.name || prev.name !== name) return { name };
                    return prev;
                });
                setTimeout(() => loadProfile(name), 250);
            }
            return;
        }
        setIsLoading(true);
        try {
            // Four reads that depend only on `name` (or nothing), in parallel.
            // getFollowCount joined the batch — it was a serial await after it,
            // needlessly delaying the header's follower/following counts.
            // Every read is capped (bounded): one that never answers can no
            // longer hold the header — and through readyName, the post grid.
            const [accsR, subsR, fcR] = await Promise.all([
                bounded(() => api.accounts.getAccounts([name], true), PROFILE_READ_TIMEOUT_MS),
                bounded(() => api.communities.getSubscriptions(name), PROFILE_READ_TIMEOUT_MS),
                bounded(() => api.follow.getFollowCount(name), PROFILE_READ_TIMEOUT_MS),
            ]);
            const accs = isFailure(accsR) ? [] : accsR;
            const subs = isFailure(subsR) ? [] : subsR;
            const fc = isFailure(fcR) ? { follower_count: 0, following_count: 0 } : fcR;
            // The account read itself failed: the tabs still load (they only
            // need the name), and the header is fetched again shortly.
            if (isFailure(accsR)) {
                setTimeout(() => { if (prevUsernameRef.current === name && !accountRef.current?._profile) refreshAccountRef.current?.(); }, 3000);
            }
            // Superseded while in flight (A → B navigation, A answering last):
            // committing now would put A's header over B's page. The newer
            // load owns isLoading.
            if (prevUsernameRef.current !== name) return;
            if (loadingNameRef.current === name) loadingNameRef.current = '';
            const acc = accs?.[0];
            rememberAccounts(accs);
            if (!acc) { batch(() => { setAccount({ name }); setIsLoading(false); setReadyName(name); }); return; }
            acc.follower_count = fc?.follower_count || 0; acc.following_count = fc?.following_count || 0;
            acc.image = acc._profile?.profile_image || ''; acc.cover_image = acc._profile?.cover_image || '';

            // ── Commit the profile NOW (single batched render) ─────────────
            // Header (name, counts, avatar/cover) AND the post-grid load (which
            // is gated on account.name in loadTabData) no longer wait on the
            // follow-state scan below. `following` is reset so a previous
            // profile's value can't linger while the real one resolves.
            batch(() => {
                setAccount(acc);
                setSubscriptions(subs || []);
                setIsLoading(false);
                setReadyName(name);
            });

            // (Own-profile / follow state: derived from the active account in
            // the viewer effect below, not here.)

            // Deferred: mana + subscription enrichment
            api.rc.getVPMana(name).then(setVpMana).catch(() => {});
            api.rc.getRCMana(name).then(setRcMana).catch(() => {});
            if (subs?.length) {
                const cNames = subs.map(s => Array.isArray(s) ? s[0] : s?.name||s?.community||'').filter(Boolean);
                if (cNames.length) {
                    Promise.all([loadAvatars(api, cNames), api.communities?.listCommunities?.({sort:'rank',limit:100}).catch(()=>[])]).then(([pa, cl]) => {
                        const imgMap = {}, aboutMap = {};
                        (pa||[]).forEach(p => { if (p?.name) imgMap[p.name] = p._profile?.profile_image||''; });
                        (Array.isArray(cl)?cl:[]).forEach(c => { if (c?.name) aboutMap[c.name] = c.about||''; });
                        setSubscriptions(subs.map(s => { const cn = Array.isArray(s)?s[0]:s?.name||s?.community||''; const img = imgMap[cn]||'', ab = aboutMap[cn]||''; if (!img&&!ab) return s; if (Array.isArray(s)) return {name:s[0],title:s[1]||s[0],role:s[2]||'guest',userTitle:s[3]||'',image:img,about:ab}; return {...s,image:img||s.image||'',about:ab||s.about||''}; }));
                    }).catch(() => {});
                }
            }
        } catch (e) {
            console.error('[Profile] load error:', e);
            if (loadingNameRef.current === name) loadingNameRef.current = '';
            if (prevUsernameRef.current === name) batch(() => { setIsLoading(false); setReadyName(name); });
        }
    }, []);

    useEffect(() => {
        actions.trigger_page_render_complete(); actions.trigger_loading_update(0);
        // Cancelled on unmount so a quick page switch can't fire a stale
        // progress update onto the next page.
        const loadingTimer = setTimeout(() => actions.trigger_loading_update(100), 300);
        // Always derive the initial username from the LIVE URL, not the
        // pathname prop. Profile is memo-wrapped and the parent may not
        // re-render with a fresh prop after every HISTORY.push, so reading
        // HISTORY.location.pathname here guarantees we pick up the actual
        // current URL even when the prop is stale (e.g. mid-dialog the prop
        // is still the cold-entry post URL).
        const initialPath = HISTORY.location.pathname || pathname;
        const name = parseProfilePathname(initialPath).username;
        prevUsernameRef.current = name;
        if (name) loadProfile(name);
        return () => clearTimeout(loadingTimer);
    }, []);

    // Subscribe directly to HISTORY changes so the profile loads in step
    // with the URL even when the parent doesn't propagate a new pathname
    // prop (see the memo wrap on the default export — Index can't always
    // shallow-compare its way to a re-render here).
    //
    // Reading `account.name` through a ref keeps the listener subscription
    // stable across account loads — without the ref, the effect would tear
    // down and re-establish the listener every time a fetch flipped
    // account.name, and we'd lose the listener mid-navigation if React
    // batched the cleanup with another state update.
    const accountNameRef = useRef(account.name);
    useEffect(() => { accountNameRef.current = account.name; }, [account.name]);
    // Full account mirror for handlers that only need FALLBACK values (the
    // follower/following counts below). Reading through the ref keeps those
    // subscriptions/callbacks stable across account state changes — without
    // it, the profile_updated listener tore down and re-subscribed, and
    // refreshAccount re-allocated, on EVERY account update (follow toggles,
    // count patches, refetches).
    const accountRef = useRef(account);
    useEffect(() => { accountRef.current = account; }, [account]);
    useEffect(() => {
        const sync = (path) => {
            // A post dialog on top of the page: its URL names the POST's
            // author, not this page's profile — keep the loaded profile (see
            // pagePathname in the component). Only a cold entry straight
            // onto a post URL, with nothing requested yet, derives it there.
            if (prevUsernameRef.current && isPostUrl(path)) return;
            const newName = parseProfilePathname(path).username;
            if (!newName) return;
            // Reload on (a) name change, OR (b) we still have no account
            // loaded for this name (cold-entry recovery when the initial
            // load was racing with api init or returned an empty result) —
            // unless a load chain for it is still running.
            if (newName !== prevUsernameRef.current
                || (!accountNameRef.current && loadingNameRef.current !== newName)) {
                prevUsernameRef.current = newName;
                loadProfile(newName);
            }
        };
        sync(HISTORY.location.pathname || pathname);
        const unlisten = HISTORY.listen(h => sync(h.location.pathname));
        return unlisten;
    }, [pathname, loadProfile]);

    // Profile update event listener. Fallback counts are read through
    // accountRef so `account` can stay OUT of the deps — the previous
    // [api, pathname, account] deps re-subscribed this listener on every
    // account state change (every follow toggle / count patch / refetch).
    useEffect(() => {
        if (!api?.eventEmitter) return;
        const handler = (data) => {
            const name = parseProfilePathname(pathname).username;
            if (data?.account?.toLowerCase() === name) {
                setTimeout(() => { api.accounts.getAccounts([name], true).then(async (accs) => { if (!accs?.[0]) return; rememberAccounts(accs); const a = accs[0]; a.image = a._profile?.profile_image||''; a.cover_image = a._profile?.cover_image||''; try { const fc = await api.follow.getFollowCount(name); a.follower_count = fc.follower_count||0; a.following_count = fc.following_count||0; } catch { a.follower_count = accountRef.current.follower_count||0; a.following_count = accountRef.current.following_count||0; } setAccount(a); }).catch(()=>{}); }, 1500);
            }
        };
        api.eventEmitter.on('profile_updated', handler);
        return () => api.eventEmitter.off('profile_updated', handler);
    }, [api, pathname]);

    // ── Viewer state: own-profile flag + Follow button ──────────────────
    // Derived from the active account (useActiveAccount) and the profile on
    // screen, re-run whenever either changes — a login, unlock, account
    // switch or late session restore while staying on this @page, as well as
    // a profile switch. Viewer-scoped only: the profile's account, posts,
    // comments and timeline are identity-independent and are not refetched.
    // getFollowing pulls up to 1000 entries for one boolean, so it never
    // gates anything — the button flips when it lands. `readyName` is a dep
    // so the derivation runs again once the real account has loaded (the
    // name alone doesn't change between the placeholder and the real one).
    useEffect(() => {
        const name = account?.name || '';
        if (!name) return undefined;
        const own = !!(loggedInUser && loggedInUser.toLowerCase() === name.toLowerCase());
        setIsOwnProfile(own);
        if (!loggedInUser || own) { setFollowing(false); return undefined; }
        const a = apiRef.current;
        if (!a?.initialized || !a.follow?.getFollowing) return undefined;
        let cancelled = false;
        bounded(() => a.follow.getFollowing(loggedInUser, '', 'blog', 1000), PROFILE_READ_TIMEOUT_MS).then((fl) => {
            if (cancelled || prevUsernameRef.current !== name || isFailure(fl)) return;
            setFollowing(Array.isArray(fl) && fl.some(f => (f.following || '').toLowerCase() === name.toLowerCase()));
        });
        return () => { cancelled = true; };
    }, [loggedInUser, account?.name, readyName]);

    const toggleFollowing = useCallback(() => {
        if (!api || !account?.name || !loggedInUser) return;
        const nf = !following;
        const ua = { ...account, follower_count: Math.max(0, (account.follower_count||0) + (nf?1:-1)) };
        setFollowing(nf); setAccount(ua);
        (async () => { try { if (nf) await api.broadcast.follow(loggedInUser, account.name); else await api.broadcast.unfollow(loggedInUser, account.name); } catch { setFollowing(!nf); setAccount({ ...account }); } })();
    }, [api, account, following, loggedInUser]);

    // Re-read the profile's account (header, counts). Resolves once the first
    // read has landed (pull-to-refresh waits on it); `again` also re-reads
    // 3 s later, for the edit dialog — the chain needs a block to show it.
    // Never commits over a profile the reader has since left.
    const refreshAccount = useCallback((again = true) => {
        const name = prevUsernameRef.current || parseProfilePathname(pathname).username;
        const a = apiRef.current;
        if (!a?.initialized || !name) return Promise.resolve();
        // Fallback counts via accountRef (not the `account` closure) so this
        // callback — and the memoized profile object it feeds — doesn't
        // re-allocate on every account state change.
        const doRefresh = () => bounded(() => a.accounts.getAccounts([name], true), PROFILE_READ_TIMEOUT_MS).then(async (accs) => {
            if (isFailure(accs) || !accs?.[0] || prevUsernameRef.current !== name) return;
            rememberAccounts(accs);
            const acc = accs[0]; acc.image = acc._profile?.profile_image||''; acc.cover_image = acc._profile?.cover_image||'';
            const fc = await bounded(() => a.follow.getFollowCount(name), PROFILE_READ_TIMEOUT_MS);
            if (!isFailure(fc) && fc) { acc.follower_count = fc.follower_count||0; acc.following_count = fc.following_count||0; }
            else { acc.follower_count = accountRef.current.follower_count||0; acc.following_count = accountRef.current.following_count||0; }
            if (prevUsernameRef.current !== name) return;
            setAccount(acc);
        });
        const first = doRefresh();
        if (again !== false) setTimeout(doRefresh, 3000);
        return first;
    }, [pathname]);
    const refreshAccountRef = useRef(refreshAccount);
    refreshAccountRef.current = refreshAccount;

    // Pull-to-refresh, header half: the viewer and the profile's account.
    const refreshProfile = useCallback(() => {
        refreshActiveAccount();
        return refreshAccount(false);
    }, [refreshAccount, refreshActiveAccount]);

    const onFollowCountsUpdated = useCallback((fc, fgc) => setAccount(a => ({ ...a, follower_count: fc, following_count: fgc })), []);

    // Stable return identity: re-allocate only when a field actually changes.
    // This object was previously a fresh literal every render, which forced
    // every downstream memo keyed on `profile` (sidebarProps, the comment/reply
    // cell renderers) to recompute on every parent render — scroll ticks
    // included. Memoizing lets those bail when nothing relevant moved.
    // setAccount is a stable useState setter, so it's intentionally not a dep.
    return useMemo(() => ({
        account, isOwnProfile, loggedInUser, following, subscriptions, vpMana,
        rcMana, isLoading, readyName, toggleFollowing, refreshAccount, refreshProfile, onFollowCountsUpdated,
        setAccount,
    }), [account, isOwnProfile, loggedInUser, following, subscriptions, vpMana,
        rcMana, isLoading, readyName, toggleFollowing, refreshAccount, refreshProfile, onFollowCountsUpdated]);
};

// ── useTabData ─────────────────────────────────────────────────────────
// Per-tab bookkeeping: one bit per tab.
const tabBit = (cat) => 1 << cat;

// Who a row is: author/permlink for posts, comments and replies, the
// account-history id for timeline events.
const rowIdentity = (x) => {
    if (!x) return '';
    if (x.permlink) {
        const a = x.author;
        const who = a && typeof a === 'object' ? (a.username || '') : (a || '');
        return `${who}/${x.permlink}`;
    }
    return String(x.id);
};

// The height-relevant content of a row, per list tab (comments, history):
// what has to change for its measured height to go stale.
// Handed to that tab's MasonryExtended as `cellLayoutKey` (rowLayoutKey):
// a row whose shape changes is re-measured in place and the rows past it
// re-flow. Votes, payouts and avatars repaint in place and are deliberately
// left out. (The posts grid uses PaperCard's own paperCardLayoutKey.)
const ROW_SHAPES = {
    [TAB_COMMENTS]: (c) => `${rowIdentity(c)}|${c.title}|${c.body}|${(c.replyTo && c.replyTo.username) || ''}`,
    [TAB_HISTORY]: (e) => rowIdentity(e),
};
// One string per row object and text epoch (a render then costs a WeakMap
// lookup per cell). The epoch — see textEpochRef in the page — moves when
// the rows' copy reflows without the rows changing: a language switch, a
// web font arriving. It is part of every key, so the tab's MasonryExtended
// re-measures its rows in place and glides the rest into position.
const ROW_SHAPE_CACHE = TAB_NAMES.map(() => new WeakMap());
const rowLayoutKey = (cat, row, epoch = 0) => {
    if (!row) return undefined;
    const cache = ROW_SHAPE_CACHE[cat];
    let entry = cache.get(row);
    if (entry === undefined || entry.epoch !== epoch) {
        entry = { epoch, key: epoch + "|" + ROW_SHAPES[cat](row) };
        cache.set(row, entry);
    }
    return entry.key;
};

// A reload fetches the first page again. When the reader had already paged
// past it, keep the pages they loaded below the fresh first page instead of
// truncating the list back to one page — which collapsed the grid under a
// reader scrolled further down (6 s after any publish or edit) and made
// them page everything in again. Aligned on the fresh page's LAST row, so
// new rows at the top (the window slid down) and rows gone from the first
// page both line up; when it can't be aligned, the fresh page stands alone,
// as before.
const keepLoadedTail = (prev, fresh) => {
    if (!prev || !fresh || !fresh.length || prev.length <= fresh.length) return fresh;
    const lastId = rowIdentity(fresh[fresh.length - 1]);
    let at = -1;
    for (let i = prev.length - 1; i >= 0; i--) { if (rowIdentity(prev[i]) === lastId) { at = i; break; } }
    if (at === -1 || at === prev.length - 1) return fresh;
    const inFresh = new Set(fresh.map(rowIdentity));
    const tail = prev.slice(at + 1).filter((x) => !inFresh.has(rowIdentity(x)));
    return tail.length ? fresh.concat(tail) : fresh;
};

// ── Comments tab: two lists, one view ──────────────────────────────────
// The tab shows what the account wrote under other posts and what others
// answered to it, newest first. The node serves those as two lists, each
// paged on its own, so one page of each can reach back very different
// lengths of time. A list that still has pages to load only vouches for the
// time down to its last loaded row: rows of the other list older than that
// are held back until it catches up, otherwise a later page would land in
// the middle of what is already being read. An account answering itself is
// in both lists; the row counts once.
const oldestDate = (rows) => rows.reduce((min, x) => Math.min(min, x.date), Infinity);
// How far back a list vouches for: everything once it is fully loaded, and
// nothing to wait for while it has no row at all.
const listFloor = (rows, hasMore) => (hasMore && rows.length ? oldestDate(rows) : -Infinity);
const mergeCommentRows = (comments, replies, floor) => {
    const own = new Set(comments.map(rowIdentity));
    return comments.concat(replies.filter((r) => !own.has(rowIdentity(r))))
        .filter((x) => x.date >= floor)
        .sort((a, b) => b.date - a.date);
};

// Phase-2 patch (voter profiles) onto a list that may carry a kept tail:
// swap the patched rows in by identity and leave every other row — and its
// object identity — alone.
const patchRows = (list, patched) => {
    if (!Array.isArray(list) || !patched || !patched.length) return list;
    const byId = new Map(patched.map((x) => [rowIdentity(x), x]));
    let touched = false;
    const next = list.map((x) => {
        const p = byId.get(rowIdentity(x));
        if (p && p !== x) { touched = true; return p; }
        return x;
    });
    return touched ? next : list;
};

// The accounts behind the reblogs among `rows` of `owner`'s blog that
// `known` (name → account) does not hold yet: read, and added to it. One
// request for the whole page. Never rejects — a card whose author could not
// be read keeps the name and a blank avatar. Resolves true when `known`
// gained an account (there is something to patch into the cards).
const readReblogAuthors = async (api, rows, owner, known) => {
    const missing = reblogAuthorsOf(rows, owner).filter((n) => !known[n]);
    if (!missing.length || !api?.accounts?.getAccounts) return false;
    const accs = await bounded(() => loadAvatars(api, missing), TAB_READ_TIMEOUT_MS);
    if (isFailure(accs) || !Array.isArray(accs)) return false;
    let gained = false;
    for (const a of accs) {
        // A sanitized account can come back keyed by `_entity_id` with no
        // top-level `name` (see Feed.js): the card builder reads `name`.
        const n = a && (a.name || a._entity_id);
        if (n && !known[n]) { known[n] = a.name ? a : { ...a, name: n }; gained = true; }
    }
    return gained;
};

const useTabData = (api, account, category, ready) => {
    const [posts, setPosts] = useState([]);
    // A post minted as an NFT from here: its card is restated at once.
    useMintedCards(api, setPosts);
    // The two lists behind the comments tab (mergeCommentRows): written by
    // the account, and answered to it.
    const [comments, setComments] = useState([]);
    const [replies, setReplies] = useState([]);
    const [timeline, setTimeline] = useState([]);
    // ── End-of-feed flags ──────────────────────────────────────────────
    // Each paginated tab gets its own hasMore flag so an empty page response
    // (we've reached the bottom) prevents further pointless load-more
    // attempts. Reset to true whenever the tab is (re)loaded from scratch.
    const [hasMorePosts, setHasMorePosts] = useState(true);
    const [hasMoreComments, setHasMoreComments] = useState(true);
    const [hasMoreReplies, setHasMoreReplies] = useState(true);
    // The last row of the replies as the node returned them — its order is
    // the last update's, not the date shown — where the next page starts.
    const repliesCursorRef = useRef(null);
    const commentsFloor = listFloor(comments, hasMoreComments);
    const repliesFloor = listFloor(replies, hasMoreReplies);
    const commentRows = useMemo(
        () => mergeCommentRows(comments, replies, Math.max(commentsFloor, repliesFloor)),
        [comments, replies, commentsFloor, repliesFloor],
    );
    const [hasMoreTimeline, setHasMoreTimeline] = useState(true);
    // Lowest RAW account-history index fetched so far — the timeline's
    // pagination floor. Tracked from the raw node responses rather than the
    // parsed events, because a whole page can legitimately parse to zero
    // events (op types the parser skips, e.g. custom_json follow/reblog
    // traffic) or dedup to zero new ids; paginating from the parsed floor
    // re-fetched those pages forever or read the empty result as "bottom
    // reached", ending the feed while older events still existed below.
    const timelineFloorRef = useRef(Infinity);
    // (No per-tab data version any more. A reload that changes a tab's rows —
    // a publish, an edit, a delete — is re-flowed in place by that tab's
    // MasonryExtended: measured heights follow their rows, only new or
    // changed rows are measured, only the rows past the first change move.
    // The version used to reset the whole grid instead, every visible cell
    // re-measured with a flash, 6 s after any publish, edit or delete.)
    // Tabs whose first load for this profile has completed. The empty state
    // waits for it — and stays up while a later reload revalidates. It used
    // to follow a single global loading flag, so it flashed for a frame on
    // every switch to a not-yet-loaded tab and on every profile switch, and
    // blinked off and on again (replaying its fade-in) whenever ANY tab was
    // refreshing in the background.
    const [loadedMask, setLoadedMask] = useState(0);
    // In-flight loads per tab. Ref-only — nothing renders from it any more.
    // Per tab, so a background refresh of one tab no longer blocks load-more
    // on the tab being read; counted, so two loads of one tab can't clear
    // each other's flag (the first one back used to switch the shared flag
    // off while the other was still running).
    const busyRef = useRef(perTab(0));
    const isTabBusy = useCallback((cat) => busyRef.current[cat] > 0, []);
    // Newest full load per tab: a reload answering late must not overwrite
    // a newer one's rows.
    const loadGenRef = useRef(perTab(0));
    // The lists as last rendered — what a reload merges into / compares with.
    const listsRef = useRef(null);
    listsRef.current = { [TAB_POSTS]: posts, [TAB_COMMENTS]: commentRows, [TAB_HISTORY]: timeline };
    const threadsRef = useRef(null);
    threadsRef.current = { comments, replies };
    // The authors of the posts this profile reblogged, by name, as their
    // accounts are read (readReblogAuthors): a reload or a next page reuses
    // them, so a reblog's card is complete at once the second time.
    const reblogAuthorsRef = useRef({});

    // Token bumped on every profile switch. Each loadTabData invocation
    // snapshots the active name at the time of the call; before it commits
    // any of the (async) results to state, it checks that name is still
    // the current account.name. If the user has switched profiles mid-fetch
    // (A → B), the in-flight A request resolves AFTER the B reset happens —
    // without this guard, A's payload would land into the freshly-cleared
    // B state and overwrite it.
    const currentNameRef = useRef('');
    useEffect(() => { currentNameRef.current = account?.name || ''; }, [account?.name]);

    // ── Tab loader ─────────────────────────────────────────────────────
    // Why a profile sometimes showed "no posts yet" on arrival: every read
    // here used to end in `.catch(() => [])`, so a node error, a timeout or a
    // request dropped by the proxy was indistinguishable from an account
    // with nothing in that tab — the tab was marked loaded and the empty
    // state stuck until a reload. (And a read that never answered left the
    // tab's in-flight counter up forever, which also blocked its load-more.)
    //
    // Now every read is bounded and a FAILED read is told apart from an
    // EMPTY one. A failure keeps whatever rows are on screen, is not marked
    // loaded, and is retried (TAB_RETRY_DELAYS_MS). An empty posts/comments
    // answer for an account whose chain `post_count` says it has content is
    // treated as suspect and retried the same way. Only once the retries are
    // spent does the empty state show — and pull-to-refresh tries again.
    //
    // Resolves once this attempt has committed (or given up), so
    // pull-to-refresh can wait on it.
    const loadTabDataRef = useRef(null);
    const retryTimersRef = useRef(perTab(0));
    // Second phase of a page of replies: the accounts of their authors, of
    // the accounts they answer and of their voters, read in one request and
    // patched into the cards. `isCurrent` tells whether the page still belongs
    // on screen once they arrive.
    const patchReplyAccounts = useCallback((rows, owner, isCurrent) => {
        const names = [...new Set(rows.flatMap(x => [...(x.active_votes || []).map(v => v?.voter), x.author, x.parent_author]).filter(Boolean))];
        if (!names.length) return;
        api.accounts.getAccounts(names).then(a => {
            if (!isCurrent() || !Array.isArray(a)) return;
            const vp = {}; if (owner.name) vp[owner.name] = owner.image;
            const fa = a.filter(Boolean);
            fa.forEach(x => { const n = x.name || x._entity_id; if (n) vp[n] = x._profile?.profile_image || ''; });
            const patched = overlayPendingVotes(transformRepliesToCardFormat(rows, owner, vp, fa));
            setReplies(list => patchRows(list, patched));
        }).catch(() => {});
    }, [api]);
    const loadTabData = useCallback(async (cat, attempt = 0) => {
        if (!account?.name) return;
        if (!api?.initialized) {
            // Shouldn't happen once the profile is ready, but returning
            // silently here used to leave the tab unloaded for good (its
            // effect only re-runs on a name / tab change). Try again shortly.
            const name = account.name;
            setTimeout(() => {
                if (currentNameRef.current === name && loadTabDataRef.current) loadTabDataRef.current(cat, attempt);
            }, 300);
            return;
        }
        const name = account.name;
        const gen = ++loadGenRef.current[cat];
        if (retryTimersRef.current[cat]) { clearTimeout(retryTimersRef.current[cat]); retryTimersRef.current[cat] = 0; }
        // Commit only while this is still the profile on screen AND the
        // newest load of this tab.
        const isLatest = () => currentNameRef.current === name && loadGenRef.current[cat] === gen;
        busyRef.current[cat] += 1;
        // `failed`: no rows could be read. `suspectEmpty`: read fine but
        // empty where the chain says there should be rows.
        let failed = false, suspectEmpty = false;
        const hasChainContent = (Number(account.post_count) || 0) > 0;
        // First successful non-empty answer among the sources, in order.
        // `failed` when none answered with rows and at least one failed.
        const firstRows = async (...sources) => {
            let anyFailed = false;
            for (const src of sources) {
                const r = await bounded(src, TAB_READ_TIMEOUT_MS);
                if (isFailure(r)) { anyFailed = true; continue; }
                if (Array.isArray(r) && r.length) return { rows: r, failed: false };
            }
            return { rows: [], failed: anyFailed };
        };
        try {
            const prev = () => listsRef.current[cat];
            switch (cat) {
                case TAB_POSTS: {
                    // Fetch user's latest posts via database.getDiscussions("blog", { tag })
                    // — the canonical database-API path. Falls back to the bridge
                    // get_account_posts path if the database call fails or returns
                    // empty (e.g. transient node hiccup, or accounts whose blog
                    // index hasn't been backfilled).
                    const res = await firstRows(
                        () => api.content.getDiscussionsByBlog({ tag: name, limit: 20 }),
                        () => api.communities.getAccountPosts(name, 'blog', { limit: 20 }),
                    );
                    if (!isLatest()) return;
                    const p = res.rows;
                    if (!p.length) {
                        failed = res.failed;
                        suspectEmpty = !failed && hasChainContent;
                        // Never wipe rows already on screen with a failed or
                        // suspect empty answer.
                        if (failed || suspectEmpty) break;
                    }
                    // Two-phase: the posts the profile owner WROTE are complete at
                    // once — their avatar is `account`, already loaded — so the
                    // grid is visually complete now, gated on the post fetch
                    // alone. The posts the owner REBLOGGED are someone else's
                    // (blogCardsOf): each keeps its own author, named at once and
                    // pictured as soon as that account has been read, in phase 2
                    // with the voter-list profile images (shown when a vote list
                    // is opened). Both are patched in place with no remeasure
                    // (avatar and name swaps don't change card height).
                    // Both phases pass through overlayPendingVotes: a vote cast
                    // a moment ago isn't in the fetched rows yet (indexer lag);
                    // the pending registry keeps it until the chain shows it.
                    const authors = reblogAuthorsRef.current;
                    const fresh = overlayPendingVotes(blogCardsOf(p, account, authors, {}));
                    const merged = keepLoadedTail(prev(), fresh);
                    if (merged === fresh) setHasMorePosts(true);
                    setPosts(merged);
                    if (p.length) {
                        Promise.all([fetchVoterProfiles(p, account, api), readReblogAuthors(api, p, name, authors)])
                            .then(([vp]) => {
                                if (!isLatest()) return;
                                const patched = overlayPendingVotes(blogCardsOf(p, account, authors, vp));
                                setPosts(list => patchRows(list, patched));
                            })
                            .catch(() => {});
                    }
                    break;
                }
                case TAB_COMMENTS: {
                    // Both lists together, so the grid is laid out once.
                    const [res, r] = await Promise.all([
                        firstRows(() => api.content.getDiscussionsByComments({ tag: name, start_author: name, limit: 20 })),
                        bounded(() => api.content.getRepliesByLastUpdate(name, '', 20), TAB_READ_TIMEOUT_MS),
                    ]);
                    if (!isLatest()) return;
                    // Either one failing is retried; the other's rows show
                    // meanwhile.
                    const c = res.rows;
                    failed = res.failed || isFailure(r);
                    suspectEmpty = !failed && !c.length && hasChainContent;
                    // Two-phase (mirrors the posts): every comment here is
                    // authored by the profile owner, whose avatar is
                    // `account` — already loaded — and every reply is
                    // readable without its author's picture. Those and the
                    // voter-list images are patched in place afterwards;
                    // avatar swaps don't change card height.
                    const ownOnly = {}; if (account.name) ownOnly[account.name] = account.image;
                    // Never wipe comments already on screen with a failed or
                    // suspect empty answer.
                    if (c.length || !(res.failed || suspectEmpty)) {
                        const buildComments = (vp) => overlayPendingVotes(c.map((x,i)=>enrichCommentForCard(x,account,i,vp)).sort((a,b)=>b.date-a.date));
                        const fresh = buildComments(ownOnly);
                        const merged = keepLoadedTail(threadsRef.current.comments, fresh);
                        if (merged === fresh) setHasMoreComments(true);
                        setComments(merged);
                        if (c.length) {
                            fetchVoterProfiles(c, account, api)
                                .then(vp => {
                                    if (!isLatest()) return;
                                    const patched = buildComments(vp);
                                    setComments(list => patchRows(list, patched));
                                })
                                .catch(() => {});
                        }
                    }
                    if (!isFailure(r)) {
                        const rr = Array.isArray(r) ? r : [];
                        const fresh = overlayPendingVotes(transformRepliesToCardFormat(rr, account, ownOnly, []));
                        const merged = keepLoadedTail(threadsRef.current.replies, fresh);
                        if (merged === fresh) {
                            setHasMoreReplies(true);
                            repliesCursorRef.current = rr[rr.length - 1] || null;
                        }
                        setReplies(merged);
                        patchReplyAccounts(rr, account, isLatest);
                    }
                    break;
                }
                case TAB_HISTORY: {
                    const hr = await bounded(() => api.accounts.getAccountHistory(name, -1, 100), TAB_READ_TIMEOUT_MS);
                    if (!isLatest()) return;
                    if (isFailure(hr)) { failed = true; break; }
                    const h = Array.isArray(hr) ? hr : [];
                    let floor = Infinity;
                    for (let i = 0; i < h.length; i++) { const ix = h[i]?.[0]; if (typeof ix === 'number' && ix < floor) floor = ix; }
                    const fresh = parseAccountHistoryToTimeline(h, name);
                    const merged = keepLoadedTail(prev(), fresh);
                    if (merged === fresh) { setHasMoreTimeline(true); timelineFloorRef.current = floor; }
                        // Kept the deeper pages: the pagination floor stays where
                    // they reached.
                    else timelineFloorRef.current = Math.min(timelineFloorRef.current, floor);
                    setTimeline(merged);
                    break;
                }
            }
        } catch (e) { console.error('[Profile] tab data error:', e); failed = true; }
        finally {
            // A profile switch already zeroed the counters for the new profile.
            if (currentNameRef.current === name) busyRef.current[cat] = Math.max(0, busyRef.current[cat] - 1);
        }
        if (!isLatest()) return;
        // A failed read gets the full retry schedule; a suspect-empty answer
        // (post_count also counts comments, so an account may honestly have
        // no top-level posts) gets one second look before the empty state.
        const maxAttempts = failed ? TAB_RETRY_DELAYS_MS.length : 1;
        if ((failed || suspectEmpty) && attempt < maxAttempts) {
            // Not loaded yet — retry. Rows already on screen (a refresh) stay.
            // Rows ON screen also count as loaded: a failed refresh must not
            // make an already-shown tab look unloaded.
            if ((listsRef.current[cat] || []).length) setLoadedMask(m => m | tabBit(cat));
            console.warn(`[Profile] ${TAB_NAMES[cat]} for @${name}: ${failed ? 'read failed' : 'empty but the account has content'} — retry ${attempt + 1}/${maxAttempts}`);
            retryTimersRef.current[cat] = setTimeout(() => {
                retryTimersRef.current[cat] = 0;
                // Superseded meanwhile (another load of this tab, another
                // profile): that load owns the tab now.
                if (currentNameRef.current !== name || loadGenRef.current[cat] !== gen) return;
                if (loadTabDataRef.current) loadTabDataRef.current(cat, attempt + 1);
            }, TAB_RETRY_DELAYS_MS[attempt]);
            return;
        }
        setLoadedMask(m => m | tabBit(cat));
    }, [api, account, patchReplyAccounts]);
    loadTabDataRef.current = loadTabData;
    // Pending retries die with the page.
    useEffect(() => () => { retryTimersRef.current.forEach(t => t && clearTimeout(t)); }, []);

    // The profile's own avatar landing AFTER its tabs did (the account read
    // failed or was slow, so the tabs loaded against the `{ name }`
    // placeholder): patch it into the owner's cards in place. Avatar swaps
    // don't change card height, so nothing re-measures.
    useEffect(() => {
        const owner = account?.name, img = account?.image || '';
        if (!owner || !img) return;
        const fix = (list) => {
            let hit = false;
            const next = list.map((x) => {
                if (!x || !x.author || x.author.username !== owner || x.author.image === img) return x;
                hit = true;
                return { ...x, author: { ...x.author, image: img, name: x.author.name || resolveDisplayName(account, owner) } };
            });
            return hit ? next : list;
        };
        setPosts(fix);
        setComments(fix);
        setReplies(fix);
    }, [account?.image]); // eslint-disable-line react-hooks/exhaustive-deps

    // ── Reset on profile switch ────────────────────────────────────────
    // When the URL username changes, `account.name` flips before the new
    // profile's tab data has finished fetching. Without an explicit reset,
    // the previous profile's posts/comments/replies/timeline stay rendered
    // for the duration of the new fetch (often visible as a flash of
    // someone else's content), and worse, the per-tab pagination flags
    // (hasMorePosts/Comments/Timeline) and the timeline's _histIndex
    // cursor carry over — so the first "load more" on the new profile
    // can dedupe against the old profile's ids and refuse to grow.
    //
    // We use the React-blessed "reset state during render" pattern: detect
    // the name change in the render pass itself and call the setters, which
    // React batches with the current render and re-renders synchronously
    // before commit. The user never sees a frame of stale data — unlike
    // a post-render useEffect, which would paint once with the wrong data
    // before clearing it.
    //   https://react.dev/learn/you-might-not-need-an-effect#adjusting-some-state-when-a-prop-changes
    const [resetForName, setResetForName] = useState('');
    if (account?.name && account.name !== resetForName) {
        setResetForName(account.name);
        setPosts([]);
        setComments([]);
        setReplies([]);
        setTimeline([]);
        timelineFloorRef.current = Infinity;
        reblogAuthorsRef.current = {};
        setHasMorePosts(true);
        setHasMoreComments(true);
        setHasMoreReplies(true);
        repliesCursorRef.current = null;
        setHasMoreTimeline(true);
        // Nothing loaded and nothing in flight for the new profile yet. (The
        // emptied lists clear the grid's layout: MasonryExtended re-flows from
        // index 0 with nothing left to place.)
        setLoadedMask(0);
        busyRef.current = perTab(0);
    }

    // (The NFTs tab has its own reader, useCreatedNfts.)
    // Load the visible tab on a tab switch and on a profile switch — once
    // that profile has REALLY loaded (`ready`, see readyName in
    // useProfileData). Keyed on the name alone, this used to fire for the
    // `{ name }` placeholder committed while the API initializes, bail on
    // the cold API, and never fire again for the real account (same name).
    useEffect(() => { if (account?.name && ready && category !== TAB_NFTS) loadTabData(category); }, [account?.name, ready, category]); // eslint-disable-line

    // ── Refresh on new content for THIS profile ────────────────────────
    // When the user publishes a new post or comment, the relevant tab on
    // their (or any matching) profile should reflect it without a manual
    // reload. We listen for both events and refetch only the tabs whose data
    // actually changes:
    //
    //   post_published    → posts tab (top-level blog entries)
    //   comment_published → comments tab (comments authored by this user)
    //   content_deleted   → whichever tab might contain the deleted entry
    //   reblog_done       → posts tab: a post this account reblogged joins
    //                       its blog, one it took back leaves it
    //
    // The timeline tab is the user's account-history feed; it changes for
    // both events, so refetch it whenever it's the active view.
    //
    // We compare `author` from the event payload (already normalized by the
    // API) against `account.name`. Case-insensitive in case any caller slips
    // through with mixed case — defensive but cheap.
    //
    // Refetches are debounced 6 s per-tab so (a) back-to-back broadcasts
    // (editor sends `comment` + `comment_options`) coalesce into a single
    // call, and (b) the bridge index has time to catch up before we hit it.
    // Each tab has its own slot so a delete-event (which triggers posts +
    // comments + timeline) doesn't lose a refetch to debounce collision.
    useEffect(() => {
        if (!api?.eventEmitter || !account?.name) return;
        const profileName = account.name.toLowerCase();

        const timers = {}; // per tab
        const schedule = (tabIndex) => {
            if (timers[tabIndex]) clearTimeout(timers[tabIndex]);
            timers[tabIndex] = setTimeout(() => {
                timers[tabIndex] = null;
                loadTabData(tabIndex);
            }, 6000);
        };

        const onPostPublished = (payload) => {
            if ((payload?.author || '').toLowerCase() !== profileName) return;
            // Posts tab always; timeline shows the new op in account history.
            // Comments tab is unaffected by a top-level post.
            schedule(TAB_POSTS);
            schedule(TAB_HISTORY);
        };
        const onCommentPublished = (payload) => {
            if ((payload?.author || '').toLowerCase() !== profileName) return;
            schedule(TAB_COMMENTS);
            schedule(TAB_HISTORY);
        };
        const onContentDeleted = (payload) => {
            if ((payload?.author || '').toLowerCase() !== profileName) return;
            // We don't know whether it was a post or a comment — refetch
            // both to be safe. Cheap given the typical 20-row page size.
            schedule(TAB_POSTS);
            schedule(TAB_COMMENTS);
            schedule(TAB_HISTORY);
        };

        // Edits behave like deletions for refetch purposes: title/tags/nsfw
        // may have changed, or the entry just gained the `deleted` tag and
        // must drop out of its tab.
        const onContentUpdated = (payload) => {
            if ((payload?.author || '').toLowerCase() !== profileName) return;
            schedule(TAB_POSTS);
            schedule(TAB_COMMENTS);
            schedule(TAB_HISTORY);
        };

        // A reblog is the ACCOUNT's act, not the author's: it is this
        // profile's blog that changes when this profile's account reblogs a
        // post or takes a reblog back (the card menu, on any page).
        const onReblogDone = (payload) => {
            if ((payload?.account || '').toLowerCase() !== profileName) return;
            schedule(TAB_POSTS);
        };

        api.eventEmitter.on('post_published', onPostPublished);
        api.eventEmitter.on('comment_published', onCommentPublished);
        api.eventEmitter.on('content_deleted', onContentDeleted);
        api.eventEmitter.on('content_updated', onContentUpdated);
        api.eventEmitter.on('reblog_done', onReblogDone);
        return () => {
            for (const k of Object.keys(timers)) {
                if (timers[k]) clearTimeout(timers[k]);
            }
            api.eventEmitter.off('post_published', onPostPublished);
            api.eventEmitter.off('comment_published', onCommentPublished);
            api.eventEmitter.off('content_deleted', onContentDeleted);
            api.eventEmitter.off('content_updated', onContentUpdated);
            api.eventEmitter.off('reblog_done', onReblogDone);
        };
    }, [api, account?.name, loadTabData]);

    // Drop rows up to and including the pagination cursor — ONLY if the node
    // actually echoed it. Hive/Steem condenser nodes return the start row
    // inclusively; the Pixa node returns it exclusively (the page begins at
    // the row right after the cursor). The old unconditional `slice(1)` was
    // written for the inclusive case and, against the exclusive node, threw
    // away the first real row of every page (e.g. @cmpablo22's
    // "ephemeral-balance-…" post, first row of page 2) and ended the list one
    // row early whenever a final page held exactly one row. Rows already on
    // screen are also removed so an inclusive node (or a stale cached page)
    // can never produce duplicates.
    // `author` is a string on raw chain rows and `{ username }` on card rows.
    const rowAuthor = (r) => (typeof r?.author === 'string' ? r.author : (r?.author?.username || ''));
    const rowKey = (r) => `${rowAuthor(r)}/${r?.permlink || ''}`;
    const rowsAfterCursor = (rows, cursorAuthor, cursorPermlink, existing) => {
        if (!Array.isArray(rows) || !rows.length) return [];
        const at = rows.findIndex(r => rowAuthor(r) === cursorAuthor && r?.permlink === cursorPermlink);
        const tail = at >= 0 ? rows.slice(at + 1) : rows;
        if (!existing?.length) return tail;
        const seen = new Set(existing.map(rowKey));
        return tail.filter(r => !seen.has(rowKey(r)));
    };

    // Load-more handlers. Each guards on its OWN tab's in-flight count and
    // drops its page if the reader switched profiles while it was out — it
    // used to append the previous profile's rows to the new one.
    const loadMorePosts = useCallback(async () => {
        if (!api || busyRef.current[TAB_POSTS] > 0 || !hasMorePosts || !account?.name || !posts.length) return; const last = posts[posts.length-1]; if (!last?.permlink) return;
        const name = account.name;
        busyRef.current[TAB_POSTS] += 1;
        try {
            // Paginate via database.getDiscussions("blog", …) using the last
            // visible post as the cursor. Bridge fallback mirrors the initial
            // load. rowsAfterCursor() strips the cursor row only when the
            // node echoed it (see its comment) — never an unconditional slice.
            // The cursor names the last row's OWN author: on a reblog that is
            // not the profile's account (the cards keep it — blogCardsOf).
            const PAGE = 20;
            const cursorAuthor = rowAuthor(last) || name;
            let p = await api.content.getDiscussionsByBlog({
                tag: name,
                limit: PAGE,
                start_author: cursorAuthor,
                start_permlink: last.permlink,
            }).then(r => Array.isArray(r) ? r : []).catch(e => { console.warn('[Profile] database.getDiscussions(blog) page failed:', e.message); return []; });
            let fresh = rowsAfterCursor(p, cursorAuthor, last.permlink, posts);
            if (!fresh.length) {
                // Empty OR nothing past the cursor (cursor ignored / cached
                // first page) — retry via bridge with the same cursor before
                // concluding "end of list".
                p = await api.communities.getAccountPosts(name, 'blog', {
                    limit: PAGE, start_author: cursorAuthor, start_permlink: last.permlink,
                }).then(r => Array.isArray(r) ? r : []).catch(() => []);
                fresh = rowsAfterCursor(p, cursorAuthor, last.permlink, posts);
            }
            if (currentNameRef.current !== name) return;
            if (fresh.length) {
                // As on the first page: a reblog keeps its author — named now,
                // pictured once that account has been read — and says who
                // reblogged it.
                const authors = reblogAuthorsRef.current;
                const np = overlayPendingVotes(blogCardsOf(fresh, account, authors));
                setPosts(prev => [...prev, ...np]);
                // A short raw page means the node has nothing further.
                if (p.length < PAGE) setHasMorePosts(false);
                readReblogAuthors(api, fresh, name, authors).then((gained) => {
                    if (!gained || currentNameRef.current !== name) return;
                    const patched = overlayPendingVotes(blogCardsOf(fresh, account, authors));
                    setPosts(list => patchRows(list, patched));
                });
            } else {
                // No new rows past the cursor — we've reached the end.
                setHasMorePosts(false);
            }
        } catch {}
        finally { if (currentNameRef.current === name) busyRef.current[TAB_POSTS] = Math.max(0, busyRef.current[TAB_POSTS] - 1); }
    }, [api, account, posts, hasMorePosts]);

    const loadMoreOwnComments = useCallback(async (name) => {
        const last = comments[comments.length-1]; if (!last?.permlink) { setHasMoreComments(false); return; }
        const PAGE = 20;
        const c = await api.content.getDiscussionsByComments({tag:name,start_author:name,start_permlink:last.permlink,limit:PAGE})
            .then(r => Array.isArray(r) ? r : []).catch(() => []);
        if (currentNameRef.current !== name) return;
        // Same cursor handling as loadMorePosts: strip the cursor row only
        // if the node echoed it; an exclusive node returns new rows only.
        const fresh = rowsAfterCursor(c, rowAuthor(last) || name, last.permlink, comments);
        if (fresh.length) {
            const nc = overlayPendingVotes(fresh.map((x,i)=>enrichCommentForCard(x,account,comments.length+i)));
            setComments(prev=>[...prev,...nc]);
            if (c.length < PAGE) setHasMoreComments(false);
        } else {
            setHasMoreComments(false);
        }
    }, [api, account, comments]);

    const loadMoreReplies = useCallback(async (name) => {
        const cursor = repliesCursorRef.current;
        if (!cursor?.author || !cursor.permlink) { setHasMoreReplies(false); return; }
        // The page starts at a reply, named by its own author; the node finds
        // the account it answers from there. Should it read that author as
        // the account whose replies are wanted, its rows are not this
        // profile's and are dropped.
        const r = await api.content.getRepliesByLastUpdate(cursor.author, cursor.permlink, 20)
            .then(x => Array.isArray(x) ? x : []).catch(() => []);
        if (currentNameRef.current !== name) return;
        const fresh = rowsAfterCursor(r, cursor.author, cursor.permlink, replies).filter(x => x.parent_author === name);
        if (!fresh.length) { setHasMoreReplies(false); return; }
        repliesCursorRef.current = fresh[fresh.length - 1];
        const cards = overlayPendingVotes(transformRepliesToCardFormat(fresh, account, {}, []));
        setReplies(prev => [...prev, ...cards].sort((a, b) => b.date - a.date));
        patchReplyAccounts(fresh, account, () => currentNameRef.current === name);
    }, [api, account, replies, patchReplyAccounts]);

    // The next page of the comments tab comes from the list that holds the
    // other one back (mergeCommentRows): the one whose loaded rows reach the
    // least far into the past. A list with no row yet has nothing to page from.
    const loadMoreComments = useCallback(async () => {
        if (!api || busyRef.current[TAB_COMMENTS] > 0 || !account?.name) return;
        const floor = Math.max(commentsFloor, repliesFloor);
        if (floor === -Infinity) return;
        const name = account.name;
        busyRef.current[TAB_COMMENTS] += 1;
        try {
            await (commentsFloor === floor ? loadMoreOwnComments(name) : loadMoreReplies(name));
        } catch {}
        finally { if (currentNameRef.current === name) busyRef.current[TAB_COMMENTS] = Math.max(0, busyRef.current[TAB_COMMENTS] - 1); }
    }, [api, account, commentsFloor, repliesFloor, loadMoreOwnComments, loadMoreReplies]);

    const loadMoreTimeline = useCallback(async () => {
        if (!api || busyRef.current[TAB_HISTORY] > 0 || !hasMoreTimeline || !account?.name || !timeline.length) return;
        // Pagination cursor: the lowest RAW account-history index fetched so
        // far (timelineFloorRef), NOT the lowest parsed _histIndex — a page
        // can legitimately parse to zero events or dedup to zero new ids, and
        // the old code read that as "bottom reached" and ended the feed while
        // older events still existed below. Fall back to the parsed floor
        // once for lists that predate the ref (state restored without a fetch
        // this session).
        let fromIndex = timelineFloorRef.current;
        if (!isFinite(fromIndex)) {
            for (let i = 0; i < timeline.length; i++) {
                const hh = timeline[i]?._histIndex;
                if (typeof hh === 'number' && hh >= 0 && hh < fromIndex) fromIndex = hh;
            }
        }
        // fromIndex <= 1 ⇒ from = 0 ⇒ limit = 0: an invalid call everywhere
        // (and condenser-lineage nodes assert start >= limit anyway), so ≤1 is
        // the effective floor of the history.
        if (!isFinite(fromIndex) || fromIndex <= 1) { setHasMoreTimeline(false); return; }
        const name = account.name;
        busyRef.current[TAB_HISTORY] += 1;
        try {
            const from = fromIndex - 1;
            // Clamp the limit near the head of the history: condenser-lineage
            // get_account_history asserts start >= limit, so a fixed 100 threw
            // on every 380ms poll once the cursor dropped under 100 and the
            // oldest ops never loaded. Harmless if dpixa already clamps.
            const h = await api.accounts.getAccountHistory(name, from, Math.min(100, from));
            if (currentNameRef.current !== name) return;
            if (Array.isArray(h) && h.length) {
                for (let i = 0; i < h.length; i++) { const ix = h[i]?.[0]; if (typeof ix === 'number' && ix < timelineFloorRef.current) timelineFloorRef.current = ix; }
                const nt = parseAccountHistoryToTimeline(h, name);
                const ids = new Set(timeline.map(e=>e.id));
                const u = nt.filter(e=>!ids.has(e.id));
                if (u.length) {
                    setTimeline(prev=>[...prev,...u].sort((a, b) => {
                        const dt = parseTimestamp(b.timestamp) - parseTimestamp(a.timestamp);
                        if (dt !== 0) return dt;
                        return (b._histIndex|0) - (a._histIndex|0);
                    }));
                }
                // A page with no new parsed events is NOT the bottom: the floor
                // advanced above, so the next 380ms poll fetches the range
                // below it. The bottom is the floor itself (≤1, checked next
                // call) or an empty node response.
                if (timelineFloorRef.current <= 1) setHasMoreTimeline(false);
            } else {
                setHasMoreTimeline(false);
            }
        } catch {}
        finally { if (currentNameRef.current === name) busyRef.current[TAB_HISTORY] = Math.max(0, busyRef.current[TAB_HISTORY] - 1); }
    }, [api, account, timeline, hasMoreTimeline]);

    const handleVoteChange = useCallback((permlink, voter, weight) => {
        setPosts(prev => prev.map(p => applyVoteToPost(p, permlink, voter, weight)));
    }, []);

    // 6 s chain refresh after a vote (useVoteSync): the re-read content's real
    // rshares and pending_payout_value replace the optimistic placeholder and
    // the estimated payout wherever that author/permlink is listed — posts,
    // comments and replies share the card shape, so one merge covers all three.
    const onVoteSynced = useCallback(({ content }) => {
        setPosts(prev => mergeFreshVoteDataInto(prev, content));
        setComments(prev => mergeFreshVoteDataInto(prev, content));
        setReplies(prev => mergeFreshVoteDataInto(prev, content));
    }, []);
    useVoteSync(api, onVoteSynced);

    // Stable return identity (same rationale as useProfileData above):
    // this object was a fresh literal every render, so every downstream
    // hook keyed on `tabData` recomputed on every Profile render. setPosts
    // is a stable useState setter and isTabBusy a [] callback.
    // A post deleted from this page, once its exit animation has played:
    // flagged the way a soft delete is, so the visible list drops it.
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

    return useMemo(() => ({
        // `comments`: both lists as the tab shows them (mergeCommentRows).
        posts, comments: commentRows, timeline, loadedMask, isTabBusy,
        loadMorePosts, loadMoreComments, loadMoreTimeline, handleVoteChange, setPosts, markPostDeleted,
        // Pull-to-refresh: reload one tab from its first page (keeps any
        // deeper pages that still line up — keepLoadedTail).
        reloadTab: loadTabData,
    }), [posts, commentRows, timeline, loadedMask, isTabBusy,
        loadMorePosts, loadMoreComments, loadMoreTimeline, handleVoteChange, markPostDeleted, loadTabData]);
};

// ── Scroll chrome store ────────────────────────────────────────────────
// The page chrome reads two numbers off the scroll position: the active
// tab's scrollTop and the clamped direction accumulator `scrollY`. They used
// to live in useState, so every 380 ms poll tick that moved them re-rendered
// the WHOLE page while the reader scrolled — the sidebar (whose MUI Tabs
// force a layout on every render), every dialog host, the card menu, the
// empty state — just so the tab bar and the FAB could read two numbers.
// They now live in this store, published every animation frame while the
// tab scrolls (the band listener in useMasonryGrid) so the chrome moves with
// the finger instead of up to 380 ms behind it. What each piece of chrome
// draws is one threshold test on the two numbers — hidden or not — so each
// subscribes to that flag (useScrollFlag below) and re-renders only when it
// flips: a few times per scroll, not per frame and not per tick. The page
// doesn't re-render at all.
const createScrollStore = (readTop, readY) => {
    const listeners = new Set();
    let top = 0, y = 0;
    return {
        getScrollTop: () => top,
        getScrollY: () => y,
        subscribe(fn) { listeners.add(fn); return () => { listeners.delete(fn); }; },
        // Take a fresh reading and notify only when it moved.
        publish() {
            const t = readTop(), v = readY();
            if (t === top && v === y) return;
            top = t; y = v;
            Array.from(listeners).forEach((fn) => fn());
        },
    };
};

const bumpCount = (n) => n + 1;

// One boolean derived from the position: re-renders the caller — not its
// parent — only when it flips. Read during render, so it is never a render
// behind the store, and a caller that swaps `predicate` (the tab bar's
// mobile and desktop tests) gets the new answer in that same render.
// Predicates should be module-level: a new one resubscribes.
const useScrollFlag = (store, predicate) => {
    const [, bump] = useReducer(bumpCount, 0);
    const flag = !!predicate(store.getScrollTop(), store.getScrollY());
    const shownRef = useRef(flag);
    shownRef.current = flag;
    useEffect(() => {
        const sync = () => {
            if (!!predicate(store.getScrollTop(), store.getScrollY()) !== shownRef.current) bump();
        };
        sync(); // anything published between this render and the subscription
        return store.subscribe(sync);
    }, [store, predicate]);
    return flag;
};

// ── useMasonryGrid (multi-tab) ─────────────────────────────────────────
const GUTTER = 16;
// Rows of the history too narrow for full-size dots beside two cards.
const isTimelineCompact = (rowWidth) => rowWidth < 560;
const SCROLL_MS = 380;

const useMasonryGrid = ({ windowWidth, windowHeight, isMobile, overscanByPixels, artworkAheadPx, loadMoreThreshold, category, loadMoreFn, isTabBusy, timelineSideAt }) => {
    const masonryRefs = useRef(perTab(null));
    const rootRef = useRef(null);
    const [rootDims, setRootDims] = useState({width:0,height:0});
    const [selectedPostIndex, setSelectedPostIndex] = useState(0);

    const scrollTopRef = useRef(perTab(0));
    const scrollYRef = useRef(0);
    const topScrollByIndex = useRef([]);
    const heightByIndex = useRef([]);
    const xyByIndex = useRef([]);
    const lastScrollCheckH = useRef(0);
    const loadMoreRef = useRef(loadMoreFn);
    const isTabBusyRef = useRef(isTabBusy);
    loadMoreRef.current = loadMoreFn;
    isTabBusyRef.current = isTabBusy;
    const categoryRef = useRef(category);
    categoryRef.current = category;

    // Position of the ACTIVE tab, read through refs at publish time.
    const scrollStore = useMemo(() => createScrollStore(
        () => scrollTopRef.current[categoryRef.current] || 0,
        () => scrollYRef.current,
    ), []);

    // A tab switch mounts that tab's Masonry fresh, at the top. Drop the
    // offset remembered from the tab's last visit — the chrome read that
    // stale number until the next poll tick — and publish before paint.
    useLayoutEffect(() => {
        scrollTopRef.current[category] = 0;
        scrollStore.publish();
    }, [category, scrollStore]);

    // One reading of tab `cat`'s live offset: its refs, then the chrome
    // subscribers. Called every animation frame while the tab scrolls (band
    // listener) and by the poll; returns whether anything moved. A reading
    // for a tab that is no longer on screen — a frame queued just before a
    // tab switch — is dropped: the direction accumulator is shared, and the
    // old tab's unmounted container would read as a jump to the top.
    const trackScroll = useCallback((cat, top) => {
        if (cat !== categoryRef.current) return false;
        const prevTop = scrollTopRef.current[cat], prevY = scrollYRef.current;
        const yBound = cat === TAB_POSTS ? 64 : 72;
        const y = Math.min(Math.max(-yBound, prevY - (top - prevTop)), yBound);
        if (top === prevTop && y === prevY) return false;
        scrollTopRef.current[cat] = top; scrollYRef.current = y;
        scrollStore.publish();
        return true;
    }, [scrollStore]);

    const columnCount = useMemo(() => {
        if (category === TAB_HISTORY) return 1;
        if (windowWidth >= 1920) return 3;
        if (windowWidth >= 1280) return 2;
        return 1;
    }, [windowWidth, category]);

    const gutterSize = category === TAB_HISTORY ? 0 : GUTTER;

    const columnWidth = useMemo(() => {
        const rw = rootDims.width; if (rw < 100) return 356;
        // On mobile the measured root counts both 16px paddings on top of the
        // window's width: the other tabs' two gutters take the excess off,
        // the history has none.
        const excess = isMobile && category === TAB_HISTORY ? 2*GUTTER : 0;
        return Math.floor((rw - excess - (columnCount+1)*gutterSize - (isMobile?32:396)) / columnCount);
    }, [rootDims.width, columnCount, gutterSize, isMobile, category]);

    const pageWidth = isMobile ? windowWidth : windowWidth - 284 - 396;

    // `defaultHeight` stands in for the cells not measured yet: the scroll
    // height is sized with it. A comment is far shorter than an artwork, and
    // at an artwork's height the grid scrolled well past its last card, into
    // nothing, until the rest was measured.
    const cacheDefaults = useMemo(() => ({ defaultHeight: category===TAB_HISTORY?96:category===TAB_COMMENTS?240:600, defaultWidth: columnWidth||356, fixedWidth: true, minHeight: category===TAB_HISTORY?24:144 }), [columnWidth, category]);

    const cellMeasurerCache = useMemo(() => { const c = new CellMeasurerCache(cacheDefaults); c.visible_ids = {}; return c; }, [cacheDefaults]);

    // The history has a layout of its own (utils/timelineColumns).
    const cellPositionerConfig = useMemo(() => (category === TAB_HISTORY
        ? { cellMeasurerCache, sideOf: timelineSideAt, step: isTimelineCompact(columnWidth) ? 40 : 56, gap: 12 }
        : { cellMeasurerCache, columnCount, columnWidth, spacer: gutterSize }
    ), [category, timelineSideAt, cellMeasurerCache, columnCount, columnWidth, gutterSize]);
    const cellPositioner = useMemo(() => (category === TAB_HISTORY ? createTimelinePositioner : createMasonryCellPositioner)(cellPositionerConfig), [cellPositionerConfig]);

    // ── Root measurement ───────────────────────────────────────────────
    // Same fix the shared hook (hooks/useMasonryGrid) already carries. Only
    // the WIDTH is load-bearing — columnWidth derives from it. The wrapper's
    // height is ~0 by design (the masonry inside it is position:absolute),
    // so the previous `height >= 100` gate meant (a) a window resize never
    // re-measured the root, and (b) the 50 ms retry loop below NEVER
    // settled: a getBoundingClientRect — a forced layout — every 50 ms for
    // as long as the profile page was open. Gate on width only, bail out on
    // unchanged values, bound the retry, and let a ResizeObserver (drawer
    // toggles, orientation changes) do the re-measuring instead of polling.
    const measureRoot = useCallback(() => {
        const el = rootRef.current;
        if (!el) return false;
        const rect = el.getBoundingClientRect();
        if (rect.width < 100) return false;
        setRootDims(prev =>
            (prev.width === rect.width && prev.height === rect.height)
                ? prev
                : { width: rect.width, height: rect.height });
        return true;
    }, []);

    const setRootElement = useCallback((el) => {
        if (!el) return;
        rootRef.current = el;
        measureRoot();
    }, [measureRoot]);

    useEffect(() => { measureRoot(); }, [windowWidth, windowHeight, measureRoot]);

    useEffect(() => {
        const el = rootRef.current;
        if (!el || typeof ResizeObserver === "undefined") return;
        const ro = new ResizeObserver(() => { measureRoot(); });
        ro.observe(el);
        return () => ro.disconnect();
        // rootRef is populated by the callback ref before effects run.
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [measureRoot]);

    // Bounded retry for the rare case where the wrapper has no width yet at
    // ref-attach time (pending layout). Stops as soon as a width lands, or
    // after 5 s — never an unbounded forced-layout loop again.
    useEffect(() => {
        if (rootDims.width >= 100) return;
        let cancelled = false;
        let attempts = 0;
        let timer = 0;
        const retry = () => {
            if (cancelled) return;
            if (!measureRoot() && ++attempts < 100) timer = setTimeout(retry, 50);
        };
        timer = setTimeout(retry, 50);
        return () => { cancelled = true; clearTimeout(timer); };
    }, [rootDims.width, measureRoot]);

    // One ref callback per tab, created once. `setMasonryRef(cat)` used to
    // mint a new closure on every call — i.e. on every Profile render, scroll
    // ticks included — and a changed ref callback makes Preact detach the old
    // one (ref(null)) and attach the new one (ref(el)) on every commit.
    const masonryRefCallbacks = useMemo(
        () => TAB_NAMES.map((_, cat) => (el) => { masonryRefs.current[cat] = el || null; }),
        [],
    );
    const setMasonryRef = useCallback((cat) => masonryRefCallbacks[cat], [masonryRefCallbacks]);

    // Recompute on a layout change. A new column width (resize, drawer
    // toggle) hands the MOUNTED Masonry a fresh cache and positioner while it
    // still holds the old positions, so it has to be flushed. A tab switch —
    // or the first mount — needs none of that: the tab's Masonry mounts fresh
    // against the new cache, and flushing it right after mount only bought a
    // second full render pass in the middle of the switch. Layout effect, so
    // a resize never paints a frame of stale positions.
    const laidOutCategoryRef = useRef(null);
    useLayoutEffect(() => {
        const switched = laidOutCategoryRef.current !== category;
        laidOutCategoryRef.current = category;
        if (switched) return;
        const m = masonryRefs.current[category]; if (!m || !cellMeasurerCache || !cellPositioner) return;
        cellMeasurerCache.clearAll(); cellMeasurerCache.visible_ids = {};
        cellPositioner.reset(cellPositionerConfig); m.clearCellPositions(); m.forceUpdate();
    }, [columnWidth, cellMeasurerCache, cellPositioner, cellPositionerConfig, category]);

    // Band refresh step — same mechanism as the shared hook (see "Band
    // refresh while scrolling" in hooks/useMasonryGrid): the posts renderer
    // evaluates its artwork band only when its Masonry renders, and an
    // uncontrolled Masonry renders mid-scroll only when its mounted range
    // moves, which with the overscan this deep it hardly ever does — so
    // cards only started drawing once the reader stopped scrolling. Read
    // through a ref so a resize never resubscribes the effect below.
    const bandStepRef = useRef(0);
    bandStepRef.current = Math.max(64, (artworkAheadPx || (overscanByPixels || 0) / 2) * BAND_REFRESH_FRACTION);

    // Scroll tracking
    useEffect(() => {
        // Band refresh listener — bound to the ACTIVE tab's scrolling
        // container from the poll (null until that Masonry's first real
        // render), rebinding when the tab or its Masonry changes.
        const band = { el: null, masonry: null, cat: -1, onScroll: null, raf: 0, lastTop: 0 };
        const unbindBand = () => {
            if (band.el && band.onScroll) band.el.removeEventListener("scroll", band.onScroll);
            if (band.raf) cancelAnimationFrame(band.raf);
            band.el = null; band.masonry = null; band.cat = -1; band.onScroll = null; band.raf = 0;
        };
        const bindBand = (masonry, cat) => {
            const el = masonry._scrollingContainer;
            if (band.el === el && band.masonry === masonry) return;
            unbindBand();
            band.el = el; band.masonry = masonry; band.cat = cat; band.lastTop = el.scrollTop;
            band.onScroll = () => {
                if (band.raf) return;
                band.raf = requestAnimationFrame(() => {
                    band.raf = 0;
                    if (el.isConnected === false) return; // its Masonry unmounted; the poll rebinds
                    const top = el.scrollTop;
                    // The chrome reads every frame (see the scroll store);
                    // the band only every bandStep pixels.
                    trackScroll(band.cat, top);
                    if (Math.abs(top - band.lastTop) < bandStepRef.current) return;
                    band.lastTop = top;
                    masonry.forceUpdate(); // band evaluation only — the range is unchanged
                });
            };
            el.addEventListener("scroll", band.onScroll, { passive: true });
        };

        const interval = setInterval(() => {
            const cat = categoryRef.current;
            const m = masonryRefs.current[cat]; if (!m?._scrollingContainer) return;
            bindBand(m, cat);
            const prevST = scrollTopRef.current[cat];
            const curST = m._scrollingContainer.scrollTop;
            const yDiff = curST - prevST;
            lastScrollCheckH.current += yDiff;
            const reload = Math.abs(lastScrollCheckH.current) > (overscanByPixels/2);
            // Infinite scroll — poll-driven, so it must also fire when the
            // current batch doesn't overflow the container (scrollHeight is
            // clamped to clientHeight then and no scroll can ever happen;
            // the old `scrollHeight > clientHeight` guard starved load-more
            // on under-filled first pages). Only require layout (ch > 0);
            // the tab loaders' guards (in-flight / hasMore* / empty list)
            // no-op the extra ticks once the tail is reached.
            if (!isTabBusyRef.current(cat)) { const el = m._scrollingContainer; const sh = el.scrollHeight||0, ch = el.clientHeight||0; if (ch > 0 && sh - curST - ch < loadMoreThreshold) loadMoreRef.current(); }
            // Fallback tracking — normally the band listener has already
            // taken this reading on the last frame. Chrome subscribers only,
            // no page render (see the store).
            if (trackScroll(cat, curST) && reload) lastScrollCheckH.current = 0;
        }, SCROLL_MS);
        return () => { clearInterval(interval); unbindBand(); };
    }, [overscanByPixels, loadMoreThreshold, trackScroll]);

    // A write that landed is recorded at once, the direction memory kept. A
    // smooth one — the container's CSS — is still at its start when this
    // returns; the band listener follows it frame by frame. Recording its
    // target straight away made the first animation frame read as a jump
    // the opposite way: a scroll back to the top flashed the tab bar out of
    // view before bringing it back.
    const scrollTo = useCallback((top) => {
        const cat = categoryRef.current;
        const m = masonryRefs.current[cat]; if (!m?._scrollingContainer) return;
        const el = m._scrollingContainer;
        const from = el.scrollTop;
        el.scrollTop = top;
        const now = el.scrollTop;
        if (now !== from) { scrollTopRef.current[cat] = now; scrollStore.publish(); }
        m.forceUpdate();
    }, [scrollStore]);

    const scrollToIndex = useCallback((index) => {
        const idx = index ?? selectedPostIndex;
        // Viewport height comes from the scroll container itself — the
        // wrapper div is ~0 px tall (see root measurement above), so
        // rootDims.height would pin the target card to the top edge.
        const container = masonryRefs.current[categoryRef.current]?._scrollingContainer;
        const viewH = container?.clientHeight || rootDims.height || 0;
        const top = (topScrollByIndex.current[idx]||0) + (heightByIndex.current[idx]||0)/2 - viewH/3;
        scrollTo(top);
    }, [selectedPostIndex, rootDims.height, scrollTo]);

    const trackElementPosition = useCallback((index, top, height, rowIndex, columnIndex) => {
        topScrollByIndex.current[index] = top; heightByIndex.current[index] = height; xyByIndex.current[index] = [rowIndex, columnIndex];
    }, []);

    // The tab's MasonryExtended re-placed every cell from `from` on (a row
    // added, removed or changed there): the positions tracked past it are
    // stale until those cells render again. Called during the Masonry's
    // render — refs only. Same as the shared hook's.
    const onRelayout = useCallback((from) => {
        if (topScrollByIndex.current.length > from) topScrollByIndex.current.length = from;
        if (heightByIndex.current.length > from) heightByIndex.current.length = from;
    }, []);

    const postListHeight = windowHeight - (isMobile ? 80 : 96);

    // Force-clear all Masonry caches for the specified tab. Identical to the
    // [columnWidth, …, category] layout effect above, but callable. (A tab's
    // reload no longer calls it: MasonryExtended re-flows changed rows in
    // place.)
    // The CellMeasurerCache and cellPositioner are shared across all
    // tabs in this hook, so clearing them is safe — each tab will re-measure
    // its own cells on the next render. We still target a specific tab's
    // Masonry ref for clearCellPositions/forceUpdate because that's the one
    // currently mounted and rendering.
    const resetMasonry = useCallback((cat) => {
        const m = masonryRefs.current[cat]; if (!m || !cellMeasurerCache || !cellPositioner) return;
        cellMeasurerCache.clearAll(); cellMeasurerCache.visible_ids = {};
        cellPositioner.reset(cellPositionerConfig); m.clearCellPositions(); m.forceUpdate();
    }, [cellMeasurerCache, cellPositioner, cellPositionerConfig]);

    // Stable return identity: re-allocate only when a field actually
    // changes. Scroll ticks no longer touch it at all — the position lives
    // in `scrollStore` — so the grid object (and everything keyed on it)
    // holds still while the reader scrolls. masonryRefs is a ref and
    // setSelectedPostIndex a stable setter, so neither is a dep; SCROLL_MS
    // and overscanByPixels are covered by the fields derived from them.
    return useMemo(() => ({
        masonryRefs, setMasonryRef, setRootElement, cellMeasurerCache, cellPositioner, columnWidth, columnCount,
        scrollingResetTimeInterval: SCROLL_MS, scrollStore, scrollTo, scrollToIndex,
        pageWidth, postListHeight, rootDims, overscanByPixels, selectedPostIndex, setSelectedPostIndex,
        trackElementPosition, gutterSize, resetMasonry, onRelayout,
    }), [setMasonryRef, setRootElement, cellMeasurerCache, cellPositioner, columnWidth, columnCount,
        scrollStore, scrollTo, scrollToIndex, pageWidth, postListHeight, rootDims,
        overscanByPixels, selectedPostIndex, trackElementPosition, gutterSize, resetMasonry, onRelayout]);
};

// ── usePostNavigation (Profile) ────────────────────────────────────────
const usePostNavigation = ({ api, posts, masonryRefs, scrollToIndex, setSelectedPostIndex, profileUsername, nsfwEnabled, postsShown }) => {
    const [artworkOpen, setArtworkOpen] = useState(false);
    const [currentPost, setCurrentPost] = useState({});
    const [originRect, setOriginRect] = useState(null);
    const [isOrphan, setIsOrphan] = useState(false);
    // Which viewer holds the post: POST_KIND_ARTWORK (PostDialog) or
    // POST_KIND_BLOG (BlogPostDialog). Deliberately NOT reset on close, so
    // the dialog that is closing keeps its `open` transition.
    const [postKind, setPostKind] = useState(POST_KIND_ARTWORK);
    const historyDepthRef = useRef(0);
    // One-shot guard for the cold-entry history seed (see the URL effect).
    const seededRef = useRef(false);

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
    const orphanFetchTokenRef = useRef(0);

    // URL-driven open/close/swap — see Feed.js for rationale.
    // API-readiness handling lives inside the orphan-fetch dispatch (a
    // setTimeout polling loop), not in this effect's deps. See the block
    // inside for the full rationale.
    useEffect(() => {
        // Cold-entry seed: if we mounted straight onto a post URL (shared
        // link / refresh on an open post), seat the author's profile beneath
        // the overlay so Back returns to the profile and closes the dialog
        // instead of leaving the site. Same-page only — the fallback is the
        // post author's profile (the post URL minus its permlink). See Feed.js.
        if (!seededRef.current) {
            seededRef.current = true;
            const seedPath = HISTORY.location.pathname;
            const seedHash = HISTORY.location.hash || "";
            const pp = parsePostUrl(seedPath);
            const seedUser = profileUsername || (pp && pp.author) || '';
            const seedBack = seedUser ? `/@${seedUser}` : '';
            if (isPostUrl(seedPath) && !isCommunityPostUrl(seedPath)
                && historyDepthRef.current === 0
                && seedBack && !isPostUrl(seedBack)) {
                HISTORY.replace(seedBack);
                HISTORY.push(seedPath + seedHash);
                historyDepthRef.current = 1;
            }
        }
        const syncFromUrl = (pathname) => {
            // `/portal-N/@a/p` is a community post. Index keeps this page
            // mounted for it (OVERLAY_HOSTS_BY_POST_KIND) and it opens in
            // <BlogPostDialog> over the profile; any other post URL opens in
            // <PostDialog>.
            const parsed = parsePostUrl(pathname);
            if (!parsed) {
                orphanFetchTokenRef.current += 1;
                setArtworkOpen(prev => {
                    if (!prev) return prev;
                    setCurrentPost({});
                    setOriginRect(null);
                    setIsOrphan(false);
                    historyDepthRef.current = 0;
                    return false;
                });
                return;
            }
            // Portal post URL → BlogPostDialog, any other → PostDialog. Set
            // before the bail-out below (a same-value set is a no-op).
            const kind = postKindOfUrl(pathname);
            setPostKind(kind);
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
            // Orphan: fetch on demand. Open the dialog *immediately* with a
            // stub from the URL so the cold-entry transition isn't gated on
            // the network round-trip — the dialog renders its loading state
            // from _loading until the fetch hydrates real content, or shows
            // _notFound on failure rather than silently swallowing the
            // navigation. Arrows are nulled while orphan so the dialog
            // hides/disables prev/next (no profile-grid neighbours exist).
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
            // pattern `loadProfile` (and `loadPage`, `loadCommunity`) use for
            // the same problem: the PixaProxyAPI instance is constructed once
            // and mutated in place (its `initialized` boolean flips after
            // `initialize()` resolves), so the `api` prop reference doesn't
            // change. React lifecycle hooks can't catch the mutation, and
            // Profile is wrapped in `memo` so even Index's apiReady-rebuild
            // dispatching a new page element doesn't trigger a Profile re-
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
                const enriched = await fetchOrphanPost(apiNow, parsed.author, parsed.permlink, kind);
                if (token !== orphanFetchTokenRef.current) return;
                if (!enriched) {
                    setCurrentPost(prev => ({ ...prev, _loading: false, _notFound: true }));
                    return;
                }
                setCurrentPost(enriched);
            };
            attemptFetch();
        };
        // API-readiness is handled by the polling loop inside the orphan-fetch
        // dispatch, not by re-running this effect — see the comment block
        // there for why a React dep on api?.initialized can't be relied on.
        syncFromUrl(HISTORY.location.pathname);
        const unlisten = HISTORY.listen(h => syncFromUrl(h.location.pathname));
        return unlisten;
    }, [posts]);

    // Push the post URL (optionally with a "#…" drawer-tab hash on the SAME
    // history entry — PostDialog and BlogPostDialog both adopt
    // HISTORY.location.hash when they open, exactly as openCommentArtwork
    // below relies on) and seat the dialog. Blog cards push their portal URL;
    // Index keeps this page mounted for it, so the blog post opens over the
    // profile exactly like an artwork.
    const pushAndOpen = useCallback((data, rect, hash) => {
        const u = postUrlOf(data); if (u) HISTORY.push(hash ? u + hash : u);
        orphanFetchTokenRef.current += 1;
        setIsOrphan(false);
        const blog = isBlogCard(data);
        setPostKind(blog ? POST_KIND_BLOG : POST_KIND_ARTWORK);
        // originRect drives PostDialog's hero transition only.
        setArtworkOpen(true); setCurrentPost(data); setOriginRect(blog ? null : (rect||null)); historyDepthRef.current = 1;
    }, []);

    // Plain open — card title / image click on the posts tab.
    const openPost = useCallback((data, rect) => pushAndOpen(data, rect), [pushAndOpen]);

    // Comment-button open — pushes "…/permlink#replies" so PostDialog lands
    // on the comments tab and BlogPostDialog scrolls its comments column into
    // view (the same intent Community's and FeedPersonal's cards push). The
    // bare hash just selects the tab; the comment and reply cards add
    // "&focus=<b64>" on top of it (openCommentArtwork).
    const openPostComments = useCallback(
        (data, rect) => pushAndOpen(data, rect, POST_DRAWER_TAB_HASHES[1]),
        [pushAndOpen],
    );

    // Open a post by its address — an NFT clicked in the wallet. This page
    // has no card of it, so the push alone does it: syncFromUrl above opens
    // the right viewer and reads the post. The page's own address stays one
    // entry below: closing the post goes back to it, to the wallet still
    // open on its NFTs tab (without the depth, closePost would replace the
    // entry with the bare profile and take the wallet down with it).
    const openPostAddress = useCallback((address) => {
        HISTORY.push(address);
        historyDepthRef.current = 1;
    }, []);

    const closePost = useCallback(() => {
        const depth = historyDepthRef.current;
        setArtworkOpen(false); setCurrentPost({}); setOriginRect(null); setIsOrphan(false); historyDepthRef.current = 0;
        if (!isPostUrl(HISTORY.location.pathname)) return;
        if (depth > 0) HISTORY.go(-depth);
        else {
            // Mid-dialog the URL is the post URL, not the profile URL, so
            // parseProfilePathname(HISTORY.location.pathname) yields no username.
            // Prefer the profileUsername passed in from the component (derived
            // from the cold-entry pathname prop), but fall back to extracting
            // the author from the live post URL — that guarantees we never
            // push the broken `/@` URL even if profileUsername went stale or
            // was empty at render time (e.g. cold-entry race before the
            // pathname prop was injected).
            const parsedPost = parsePostUrl(HISTORY.location.pathname);
            const username = profileUsername || (parsedPost && parsedPost.author) || '';
            // REPLACE rather than push: depth === 0 means the dialog was
            // opened straight from the URL (deep-link/refresh or a back→forward
            // re-open), so the post URL is the current entry. Pushing the
            // profile URL on top would leave the post URL behind us, and the
            // next browser Back would land on it and re-open the dialog.
            // Replacing swaps the post URL out for the profile. See Feed.js.
            HISTORY.replace(username ? `/@${username}` : '/created/');
        }
    }, [profileUsername]);

    const navigatePost = useCallback((dir) => {
        const m = masonryRefs.current[TAB_POSTS]; if (!m?.props?.itemsWithSizes?.length) return false;
        const items = m.props.itemsWithSizes;
        const ci = items.findIndex(({item}) => isSamePost(item, currentPost));
        // Skip artworks whose card is blurred; `false` = no clean sibling
        // left that way → the dialog bounces the current artwork back
        // instead of dead-ending. See Feed.js for the full rationale.
        const ni = findNavigableIndex(items, ci, dir, nsfwEnabled, (e) => e.item);
        if (ni === -1) return false;
        const {item} = items[ni]; const u = buildPostUrl(item);
        // Sibling navigation is a lateral swap — replace, don't push. See Feed.js.
        if (u) HISTORY.replace(u);
        setCurrentPost(item); setSelectedPostIndex?.(ni); scrollToIndex?.(ni);
        return true;
    }, [masonryRefs, currentPost, scrollToIndex, setSelectedPostIndex, nsfwEnabled]);

    const nextPost = useCallback(() => navigatePost(1), [navigatePost]);
    const previousPost = useCallback(() => navigatePost(-1), [navigatePost]);

    // ── Arrow availability + reverse-hero target — see Feed.js ─────────
    // Same blur-skipping walk as navigatePost, run over `posts` (identical
    // order to the posts-grid entries) so it can run during render; an
    // exhausted direction surfaces its callback as `undefined` (the orphan
    // convention) and the dialog unmounts that arrow.
    // Artworks only: BlogPostDialog has no prev/next (as on the portal page).
    // And from the posts tab only: the walk goes through that tab's grid.
    const canGoNext = useMemo(() => {
        if (!artworkOpen || !postsShown || isOrphan || postKind !== POST_KIND_ARTWORK) return false;
        const list = posts || [];
        if (!list.length) return false;
        const ci = list.findIndex((p) => isSamePost(p, currentPost));
        return findNavigableIndex(list, ci, 1, nsfwEnabled) !== -1;
    }, [artworkOpen, postsShown, isOrphan, postKind, posts, currentPost, nsfwEnabled]);

    const canGoPrev = useMemo(() => {
        if (!artworkOpen || !postsShown || isOrphan || postKind !== POST_KIND_ARTWORK) return false;
        const list = posts || [];
        if (!list.length) return false;
        const ci = list.findIndex((p) => isSamePost(p, currentPost));
        return findNavigableIndex(list, ci, -1, nsfwEnabled) !== -1;
    }, [artworkOpen, postsShown, isOrphan, postKind, posts, currentPost, nsfwEnabled]);

    // Live rect of the open post's card canvas (data-artwork-id stamp in
    // PaperCard) for PostDialog's reverse-hero close; null (no card
    // rendered / off-viewport / orphan) → plain fade-out. See Feed.js.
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

    // Counter-bump for PostDialog's drawer-hash push — see Feed.js for the
    // full rationale.
    const onDrawerPush = useCallback(() => {
        historyDepthRef.current += 1;
    }, []);

    const onDrawerPop = useCallback(() => {
        if (historyDepthRef.current > 0) historyDepthRef.current -= 1;
    }, []);

    // Open comment artwork (loads root post)
    const openCommentArtwork = useCallback(async (commentData, commentApi, account, focus) => {
        if (!commentApi) { actions.trigger_snackbar(t("components.profile.please_wait_connecting")); return; }
        const attempts = [{author:commentData.root_author,permlink:commentData.root_permlink},{author:commentData.parent_author,permlink:commentData.parent_permlink}].filter(a=>a.author&&a.permlink);
        for (const {author, permlink} of attempts) {
            try {
                // The author is known before the content resolves, so the
                // account lookup (only needed when the author isn't the
                // profile owner) runs in the SAME round-trip window as
                // getContent instead of serially after it. Its own catch
                // preserves the old fallback (keep `account`) on failure.
                let needsAccount = author !== account?.name;
                let [content, accs] = await Promise.all([
                    commentApi.content.getContent(author, permlink),
                    needsAccount ? commentApi.accounts.getAccounts([author]).catch(() => null) : null,
                ]);
                if (!content?.permlink) continue;
                // A non-empty parent_author means this attempt resolved to a
                // COMMENT, not the thread root — for a reply of a reply the
                // parent_* attempt is the PARENT COMMENT, and enriching it
                // opened the wrong "post". Every chain comment names its true
                // root, so hop once to root_author/root_permlink, re-running
                // the account lookup for the new author in the same
                // round-trip window.
                if (content.parent_author) {
                    const ra = content.root_author, rp = content.root_permlink;
                    if (!ra || !rp) continue;
                    needsAccount = ra !== account?.name;
                    [content, accs] = await Promise.all([
                        commentApi.content.getContent(ra, rp),
                        needsAccount ? commentApi.accounts.getAccounts([ra]).catch(() => null) : null,
                    ]);
                    if (!content?.permlink || content.parent_author) continue;
                }
                let ca = account; if (needsAccount && accs?.[0]) { ca = accs[0]; ca.image = ca.image||ca._profile?.profile_image||''; }
                hydrateContent(content);
                const enriched = overlayPendingVote(enrichPostForCard(content, ca, {}));
                // Last-ditch category: a comment inherits its root's category,
                // so the CARD knows the segment even when the fetched root came
                // back without one. Without this the URL degrades to
                // buildPostUrl's "general" placeholder and the link dies.
                if (!enriched.category && commentData.category) {
                    enriched.category = commentData.category;
                    enriched._content_type = isCommunityCategory(enriched.category) ? 'blog' : 'pixel_art';
                }
                const u = postUrlOf(enriched);
                // A focus ref pins one comment of the thread: the URL gains
                // "#replies&focus=<b64>", so the dialog opens straight on the
                // comments with that comment highlighted and its tree path
                // lit (PostDialog reads the hash; BlogPostDialog can adopt
                // the same param when it learns the drawer-hash scheme).
                const hash = focus ? buildCommentFocusHash(focus.author, focus.permlink) : "";
                if (u) HISTORY.push(u + hash);
                historyDepthRef.current = 1;
                // A blog post lives in a portal (`/portal-N/@a/p`), and Index
                // keeps this page mounted for it: it opens in BlogPostDialog
                // over the profile. The push above has already switched the
                // viewer (syncFromUrl). A root that came back without its
                // category is the one exception: its card is artwork-shaped
                // even though the comment's inherited portal routes it to
                // BlogPostDialog — leave it to syncFromUrl's URL-driven
                // fetch, which resolves it in the blog-card shape that
                // dialog reads.
                if (u && isCommunityPostUrl(u) && !isBlogCard(enriched)) return;
                orphanFetchTokenRef.current += 1;
                setPostKind(isBlogCard(enriched) ? POST_KIND_BLOG : POST_KIND_ARTWORK);
                // A root post loaded from a comment isn't in the profile's
                // post grid either — it behaves like an orphan for navigation
                // purposes (no grid neighbours to arrow through).
                setIsOrphan(true);
                setArtworkOpen(true); setCurrentPost(enriched); setOriginRect(null); return;
            } catch {}
        }
        actions.trigger_snackbar(t("components.profile.could_not_load_the_original_post"));
    }, []);

    // Stable return identity: re-allocate only when a field actually
    // changes. This object was a fresh literal every render, so every
    // downstream hook keyed on `postNav` (all four cell renderers, dialog
    // props) recomputed on every Profile render — scroll ticks included.
    return useMemo(() => ({
        artworkOpen, currentPost, originRect, isOrphan, postKind,
        openPost, openPostComments, openPostAddress, closePost, onDrawerPush, onDrawerPop, getReturnRect,
        nextPost: (isOrphan || !canGoNext) ? undefined : nextPost,
        previousPost: (isOrphan || !canGoPrev) ? undefined : previousPost,
        openCommentArtwork,
    }), [artworkOpen, currentPost, originRect, isOrphan, postKind,
        openPost, openPostComments, openPostAddress, closePost, onDrawerPush, onDrawerPop, getReturnRect,
        nextPost, previousPost, canGoNext, canGoPrev, openCommentArtwork]);
};


// ── Static empty-state icons (module scope) ────────────────────────────
// Constant SVG fragments for the tabs' empty states. Building them
// inside the component re-allocated every element tree on every render —
// scroll ticks included — even though at most one is ever shown.
const EMPTY_ICONS = [
    <><rect x="3" y="3" width="18" height="18" rx="2" ry="2"/><circle cx="8.5" cy="8.5" r="1.5"/><polyline points="21 15 16 10 5 21"/></>,
    <path d="M17.6 5.8A2 2 0 0 0 16 5H5a2 2 0 0 0-2 2v10a2 2 0 0 0 2 2h11a2 2 0 0 0 1.6-.8L22 12z"/>,
    <path d="M21 15a2 2 0 0 1-2 2H7l-4 4V5a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2z"/>,
    <><circle cx="12" cy="12" r="10"/><polyline points="12 6 12 12 16 14"/></>,
];

// ── ImageMeasurer accessors ────────────────────────────────────────────
// Module-level so they're referentially stable across renders. They were
// inline lambdas (`item=>item.image`, `item=>item.id`) — a fresh prop
// identity on every Profile render, every 380 ms scroll tick included,
// which defeated ImageMeasurer's PureComponent bail-out AND, now that its
// output is memoized on the keyMapper's identity, would have made it
// rebuild `itemsWithSizes` on every render. Same constants Feed and
// FeedPersonal hoist.
const GET_ITEM_IMAGE = (item) => item.image;
const GET_ITEM_ID = (item) => item.id;
// Initial value of the posts key-mapper ref, before the measurer has handed
// over its first `itemsWithSizes` (see renderPostsMasonry in the component).
const EMPTY_ITEMS = [];

// ── Scroll-driven chrome ───────────────────────────────────────────────
// The tab bar and the mobile card each draw one thing off the scroll
// position — tucked away or not — so each takes that flag from the scroll
// store and re-renders when it flips: a few times per scroll, where they
// used to take the raw numbers and re-render (the card's whole expanded
// body included) on every 380 ms tick. The tests are the very thresholds
// the two components applied to the raw numbers. Not memo'd: they still
// re-render with the page (language switch, data, own-profile flags), and
// the memo'd components inside bail when nothing they show changed.
const profileTabsHiddenMobile = (scrollTop, scrollY) => !(scrollY > 48 || scrollTop <= 72); // bottom bar slides down
const profileTabsHiddenDesktop = (scrollTop, scrollY) => scrollY < -48 && scrollTop >= 72;  // top bar slides up
const mobileCardHidden = (scrollTop, scrollY) => scrollY < 48 && scrollTop >= 72;           // card slides up

const ProfileTabsLive = ({ scrollStore, ...rest }) => {
    const hidden = useScrollFlag(scrollStore, rest.lessThan960w ? profileTabsHiddenMobile : profileTabsHiddenDesktop);
    return <ProfileTabs {...rest} hidden={hidden} />;
};

const ProfileMobileCardLive = ({ scrollStore, ...rest }) => {
    const hidden = useScrollFlag(scrollStore, mobileCardHidden);
    return <ProfileMobileCard {...rest} hidden={hidden} />;
};

// The create FAB — desktop only: on mobile the create action is the circle
// at the centre of the bottom tab bar (ProfileTabs), which hides and shows
// with the bar itself. It only cares whether it's shown — scrolling up, or
// near the top — so it re-renders when that flips (or a prop changes)
// instead of on every tick. `label` arrives as a string from the page, whose
// useLanguage() re-renders on a switch.
const isCreateFabShown = (scrollTop, scrollY) => scrollY > 48 || scrollTop <= 72;
const CREATE_FAB_ICON_STYLE = { marginRight: 12 };
const CREATE_FAB_SHOWN_STYLE = { transform: "translateY(-96px)" };
const CREATE_FAB_HIDDEN_STYLE = { transform: "translateY(8px)" };

const ProfileCreateFab = memo(function ProfileCreateFab({ className, scrollStore, visible, label, onClick }) {
    const shown = useScrollFlag(scrollStore, isCreateFabShown);
    return (
        <div className={className} style={shown ? CREATE_FAB_SHOWN_STYLE : CREATE_FAB_HIDDEN_STYLE}>
            {visible && <Fab onClick={onClick} variant="extended" size="medium">
                <PhotoCameraRounded style={CREATE_FAB_ICON_STYLE}/>
                <span>{label}</span>
            </Fab>}
        </div>
    );
});


// ╔══════════════════════════════════════════════════════════════════════╗
// ║  5. MAIN COMPONENT                                                  ║
// ╚══════════════════════════════════════════════════════════════════════╝

const Profile = ({ classes, settings, pathname, api }) => {
    useLanguage();
    const { windowWidth, windowHeight, isMobile, overscanByPixels, artworkAheadPx, loadMoreThreshold } = useWindowDimensions();

    // ── Live pathname (memo-trap workaround) ───────────────────────────
    // Profile is wrapped in memo at the default export. The parent (Index)
    // doesn't always re-render us when HISTORY changes — same-route URL
    // changes (post URL ↔ profile URL ↔ tab URL) typically don't reissue a
    // fresh `pathname` prop. So the prop goes stale and every URL-derived
    // computation (parsed.username, parsed.tab, modal state, accountName)
    // ends up reflecting the cold-entry URL instead of where the user
    // actually is. We mirror HISTORY.location.pathname into local state and
    // use THAT for all URL-derived computations below. The prop is kept as
    // a fallback for the very first render before HISTORY.listen is wired.
    const [livePathname, setLivePathname] = useState(() => {
        try { return HISTORY.location.pathname || pathname; }
        catch { return pathname; }
    });
    useEffect(() => {
        const unlisten = HISTORY.listen(h => setLivePathname(h.location.pathname));
        // Catch any change that already happened between initial state and effect mount.
        try {
            const cur = HISTORY.location.pathname;
            if (cur && cur !== livePathname) setLivePathname(cur);
        } catch {}
        return unlisten;
    }, []); // eslint-disable-line react-hooks/exhaustive-deps

    // ── The page's own URL ─────────────────────────────────────────────
    // The live pathname, except while a post dialog sits on top of the
    // page. A post URL (`/<category>/@author/permlink`) names the POST's
    // author and no tab, and following it swapped the page underneath the
    // dialog: opening a comment's root post from the comments tab (or a
    // post from the timeline) flipped the tab to "posts" and, for someone
    // else's post, loaded THAT author's profile — then swapped everything
    // back on close: refetch, re-measure, scroll position gone. Hold the
    // last page URL instead. A cold entry straight onto a post URL has no
    // previous one and keeps deriving the profile from the post's author,
    // as before.
    const pagePathnameRef = useRef(null);
    if (!pagePathnameRef.current || !isPostUrl(livePathname)) pagePathnameRef.current = livePathname;
    const pagePathname = pagePathnameRef.current;

    // Memoized on the page pathname: this parse (decodeURIComponent + three
    // regexes) used to run on EVERY Profile render for a URL that only
    // changes on navigation.
    const parsed = useMemo(() => parseProfilePathname(pagePathname), [pagePathname]);

    // ── Category / tab ─────────────────────────────────────────────────
    const [category, setCategory] = useState(Math.max(0, TAB_NAMES.indexOf(parsed.tab)));
    const [tabValue, setTabValue] = useState(1);
    const [mobileCardExpanded, setMobileCardExpanded] = useState(false);

    // ── Profile data ───────────────────────────────────────────────────
    const profile = useProfileData(api, pagePathname);
    const tabsReady = !!profile.readyName
        && profile.readyName.toLowerCase() === String(profile.account?.name || '').toLowerCase();
    const tabData = useTabData(api, profile.account, category, tabsReady);
    const nfts = useCreatedNfts(api, tabsReady ? profile.account.name : "", category === TAB_NFTS);
    // As on the posts tab: with the NSFW filter on, the ones labelled so are left out.
    const nftRows = useMemo(
        () => (settings._nsfw_filter ? nfts.holdings.created.filter((row) => !row.nsfw) : nfts.holdings.created),
        [nfts.holdings.created, settings._nsfw_filter]);

    const loadMoreFn = useMemo(() => {
        if (category === TAB_POSTS) return tabData.loadMorePosts;
        if (category === TAB_COMMENTS) return tabData.loadMoreComments;
        if (category === TAB_HISTORY) return tabData.loadMoreTimeline;
        return () => {};
    }, [category, tabData.loadMorePosts, tabData.loadMoreComments, tabData.loadMoreTimeline]);

    // The history's rows, for its layout and key mapper: refreshed during
    // render, before the Masonry reads them. Cell 0 is the columns' heading,
    // so the event of cell i is timeline[i - 1].
    const timelineRef = useRef(tabData.timeline);
    timelineRef.current = tabData.timeline;
    const timelineSideAt = useCallback((i) => timelineRef.current?.[i - 1]?.side || COMMITTED, []);

    const grid = useMasonryGrid({ windowWidth, windowHeight, isMobile, overscanByPixels, artworkAheadPx, loadMoreThreshold, category, loadMoreFn, isTabBusy: tabData.isTabBusy, timelineSideAt });

    // NSFW filtering for the posts tab: when the filter is ON (_nsfw_filter
    // truthy) drop posts flagged nsfw before the masonry sees them. Blur of
    // shown posts is handled by PaperCard via _nsfw_enabled; blog cards can't
    // blur, so they lose their cover instead (withoutCover). Only the posts
    // grid carries nsfw cards; the other tabs are unchanged.
    // Delete animation (useCellExit): `exitingKeys` makes the posts grid
    // scale the leaving card down and fade it out; `exitedKeys` keeps it out
    // of the list afterwards, whatever a lagging refetch still returns.
    // measurablePosts is what ImageMeasurer sizes — artworks only. It IS
    // visiblePosts (same array) whenever the batch holds no blog card.
    const { exitingKeys, exitedKeys, exitCell } = useCellExit();
    const { visiblePosts, measurablePosts } = useMemo(() => {
        const visible = [], measurable = [];
        for (const p of (tabData.posts || [])) {
            if (p.deleted || exitedKeys.has(p.id) || (settings._nsfw_filter && p.nsfw)) continue;
            if (isBlogCard(p)) {
                visible.push(!settings._nsfw_enabled && p.nsfw && p.image ? withoutCover(p) : p);
            } else {
                visible.push(p);
                measurable.push(p);
            }
        }
        return { visiblePosts: visible, measurablePosts: measurable.length === visible.length ? visible : measurable };
    }, [tabData.posts, settings._nsfw_filter, settings._nsfw_enabled, exitedKeys]);

    const postNav = usePostNavigation({ api, posts: visiblePosts, masonryRefs: grid.masonryRefs, scrollToIndex: grid.scrollToIndex, setSelectedPostIndex: grid.setSelectedPostIndex, profileUsername: parsed.username, postsShown: category === TAB_POSTS, nsfwEnabled: settings._nsfw_enabled });

    // ── Text epoch (comments, history) ─────────────────────────────────
    // A list row is measured once, with the copy it had then. A language
    // switch rewrites that copy in place (each row subscribes to the language
    // itself) and a web font arriving late reflows it, so measured heights go
    // stale: rows overlap or leave gaps. The epoch is part of every list
    // row's layout key (rowLayoutKey): bump it and re-render the tab's
    // Masonry, and MasonryExtended re-measures the rows in place, gliding the
    // ones past a change into position.
    const textEpochRef = useRef(0);
    const categoryNowRef = useRef(category);
    categoryNowRef.current = category;
    const epochMasonryRefs = grid.masonryRefs;
    const bumpTextEpoch = useCallback(() => {
        textEpochRef.current += 1;
        const cat = categoryNowRef.current;
        if (cat === TAB_POSTS) return; // the posts grid keys its cards itself
        const m = epochMasonryRefs.current[cat];
        if (m) m.forceUpdate();
    }, [epochMasonryRefs]);
    const localeCode = getLocaleCode();
    const localeSeenRef = useRef(localeCode);
    useEffect(() => {
        if (localeSeenRef.current === localeCode) return;
        localeSeenRef.current = localeCode;
        bumpTextEpoch();
    }, [localeCode, bumpTextEpoch]);
    // Fonts load on demand (a face starts loading when text first uses it,
    // subsets as new characters appear), so only a load of a family the rows
    // on screen actually use counts, and a burst of them counts once. Any
    // load at all would re-measure every row of the tab, the ones above the
    // viewport included.
    useEffect(() => {
        const fonts = typeof document !== "undefined" ? document.fonts : null;
        if (!fonts || typeof fonts.addEventListener !== "function") return undefined;
        let timer = 0;
        const onFontsLoaded = (e) => {
            const faces = (e && e.fontfaces) || [];
            if (!faces.length || categoryNowRef.current === TAB_POSTS) return;
            const used = familiesUsedBy(epochMasonryRefs.current[categoryNowRef.current]);
            if (!used || !faces.some((f) => used.has(normalizeFamily(f.family)))) return;
            clearTimeout(timer);
            timer = setTimeout(bumpTextEpoch, FONT_EPOCH_DEBOUNCE_MS);
        };
        fonts.addEventListener("loadingdone", onFontsLoaded);
        return () => {
            clearTimeout(timer);
            fonts.removeEventListener("loadingdone", onFontsLoaded);
        };
    }, [bumpTextEpoch, epochMasonryRefs]);

    // ── Transaction inspector (History tab) ────────────────────────────
    // One dialog for the whole timeline. A row's dot hands over its event
    // and the dot's rect: the dialog shows the chain record the parser kept
    // on the event (ev._record), drawn with the dot's own glyph flying out
    // of it. Mounted on first use and kept mounted, like the viewers.
    const [txInspect, setTxInspect] = useState(TX_INSPECT_CLOSED);
    const [txInspectorMounted, setTxInspectorMounted] = useState(false);
    const openTxInspector = useCallback((ev, rect) => {
        if (!ev || !ev._record) return;
        setTxInspectorMounted(true);
        setTxInspect({ open: true, record: ev._record, originRect: rect || null, icon: getTimelineEventIcon(ev) });
    }, []);
    const closeTxInspector = useCallback(() => {
        setTxInspect((s) => (s.open ? { ...s, open: false, originRect: null } : s));
    }, []);
    // Another profile or another tab: what the dialog shows belonged to it.
    useEffect(() => { closeTxInspector(); }, [parsed.username, category, closeTxInspector]);
    useEffect(() => {
        if (txInspectorMounted || category !== TAB_HISTORY) return undefined;
        const id = idle(() => { loadTxInspector().catch(() => {}); });
        return () => cancelIdle(id);
    }, [txInspectorMounted, category]);

    // ── Profile picture viewer ─────────────────────────────────────────
    // Click on the profile picture (ProfileSidebar / ProfileMobileCard call
    // `onOpenPicture` with the click event) → "#picture" is pushed, the
    // picture hero-animates out of its element into PictureDialog, rendered
    // with the current renderer like an artwork; closing flies it back and
    // pops the entry. A deep-linked "/@user#picture" opens it once the
    // account image is known. Mounted lazily on first open, kept mounted
    // afterwards, chunk warmed on idle — the PostDialog pattern.
    const pictureNav = usePictureDialog(profile.account?.image || '', { heroDelay: isMobile ? 0 : FAB_AWAY_MS + 30 });
    const [pictureDialogMounted, setPictureDialogMounted] = useState(false);
    useEffect(() => {
        if (pictureNav.open) setPictureDialogMounted(true);
    }, [pictureNav.open]);
    useEffect(() => {
        if (pictureDialogMounted) return;
        const id = idle(() => { loadPictureDialog().catch(() => {}); });
        return () => cancelIdle(id);
    }, [pictureDialogMounted]);
    // The wallet FAB steps aside for the whole viewer session — out before
    // the picture takes off (the dialog waits for it), still out while the
    // picture flies back and lands, back once the dialog has faded out.
    const [fabAway, setFabAway] = useState(false);
    useEffect(() => {
        if (pictureNav.open) { setFabAway(true); return undefined; }
        const t = setTimeout(() => setFabAway(false), FAB_RETURN_DELAY_MS);
        return () => clearTimeout(t);
    }, [pictureNav.open]);

    // ── Dialogs ────────────────────────────────────────────────────────
    const [walletOpen, setWalletOpen] = useState(parsed.modal === 'wallet');
    const [walletView, setWalletView] = useState(walletViewToTabValue(parsed.walletView));
    const [editOpen, setEditOpen] = useState(false);
    const [createCommunityOpen, setCreateCommunityOpen] = useState(false);
    const [followListOpened, setFollowListOpened] = useState(parsed.modal === 'followers' ? 'FOLLOWERS' : parsed.modal === 'following' ? 'FOLLOWING' : '');
    const [createArtworkOpen, setCreateArtworkOpen] = useState(false);
    // The two lazy dialogs below mount on first open and stay mounted.
    const [followListMounted, setFollowListMounted] = useState(followListOpened.length > 0);
    useEffect(() => { if (followListOpened) setFollowListMounted(true); }, [followListOpened]);
    const [createCommunityMounted, setCreateCommunityMounted] = useState(false);
    useEffect(() => { if (createCommunityOpen) setCreateCommunityMounted(true); }, [createCommunityOpen]);
    const [menuCardXY, setMenuCardXY] = useState([]);
    const [menuCardData, setMenuCardData] = useState({});

    // ── Sync URL → state for modals ────────────────────────────────────
    // Keyed on the page URL (see pagePathname): a post dialog opening on
    // top leaves the tab and the modals alone. No scrollTo(0) on a tab
    // change any more — the new tab's Masonry mounts at the top, and the
    // old call only scrolled (and force-rendered) the tab being unmounted.
    useEffect(() => {
        const newTab = Math.max(0, TAB_NAMES.indexOf(parsed.tab));
        if (newTab !== category) setCategory(newTab);
        if (parsed.modal === 'wallet') { setWalletOpen(true); setWalletView(walletViewToTabValue(parsed.walletView)); setFollowListOpened(''); }
        else if (parsed.modal === 'followers') { setWalletOpen(false); setFollowListOpened('FOLLOWERS'); }
        else if (parsed.modal === 'following') { setWalletOpen(false); setFollowListOpened('FOLLOWING'); }
        else { setWalletOpen(false); setFollowListOpened(''); }
    }, [parsed]); // eslint-disable-line react-hooks/exhaustive-deps

    // Auto-collapse the expanded mobile card once the reader scrolls down
    // past it — read off the scroll store, so the check costs no page render
    // (it runs every frame while the tab scrolls; setting false over false
    // bails without rendering).
    const { scrollStore } = grid;
    useEffect(() => {
        const check = () => {
            if (scrollStore.getScrollY() < 0 && scrollStore.getScrollTop() >= 72) setMobileCardExpanded(false);
        };
        check();
        return scrollStore.subscribe(check);
    }, [scrollStore]);

    // Force masonry update when data changes
    const activeData = { [TAB_POSTS]: tabData.posts, [TAB_NFTS]: nftRows, [TAB_COMMENTS]: tabData.comments, [TAB_HISTORY]: tabData.timeline }[category];

    // No masonry reset when the visible tab's rows change (a reload after a
    // publish, an edit or a delete, the NSFW filter flipping, a profile
    // switch emptying the lists): its MasonryExtended re-flows the rows past
    // the first change in place, measuring only what is new or changed —
    // where the old per-tab reset re-measured every visible cell, with a
    // flash, under the reader. Layout changes (column width, tab switch)
    // still start over in the grid hook.
    // …and when the active account resolves or changes (login / unlock /
    // switch while on this page), so every mounted card gets the new voter.
    useEffect(() => { const m = grid.masonryRefs.current[category]; if (m) m.forceUpdate(); }, [activeData, category, profile.loggedInUser]);

    // ── Pull-to-refresh ────────────────────────────────────────────────
    // Drag down at the top of the active tab (or scroll up past the top on
    // desktop): re-read the header and reload the tab on screen. Works on
    // the empty state too — that is precisely where a reader lands when a
    // load failed, so it's the natural place to retry from.
    const emptyStateRef = useRef(null);
    const getScrollContainer = useCallback(() => {
        const m = grid.masonryRefs.current[category];
        if (m && m._scrollingContainer) return m._scrollingContainer;
        return emptyStateRef.current;
    }, [grid.masonryRefs, category]);
    const reloadTab = tabData.reloadTab;
    const nftSource = nfts.source;
    const refreshProfilePage = useCallback(() => Promise.all([
        profile.refreshProfile(),
        category === TAB_NFTS ? nftSource && nftSource.loadCreated(true) : reloadTab(category),
    ]), [profile.refreshProfile, reloadTab, nftSource, category]);
    usePullToRefresh({
        getContainer: getScrollContainer,
        onRefresh: refreshProfilePage,
        enabled: !postNav.artworkOpen && !pictureNav.open && !walletOpen && !editOpen
            && !createArtworkOpen && !createCommunityOpen && !followListOpened && !txInspect.open,
    });

    const locales = settings._selected_locales_code;
    // Username is ALWAYS derived from the pathname — it's the input to the
    // profile fetch, not its output. Reading it from `profile.account.name`
    // would be circular: a fetch failure or in-flight load would leave it
    // empty even when the URL clearly identifies the user. URL builders on
    // this page (tab switch, wallet modal, follow list, edit, …) all use
    // this single source of truth so navigation stays consistent regardless
    // of fetch state.
    const accountName = parsed.username || '';

    // ── Callbacks ──────────────────────────────────────────────────────
    const handleCategoryChange = useCallback((e, value) => {
        // replace (not push) so mobile back doesn't walk through every tab
        // the user tapped before leaving the profile entirely.
        if (category !== value) {
            // buildProfileUrl returns null when username is empty. In that
            // case the profile isn't even loaded yet — switching tabs would
            // drift UI from URL and the tab fetch would run against an empty
            // name. Bail rather than push a broken `/@/comments`-style URL
            // OR change local state out of sync with the URL.
            const newUrl = buildProfileUrl(accountName, TAB_NAMES[value]||'posts', '');
            if (!newUrl) { grid.scrollTo(0); return; }
            HISTORY.replace(newUrl);
            // No scrollTo(0) here: the new tab's Masonry mounts at the top,
            // and scrollTo would target — and force-render — the outgoing
            // tab's Masonry right before it unmounts.
            setCategory(value);
        }
        else grid.scrollTo(0); // same tab again: scroll back to its top
        // grid.scrollTo is a stable useCallback; depending on it instead of
        // the whole grid object keeps this handler from re-allocating on
        // every scroll tick.
    }, [category, accountName, grid.scrollTo]);

    // One address per tab — the one handleCategoryChange writes — for
    // ProfileTabs to print as that tab's href (utils/link). Memoised: the bar
    // is memo'd on its props.
    const tabHrefs = useMemo(
        () => TAB_NAMES.map((name) => buildProfileUrl(accountName, name, '')),
        [accountName]
    );

    const handleWalletOpen = useCallback((view) => {
        const vn = typeof view === 'string' ? view : 'overview';
        const newUrl = buildProfileUrl(accountName, TAB_NAMES[category]||'posts', 'wallet', vn);
        if (newUrl) HISTORY.push(newUrl);
        setWalletOpen(true); setWalletView(walletViewToTabValue(vn));
    }, [accountName, category]);

    const handleWalletClose = useCallback(() => { HISTORY.back(); setWalletOpen(false); setWalletView(false); }, []);

    const handleWalletViewChange = useCallback((tv) => {
        const vn = tabValueToWalletView(tv);
        const newUrl = buildProfileUrl(accountName, TAB_NAMES[category]||'posts', 'wallet', vn);
        if (newUrl) HISTORY.replace(newUrl);
        setWalletView(tv);
    }, [accountName, category]);

    // Warm the wallet chunk during idle time, but only on the user's OWN
    // profile — the case where opening the wallet is likely — so the first
    // open hydrates instantly. Visitors browsing other profiles never fetch
    // it, preserving the lazy default. Skipped when the wallet is already
    // open (cold-entry /@user/wallet), since React.lazy is loading it anyway.
    useEffect(() => {
        if (walletOpen || !profile.isOwnProfile) return;
        const id = idle(() => { loadWalletDialog().catch(() => {}); });
        return () => cancelIdle(id);
    }, [walletOpen, profile.isOwnProfile]);

    // Mount the (now-lazy) create dialog on first open and keep it mounted —
    // preserving the original keepMounted wiring — while deferring its chunk
    // until the user actually opens it. Mirrors Feed / FeedPersonal, which
    // already lazy-load NewPost; Profile was the last page chaining it into
    // its chunk for every visitor.
    const [newPostMounted, setNewPostMounted] = useState(false);
    useEffect(() => {
        if (createArtworkOpen) setNewPostMounted(true);
    }, [createArtworkOpen]);

    // Warm the create-post chunk on idle, own profile only — that's the only
    // place the create FAB is offered, so visitors browsing other profiles
    // never fetch it. Skipped once open (React.lazy is loading it anyway).
    useEffect(() => {
        if (createArtworkOpen || !profile.isOwnProfile) return;
        const id = idle(() => { loadNewPost().catch(() => {}); });
        return () => cancelIdle(id);
    }, [createArtworkOpen, profile.isOwnProfile]);

    // The open post goes to exactly one viewer, picked by postNav.postKind.
    const isBlogPostOpen = postNav.postKind === POST_KIND_BLOG;
    const artworkDialogOpen = postNav.artworkOpen && !isBlogPostOpen;
    const blogDialogOpen = postNav.artworkOpen && isBlogPostOpen;

    // Mount the (now-lazy) post viewer on first open and keep it mounted so
    // close/reopen and in-dialog next/prev stay instant. On a deep-link entry
    // (cold-entry post URL) artworkOpen is already true, so this mounts on the
    // first commit while the orphan fetch runs in parallel.
    const [postDialogMounted, setPostDialogMounted] = useState(false);
    useEffect(() => {
        if (artworkDialogOpen) setPostDialogMounted(true);
    }, [artworkDialogOpen]);

    // Same for the blog-post viewer (a portal post opened over the profile).
    const [blogDialogMounted, setBlogDialogMounted] = useState(false);
    useEffect(() => {
        if (blogDialogOpen) setBlogDialogMounted(true);
    }, [blogDialogOpen]);

    // Warm its chunk on idle — but only once the posts tab actually holds a
    // blog card (measurablePosts diverges from visiblePosts exactly then), so
    // a profile of artworks never downloads it.
    const hasBlogCards = measurablePosts !== visiblePosts;
    useEffect(() => {
        if (blogDialogMounted || !hasBlogCards) return;
        const id = idle(() => { loadBlogPostDialog().catch(() => {}); });
        return () => cancelIdle(id);
    }, [blogDialogMounted, hasBlogCards]);

    // Warm the post-viewer chunk on idle for EVERYONE (anyone can open a post),
    // so the open-from-card transition isn't gated on a cold chunk fetch.
    useEffect(() => {
        if (postDialogMounted) return;
        const id = idle(() => { loadPostDialog().catch(() => {}); });
        return () => cancelIdle(id);
    }, [postDialogMounted]);

    const handleEditClose = useCallback(() => { setEditOpen(false); profile.refreshAccount(); }, [profile.refreshAccount]);

    const openFollowListModal = useCallback((type) => {
        const mn = type === 'FOLLOWING' ? 'following' : 'followers';
        const newUrl = buildProfileUrl(accountName, TAB_NAMES[category]||'posts', mn);
        if (newUrl) HISTORY.push(newUrl);
        setFollowListOpened(type);
    }, [accountName, category]);

    const closeFollowListModal = useCallback(() => {
        const newUrl = buildProfileUrl(accountName, TAB_NAMES[category]||'posts', '');
        if (newUrl) HISTORY.replace(newUrl);
        setFollowListOpened('');
    }, [accountName, category]);

    const goToCommunity = useCallback((name) => HISTORY.push(name ? `/${name}/created/` : '/pixa-777/created/'), []);

    // Stable UI closures: the inline `() => set…(…)` lambdas previously
    // passed to ProfileMobileCard, the create FAB, CreateCommunityDialog and
    // NewPost re-created a closure per render — and Profile then re-rendered
    // on every 380 ms scroll tick — churning those children's props for
    // nothing. All setters below are stable, so these are created once.
    const toggleMobileCard = useCallback(() => setMobileCardExpanded(p => !p), []);
    const closeMobileCard = useCallback(() => setMobileCardExpanded(false), []);
    const openCreateArtwork = useCallback(() => setCreateArtworkOpen(true), []);
    const closeCreateArtwork = useCallback(() => setCreateArtworkOpen(false), []);
    const closeCreateCommunity = useCallback(() => setCreateCommunityOpen(false), []);

    const openCardMenu = useCallback((ev, data) => { setMenuCardXY(Int32Array.of(ev.x-24,ev.y-24)); setMenuCardData(data); }, []);
    const closeCardMenu = useCallback(() => { setMenuCardXY(Int32Array.of(0,0)); setMenuCardData({}); }, []);

    // ── Delete animation ───────────────────────────────────────────────
    // A post of this profile deleted while the page is up — from the card
    // menu's dialog, or anywhere else that broadcasts it (the API's
    // content_deleted, or a content_updated carrying the `deleted` flag) —
    // scales down and fades out on the posts grid, then leaves the list, and
    // the cards past it glide into its place. The tab refetch scheduled for
    // the same event confirms it later without moving anything.
    //
    // A reblog this profile's account takes back (the card menu's "Undo
    // Reblog", on its own profile) leaves the same way: the post is no
    // longer on this blog, whoever wrote it.
    const { markPostDeleted } = tabData;
    const visiblePostsRef = useRef(visiblePosts);
    visiblePostsRef.current = visiblePosts;
    const profileNameRef = useRef('');
    profileNameRef.current = String(profile.account?.name || '').toLowerCase();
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
        const onReblogDone = (payload) => {
            if (!payload?.undo || !profileNameRef.current) return;
            if (String(payload.account || '').toLowerCase() !== profileNameRef.current) return;
            exitByRef(payload);
        };
        api.eventEmitter.on('content_deleted', onContentDeleted);
        api.eventEmitter.on('content_updated', onContentUpdated);
        api.eventEmitter.on('reblog_done', onReblogDone);
        return () => {
            api.eventEmitter.off('content_deleted', onContentDeleted);
            api.eventEmitter.off('content_updated', onContentUpdated);
            api.eventEmitter.off('reblog_done', onReblogDone);
        };
    }, [api, exitPost]);

    // ── Own-content management (card menu → page-level dialogs) ────────
    const [editPostData, setEditPostData] = useState(null);
    const [deletePostData, setDeletePostData] = useState(null);
    const [deleteCommentData, setDeleteCommentData] = useState(null);
    // The post the delete dialog was opened for, kept past the dialog's
    // close for a success callback that arrives after it.
    const deleteTargetRef = useRef(null);
    const onEditPost = useCallback((data) => { setEditPostData(data); }, []);
    const onDeletePost = useCallback((data) => { deleteTargetRef.current = data; setDeletePostData(data); }, []);
    const onDeleteComment = useCallback((data) => { setDeleteCommentData(data); }, []);
    const closeEditPost = useCallback(() => { setEditPostData(null); }, []);
    const closeDeletePost = useCallback(() => { setDeletePostData(null); }, []);
    const closeDeleteComment = useCallback(() => { setDeleteCommentData(null); }, []);

    // Mount the (now-lazy) edit/delete dialogs on first use and keep them
    // mounted (both come from one chunk). Warmed on idle on your own profile —
    // the only place the card menu offers edit/delete on your own posts.
    const [ownPostDialogsMounted, setOwnPostDialogsMounted] = useState(false);
    useEffect(() => {
        if (editPostData || deletePostData) setOwnPostDialogsMounted(true);
    }, [editPostData, deletePostData]);
    useEffect(() => {
        if (ownPostDialogsMounted || !profile.isOwnProfile) return;
        const id = idle(() => { loadOwnPostDialogs().catch(() => {}); });
        return () => cancelIdle(id);
    }, [ownPostDialogsMounted, profile.isOwnProfile]);
    // Broadcasts emit content_updated / content_deleted → the tab listeners
    // above refetch after the chain-indexing debounce.
    const handlePostEdited = useCallback(() => {}, []);
    // The broadcast's content event usually starts the exit first; this
    // covers a delete that reports success without one. It runs once either
    // way (useCellExit ignores a key it already has).
    const handlePostDeleted = useCallback((deleted) => {
        exitPost(deleted && deleted.id != null ? deleted : deleteTargetRef.current);
    }, [exitPost]);
    // Called by DeleteCommentModal once the delete_comment broadcast succeeds.
    // The modal owns the network call + its own loading/error state; the
    // content_deleted listener refetches the affected tabs.
    const handleCommentDeleted = useCallback(() => {
        setDeleteCommentData(null);
        actions.trigger_snackbar(t("words.comment_deleted"));
    }, []);

    // ── Promote (card menu → page-level dialog) ────────────────────────
    // "Promote" on a post's menu opens PromotePostDialog, which owns the
    // amount, the checks and the broadcast. Mounted on first use and kept;
    // the post stays in state past the close, so the dialog fades out on
    // what it was showing.
    const [promotePost, setPromotePost] = useState(PROMOTE_CLOSED);
    const onPromotePost = useCallback((data) => { setPromotePost({ open: true, data }); }, []);
    const closePromotePost = useCallback(() => { setPromotePost((s) => (s.open ? { open: false, data: s.data } : s)); }, []);
    // "Mint NFTs" on the menu of one's own artwork opens MintNftDialog, which
    // owns the form, the checks and the broadcast (hooks/useNftMint).
    const { onMintNft, mintNftDialog } = useMintNftDialog({ api, account: profile.loggedInUser, fallback: DIALOG_FALLBACK });

    const onVoteChange = useCallback((permlink, voter, weight) => tabData.handleVoteChange(permlink, voter, weight), [tabData.handleVoteChange]);

    // ── Cell renderers ─────────────────────────────────────────────────
    // Depend on the SPECIFIC grid fields the renderers read, not the whole
    // `grid` object, so a layout-irrelevant change to it never re-creates
    // the renderers (and hands the mounted MasonryExtended a new
    // cellRenderer prop). The fields below only change on layout changes.
    const {
        columnCount, columnWidth, trackElementPosition, cellMeasurerCache,
        selectedPostIndex, postListHeight,
    } = grid;
    const { openPost, openPostComments, openCommentArtwork } = postNav;
    // Stable comment open handler — replaces the per-cell inline
    // `(d) => postNav.openCommentArtwork(d, api, profile.account)` closure
    // and narrows the renderer's dependency from the whole `profile`
    // object down to the two fields it actually uses.
    // The clicked card IS a comment of the thread being opened — hand its
    // identity to openCommentArtwork as the focus ref, so the root opens on
    // "#replies&focus=<b64>" with that comment pinned and centered
    // (PostDialog and BlogPostDialog both read the same hash scheme).
    const onOpenComment = useCallback((d) => {
        const c = d || {};
        const fa = (c.author || {}).username || (typeof c.author === "string" ? c.author : "");
        const focus = (fa && c.permlink) ? { author: fa, permlink: c.permlink } : null;
        return openCommentArtwork(c, api, profile.account, focus);
    }, [openCommentArtwork, api, profile.account]);

    // `tabData.posts` is deliberately NOT a dependency of cellRendererPosts:
    // the renderer reads its rows from parent.props.itemsWithSizes, and the
    // forceUpdate effect on [activeData, category] above already re-runs it
    // for appends and vote patches. Keying it on the list handed the mounted
    // MasonryExtended a new cellRenderer on every list change for nothing.
    // (The comments / timeline renderers index their lists
    // directly, so theirs stay.)
    const cellRendererPosts = useCallback((data) => {
        const {index, key, parent, style, top: placedTop} = data;
        if (!parent?.props?.itemsWithSizes?.[index|0]) return null;
        const {item, size} = parent.props.itemsWithSizes[index|0]; if (!size.height) return null;
        const colIdx = index%columnCount, rowIdx = (index-colIdx)/columnCount;
        style.width = columnWidth;
        // Where the cell sits: the Masonry's `top` param (under useTransform the
        // style's `top` is 0 and the position is a transform). NaN on the
        // measurement pass — ignored by the tracker, "not visible" below.
        // `style.top` is the fallback for a Masonry build without the param.
        const top = placedTop !== undefined ? +placedTop : +style.top;
        trackElementPosition(index, top, +style.height, rowIdx, colIdx);
        // Artwork band — the card draws its artwork once it comes within
        // `artworkAheadPx` of the viewport, on either side (sticky: once
        // drawn, a card stays drawn). Shared with the feeds and Community and
        // sized by useWindowDimensions against the Masonry's mount window.
        const container = parent._scrollingContainer; const st = container?container.scrollTop:0;
        const bottom = top+(+style.height);
        const viewH = container?container.clientHeight:postListHeight;
        const visible = artworkAheadPx+bottom>st && top<st+viewH+artworkAheadPx;
        cellMeasurerCache.visible_ids[size.id] = visible||(cellMeasurerCache.visible_ids[size.id]||false);
        if (isBlogCard(item)) {
            // `stacked`: the posts grid's columns are narrow (two or three
            // per row on wide screens, beside the sidebar), and the portal
            // page's viewport breakpoint (side cover ≥ 1200px) would squeeze
            // the text beside a 180–360px side cover — and change the card's
            // height with no column-width change to trigger a re-measure.
            // Stacked, the height tracks the column. `noMargin`:
            // the masonry spacer is the only gap between cells, as for the
            // artwork cards. (A class, not style.marginTop: the masonry's
            // style object belongs to the cell slot, not the card.)
            const stats = item.stats || {};
            return (<CellMeasurer cache={cellMeasurerCache} index={index} key={key} parent={parent}>
                <PaperCardBlog stacked noMargin onOpen={openPost} onCommentsClick={openPostComments}
                               locales={locales} data={item} onMenuClick={openCardMenu} api={api}
                               voter={profile.loggedInUser} onVoteChange={onVoteChange}
                               selected={selectedPostIndex===index} visible={cellMeasurerCache.visible_ids[size.id]}
                               column_width={columnWidth} id={size.id} key={size.id} rowIndex={rowIdx} columnIndex={colIdx}
                               style={style} muted={Boolean(stats.hide || stats.gray)} />
            </CellMeasurer>);
        }
        const ih = Math.ceil(columnWidth*(size.height/size.width))||0;
        return (<CellMeasurer cache={cellMeasurerCache} index={index} key={key} parent={parent}>
            <PaperCard onOpen={openPost} onCommentsClick={openPostComments} locales={locales} nsfw={settings._nsfw_enabled} data={item} renderer={settings._renderer} mode={settings._mode} onMenuClick={openCardMenu} api={api} voter={profile.loggedInUser} onVoteChange={onVoteChange} selected={selectedPostIndex===index} size={size} visible={cellMeasurerCache.visible_ids[size.id]} column_width={columnWidth} image_height={ih} image_width={columnWidth} id={size.id} key={size.id} rowIndex={rowIdx} columnIndex={colIdx} style={style} />
        </CellMeasurer>);
    }, [columnCount, columnWidth, trackElementPosition, cellMeasurerCache,
        selectedPostIndex, postListHeight, artworkAheadPx, openPost, openPostComments,
        locales, settings, openCardMenu, api, profile.loggedInUser, onVoteChange]);

    const cellRendererComments = useCallback((data) => {
        const {index, key, parent, style} = data; const c = tabData.comments[index|0]; if (!c) return null;
        style.width = columnWidth;
        return (<CellMeasurer cache={cellMeasurerCache} index={index} key={key} parent={parent}>
            <PaperCardComment onOpen={onOpenComment} locales={locales} data={c} renderer={settings._renderer} onMenuClick={openCardMenu} api={api} voter={profile.loggedInUser} selected={false} visible={true} column_width={columnWidth} id={key} key={key} style={style} />
        </CellMeasurer>);
    }, [tabData.comments, columnWidth, cellMeasurerCache, onOpenComment, locales, settings, openCardMenu, api, profile.loggedInUser]);

    const onOpenProfileFromTimeline = useCallback((username) => {
        if (!username) return;
        HISTORY.push(`/@${username}`);
    }, []);

    const onOpenCommunityFromTimeline = useCallback((community) => {
        if (!community) return;
        HISTORY.push(`/${community}/created/`);
    }, []);

    const onOpenPostFromTimeline = useCallback(async (author, permlink, event) => {
        if (!author || !permlink) return;
        // A timeline post has no href to carry a Ctrl/Cmd/middle click — its
        // address is only known after the lookups below — so the click itself
        // does (utils/link, pendingNavigation): for a new-tab click the tab is
        // open already, and is pointed at the thread once its root is known
        // (same root, same "#replies&focus=<ref>" for a comment as the in-tab
        // flow further down). Nothing moves in this tab.
        const nav = pendingNavigation(event);
        if (nav.newTab) {
            const url = await resolveThreadUrl(api, author, permlink);
            if (!nav.go(url)) actions.trigger_snackbar(t("components.profile.could_not_load_the_original_post"));
            return;
        }
        // A timeline reference can be a COMMENT (a vote on one, a reply, a
        // curation reward) just as well as a root post — and only root posts
        // have URLs. Resolve the thread root first: the root is what opens,
        // its category is the URL's first segment, and when the reference WAS
        // a comment the URL gains "#replies&focus=<ref>" so the dialog lands
        // on the thread with that comment pinned and its tree path lit.
        try {
            const root = await resolveThreadRoot(api, author, permlink);
            if (root) {
                const isComment = root.author !== author || root.permlink !== permlink;
                openCommentArtwork(
                    { root_author: root.author, root_permlink: root.permlink, category: root.category },
                    api,
                    profile.account,
                    isComment ? { author, permlink } : null
                );
                return;
            }
        } catch (e) {}
        // Resolution failed — fall back to the old direct open.
        openCommentArtwork(
            { root_author: author, root_permlink: permlink, parent_author: author, parent_permlink: permlink },
            api,
            profile.account
        );
    }, [openCommentArtwork, api, profile.account]);

    const cellRendererTimeline = useCallback((data) => {
        const {index, key, parent, style} = data;
        style.width = columnWidth;
        const compact = isTimelineCompact(columnWidth);
        if (index === 0) return (<CellMeasurer cache={cellMeasurerCache} index={index} key={key} parent={parent}>
            <TimelineHeading key={key} style={style} classes={classes} compact={compact} />
        </CellMeasurer>);
        const ev = tabData.timeline[index-1]; if (!ev) return null;
        return (<CellMeasurer cache={cellMeasurerCache} index={index} key={key} parent={parent}>
            <TimelineEvent index={index} key={key} eventId={ev.id} style={style} event={ev} classes={classes} compact={compact}
                           onOpenProfile={onOpenProfileFromTimeline}
                           onOpenCommunity={onOpenCommunityFromTimeline}
                           onOpenPost={onOpenPostFromTimeline}
                           onInspect={openTxInspector} />
        </CellMeasurer>);
    }, [tabData.timeline, columnWidth, cellMeasurerCache, classes, onOpenProfileFromTimeline, onOpenCommunityFromTimeline, onOpenPostFromTimeline, openTxInspector]);

    // ── Empty states ───────────────────────────────────────────────────
    // Only the ACTIVE tab's empty-state copy can render, so build just that
    // one instead of allocating every entry (plus their icon JSX — now
    // hoisted to module scope as EMPTY_ICONS) on every render.
    // Not memoised: on a cold load the first render comes before the language
    // does, and a memo would keep its empty words.
    const es = (() => {
        const own = profile.isOwnProfile;
        switch (category) {
            case TAB_NFTS: return { key: TAB_NAMES[TAB_NFTS], icon: EMPTY_ICONS[TAB_NFTS], title: t("components.pixa_wallet_dialog.no_nfts_found"), sub: own ? t("components.profile.nfts_you_mint_will_appear_here") : t("components.profile.hasnt_minted_any_nfts_yet", {
                    accountName: accountName
                }) };
            // What the account wrote, and what it was answered: the tab
            // holds both, and says so.
            case TAB_COMMENTS: return { key: TAB_NAMES[TAB_COMMENTS], icon: EMPTY_ICONS[TAB_COMMENTS], title: t("components.profile.no_comments_yet"), sub: own
                    ? `${t("components.profile.comments_you_leave_will_appear_here")} ${t("components.profile.replies_will_show_up_here")}`
                    : `${t("components.profile.hasnt_commented_on_any_posts_yet", { accountName })} ${t("components.profile.hasnt_received_any_replies_yet", { accountName })}` };
            case TAB_HISTORY: return { key: TAB_NAMES[TAB_HISTORY], icon: EMPTY_ICONS[TAB_HISTORY], title: t("components.profile.no_activity_yet"), sub: own ? t("components.profile.your_activity_will_appear_here") : t("components.profile.doesnt_have_any_recorded_activity_yet", {
                    accountName: accountName
                }) };
            default: return { key: TAB_NAMES[TAB_POSTS], icon: EMPTY_ICONS[TAB_POSTS], title: t(own ? "components.profile.you_havent_posted_yet" : "components.profile.no_posts_yet"), sub: own ? t("components.profile.your_pixel_art_will_show_up_here") : t("components.profile.hasnt_published_any_pixel_art_yet_check", {
                    accountName: accountName
                }) };
        }
    })();

    // ── Tab body ───────────────────────────────────────────────────────
    // Empty only once this tab has loaded for this profile — and it stays
    // empty-stated while a later reload revalidates in the background (the
    // old global-loading test flashed it before every first load and blinked
    // it, fade-in and all, whenever any tab refreshed).
    const tabLoaded = category === TAB_NFTS
        ? nfts.holdings.createdPhase === "ready" && !nfts.holdings.createdMore
        : (tabData.loadedMask & tabBit(category)) !== 0;
    const isEmpty = tabLoaded && !profile.isLoading && activeData.length === 0 && accountName;
    let emptyState = isEmpty ? (<div className={classes.emptyState} key={`empty-${es.key}`} ref={emptyStateRef}><div className={classes.emptyStateIcon}><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round">{es.icon}</svg></div><div className={classes.emptyStateTitle}>{es.title}</div><div className={classes.emptyStateSubtitle}>{es.sub}</div></div>) : null;

    // The Masonry instances are rendered UNCONTROLLED — no `scrollTop`
    // prop (see the note in MasonryExtended): they track their own scroll
    // events, and the hook's scrollTo writes the container directly. The
    // page chrome (ProfileTabs, ProfileMobileCard, the FAB) reads the
    // position from grid.scrollStore.
    // Memoized: this object is spread into every MasonryExtended; its four
    // inputs only change on a layout change, so the spread never churns the
    // Masonry's props on a scroll tick.
    const masonryProps = useMemo(() => ({
        scrollingResetTimeInterval: grid.scrollingResetTimeInterval,
        height: grid.postListHeight,
        overscanByPixels: grid.overscanByPixels,
        width: grid.pageWidth,
        onRelayout: grid.onRelayout,
    }), [grid.scrollingResetTimeInterval, grid.postListHeight, grid.overscanByPixels, grid.pageWidth, grid.onRelayout]);

    // ── Masonry key-mappers, one per tab, created once ─────────────────
    // They were inline lambdas — a fresh `keyMapper` prop on every
    // Profile render, which alone fails MasonryExtended's shallow prop
    // compare. Each now reads its list through a ref refreshed during
    // render, before the Masonry vnode is created, so it never goes stale.
    // The keys are the ones the lambdas produced (size id, event
    // id), except a comment's: two rows of the merged list can share a date,
    // so its key is its author and permlink; only the never-hit fallbacks are now deterministic.
    const postsItemsRef = useRef(EMPTY_ITEMS);
    const commentsRef = useRef(tabData.comments);
    commentsRef.current = tabData.comments;
    const postsKeyMapper = useCallback((i) => { const e = postsItemsRef.current[i]; return e ? e.size.id : `missing_${i}`; }, []);
    const commentsKeyMapper = useCallback((i) => { const c = commentsRef.current?.[i]; return c ? rowIdentity(c) : `missing_${i}`; }, []);
    const timelineKeyMapper = useCallback((i) => { if (i === 0) return "tl_heading"; const ev = timelineRef.current?.[i - 1]; return ev ? ev.id : `tl_${i}`; }, []);
    // What each cell's height depends on, per tab (the cards' own keys for
    // the posts grid, ROW_SHAPES for the lists): a row whose key changes —
    // an edit — is re-measured in place and the rows past it re-flow.
    // Artworks: paperCardLayoutKey (an unsized placeholder reads 0x0, so
    // getting sized counts too). Blog cards: paperCardBlogLayoutKey (cover,
    // title, excerpt — dropping the cover with "show NSFW" off counts).
    const postsLayoutKey = useCallback((i) => {
        const entry = postsItemsRef.current[i];
        if (!entry) return undefined;
        return isBlogCard(entry.item) ? paperCardBlogLayoutKey(entry.item) : paperCardLayoutKey(entry);
    }, []);
    const commentsLayoutKey = useCallback((i) => rowLayoutKey(TAB_COMMENTS, commentsRef.current?.[i], textEpochRef.current), []);
    const timelineLayoutKey = useCallback((i) => (i === 0 ? textEpochRef.current : rowLayoutKey(TAB_HISTORY, timelineRef.current?.[i - 1], textEpochRef.current)), []);

    // ── Posts grid entries: measured artworks + blog placeholders ──────
    // ImageMeasurer only sees artworks; this re-threads the blog entries in
    // at their place in the list. Every visible post keeps its place: an
    // artwork missing from the measurer's list (not sized yet) gets an
    // unsized entry rather than being dropped, so the cards behind it don't
    // shift back and forth as the measurer catches up (each shift would
    // re-flow the grid from there). The result keeps its identity while
    // nothing changed, so MasonryExtended isn't handed a fresh
    // itemsWithSizes on every render. With no blog card loaded the
    // measurer's own list passes through untouched. (Same merge as
    // FeedPersonal's.)
    const mergeCacheRef = useRef({ sized: null, visible: null, out: null });
    const withBlogEntries = useCallback((sized) => {
        if (measurablePosts === visiblePosts) return sized;
        const cache = mergeCacheRef.current;
        if (cache.sized === sized && cache.visible === visiblePosts) return cache.out;
        const byId = new Map();
        for (const entry of (sized || [])) {
            const id = entry && (entry.size?.id ?? entry.item?.id);
            if (id != null) byId.set(id, entry);
        }
        const next = [];
        for (const p of visiblePosts) {
            if (isBlogCard(p)) next.push(blogEntryOf(p));
            else next.push(byId.get(p.id) || pendingEntryOf(p));
        }
        const out = sameEntries(cache.out, next) ? cache.out : next;
        mergeCacheRef.current = { sized, visible: visiblePosts, out };
        return out;
    }, [visiblePosts, measurablePosts]);

    // The posts tab's ImageMeasurer render-prop, memoized on what it forwards
    // (it was an inline arrow, failing ImageMeasurer's PureComponent compare
    // on every render). Apart from the blog merge above — which follows the
    // posts list, like the measurer's own `items` — everything it forwards
    // only changes on a layout change, so it is stable across scroll ticks:
    // a page render for anything else (a dialog, the chrome) re-renders
    // neither the measurer nor the Masonry.
    const { cellMeasurerCache: gridCache, cellPositioner: gridPositioner, setMasonryRef } = grid;
    const renderPostsMasonry = useCallback((measured) => {
        const itemsWithSizes = withBlogEntries(measured);
        postsItemsRef.current = itemsWithSizes || EMPTY_ITEMS;
        return (
            <MasonryExtended key="masonry-profile-posts" {...masonryProps}
                             cellCount={(itemsWithSizes||[]).length|0} itemsWithSizes={itemsWithSizes}
                             keyMapper={postsKeyMapper} cellLayoutKey={postsLayoutKey} exitingKeys={exitingKeys}
                             cellMeasurerCache={gridCache} cellPositioner={gridPositioner}
                             cellRenderer={cellRendererPosts} ref={setMasonryRef(TAB_POSTS)} />
        );
    }, [withBlogEntries, masonryProps, postsKeyMapper, postsLayoutKey, exitingKeys, gridCache, gridPositioner, cellRendererPosts, setMasonryRef]);

    // What the grid hook, the chrome and pull-to-refresh need of a tab's
    // Masonry is the element that scrolls; the NFTs tab mounts its own cards.
    const setNftsScroller = useCallback((el) => {
        setMasonryRef(TAB_NFTS)(el && { _scrollingContainer: el, forceUpdate() {}, clearCellPositions() {} });
    }, [setMasonryRef]);

    let body = null;
    if (!isEmpty) {
        // `renderWhenEmpty` once a blog card is loaded: the measurer only
        // calls its render-prop when it has sized at least one artwork, so a
        // profile whose posts are all blog posts (or whose artworks are still
        // loading) would otherwise show nothing at all.
        if (category === TAB_POSTS) body = (
            <ImageMeasurer key="posts" className={classes.masonry} items={measurablePosts} image={GET_ITEM_IMAGE} keyMapper={GET_ITEM_ID}
                           renderWhenEmpty={hasBlogCards}>
                {renderPostsMasonry}
            </ImageMeasurer>
        );
        else if (category === TAB_NFTS) body = (
            <div className={classes.nftsScroller} key="nfts" ref={setNftsScroller} style={{ width: grid.pageWidth - 2 * GUTTER, height: grid.postListHeight }}>
                <React.Suspense fallback={null}>
                    <LazyCreatedNfts source={nfts.source} holdings={nfts.holdings} rows={nftRows} columns={columnCount} api={api}
                                     own={profile.isOwnProfile} onOpenPost={postNav.openPostAddress} onOpenAuthor={onOpenProfileFromTimeline} />
                </React.Suspense>
            </div>
        );
        else if (category === TAB_COMMENTS) body = (<div className={classes.masonry} key="comments"><MasonryExtended key="masonry-comments" {...masonryProps} cellCount={(tabData.comments||[]).length|0} items={tabData.comments} keyMapper={commentsKeyMapper} cellLayoutKey={commentsLayoutKey} cellMeasurerCache={grid.cellMeasurerCache} cellPositioner={grid.cellPositioner} cellRenderer={cellRendererComments} ref={grid.setMasonryRef(TAB_COMMENTS)} /></div>);
        else body = (<div className={`${classes.masonry} ${classes.masonryTimeline}`} key="timeline" style={{ "--tl-width": `${columnWidth}px` }}><MasonryExtended key="masonry-timeline" {...masonryProps} cellCount={tabData.timeline?.length ? tabData.timeline.length + 1 : 0} items={tabData.timeline} keyMapper={timelineKeyMapper} cellLayoutKey={timelineLayoutKey} cellMeasurerCache={grid.cellMeasurerCache} cellPositioner={grid.cellPositioner} cellRenderer={cellRendererTimeline} ref={grid.setMasonryRef(TAB_HISTORY)} /></div>);
    }

    // ── Sidebar/mobile props ───────────────────────────────────────────
    // Keyed on the posts COUNT, not the array identity: the sidebar only
    // shows the count, but every vote and the deferred voter-profile patch
    // mint a new `tabData.posts`, which used to rebuild this object (and its
    // inline handlers) and re-render ProfileSidebar/ProfileMobileCard for a
    // number that hadn't changed.
    const postsCount = tabData.posts?.length;
    const sidebarProps = useMemo(() => ({
        classes, account: profile.account, following: profile.following, tabValue, timeAgo,
        postsCount, isOwnProfile: profile.isOwnProfile, isLoggedOut: !profile.loggedInUser,
        subscriptions: profile.subscriptions, vpMana: profile.vpMana, rcMana: profile.rcMana,
        onOpenFollowersModal: () => openFollowListModal("FOLLOWERS"),
        onOpenFollowingModal: () => openFollowListModal("FOLLOWING"),
        // The addresses those two and onWalletOpen push, for the buttons to
        // print as their href (utils/link).
        followersHref: buildProfileUrl(accountName, TAB_NAMES[category]||'posts', 'followers'),
        followingHref: buildProfileUrl(accountName, TAB_NAMES[category]||'posts', 'following'),
        walletHref: buildProfileUrl(accountName, TAB_NAMES[category]||'posts', 'wallet', 'overview'),
        onToggleFollowing: profile.toggleFollowing, onTabChange: (e,v) => setTabValue(v),
        onGoToCommunity: goToCommunity, onCreateCommunity: () => setCreateCommunityOpen(true),
        onWalletOpen: handleWalletOpen, onEditProfile: () => setEditOpen(true),
        // Profile picture click → PictureDialog. Pass the click event itself
        // (its currentTarget is the element the picture flies out of).
        onOpenPicture: pictureNav.openPicture,
        // fabAway (the wallet FAB stepping aside for the picture's flight) is
        // handed to the sidebar alone, below: it flips as the viewer opens,
        // and in here it rebuilt this whole object — inline handlers
        // included — so the mobile card (tabs, swipeable views and all)
        // re-rendered on the picture's first frame for a prop it never reads.
    }), [profile, postsCount, tabValue, classes, openFollowListModal, goToCommunity, handleWalletOpen, pictureNav.openPicture, accountName, category]);

    const bottomBarHidden = isMobile && mobileCardExpanded;
    const createLabel = t("words.create", {TUC: true});

    // ── Render ─────────────────────────────────────────────────────────
    // The tab bar, mobile card and create FAB read their hidden/shown flag
    // from grid.scrollStore and re-render themselves when it flips; nothing
    // else on this page re-renders with the scroll.
    // The create action is one control per layout: on mobile the tab bar
    // swells into it at its centre (own profile only — it takes onCreate and
    // decides), on desktop it is the floating FAB.
    return (
        <React.Fragment>
            <div className={classes.root}>
                {isMobile && <ProfileMobileCardLive scrollStore={scrollStore} {...sidebarProps} expanded={mobileCardExpanded} height={windowHeight} onToggleExpanded={toggleMobileCard} onCloseExpanded={closeMobileCard} />}
                <div className={classes.viewLeft}>
                    <ProfileTabsLive scrollStore={scrollStore} classes={classes} category={category} isOwnProfile={profile.isOwnProfile} onChange={handleCategoryChange} hrefs={tabHrefs} lessThan960w={isMobile} forceHidden={bottomBarHidden}
                                     onCreate={openCreateArtwork} createLabel={createLabel} createOpen={createArtworkOpen} />
                    {!isMobile && <ProfileCreateFab className={classes.mainFab} scrollStore={scrollStore}
                                                    visible={!!profile.isOwnProfile}
                                                    label={createLabel} onClick={openCreateArtwork} />}
                    {emptyState}
                </div>
                {!isMobile && <ProfileSidebar {...sidebarProps} fabAway={fabAway} />}
            </div>

            <div style={{position:"absolute"}} ref={grid.setRootElement}>
                {body}
            </div>

            <PaperCardMenuOption xy={menuCardXY} data={menuCardData} onClose={closeCardMenu}
                                 api={api}
                                 viewer={profile.loggedInUser}
                                 onEditPost={onEditPost} onDeletePost={onDeletePost}
                                 onDeleteComment={onDeleteComment}
                                 onPromotePost={onPromotePost} onMintNft={onMintNft} />

            {/* The one author hover card for the posts, comments and replies
                cards of every tab — the cards' <ProfileHoverAnchor>s only
                carry listeners. Renders nothing until a name is hovered;
                closes on the wallet's /@name/wallet round trip like on any
                other route change; unmounts with the page. */}
            <ProfileHoverCardLayer />

            {ownPostDialogsMounted && (
                <React.Suspense fallback={DIALOG_FALLBACK}>
                    <LazyEditPostDialog
                        open={Boolean(editPostData)}
                        onClose={closeEditPost}
                        api={api}
                        account={profile.loggedInUser}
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
                        account={profile.loggedInUser}
                        data={promotePost.data}
                    />
                </React.Suspense>
            )}
            {/* Mint one's own artwork as an NFT (card menu) */}
            {mintNftDialog}
            {/* Delete-own-comment confirmation (comments / replies tabs) */}
            <DeleteCommentModal
                open={Boolean(deleteCommentData)}
                api={api}
                account={profile.loggedInUser}
                comment={deleteCommentData}
                onCancel={closeDeleteComment}
                onDeleted={handleCommentDeleted}
            />

            {postDialogMounted && (
                <React.Suspense fallback={DIALOG_FALLBACK}>
                    <LazyPostDialog renderer={settings._renderer} mode={settings._mode} nsfw={settings._nsfw_enabled} format={settings._format} data={isBlogPostOpen ? NO_POST : postNav.currentPost} open={artworkDialogOpen} locales={locales} api={api} account={profile.loggedInUser} originRect={postNav.originRect} onVoteChange={onVoteChange} onClose={postNav.closePost} getReturnRect={postNav.getReturnRect} onDrawerPush={postNav.onDrawerPush} onDrawerPop={postNav.onDrawerPop} onPrevious={postNav.previousPost} onNext={postNav.nextPost} />
                </React.Suspense>
            )}
            {/* Portal blog post opened over the profile — same props as on
                the portal page and the personal feed; no prev/next there
                either. */}
            {blogDialogMounted && (
                <React.Suspense fallback={DIALOG_FALLBACK}>
                    <LazyBlogPostDialog
                        data={isBlogPostOpen ? postNav.currentPost : NO_POST} open={blogDialogOpen}
                        locales={locales} api={api} account={profile.loggedInUser}
                        onVoteChange={onVoteChange} onClose={postNav.closePost}
                        onPrevious={undefined} onNext={undefined}
                    />
                </React.Suspense>
            )}

            {txInspectorMounted && (
                <React.Suspense fallback={DIALOG_FALLBACK}>
                    <LazyTxInspector open={txInspect.open} record={txInspect.record} originRect={txInspect.originRect}
                                     icon={txInspect.icon} iconColor={TIMELINE_DOT_COLOR} iconBackground={TIMELINE_DOT_BACKGROUND}
                                     account={accountName} api={api}
                                     onClose={closeTxInspector}
                                     onOpenAccount={onOpenProfileFromTimeline}
                                     onOpenPost={onOpenPostFromTimeline} />
                </React.Suspense>
            )}

            {pictureDialogMounted && (
                <React.Suspense fallback={DIALOG_FALLBACK}>
                    <LazyPictureDialog open={pictureNav.open} src={pictureNav.src}
                                       renderer={settings._renderer} mode={settings._mode}
                                       originRect={pictureNav.originRect} getReturnRect={pictureNav.getReturnRect}
                                       onClose={pictureNav.closePicture} />
                </React.Suspense>
            )}

            {followListMounted && (
                <React.Suspense fallback={DIALOG_FALLBACK}>
                    <LazyFollowListModal open={followListOpened.length > 0} isFollowing={followListOpened === "FOLLOWING"} account={profile.account} api={api} onClose={closeFollowListModal} onCountsUpdated={profile.onFollowCountsUpdated} />
                </React.Suspense>
            )}

            {/* Deferred wallet: only loaded when first opened */}
            {walletOpen && (
                <React.Suspense fallback={DIALOG_FALLBACK}>
                    <LazyPixaWalletDialog api={api} account={profile.account} open={walletOpen} initialView={walletView} locales={locales} isOwnProfile={profile.isOwnProfile} loggedInUser={profile.loggedInUser} isLoggedOut={!profile.loggedInUser} onClose={handleWalletClose} onViewChange={handleWalletViewChange} onOpenPost={postNav.openPostAddress} />
                </React.Suspense>
            )}

            {createCommunityMounted && (
                <React.Suspense fallback={DIALOG_FALLBACK}>
                    <LazyCreateCommunityDialog api={api} open={createCommunityOpen} locales={locales} onClose={closeCreateCommunity} />
                </React.Suspense>
            )}
            <EditProfileDialog api={api} open={editOpen} account={profile.account} locales={locales} onClose={handleEditClose} />
            {/* Deferred create-post: chunk loads on first open (or the idle prefetch above) */}
            {newPostMounted && (
                <React.Suspense fallback={DIALOG_FALLBACK}>
                    <LazyNewPost keepMounted={false} open={createArtworkOpen} onClose={closeCreateArtwork} api={api} />
                </React.Suspense>
            )}
        </React.Fragment>
    );
};

// memo comparator: these four props are referentially stable when unchanged
// (classes from withStyles, settings from Index's processedSettings, pathname
// a primitive, api the shared apiRef value), so this matches the default
// shallow check while documenting intent. Profile keeps itself in sync with
// URL changes through its own HISTORY.listen subscription rather than relying
// on the `pathname` prop being reissued, so a sticky memo here is intentional.
export default withStyles(styles)(
    memo(Profile, (prev, next) =>
        prev.classes === next.classes &&
        prev.settings === next.settings &&
        prev.pathname === next.pathname &&
        prev.api === next.api,
    ),
);