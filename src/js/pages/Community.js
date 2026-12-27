import * as React from "preact/compat";
import { useState, useEffect, useLayoutEffect, useCallback, useMemo, useReducer, useRef, memo } from "preact/compat";
// Coalesce co-arriving setState calls after an await into a single render
// (Preact doesn't auto-batch in promise continuations).
import { unstable_batchedUpdates as batch } from "preact/compat";
import { HISTORY, buildPostUrl, isPostUrl, parsePostUrl, isRoutablePath } from "../utils/constants";
import withStyles from "@material-ui/core/styles/withStyles";
import * as actions from "../actions/utils";

import { CellMeasurer } from "@pixagram/virtualized/dist/es/index";
import MasonryExtended from "../components/MasonryExtended";
import useWindowDimensions from "../hooks/useWindowDimensions";
import useMasonryGrid, { useCellExit, DELETE_EXIT_DELAY_MS } from "../hooks/useMasonryGrid";
import useVoteSync from "../hooks/useVoteSync";
import useActiveAccount from "../hooks/useActiveAccount";
import usePullToRefresh from "../hooks/usePullToRefresh";
import { usePictureDialog } from "../hooks/usePictureDialog";
import { applyOptimisticVote, overlayPendingVote, overlayPendingVotes, mergeFreshVoteDataInto } from "../utils/voteSync";
import { cachedAvatars, loadAvatars } from "../utils/avatarCache";
import { idle, cancelIdle } from "../utils/idle";
import { parseRules } from "../utils/community-rules";
import { enrichPostForBlogCard, extractJsonMeta } from "../utils/blogCard";
import { forgetPortalTitle } from "../utils/portal";
import { markPortalSeen } from "../utils/portalSeen";
import { pageVisible, onPageVisibility } from "../utils/visibility";
import {
    EASE as EASE_STANDARD, TRANSITION_FAST, TRANSITION_MEDIUM, TRANSITION_ENTRY,
    RAINBOW_RIPPLE, RAINBOW_RIPPLE_SIMPLE,
} from "../theme/motion";
import PaperCardBlog, { paperCardBlogLayoutKey } from "../components/PaperCardBlog";
import PaperCardMenuOption from "../components/PaperCardMenuOption";
import PromotedEmptyState from "../components/PromotedEmptyState";
import { withKnownPromotion } from "../utils/promotion";
import { ProfileHoverCardLayer } from "../components/ProfileHoverCard";
import timeAgo from "../utils/TimeAgo";

import SortingTabs from "../components/SortingTabs";
import CommunityHeader from "../components/CommunityHeader";
import CommunityInfo from "../components/CommunityInfo";
import EditCommunityDialog from "../components/EditCommunityDialog";
import AddSomeoneCommunityDialog from "../components/AddSomeoneCommunityDialog";
import MembersListDialog from "../components/MembersListDialog";
import Dialog from "@material-ui/core/Dialog";
import DialogActions from "@material-ui/core/DialogActions";
import DialogContent from "@material-ui/core/DialogContent";
import DialogTitle from "@material-ui/core/DialogTitle";
import DialogContentText from "@material-ui/core/DialogContentText";
import Button from "@material-ui/core/Button";
import TextField from "@material-ui/core/TextField";
import Typography from "@material-ui/core/Typography";

import { t, tk, tx, useLanguage } from "../utils/text";

// ── Deferred text editor import ──────────────────────────────────────────
// Single loader shared by React.lazy and the idle prefetch below, so both
// resolve the SAME dynamic-import module-cache entry: warming the chunk on
// idle means the first real open hydrates instantly instead of suspending.
const loadTextEditorDialog = () => import("../components/editor/LexicalTextEditorDialog");
const LazyTextEditorDialog = React.lazy(loadTextEditorDialog);

// ── Deferred post viewer ─────────────────────────────────────────────────
// BlogPostDialog is the full community-post viewer (rich blog body, comment
// threads, vote lists) — the most common thing opened after the community
// feed, but not needed to PAINT it. Splitting it out shrinks Community's
// route chunk the same way Feed / FeedPersonal / Profile split PostDialog.
// Warmed on idle for everyone (see effect in the component) so the
// open-from-card transition isn't gated on a cold chunk fetch; a cold-entry
// community-post URL mounts it on the first commit while the orphan fetch
// runs in parallel.
const loadBlogPostDialog = () => import("../components/BlogPostDialog");
const LazyBlogPostDialog = React.lazy(loadBlogPostDialog);

// ── Deferred community-picture viewer ────────────────────────────────────
// PictureDialog is PostDialog's image half (render pool, hero animation) —
// split out the same way and warmed on idle, so the first click on the
// community picture isn't gated on a cold chunk fetch. The page-side state
// (the "#picture" history entry, the clicked element) lives in the light
// usePictureDialog hook, imported statically above.
const loadPictureDialog = () => import("../components/PictureDialog");
const LazyPictureDialog = React.lazy(loadPictureDialog);

// Edit / delete share one module and are reached only from the card menu on
// your own posts — warmed on idle for logged-in users only. Same split as
// Feed / FeedPersonal / Profile.
const loadOwnPostDialogs = () => import("../components/EditPostDialog");
const LazyEditPostDialog = React.lazy(loadOwnPostDialogs);
const LazyDeletePostDialog = React.lazy(() => loadOwnPostDialogs().then(m => ({ default: m.DeletePostDialog })));

// The card menu's "Promote" (burn PXS for a post): loads on first use and
// stays mounted afterwards.
const LazyPromotePostDialog = React.lazy(() => import("../components/PromotePostDialog"));
// The promote dialog before its first use: not mounted at all.
const PROMOTE_CLOSED = Object.freeze({ open: false, data: null });

// Suspense fallback for a lazily-loaded dialog — shown only on a cold open
// (chunk not yet cached, before idle-prefetch ran). A dim backdrop appears
// instantly so the action reads as "opening…" instead of a blank frame; the
// real dialog replaces it once its chunk resolves. Warm opens never hit this.
const DIALOG_FALLBACK = (
    <div style={{ position: "fixed", inset: 0, background: "rgba(0,0,0,0.5)", zIndex: 1300 }} />
);


// ╔══════════════════════════════════════════════════════════════════════╗
// ║  1. STYLES                                                          ║
// ╚══════════════════════════════════════════════════════════════════════╝

const tabBaseStyles = (bg) => ({
    backgroundColor: bg,
    "& .MuiTab-root": { minWidth: "72px !important" },
    "& .MuiTab-textColorPrimary.Mui-selected": { backgroundColor: "transparent" },
    "& .MuiTab-fullWidth": {
        backgroundColor: "transparent", color: "#989898",
        transition: `all ${TRANSITION_MEDIUM}`, borderRadius: "21px",
    },
    "& .MuiTab-fullWidth:hover": { backgroundColor: "rgba(255,255,255,0.06)" },
    "& span.MuiTabs-indicator": {
        zIndex: "-1", height: "48px", backgroundColor: "#c7c7c7",
        borderRadius: "21px", transform: "scale3d(0.875, 0.75, 1)",
    },
});

const slideKeyframe = (axis, from) => ({
    "0%": { transform: `translate${axis}(${from}px)`, filter: "opacity(0)" },
    "100%": { transform: `translate${axis}(0px)`, filter: "opacity(1)" },
});

// ── Write FAB "make way" choreography for the picture viewer ────────────
// The desktop FAB is centred on the portal picture's right edge (its left
// half hovers over it); while the picture flies to the viewer and back it
// steps aside: right by FAB_AWAY_SHIFT px and down to FAB_AWAY_SCALE — the
// card clips at its right edge and leaves only 74px beside the picture, so
// the 80px button also shrinks a little to clear the picture without leaving
// the card. The dialog holds the take-off for FAB_AWAY_MS (+ a beat) so the
// slide always completes first.
const FAB_AWAY_MS = 220;
const FAB_AWAY_SHIFT = 37;
const FAB_AWAY_SCALE = 0.85;
// After the viewer closes: the reverse hero has landed before `open` flips
// false, then the Backdrop fades for ~195ms — the FAB comes back after that.
const FAB_RETURN_DELAY_MS = 260;

// ── Post list scroller geometry ─────────────────────────────────────────
// The list scrolls in a content-box scroller whose paddings keep the cards
// clear of the chrome laid over it (the sort bar — top on desktop, bottom on
// mobile — and the mobile community header). One source for the CSS
// (styles.masonry) and for the height handed to the Masonry
// (useCommunityGrid), because the two have to add up:
//
//   top + height + bottom = the window's height
//
// The list ends where the height ends, `bottom` px above the fold. Mobile's
// `bottom` used to be missing from the sum (height = window − 80, under
// 80 + 32 of padding), which put the scroller's last 32px — and the end of
// the list with them — below the screen.
const LIST_PADDING_DESKTOP = { top: 66, bottom: 32 };
// bottom: the sort bar (48px + its 16px bottom margin) + desktop's 32px, so
// the last card can always be brought clear of the bar.
const LIST_PADDING_MOBILE = { top: 80, bottom: 96 };

const styles = (theme) => ({
    root: {
        position: "absolute", width: "100%", height: "100%",
        display: "flex", overflow: "hidden",
    },
    viewRight: {
        width: "100%", marginLeft: "396px", position: "relative",
        [theme.breakpoints.down("sm")]: { marginLeft: "0px" },
    },
    viewMobile: {
        display: "none",
        [theme.breakpoints.down("sm")]: {
            "& div.MuiPaper-rounded": { borderRadius: "0px", backgroundColor: "#151515" },
            zIndex: 9, display: "inline-block", transition: `transform ${TRANSITION_MEDIUM}`,
            position: "fixed", width: "100%", minHeight: "72px", margin: "0px",
            animation: `$slideInFromTop ${TRANSITION_ENTRY}`,
            "@global": { "@keyframes slideInFromTop": slideKeyframe('Y', -160) },
        },
    },
    mobileBackdrop: {
        display: "none",
        [theme.breakpoints.down("sm")]: {
            display: "block", position: "fixed", top: 0, left: 0, width: "100%", height: "100%",
            backgroundColor: "rgba(0, 0, 0, 0.55)", backdropFilter: "blur(2px)", WebkitBackdropFilter: "blur(2px)",
            zIndex: 8, pointerEvents: "auto", transition: `opacity ${TRANSITION_ENTRY}, filter ${TRANSITION_ENTRY}`,
        },
    },
    mobileBackdropHidden: { filter: "opacity(0)", pointerEvents: "none" },
    mobileBackdropVisible: { filter: "opacity(1)" },
    viewMobileCard: {
        borderRadius: "0px", boxShadow: "none", transition: `all ${TRANSITION_FAST}`,
        "& .MuiCardHeader-avatar": { margin: "-16px 16px -16px -16px" },
        "& .MuiCardHeader-title": { transition: `all ${TRANSITION_FAST}` },
        "& .MuiCardHeader-content": { width: "calc(100% - 104px)", transition: `all ${TRANSITION_FAST}` },
        "& .MuiCardHeader-subheader": {
            filter: "opacity(1)", transition: `all ${TRANSITION_FAST}`,
            whiteSpace: "nowrap", overflow: "hidden", textOverflow: "ellipsis",
        },
        "& svg": { transition: `transform ${TRANSITION_FAST}` },
    },
    viewMobileCardOpened: {
        borderRadius: "0px 0px 21px 21px", boxShadow: "0px 0px 16px 4px black",
        transition: `all ${TRANSITION_FAST}`, overflow: "visible",
        "& .MuiCardHeader-avatar": { margin: "-16px 16px -16px -16px" },
        "& .MuiCardHeader-title": { fontSize: "1.225rem", transition: `all ${TRANSITION_FAST}` },
        "& .MuiCardHeader-content": { width: "calc(100% - 40px)", transition: `all ${TRANSITION_FAST}` },
        "& .MuiCardHeader-subheader": {
            filter: "opacity(0)", height: 0, transition: `all ${TRANSITION_FAST}`,
            whiteSpace: "nowrap", overflow: "hidden", textOverflow: "ellipsis",
        },
        "& svg": { transition: `transform ${TRANSITION_FAST}` },
    },
    mainFab: {
        animation: `$slideInFromBottom ${TRANSITION_ENTRY}`,
        "@global": { "@keyframes slideInFromBottom": slideKeyframe('Y', 160) },
        // Inset raises shown AND hidden states equally (0px off gesture-nav).
        position: "fixed", right: 380 + 32 + 8, bottom: "calc(env(safe-area-inset-bottom, 0px) - 64px)", zIndex: 1,
        transition: `transform ${TRANSITION_MEDIUM}`,
        "& .MuiButtonBase-root": {
            borderRadius: "32px", background: "#f6f6f6", transform: "scale(1)",
            animationName: "$bounce-feed", animationTimingFunction: EASE_STANDARD,
            animationDuration: "3.2s", animationFillMode: "both",
            animationDelay: "1s", animationIterationCount: "infinite",
            boxShadow: "0 0 8px #ffffff88, 0 0 16px #ffffffcc",
            "@global": {
                // transform only: the compositor runs it. Animating the glow
                // (boxShadow) repainted the button on every frame, forever.
                "@keyframes bounce-feed": {
                    "0%":  { transform: "scale(1)" },
                    "3%":  { transform: "scale(1.05)" },
                    "6%":  { transform: "scale(0.975)" },
                    "9%":  { transform: "scale(1)" },
                },
            },
            transition: `background ${TRANSITION_MEDIUM}`,
            "& .MuiTouchRipple-root": {
                filter: "opacity(1)",
                "& .MuiTouchRipple-child": { backgroundImage: RAINBOW_RIPPLE_SIMPLE },
            },
        },
        "& .MuiButtonBase-root:hover": {
            background: "#ffffff", boxShadow: "0 0 8px #ffffff88, 0 0 16px #ffffffcc",
        },
        "& .MuiTouchRipple-child": { backgroundImage: RAINBOW_RIPPLE },
        "& .MuiFab-extended": { padding: "0 24px", height: 64, fontSize: "1.125rem" },
        "& .MuiFab-extended .MuiSvgIcon-root": { fontSize: "1.75rem" },
        [theme.breakpoints.down("sm")]: {
            bottom: "calc(env(safe-area-inset-bottom, 0px) - 88px)", right: "50%", transform: "translateX(50%)",
            "& .MuiButtonBase-root": { width: 64, height: 64 },
            "@global": {
                "@keyframes slideInFromBottom": {
                    "0%": { transform: "translateX(50%) translateY(160px)", filter: "opacity(0)" },
                    "100%": { transform: "translateX(50%) translateY(0px)", filter: "opacity(1)" },
                },
            },
        },
    },
    viewLeft: {
        zIndex: 1, width: "374px", margin: "21px 16px", position: "absolute",
        left: 0, top: 0, height: "calc(100% - 42px)", boxSizing: "border-box",
        animation: `$slideInFromLeft ${TRANSITION_ENTRY}`,
        "@global": { "@keyframes slideInFromLeft": slideKeyframe('X', -384) },
        [theme.breakpoints.down("sm")]: { display: "none" },
        display: "flex", flexDirection: "column", gap: "21px",
    },
    viewLeftTopCard: { width: "100%", borderRadius: "32px", background: "#101010" },
    viewLeftBottomCard: {
        paddingTop: 8, position: "relative", width: "100%",
        borderRadius: "32px", background: "#101010",
        flex: "1", display: "flex", flexDirection: "column", minHeight: 64,
    },
    whiteDiscreteButton: {
        "&.MuiButton-contained": {
            backgroundColor: "#D0D0D010", color: "#999999",
            transition: `background-color 250ms ${EASE_STANDARD} 0ms, box-shadow 250ms ${EASE_STANDARD} 0ms, border 250ms ${EASE_STANDARD} 0ms, color 250ms ${EASE_STANDARD} 0ms`,
        },
        "&.MuiButton-contained:hover": { backgroundColor: "#D0D0D016", color: "#ffffff" },
    },
    communityImage: {
        borderRadius: "0px 56px 56px 0px", display: "block", width: "300px", height: "300px",
        backgroundPosition: "50% 50%", backgroundSize: "cover", transition: `height ${TRANSITION_FAST}`,
    },
    communityImageMobile: {
        borderRadius: "0px 12px 12px 0px", display: "block", width: "72px", height: "72px",
        backgroundPosition: "50% 50%", backgroundSize: "cover", transition: `all ${TRANSITION_FAST}`,
    },
    communityImageMobileOpened: {
        borderRadius: "8px", display: "block", width: "40px", height: "40px", margin: "-18px 16px -16px -72px",
        backgroundPosition: "50% 50%", backgroundSize: "cover", transition: `all ${TRANSITION_FAST}`,
    },
    communityImageMobileBig: {
        borderRadius: "24px", display: "block", width: "160px", height: "160px", margin: "0px",
        backgroundPosition: "50% 50%", backgroundSize: "cover", transition: `all ${TRANSITION_FAST}`,
    },
    mainTab: {
        ...tabBaseStyles("#101010"),
        "& .MuiTab-textColorPrimary.Mui-selected .MuiTab-wrapper": { color: "#101010 !important" },
        animation: `$slideInFromTop ${TRANSITION_ENTRY}`,
        "@global": { "@keyframes slideInFromTop": slideKeyframe('Y', -160) },
        [theme.breakpoints.down("sm")]: {
            animation: `$slideInFromBottom ${TRANSITION_ENTRY}`,
            "@global": { "@keyframes slideInFromBottom": slideKeyframe('Y', 160) },
        },
        margin: "21px 16px 16px 16px", width: "calc(100% - 32px)", borderRadius: "21px",
        position: "absolute", left: 0, zIndex: 1, transition: `transform ${TRANSITION_MEDIUM}`,
    },
    actionButtons: {
        display: "flex", gap: "16px", justifyContent: "center", padding: "16px 32px",
        "& .MuiButtonGroup-groupedContainedHorizontal:not(:last-child)": { borderRight: "1px solid #000" },
        "& .MuiButton-contained": {
            color: "rgb(183 183 183)", backgroundColor: "#1e1e1e",
            "&:hover": { color: "rgb(220 220 220)", backgroundColor: "#212121" },
        },
    },
    actionButtonsMobile: {
        width: "100%", display: "flex", flexFlow: "column",
        gap: "16px", justifyContent: "center", padding: "16px 16px",
        "& .MuiButtonGroup-groupedContainedHorizontal:not(:last-child)": { borderRight: "1px solid #000" },
        "& .MuiButton-contained": {
            color: "rgb(183 183 183)", backgroundColor: "#1e1e1e",
            "&:hover": { color: "rgb(220 220 220)", backgroundColor: "#212121" },
        },
    },
    memberListItem: {
        "& .MuiListItemAvatar-root": { minWidth: 64 },
        "& .MuiAvatar-root": { width: 48, height: 48, borderRadius: "14px" },
    },
    memberBadge: {
        "& .MuiBadge-badge": { right: "24px !important", backgroundColor: "#2b2b2b", color: "#aaa" },
    },
    roleChip: {
        opacity: "0.75", height: "21px", backgroundColor: "#2b2b2b", color: "#aaa",
        "& > svg.MuiChip-iconSmall": { color: "#777", width: "15px", height: "15px" },
        "& > span.MuiChip-labelSmall": { fontSize: "12px" },
    },
    masonry: {
        overflow: "hidden overlay !important", contain: "style layout",
        "& > .ReactVirtualized__Masonry": {
            zIndex: 0, position: "absolute", margin: 0, scrollBehavior: "smooth",
            overscrollBehavior: "none", boxSizing: "content-box !important", touchAction: "pan-y",
            overflow: "hidden overlay !important", // no will-change: scroll-position (Chrome composites scrollers anyway)
            padding: `${LIST_PADDING_DESKTOP.top}px 16px ${LIST_PADDING_DESKTOP.bottom}px 412px`, height: "100%",
            [theme.breakpoints.down("sm")]: {
                padding: `${LIST_PADDING_MOBILE.top}px 16px ${LIST_PADDING_MOBILE.bottom}px 16px`,
                width: "calc(100% - 32px)",
            },
            // The Masonry sizes this box itself — inline height / max-height
            // = the list's total height — and that is the scroll range, so
            // neither is overridden here. They used to be pinned to 100%,
            // which left the range to the overflow of whichever cards were
            // mounted: it ended flush with the last card's bottom edge, with
            // none of the bottom padding after it, on a scroller whose own
            // bottom edge sat below the fold — the end of the last post was
            // out of reach. And with an overscan no larger than that padding
            // the range stopped growing after the first screen.
            // No bottom margin either (it was 444px): the Masonry drops
            // scroll offsets past total height − height, so room added
            // outside this box is room it never renders for — a direct jump
            // into it leaves the list unrendered. The space after the last
            // card is the scroller's bottom padding.
            "& > .ReactVirtualized__Masonry__innerScrollContainer": {
                top: "auto !important", left: "auto !important", overflow: "initial !important",
                boxSizing: "content-box",
            },
        },
    },
    // Anchor box for the write FAB: a stretched flex item whose box spans
    // exactly the portal image's height (the image wrapper has margin
    // 16px -75px 0 0, so no bottom margin here either). The FAB is positioned
    // against it — see menuButton.
    writeButtons: {
        position: "relative", flex: "0 0 42px",
        width: 42, margin: "16px 0px 0px 16px",
    },
    writeMobileButtons: {
        height: 0, padding: "0px 16px", backgroundColor: "transparent",
        borderRadius: "0px 0px 16px 16px", textAlign: "center",
    },
    writeMobileButton: {
        width: 72, height: 72, marginTop: -32,
        "& svg": { width: "1.125em", height: "1.125em" },
        transition: `color ${TRANSITION_FAST}, background-color ${TRANSITION_FAST}`,
        color: "#101010", backgroundColor: "#c7c7c7",
        "&:hover": {
            color: "#000", backgroundColor: "#fff",
            transition: `color 225ms ${EASE_STANDARD} 125ms, background-color 225ms ${EASE_STANDARD} 125ms`,
        },
        "& .MuiTouchRipple-child": { backgroundImage: RAINBOW_RIPPLE },
    },
    // Explicitly anchored: centred on the image's outer edge (17px past the
    // anchor's right edge) and half-way down the image. It used to be
    // position:fixed with no offsets, i.e. placed by its static position, which
    // Chrome centred (align-content on the anchor) and WebKit put at the top.
    menuButton: {
        display: "block", position: "absolute", top: "50%", left: "100%",
        zIndex: 1, width: 80, height: 80,
        transform: "translate(calc(-50% + 17px), -50%) scale(1)",
        transition: `color ${TRANSITION_FAST}, background-color ${TRANSITION_FAST}, transform ${FAB_AWAY_MS}ms ${EASE_STANDARD}`,
        color: "#101010", backgroundColor: "#c7c7c7",
        boxShadow: "0 0 8px #c7c7c788, 0 0 16px #c7c7c7cc",
        "&:hover": {
            color: "#101010", backgroundColor: "#fff",
            boxShadow: "0 0 8px #ffffff88, 0 0 16px #ffffffcc",
        },
        "& svg": { width: "1.375em", height: "1.375em" },
        "& .MuiTouchRipple-child": { backgroundImage: RAINBOW_RIPPLE },
    },
    // Picture viewer open (and until the dialog has faded out after closing):
    // the FAB's left half hovers over the picture, and the flying picture is
    // a layer above the page that would seem to slice through it at take-off
    // and landing — so it steps RIGHT, out from under the picture's edge,
    // before the picture moves. See FAB_AWAY_* for why it also shrinks.
    menuButtonAway: {
        transform: `translate(calc(-50% + 17px + ${FAB_AWAY_SHIFT}px), -50%) scale(${FAB_AWAY_SCALE})`,
    },
    menuButtonEdit: {
        position: "absolute", top: 16, left: 16, backgroundColor: "#000", color: "#fff",
        transition: `color 175ms ${EASE_STANDARD} 5ms, background-color 175ms ${EASE_STANDARD} 5ms`,
        "&:hover": { backgroundColor: "#171717", color: "#c7c7c7" },
    },
    cardTabs: {
        ...tabBaseStyles("#171717"),
        "& .MuiTab-textColorPrimary.Mui-selected .MuiTab-wrapper": { color: "#171717 !important" },
        margin: "16px 16px 0px 16px", width: "calc(100% - 32px)", borderRadius: "21px",
        position: "absolute", top: 0, left: 0, zIndex: 1,
        transition: `transform 300ms ${EASE_STANDARD} 0ms`,
    },
    metadataSwipeableViews: { padding: "0px 16px", overflow: "overlay", height: "100%" },
    metaListHeader: { color: "#ebebeb", backgroundColor: "#101010", borderRadius: "21px", marginTop: 8 },
    whiteDialog: {
        backgroundColor: "#fff !important", color: "#000 !important",
        boxShadow: "0px 11px 15px -7px rgb(255 255 255 / 20%), 0px 24px 38px 3px rgb(255 255 255 / 14%), 0px 9px 46px 8px rgb(255 255 255 / 12%) !important",
        "& .MuiTypography-colorTextSecondary": { color: "#000 !important" },
        "& .MuiButton-textPrimary": { color: "#222 !important", "&:hover": { color: "#000 !important" } },
        "& .MuiButton-containedPrimary": {
            color: "#fff !important", backgroundColor: "#000 !important",
            "&:hover": { color: "#ddd !important", backgroundColor: "#222 !important" },
        },
    },
    darkDialog: {
        backgroundColor: "#212121",
        color: "#fff",
        borderRadius: 16,
    },
    darkDialogContent: {
        padding: 24,
    },
    darkDialogActions: {
        padding: "8px 16px 16px",
        display: "flex",
        justifyContent: "flex-end",
    },
    darkInput: {
        "& .MuiInputLabel-root": {
            color: "rgba(255,255,255,0.8)",
        },
        "& .MuiOutlinedInput-root": {
            color: "#fff",
            "& fieldset": {
                borderColor: "rgba(255,255,255,0.24)",
            },
            "&:hover fieldset": {
                borderColor: "rgba(255,255,255,0.48)",
            },
            "&.Mui-focused fieldset": {
                borderColor: "#fff",
            },
        },
    },
});


// ╔══════════════════════════════════════════════════════════════════════╗
// ║  2. PURE HELPERS                                                    ║
// ╚══════════════════════════════════════════════════════════════════════╝

// The fourth sort is "promoted" — what its tab has always been labelled
// (SortingTabs) and what the community route has always listed
// (PAGE_ROUTES). It used to be 'votes' here: the tab read "Promoted", ranked
// the portal's posts by votes and wrote "/portal-N/votes", an address no
// route matches (a cold load of it opened the "unknown" page). It now lists
// the portal's promoted posts — the ones PXS was burned for, by what was
// burned, until their payout (utils/promotion) — at "/portal-N/promoted".
const SORT_METHODS = ['created', 'hot', 'trending', 'promoted'];

// ── Reading a portal's listing ─────────────────────────────────────────
// What readRankedPosts answers when the listing could NOT BE READ: no rows,
// like an empty listing, told apart by identity. Only an empty listing that
// was read may be shown as "nothing is promoted right now"; and a failed
// refresh leaves the rows on screen alone.
const ROWS_NOT_READ = Object.freeze([]);
// The list on screen before any was committed (and after a failed load).
const LIST_NONE = Object.freeze({ id: '', read: false });

// `strict`: the bridge read throws where it would answer [] for a listing it
// could not read (see CommunitiesAPI#getRankedPosts). Never rejects.
const readRankedPosts = (api, sort, name) => {
    if (!api?.communities?.getRankedPosts) return Promise.resolve([]);
    return Promise.resolve()
        .then(() => api.communities.getRankedPosts({ sort, tag: name, limit: 20, strict: true }))
        .then((rows) => (Array.isArray(rows) ? rows : []))
        .catch((e) => {
            console.warn(`[Community] getRankedPosts(${sort}) for ${name} failed:`, e && e.message);
            return ROWS_NOT_READ;
        });
};

// Whether a list id ("<community>|<sort index>") names a Promoted listing.
const isPromotedListId = (id) => {
    const at = typeof id === 'string' ? id.lastIndexOf('|') : -1;
    return at > 0 && SORT_METHODS[Number(id.slice(at + 1))] === 'promoted';
};

// ── API readiness ──────────────────────────────────────────────────────
// On a cold entry (fresh tab straight onto /portal-N) Community mounts
// before PixaProxyAPI has finished initialize(): the instance exists, its
// `initialized` flag is still false, and the reads the first load fires
// come back empty — getCommunity → null (stub header, no picture),
// getRankedPosts → [] (empty grid). The api object is mutated in place, so
// no prop change ever re-runs the load, and since the session-event refresh
// was narrowed to the viewer slice nothing else did either. Every
// community / post load now waits here first (same polling contract as the
// orphan-post fetch in usePostNavigation).
const API_READY_POLL_MS = 250;
const API_READY_MAX_TRIES = 80; // ~20 s, then proceed with whatever is there

const isApiReady = (a) => !!(a && a.initialized && a.communities && a.accounts);

// Resolves with the api once ready, null if `isCurrent()` turns false
// (a newer load superseded this one) — never rejects.
const waitForApi = (getApi, isCurrent) => new Promise((resolve) => {
    let tries = 0;
    const check = () => {
        if (!isCurrent()) { resolve(null); return; }
        const a = getApi();
        if (isApiReady(a)) { resolve(a); return; }
        if (++tries > API_READY_MAX_TRIES) { resolve(a || null); return; }
        setTimeout(check, API_READY_POLL_MS);
    };
    check();
});

const parseCommunityPathname = (pathname) => {
    // A community URL may end at the community itself (`/portal-1`,
    // `/portal-1/hot`, `/portal-1/editor`) OR may be a post URL inside the
    // community (`/portal-1/@author/permlink`). In the latter case the
    // community page still needs to know which community it's displaying so
    // it can load posts and have BlogPostDialog open on top — we strip the
    // `/@author/permlink` suffix before matching.
    // A hash never belongs to the route: the picture viewer parks "#picture"
    // on the community URL (and post URLs may carry "#replies"), and either
    // would stop both regexes below from matching and read as "no community".
    const raw = String(pathname || '').split('#')[0];
    const postMatch = raw.match(/^(\/portal-[0-9]+)\/@[a-z0-9\.\-]+\/[a-z0-9\.\-]+\/?$/);
    const effective = postMatch ? postMatch[1] : raw;
    const match = effective.match(/^\/(portal-[0-9]+)(\/(created|hot|trending|promoted))?(\/editor)?\/?$/);
    if (!match) return { communityName: '', sort: 'created', sortIndex: 0, editor: false };
    const sort = match[3] || 'created';
    return { communityName: match[1], sort, sortIndex: Math.max(0, SORT_METHODS.indexOf(sort)), editor: !!match[4] };
};

const buildCommunityUrl = (communityName, sort, editor) => {
    // Guard the empty name. `'/' + ''` is '/', and appending a sort to that
    // gives '//votes' — which a browser reads as PROTOCOL-RELATIVE, resolving
    // against the scheme rather than the path. history.replaceState then threw
    //
    //   A history state object with URL 'http://votes/' cannot be created in a
    //   document with origin 'http://localhost:8080'
    //
    // A logic error (acting on a community page with no community) surfaced as
    // an unrelated-looking SecurityError. Callers below also refuse to navigate
    // without a name; this is the last line so no caller can produce '//'.
    if (!communityName) return '/';

    let url = '/' + communityName;
    // Only include a sort segment when it's not the default. This produces
    // clean URLs like `/portal-1/editor` and `/portal-1/hot` instead of
    // `/portal-1/created/editor` and `/portal-1/hot/`. Both forms parse
    // identically via parseCommunityPathname above.
    if (sort && sort !== 'created') url += '/' + sort;
    if (editor) url += '/editor';
    return url;
};

const resolveDisplayName = (account, fallback) => {
    const dn = account._profile && account._profile.display_name;
    return (typeof dn === 'string' && dn.trim()) || account.name || fallback || '';
};

// extractJsonMeta, the cover resolver and enrichPostForBlogCard live in
// utils/blogCard — shared with FeedPersonal, which mixes portal blog posts
// into the personal feed.

const enrichMemberAccounts = async (members, api, portalAccount) => {
    if (!members.length || !api?.accounts) return members;
    try {
        const memberNames = members.map(m => m.username).filter(u => !portalAccount || u !== portalAccount.name);
        const fetchedAccounts = memberNames.length > 0 ? await api.accounts.getAccounts(memberNames, true) : [];
        const accountMap = {};
        if (portalAccount) accountMap[portalAccount.name] = portalAccount;
        for (const acc of (fetchedAccounts || [])) { if (acc?.name) accountMap[acc.name] = acc; }
        return members.map(m => {
            const acc = accountMap[m.username];
            if (!acc) return m;
            const p = acc._profile || {};
            return {
                ...m, image: p.profile_image || '', display_name: p.display_name || '', about: p.about || '',
                joined: typeof acc.created === 'number' ? acc.created
                    : typeof acc.created === 'string'
                        ? new Date(acc.created + (acc.created.includes('Z') ? '' : 'Z')).getTime() : null,
            };
        });
    } catch (e) { console.warn('[Community] Could not fetch member accounts:', e); return members; }
};

// Hydrate a raw discussion object with the derived fields
// (_images, _tags, _summary, _content_type) that enrichPostForBlogCard
// expects. enrichPostsList normally gets these pre-populated from the
// bridge's get_ranked_posts response; a one-off getContent does not.
const hydrateContent = (content) => {
    if (content._images && content._tags) return content;
    // `|| {}` also absorbs a valid-JSON `null` payload, which the old inline
    // parse handed straight to the `.tags` read below.
    const meta = extractJsonMeta(content) || {};
    if (!content._images) {
        const body = content.body || '', imgs = [];
        let m; const re1 = /<img[^>]+src=["']([^"']+)["'][^>]*>/gi;
        while ((m = re1.exec(body)) !== null) imgs.push({ src: m[1], alt: '', is_base64: m[1].startsWith('data:'), index: imgs.length });
        if (!imgs.length) { const re2 = /!\[([^\]]*)\]\(([^)]+)\)/g; while ((m = re2.exec(body)) !== null) imgs.push({ src: m[2], alt: m[1]||'', is_base64: m[2].startsWith('data:'), index: imgs.length }); }
        // _images = images IN the body, nothing else. The old meta.image
        // fallback both violated the cover-is-only-a-cover rule and threw on
        // new-editor posts, where meta.image is a string (no .forEach).
        content._images = imgs;
    }
    if (!content._tags) content._tags = meta.tags || [];
    if (!content._description_html && !content._summary) {
        const s = (content.body||'').replace(/<img[^>]*>/gi,'').replace(/!\[[^\]]*\]\([^)]+\)/g,'').replace(/<[^>]+>/g,'').trim();
        if (s.length) content._summary = s.length > 300 ? s.slice(0,300)+'…' : s;
    }
    if (!content._content_type) content._content_type = 'blog';
    return content;
};

// Sentinel telling a failed content read apart from an empty one. A rejected
// getContent is a transient condition (node down, timeout) and must NOT be
// reported to the user as a deletion.
const CONTENT_READ_FAILED = Symbol('content_read_failed');

// Fetch a single post by author/permlink for direct-URL (orphan) loads.
// Returns one of:
//   • an enriched blog-card object — hydrated post (soft-deleted ones carry
//     `deleted: true` straight out of enrichPostForBlogCard)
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
                console.warn('[Community] getContent failed:', e && e.message);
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
                _content_type: 'blog',
            };
        }

        hydrateContent(content);
        return overlayPendingVote(enrichPostForBlogCard(content, authorAccount, {}));
    } catch (e) {
        console.warn('[Community] fetchOrphanPost failed:', e && e.message);
        return null;
    }
};

// onAvatars (optional): when provided, returns text-ready cards immediately
// (one round-trip sooner) and calls onAvatars(enrichedWithAvatars) once
// accounts resolve. Omit for the original single-phase (awaited) behavior.
const enrichPostsList = async (posts, api, onAvatars) => {
    const safePosts = Array.isArray(posts) ? posts : [];
    if (!safePosts.length || !api?.accounts) return safePosts;
    try {
        // Build + soft-delete filter from a (possibly empty) account map. The
        // `deleted` flag comes from post meta, not accounts, so phase 1 and
        // phase 2 filter to the same set — they differ only in avatars.
        const buildEnriched = (accountsMap, voterProfiles) =>
            safePosts.map(p => enrichPostForBlogCard(p, accountsMap[p.author] || { name: p.author || '', _profile: {} }, voterProfiles))
                .filter(p => !p.deleted);
        // Authors only: voter avatars are fetched by the voting list when it
        // opens (see Feed.js collectNames).
        const collectNames = () => [...new Set(safePosts.map(p => p.author).filter(Boolean))];
        const buildMaps = (accs) => {
            const voterProfiles = {}, accountsMap = {};
            if (Array.isArray(accs)) {
                for (const a of accs) {
                    if (!a) continue;
                    const n = a.name || a._entity_id;
                    if (n) { const img = a._profile?.profile_image || ''; voterProfiles[n] = img; a.image = img; accountsMap[n] = a; }
                }
            }
            return { accountsMap, voterProfiles };
        };
        const uniqueNames = collectNames();

        if (onAvatars) {
            // Every author kept from before (utils/avatarCache): the cards are
            // complete as they are, and painted once.
            const kept = await cachedAvatars(api, uniqueNames);
            if (kept.complete) {
                loadAvatars(api, uniqueNames);   // reads the old ones again
                const { accountsMap, voterProfiles } = buildMaps(kept.accounts);
                return buildEnriched(accountsMap, voterProfiles);
            }
            if (uniqueNames.length > 0) {
                loadAvatars(api, uniqueNames)
                    .then(accs => { const { accountsMap, voterProfiles } = buildMaps(accs); onAvatars(buildEnriched(accountsMap, voterProfiles)); })
                    .catch(() => {});
            }
            return buildEnriched({}, {});
        }

        let accountsMap = {}, voterProfiles = {};
        if (uniqueNames.length > 0) {
            const accs = await loadAvatars(api, uniqueNames);
            ({ accountsMap, voterProfiles } = buildMaps(accs));
        }
        return buildEnriched(accountsMap, voterProfiles);
    } catch (e) { console.warn('[Community] Post enrichment failed:', e.message); return safePosts; }
};

// Shared with Feed / FeedPersonal / Profile (utils/voteSync): patches the
// card with a placeholder row AND registers the vote as pending, so the
// sort-change refetch — which hits hivemind before it has indexed the vote's
// block — re-applies it instead of dropping it. See Feed.js for the story.
const applyVoteToPost = (post, voter, weight) => applyOptimisticVote(post, post && post.permlink, voter, weight);


// ╔══════════════════════════════════════════════════════════════════════╗
// ║  4. HOOKS                                                           ║
// ╚══════════════════════════════════════════════════════════════════════╝

// ── useDialogManager ───────────────────────────────────────────────────
const DIALOG_INITIAL = { editCommunity: false, addSomeone: false, membersList: false, leaveConfirm: false };
const dialogReducer = (state, action) => {
    switch (action.type) {
        case 'OPEN':  return { ...state, [action.dialog]: true };
        case 'CLOSE': return { ...state, [action.dialog]: false };
        default:      return state;
    }
};

const useDialogManager = () => {
    const [dialogs, dispatch] = useReducer(dialogReducer, DIALOG_INITIAL);
    const openDialog  = useCallback((name) => dispatch({ type: 'OPEN',  dialog: name }), []);
    const closeDialog = useCallback((name) => dispatch({ type: 'CLOSE', dialog: name }), []);
    return { dialogs, openDialog, closeDialog };
};

// ── Grid configuration (shared hook in ../hooks/useMasonryGrid) ───────
// Single wide column whose width tracks the root minus the sidebar
// offsets (not the gutter-division formula the feeds use), so the page
// supplies its own getColumnWidth. Community has no infinite scroll, so
// the load-more options are simply omitted. visible_ids stays an ARRAY
// here — the existing cellRenderer indexes it that way.
const COMMUNITY_COLUMN_WIDTH = ({ rootWidth, isMobile, gutter }) =>
    rootWidth - (isMobile ? 32 : 412) - gutter * 2;

const COMMUNITY_VISIBLE_IDS_INIT = () => [];

// Scroll-driven chrome: the flags this page's chrome reads off the scroll
// position, one set per layout. This page used to hand the RAW numbers to
// SortingTabs and CommunityHeader, so the whole page re-rendered on every
// scroll tick; both take a `hidden` flag now (same thresholds as before),
// and the page re-renders only when one of these flips — a handful of times
// per scroll instead of continuously. The desktop set pins the mobile-only
// flags to false, so their flips don't re-render the page where nothing
// reads them.
const COMMUNITY_CHROME_MOBILE = (scrollTop, scrollY) => ({
    tabsHidden: !(scrollY > 48 || scrollTop <= 72),   // bottom bar slides down
    headerHidden: scrollY < 48 && scrollTop >= 72,    // community card slides up
    shouldCollapseMobileCard: scrollY < 0 && scrollTop >= 72,
});
const COMMUNITY_CHROME_DESKTOP = (scrollTop, scrollY) => ({
    tabsHidden: scrollY < -48 && scrollTop >= 72,     // top bar slides up
    headerHidden: false,
    shouldCollapseMobileCard: false,
});

const useCommunityGrid = ({ windowWidth, windowHeight, isMobile, overscanByPixels, artworkAheadPx }) => {
    const core = useMasonryGrid({
        windowWidth, windowHeight, isMobile, overscanByPixels, artworkAheadPx,
        getColumnWidth: COMMUNITY_COLUMN_WIDTH,
        fallbackColumnWidth: 800,
        defaultHeight: 400,
        visibleIdsInit: COMMUNITY_VISIBLE_IDS_INIT,
        deriveChrome: isMobile ? COMMUNITY_CHROME_MOBILE : COMMUNITY_CHROME_DESKTOP,
    });

    // Page chrome — Community-specific, derived from the shared core.
    const pageWidth = isMobile ? windowWidth : windowWidth - 396 - 300;
    // The scroller is a content box: this height plus its two paddings is
    // the box on screen, and has to come to the window's height (see
    // LIST_PADDING_*).
    const pad = isMobile ? LIST_PADDING_MOBILE : LIST_PADDING_DESKTOP;
    const postListHeight = windowHeight - pad.top - pad.bottom;
    // The Masonry windows its cells against that height alone, yet cards
    // stay on screen across the paddings above and below it — its overscan
    // has to reach at least that far, whatever the device preset is. Only
    // ever raised; left alone when the core doesn't set one.
    const overscan = core.overscanByPixels;
    const listOverscanByPixels = typeof overscan === 'number'
        ? Math.max(overscan, pad.top, pad.bottom) : overscan;
    const { tabsHidden, headerHidden, shouldCollapseMobileCard } = core.chrome;

    return {
        ...core, overscanByPixels: listOverscanByPixels,
        pageWidth, postListHeight, tabsHidden, headerHidden, shouldCollapseMobileCard,
    };
};

// ── usePostNavigation ──────────────────────────────────────────────────
const usePostNavigation = ({ api, posts, scrollToIndex, setSelectedPostIndex, fallbackUrl, keyboardSuspended }) => {
    const [artworkOpen, setArtworkOpen] = useState(false);
    const [currentPost, setCurrentPost] = useState({});
    const [selectedIndex, setSelectedIndex] = useState(0);
    const [isOrphan, setIsOrphan] = useState(false);
    const historyDepthRef = useRef(0);
    // One-shot guard for the cold-entry history seed (see the URL effect).
    const seededRef = useRef(false);

    useEffect(() => { setSelectedPostIndex?.(selectedIndex); }, [selectedIndex, setSelectedPostIndex]);

    const postsRef = useRef(posts);
    useEffect(() => { postsRef.current = posts; }, [posts]);
    const currentPostRef = useRef(currentPost);
    useEffect(() => { currentPostRef.current = currentPost; }, [currentPost]);

    // Keep the OPEN post in step with the live list. Its card object is
    // replaced when a vote is applied (applyVoteToPost → placeholder row) and
    // again when the 6 s chain refresh lands (mergeFreshVoteDataInto → real
    // rshares + payout). BlogPostDialog reads votes and payout from props.data, so
    // without this it kept showing the snapshot taken at open time — payout
    // frozen, voter list without the new vote. Identity check only: the
    // dialog keys its heavy work on the post id and treats a same-id data
    // swap as a vote resync.
    useEffect(() => {
        if (!artworkOpen) return;
        const cur = currentPostRef.current;
        if (!cur || !cur.permlink) return;
        const live = (posts || []).find(p => !!p && p.permlink === cur.permlink && (p.author?.username || p.author) === (cur.author?.username || cur.author));
        if (live && live !== cur) setCurrentPost(live);
    }, [posts, artworkOpen]);
    const apiRef = useRef(api);
    useEffect(() => { apiRef.current = api; }, [api]);
    const orphanFetchTokenRef = useRef(0);

    // ── URL-driven open/close/swap ─────────────────────────────────────
    // Single source of truth: URL decides dialog state & content. Handles
    // direct URL entry, back/forward, post-to-post transitions from
    // in-dialog links (including governance-dialog links), and closePost's
    // HISTORY.go(-1). See Feed.js for full rationale.
    // API-readiness handling lives inside the orphan-fetch dispatch (a
    // setTimeout polling loop), not in this effect's deps. See the block
    // inside for the full rationale.
    useEffect(() => {
        // Cold-entry seed: if we mounted straight onto a community post URL
        // (shared link / refresh on an open post), seat the community feed
        // beneath the overlay so Back returns to the feed and closes
        // BlogPostDialog instead of leaving the site. Same-page only.
        // See Feed.js for the full rationale.
        if (!seededRef.current) {
            seededRef.current = true;
            const seedPath = HISTORY.location.pathname;
            const seedHash = HISTORY.location.hash || "";
            const seedBack = fallbackUrl;
            if (isPostUrl(seedPath) && historyDepthRef.current === 0
                && seedBack && !isPostUrl(seedBack)) {
                if (HISTORY.action === "PUSH") {
                    // In-app arrival: another page PUSHED this post URL
                    // (Profile's comment/reply cards and timeline, Feed, an
                    // in-dialog link), so the true origin already sits one
                    // entry beneath us. The cold-entry splice below would
                    // bury it one step deeper — closePost's go(-1) would
                    // land on the community feed instead of returning, and
                    // the origin would need a second Back (the reported
                    // "close lands on the portal"). Just record the depth:
                    // the pushed post URL IS the one tracked entry, so
                    // go(-1) walks straight back to wherever the user
                    // came from.
                    historyDepthRef.current = 1;
                } else {
                    // Cold entry — shared link, refresh, or a back/forward
                    // re-entry (all arrive as POP; a REPLACE arrival has no
                    // knowable origin beneath either): seat the community
                    // feed under the overlay so Back closes BlogPostDialog
                    // into the feed instead of leaving the site.
                    HISTORY.replace(seedBack);
                    HISTORY.push(seedPath + seedHash);
                    historyDepthRef.current = 1;
                }
            }
        }
        const syncFromUrl = (pathname) => {
            const parsed = parsePostUrl(pathname);
            if (!parsed) {
                orphanFetchTokenRef.current += 1;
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
            const match = (postsRef.current || []).find(p =>
                p.permlink === parsed.permlink && p.author?.username === parsed.author
            );
            if (match) {
                setIsOrphan(false);
                setCurrentPost(match);
                setArtworkOpen(true);
                return;
            }
            // Orphan: the post isn't in the loaded community feed. Fetch it
            // directly via getContent so deep-links to arbitrary community
            // posts still work. Open the dialog *immediately* with a stub
            // from the URL so the transition isn't gated on the network
            // round-trip — BlogPostDialog renders its loading state from
            // _loading until the fetch hydrates, or _notFound on failure.
            //
            // Soft-deleted posts ALWAYS land here: enrichPostsList filters
            // them out of the feed, so `match` above can never find one and
            // the only way to reach a deleted post is by URL. fetchOrphanPost
            // returns it with `deleted` / `_deleted` set rather than dropping
            // it, and the dialog renders the "deleted by its author" state.
            // The isOrphan flag here only suppresses keyboard navigation
            // (see the keydown effect below) since BlogPostDialog has no
            // prev/next arrows.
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
            // pattern `loadCommunity` (and `loadPage`, `loadProfile`) use for
            // the same problem: the PixaProxyAPI instance is constructed once
            // and mutated in place (its `initialized` boolean flips after
            // `initialize()` resolves), so the `api` prop reference doesn't
            // change. React lifecycle hooks can't catch the mutation, and
            // Community is wrapped in `memo` so even Index's apiReady-rebuild
            // dispatching a new page element doesn't trigger a Community re-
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
        // API-readiness is handled by the polling loop inside the orphan-fetch
        // dispatch, not by re-running this effect — see the comment block
        // there for why a React dep on api?.initialized can't be relied on.
        syncFromUrl(HISTORY.location.pathname);
        const unlisten = HISTORY.listen(h => syncFromUrl(h.location.pathname));
        return unlisten;
    }, [posts]);

    useEffect(() => {
        const handleKeydown = (event) => {
            // Never hijack keystrokes typed into an editable element — the
            // text editor (Lexical contenteditable), comment fields, link
            // dialogs, search inputs. MUI dialogs portal to document.body,
            // so their keydowns bubble straight here; without this guard,
            // Enter in the editor opened a post (closing the editor via the
            // URL-sync effect) and arrows had their default caret movement
            // preventDefault-ed.
            const t = event.target;
            if (t && (t.isContentEditable
                || /^(INPUT|TEXTAREA|SELECT)$/.test(t.tagName))) return;
            // Don't cycle through feed posts while showing an orphan — the
            // `selectedIndex` doesn't correspond to anything meaningful.
            if (isOrphan && artworkOpen) return;
            // Another overlay owns the keyboard (the picture viewer): Enter
            // must not open a post underneath it, arrows must not scroll
            // the feed behind it.
            if (keyboardSuspended) return;
            let newIndex = selectedIndex;
            switch (event.keyCode) {
                case 40: newIndex = Math.min(posts.length - 1, selectedIndex + 1); event.preventDefault(); break;
                case 38: newIndex = Math.max(0, selectedIndex - 1); event.preventDefault(); break;
                case 13: if (posts[selectedIndex]) openPost(posts[selectedIndex]); return;
                default: return;
            }
            if (newIndex !== selectedIndex) {
                setSelectedIndex(newIndex); setCurrentPost(posts[newIndex]); scrollToIndex?.(newIndex);
            }
        };
        document.addEventListener("keydown", handleKeydown);
        return () => document.removeEventListener("keydown", handleKeydown);
    }, [selectedIndex, posts, scrollToIndex, isOrphan, artworkOpen, keyboardSuspended]);

    // Push the post URL (optionally suffixed with a "#..." intent hash) and
    // seat the dialog. The hash must ride the SAME history entry as the post
    // URL: BlogPostDialog reads HISTORY.location.hash in _adopt_url_hash when
    // its `open`/`data` props land, and the cold-entry seed re-pushes
    // pathname + hash together, so appending it here is the whole contract.
    const pushAndOpen = useCallback((data, hash) => {
        const postUrl = buildPostUrl(data);
        if (postUrl) HISTORY.push(hash ? postUrl + hash : postUrl);
        orphanFetchTokenRef.current += 1;
        setIsOrphan(false);
        setArtworkOpen(true); setCurrentPost(data); historyDepthRef.current = 1;
    }, []);

    // Plain open — card title / excerpt / image click.
    const openPost = useCallback((data) => pushAndOpen(data), [pushAndOpen]);

    // Comment-button open — same navigation, but the pushed URL carries the
    // "#replies" intent so BlogPostDialog scrolls the comments column into
    // view once the post is mounted. Same deep-link scheme as PostDialog and
    // the Profile comment/reply links ("#replies&focus=<b64>" pins one
    // comment; the bare hash just focuses the section).
    const openPostComments = useCallback((data) => pushAndOpen(data, '#replies'), [pushAndOpen]);

    const closePost = useCallback(() => {
        const depth = historyDepthRef.current;
        setArtworkOpen(false); setCurrentPost({}); setIsOrphan(false); historyDepthRef.current = 0;
        if (!isPostUrl(HISTORY.location.pathname)) return;
        // depth === 0 → BlogPostDialog was opened from the URL (deep-link/
        // refresh or a back→forward re-open), not via openPost, so there's no
        // tracked entry to rewind. REPLACE the post URL with the fallback
        // instead of pushing on top of it: pushing leaves the post URL behind
        // us in history, so the next browser Back lands on it and syncFromUrl
        // re-opens the dialog. Replace swaps it out. See Feed.js for the note.
        if (depth > 0) HISTORY.go(-depth);
        else HISTORY.replace(fallbackUrl || '/');
    }, [fallbackUrl]);

    const nextPost = useCallback(() => {
        const idx = Math.min(posts.length - 1, posts.findIndex(p => p.id === currentPost.id) + 1);
        setSelectedIndex(idx); setCurrentPost(posts[idx]);
    }, [posts, currentPost]);

    const previousPost = useCallback(() => {
        const idx = Math.max(0, posts.findIndex(p => p.id === currentPost.id) - 1);
        setSelectedIndex(idx); setCurrentPost(posts[idx]);
    }, [posts, currentPost]);

    // Stable return identity: re-allocate only when a field actually changes.
    // This object was previously a fresh literal every render, so every
    // downstream hook keyed on `postNav` (the cell renderer, dialog props)
    // recomputed on every parent render — scroll ticks included. Memoizing
    // lets those bail when nothing here moved.
    return useMemo(() => ({
        artworkOpen, currentPost, selectedIndex, isOrphan,
        openPost, openPostComments, closePost,
        nextPost: isOrphan ? undefined : nextPost,
        previousPost: isOrphan ? undefined : previousPost,
    }), [artworkOpen, currentPost, selectedIndex, isOrphan,
        openPost, openPostComments, closePost, nextPost, previousPost]);
};

// ── useCommunityData ───────────────────────────────────────────────────
const useCommunityData = (api, pathname) => {
    // The live api for async paths: the mount effect captures the FIRST
    // render's loadCommunity, so it must not close over a stale `api`.
    const apiRef = useRef(api);
    apiRef.current = api;
    // Lazy initializers: the old `const parsed = parseCommunityPathname(...)`
    // at hook top ran both regexes on EVERY render (scroll ticks included)
    // only to seed two states once. Later URL changes are handled by the
    // pathname effect below, which parses on change only.
    const [communityName, setCommunityName] = useState(() => parseCommunityPathname(pathname).communityName);
    const [sorting, setSorting] = useState(() => parseCommunityPathname(pathname).sortIndex);
    const [loading, setLoading] = useState(true);
    const [community, setCommunity] = useState({});
    const [posts, setPosts] = useState([]);
    const [members, setMembers] = useState([]);
    const [rules, setRules] = useState([]);
    const [isAdmin, setIsAdmin] = useState(false);
    const [isJoined, setIsJoined] = useState(false);
    // Logged-in account: one source (useActiveAccount — newest read wins,
    // session events, focus). `includeLocked` keeps this page's behaviour of
    // knowing the account while the vault is locked (key manager fallback).
    const { user: loggedInUser, refresh: refreshActiveAccount } = useActiveAccount(api, { includeLocked: true });
    const loggedInUserRef = useRef(loggedInUser);
    loggedInUserRef.current = loggedInUser;
    // Newest viewer derivation wins (two can overlap: the load's own branch
    // and an account change landing while getCommunityContext is out).
    const viewerTokenRef = useRef(0);
    const [userRole, setUserRole] = useState(null);
    // Bumped when the posts of a different list replace the ones on screen —
    // another community, another sort, or the first list. The main component
    // resets the masonry for it (CellMeasurerCache, positioner, the Masonry's
    // position cache). A refetch of the list on screen — after a publish, an
    // edit, a delete, an edit of the community — doesn't bump it any more:
    // MasonryExtended re-flows the cards past the first change in place,
    // measuring only new or changed cards, where the reset re-measured the
    // whole grid under the reader with a flash.
    const [layoutEpoch, setLayoutEpoch] = useState(0);
    // "<community>|<sort>" of the list on screen.
    const shownListRef = useRef('');
    // The same, as state — set in the very commit that sets `posts` — plus
    // whether that list was READ (false: the empty list a failed read
    // leaves). What the page derives "this is the Promoted listing" and
    // "it is empty" from: the tab and the URL name the listing still being
    // fetched, this names the one on screen.
    const [shownList, setShownList] = useState(LIST_NONE);
    // The debounced reload of the post list, while the refresh effect below
    // is subscribed (it owns the timer).
    const schedulePostsRefetchRef = useRef(null);
    const prevPathnameRef = useRef(pathname);

    useEffect(() => {
        const prevPath = prevPathnameRef.current;
        const nextPath = pathname;
        prevPathnameRef.current = nextPath;

        const prev = parseCommunityPathname(prevPath);
        const next = parseCommunityPathname(nextPath);

        // Opening / closing BlogPostDialog (and navigating between posts
        // inside the same community via in-dialog links / arrow keys) only
        // changes the URL by adding or removing a `/@author/permlink`
        // suffix; the underlying community feed identity hasn't changed.
        // Skip BOTH the state-sync and the refetch in that case.
        //
        // parseCommunityPathname has no sort information to recover from
        // a post URL (the post form is `/portal-N/@author/permlink` — no
        // sort segment) and falls back to the default 'created' sort, so
        // letting this effect through on a post-URL transition would
        //   (a) visibly flip SortingTabs to "created" while BlogPostDialog
        //       is open over a feed still showing the previous sort, and
        //   (b) call refetchPosts with the wrong sort on open, replacing
        //       the visible masonry with a fresh default-sort query and
        //       discarding scroll position + any already-loaded extra
        //       pages. On close, HISTORY.go(-1) returns to the original
        //       URL and the same effect fires again, refetching a second
        //       time.
        //
        // The post overlay's own open/close/swap logic lives in
        // usePostNavigation (which listens to HISTORY directly), so
        // skipping here doesn't drop any work — it just keeps the
        // community feed untouched while the overlay is doing its thing.
        const prevIsPost = isPostUrl(prevPath);
        const nextIsPost = isPostUrl(nextPath);
        if ((prevIsPost || nextIsPost) && prev.communityName === next.communityName) {
            return;
        }

        setCommunityName(next.communityName);
        setSorting(next.sortIndex);
        if (prev.communityName !== next.communityName) loadCommunity(next.communityName, next.sortIndex);
        else if (prev.sort !== next.sort) refetchPosts(next.communityName, next.sortIndex);
    }, [pathname]); // eslint-disable-line react-hooks/exhaustive-deps

    useEffect(() => {
        actions.trigger_page_render_complete();
        actions.trigger_loading_update(0);
        // Cancelled on unmount so a quick page switch can't fire a stale
        // progress update onto the next page.
        const loadingTimer = setTimeout(() => actions.trigger_loading_update(100), 300);
        loadCommunity(communityName, sorting);
        return () => clearTimeout(loadingTimer);
    }, []); // eslint-disable-line react-hooks/exhaustive-deps

    // Keep loggedInUser/role/joined in sync when the session changes after mount.
    // Without this, navigating to a community while logged-out (or before vault
    // unlock completes) leaves loggedInUser=null forever, and the Join button
    // silently no-ops on the early return inside toggleJoined.
    //
    // `sorting` is read through a ref rather than listed as an effect dep, so
    // flipping between sort tabs (trending/hot/new) doesn't tear down and
    // re-subscribe the full 7-event listener set on every click. The ref is
    // updated in a tiny separate effect below.
    const sortingRef = useRef(sorting);
    useEffect(() => { sortingRef.current = sorting; }, [sorting]);

    // Raw team/admins from the last successful community load. Lets a session
    // event refresh (and loadCommunity's own viewer branch) re-derive
    // joined/admin/role without refetching posts or members.
    const communityMetaRef = useRef({ team: [], admins: [] });

    // Monotonic token: each loadCommunity call claims the next value, and its
    // async commits (incl. the deferred avatar patch) bail if a newer load has
    // since superseded them. Community pages reconcile in place on a community
    // switch (Index doesn't remount same-name pages), so without this a slow
    // avatar fetch from the previous community could land on the new one.
    const loadTokenRef = useRef(0);
    // Same, for the post list alone: claimed by loadCommunity's posts branch
    // AND by every refetchPosts (sort switch, publish/edit/delete refresh).
    // refetchPosts had no guard at all, so two quick sort switches raced and
    // the answer that landed LAST won — the grid jumped back to the previous
    // sort's list a moment after showing the right one. Separate from
    // loadTokenRef so a sort switch during the first load supersedes only
    // that load's posts, not its member list or viewer state.
    const postsTokenRef = useRef(0);

    // Resolve the active account and derive the viewer-scoped flags
    // (admin / joined / role) from the cached community meta. Shared by the
    // session-event refresh and loadCommunity so the resolution lives in one
    // place. Cheap: at most one getCommunityContext round-trip — no post or
    // member refetch, no masonry reset.
    //
    // The session-manager-first / key-manager-fallback chain mirrors what
    // loadCommunity used inline: prefer the sessionManager (unlocked account),
    // fall back to the keyManager (knows the account even while the vault is
    // locked) so a `pin_unlocked` event can't null out loggedInUser.
    const refreshViewerState = useCallback(async (name) => {
        if (!name) return;
        const token = ++viewerTokenRef.current;
        const api = apiRef.current;
        const user = loggedInUserRef.current;
        if (!user) {
            batch(() => { setIsAdmin(false); setIsJoined(false); setUserRole(null); });
            return;
        }

        const { team = [], admins = [] } = communityMetaRef.current || {};
        const admin = admins.includes(user) || team.some(t => t[0] === user && (t[1] === 'admin' || t[1] === 'owner'));
        const userEntry = team.find(t => t[0] === user);
        let joined = team.some(t => t[0] === user);
        if (api?.communities?.getCommunityContext) {
            try { const ctx = await api.communities.getCommunityContext(name, user); if (ctx?.subscribed) joined = true; } catch {}
        }
        if (token !== viewerTokenRef.current) return; // a newer derivation owns it
        batch(() => {
            setIsAdmin(admin);
            setUserRole(userEntry ? userEntry[1] : null);
            setIsJoined(joined);
        });
    }, [api]);

    // Two-phase post commit, shared by loadCommunity and refetchPosts: the
    // grid paints text-ready cards one round-trip sooner (with the masonry
    // reset, via layoutEpoch, when `listId` names another list than the one
    // on screen), then avatars are patched in WITHOUT one — avatar swaps
    // don't change card height. Both commits are guarded by the posts
    // token. Both pass through overlayPendingVotes: a vote cast a
    // moment ago isn't in the bridge rows yet (indexer lag) and the pending
    // registry puts it back until the chain shows it.
    //
    // Ordering: enrichPostsList hands back the text-ready list only after an
    // await, while the avatar callback fires from the account lookup's own
    // promise — and a lookup the API answers from its cache settles FIRST.
    // The text-ready commit then overwrote the avatars it had just received,
    // and the grid stayed avatar-less until the next load. An avatar list
    // that arrives early is held and committed in place of the text-ready one.
    //
    // `rawPosts` may be ROWS_NOT_READ — the listing could not be read: it is
    // committed as the empty list it is, marked unread (`shownList.read`).
    const commitPostsTwoPhase = useCallback(async (rawPosts, token, listId) => {
        const wasRead = rawPosts !== ROWS_NOT_READ;
        let early = null, painted = false;
        const textReady = await enrichPostsList(wasRead ? rawPosts : [], apiRef.current, (withAvatars) => {
            if (postsTokenRef.current !== token) return;
            if (!painted) { early = withAvatars; return; }
            setPosts(overlayPendingVotes(withAvatars));
        });
        painted = true;
        if (postsTokenRef.current !== token) return;
        const newList = listId !== shownListRef.current;
        shownListRef.current = listId;
        batch(() => {
            setPosts(overlayPendingVotes(early || textReady));
            setShownList(prev => (prev.id === listId && prev.read === wasRead ? prev : { id: listId, read: wasRead }));
            if (newList) setLayoutEpoch(e => e + 1);
            setLoading(false);
        });
    }, [api]);

    // Account resolved or changed (login, unlock, account switch, late
    // session restore): re-derive the viewer slice only — admin / joined /
    // role. Posts and members are identity-independent, so no refetch and no
    // masonry reset. The cards pick up the new `voter` through the cell
    // renderer (and the forceUpdate on loggedInUser in the page).
    useEffect(() => {
        if (communityName) refreshViewerState(communityName);
    }, [loggedInUser, communityName]); // eslint-disable-line react-hooks/exhaustive-deps

    const loadCommunity = useCallback(async (name, sortIndex) => {
        if (!name) { console.warn('[Community] No community name'); setLoading(false); return; }
        const myToken = ++loadTokenRef.current; // claim this load
        const myPostsToken = ++postsTokenRef.current; // …and its post list
        setLoading(true);
        // Cold entry: hold the reads until the api has initialized, or they
        // all come back empty and the page stays blank (see waitForApi).
        const api = await waitForApi(() => apiRef.current, () => loadTokenRef.current === myToken);
        if (loadTokenRef.current !== myToken) return; // superseded while waiting
        try {
            const sort = SORT_METHODS[sortIndex] || 'trending';
            // Three independent reads in parallel: community metadata, the
            // ranked-post page, and the portal account (header image).
            const [communityData, rawPosts, portalAccounts] = await Promise.all([
                api?.communities?.getCommunity(name) ?? null,
                readRankedPosts(api, sort, name),
                api?.accounts?.getAccounts([name], true) ?? [],
            ]);
            if (loadTokenRef.current !== myToken) return; // superseded by a newer load
            if (!communityData) {
                batch(() => {
                    setCommunity({ name, _name: name, title: name, about: '', description: '', image: '' });
                    setPosts([]); setShownList(LIST_NONE); setMembers([]); setRules([]); setLoading(false);
                });
                return;
            }
            const portalAcc = portalAccounts?.[0] ?? null;
            const communityObj = {
                ...communityData, name: communityData.title || communityData.name, _name: communityData.name,
                image: portalAcc?._profile?.profile_image || '', memberCount: communityData.subscribers || 0,
                postCount: (rawPosts || []).length,
                created: communityData.created_at
                    ? new Date(communityData.created_at + (communityData.created_at.includes('Z') ? '' : 'Z')).getTime() : 0,
            };
            // The other half of the editor's contract: EditCommunityDialog
            // writes this field as a markdown bullet list, older portals hold
            // whatever was typed into a free textarea, and parseRules reads
            // both (see utils/community-rules). The split() this replaces
            // stripped "1." and "1)" only — so a "- " list rendered with its
            // dashes showing, a "*" list with its asterisks, and every wrapped
            // line became a rule of its own. description_source is the stored
            // text; description is rendered HTML, which parseRules also copes
            // with for the nodes that return no source.
            const parsedRules = parseRules(communityData.description_source ?? communityData.description ?? '');

            // Cache raw team/admins so refreshViewerState (here and on session
            // events) can derive viewer state without refetching.
            communityMetaRef.current = { team: communityData.team || [], admins: communityData.admins || [] };

            // ── Paint the chrome immediately ───────────────────────────────
            // Header, sidebar and rules need only the metadata we already
            // hold — commit them now rather than after the enrichment
            // round-trips below, so the page frame appears as soon as the
            // first Promise.all resolves. Batched into one render.
            batch(() => {
                setCommunity(communityObj);
                setRules(parsedRules);
            });

            const rawTeam = Array.isArray(communityData.team) ? communityData.team : [];

            // ── Three enrichment branches, all in flight at once ───────────
            // Previously these ran as a serial waterfall (user resolution →
            // community-context → member enrichment → post enrichment) and
            // committed in a single setState at the very end, so the post
            // grid waited on member-avatar enrichment AND the context call.
            // Now each branch commits its own slice the moment it resolves.

            // 1) Posts — primary content, highest priority. Two-phase via
            //    commitPostsTwoPhase: text-ready cards one round-trip sooner,
            //    avatars patched in afterwards WITHOUT a masonry reset.
            //    Guarded by the posts token, which a sort switch landing
            //    mid-load claims too.
            //    A listing that could not be read leaves the rows of this
            //    very list on screen (a pull-to-refresh) as they are.
            const listId = name + '|' + sortIndex;
            const keepRows = rawPosts === ROWS_NOT_READ && shownListRef.current === listId
                && postsTokenRef.current === myPostsToken;
            if (keepRows) setLoading(false);
            const postsBranch = keepRows ? null : commitPostsTwoPhase(rawPosts, myPostsToken, listId);

            // 2) Members — independent of posts; backfills the sidebar list.
            const membersBranch = enrichMemberAccounts(
                rawTeam.map(t => ({ username: t[0], role: t[1], title: t[2] || '', name: t[0], image: '', joined: null })),
                api, portalAcc,
            ).then(m => { if (loadTokenRef.current === myToken) setMembers(m); });

            // 3) Viewer state — login / admin / joined / role, via the shared
            //    resolver (reads the communityMetaRef set just above).
            const viewerBranch = refreshViewerState(name);

            // Settle on all three without blocking the early setLoading(false)
            // the posts branch already fired.
            await Promise.allSettled([postsBranch, membersBranch, viewerBranch]);
        } catch (e) {
            console.error('[Community] Failed to load:', e);
            if (loadTokenRef.current !== myToken) return;
            // A sort switch that claimed the post list meanwhile keeps it.
            const ownsPosts = postsTokenRef.current === myPostsToken;
            batch(() => {
                setCommunity({ name, _name: name, title: name, description: '', image: '' });
                setMembers([]); setRules([]); setLoading(false);
                if (ownsPosts) { shownListRef.current = ''; setPosts([]); setShownList(LIST_NONE); setLayoutEpoch(e => e + 1); }
            });
        }
    }, [api, refreshViewerState, commitPostsTwoPhase]);

    const refetchPosts = useCallback(async (name, sortIndex) => {
        if (!name) return;
        // Claim the post list: an older refetch (or the first load's posts)
        // still in flight can no longer land over this one.
        const myPostsToken = ++postsTokenRef.current;
        const api = await waitForApi(() => apiRef.current, () => postsTokenRef.current === myPostsToken);
        if (!api?.communities || postsTokenRef.current !== myPostsToken) return;
        try {
            const listId = name + '|' + sortIndex;
            const rawPosts = await readRankedPosts(api, SORT_METHODS[sortIndex] || 'trending', name);
            if (postsTokenRef.current !== myPostsToken) return;
            // Could not be read, and the list on screen is this one (the
            // refresh after a publish, an edit, a delete, a promotion): its
            // rows stay as they are. A sort switch has no rows of its own to
            // keep and shows the empty, unread list.
            if (rawPosts === ROWS_NOT_READ && shownListRef.current === listId) return;
            // Two-phase like the first load: a sort switch paints its cards
            // one round-trip sooner instead of waiting on every author and
            // voter account first.
            await commitPostsTwoPhase(rawPosts, myPostsToken, listId);
        } catch (e) { console.error('[Community] Failed to refetch posts:', e); }
    }, [api, commitPostsTwoPhase]);

    // ── Refresh posts when a new blog post lands in this community ─────
    // A community blog post is a top-level comment whose parent_permlink
    // equals the community name (e.g. "portal-1"). The published event fires
    // after the broadcast succeeds, but the bridge's ranked-posts index can
    // lag a couple of seconds behind ingestion — refetchPosts is debounced so
    // the editor's typical `comment` + `comment_options` pair coalesces, and
    // the delay also gives the indexer a moment to catch up.
    //
    // We deliberately listen only for `post_published` here: replies to
    // community posts are visible inside BlogPostDialog, not on the
    // community's post list, so refetching on every reply would be wasteful.
    // Deletions of community posts are caught via `content_deleted` so the
    // disappearing card is reflected.
    useEffect(() => {
        if (!api?.on || !api?.off || !communityName) return;

        let refetchTimer = null;
        const schedule = () => {
            if (refetchTimer) clearTimeout(refetchTimer);
            refetchTimer = setTimeout(() => {
                refetchTimer = null;
                refetchPosts(communityName, sorting);
            }, 6000);
        };
        // Also for a promotion sent from this page (handlePostPromoted).
        schedulePostsRefetchRef.current = schedule;

        const onPostPublished = (payload) => {
            if (payload?.parentPermlink === communityName) schedule();
        };
        // We don't get a parent_permlink on delete events — refetch
        // unconditionally on a community we're currently viewing. Cheap given
        // the typical 20-row page size.
        const onContentDeleted = () => schedule();
        // Edits (api.broadcast.updateComment) change titles/tags/excerpts or
        // soft-delete a post. Scope the refetch to THIS community — exactly
        // like post_published above — so the page only refreshes for edits to
        // its own top-level posts, not for replies or posts edited elsewhere.
        // content_updated carries parent_permlink, and a community blog post's
        // parent_permlink equals the community name, so the same gate applies.
        const onContentUpdated = (payload) => {
            if (payload?.parentPermlink === communityName) schedule();
        };

        api.on('post_published', onPostPublished);
        api.on('content_deleted', onContentDeleted);
        api.on('content_updated', onContentUpdated);
        return () => {
            if (refetchTimer) clearTimeout(refetchTimer);
            if (schedulePostsRefetchRef.current === schedule) schedulePostsRefetchRef.current = null;
            api.off('post_published', onPostPublished);
            api.off('content_deleted', onContentDeleted);
            api.off('content_updated', onContentUpdated);
        };
    }, [api, communityName, sorting, refetchPosts]);

    const handleVoteChange = useCallback((permlink, voter, weight) => {
        setPosts(prev => prev.map(p => p.permlink === permlink ? applyVoteToPost(p, voter, weight) : p));
    }, []);

    // A promotion sent from this page (PromotePostDialog → onPromoted). The
    // dialog has recorded the burn (rememberPromotion), so the post's total
    // is known here before the indexer has it: restate the card — a new
    // object, so the memoized card repaints its "Promoted · …" line — and,
    // in the Promoted listing, read the list again once the indexer has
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
        if (SORT_METHODS[sortingRef.current] === 'promoted' && schedulePostsRefetchRef.current) {
            schedulePostsRefetchRef.current();
        }
    }, []);

    // 6 s chain refresh after a vote (useVoteSync): the re-read post's real
    // rshares and pending_payout_value replace the optimistic placeholder and
    // the estimated payout on the card. Community keeps no view cache, so the
    // state merge is all that's needed here.
    const onVoteSynced = useCallback(({ content }) => {
        setPosts(prev => mergeFreshVoteDataInto(prev, content));
    }, []);
    useVoteSync(api, onVoteSynced);

    // Patch a single post's stats in-place. Used for optimistic UI after
    // mutePost/unmutePost/pinPost/unpinPost broadcasts — the bridge won't
    // reflect the change until its background indexer catches up.
    const patchPostStats = useCallback((author, permlink, statsPatch) => {
        setPosts(prev => prev.map(p => {
            const pAuthor = (p.author && typeof p.author === 'object') ? (p.author.username || p.author.name) : p.author;
            if (p.permlink !== permlink || pAuthor !== author) return p;
            return { ...p, stats: { ...(p.stats || {}), ...statsPatch } };
        }));
    }, []);

    const toggleJoined = useCallback(async () => {
        if (!api?.communities || !communityName) return;

        // Read active user directly from the session manager rather than
        // trusting the React `loggedInUser` state — the state can lag behind
        // session_created events in race conditions (memo'd parents, effect
        // ordering, post-login navigation). The session manager is the
        // source of truth.
        const activeUser =
            api.sessionManager?.currentAccount ||
            (await api.sessionManager?.getActiveAccount?.()) ||
            null;

        if (!activeUser) {
            actions.trigger_snackbar(t("components.community.you_need_to_be_logged_in_to"));
            return;
        }

        // Lazily sync local state so the rest of the UI (header, role badges)
        // catches up if it was stale.
        if (activeUser !== loggedInUser) refreshActiveAccount();

        // Re-derive role from the latest member list — this matters when the
        // user just logged in and joined state hasn't been recomputed yet.
        const liveRole = userRole
            || (members?.find(m => m.username === activeUser)?.role || null);

        if (isJoined && ['owner', 'admin', 'mod'].includes(liveRole)) return 'confirm_leave';

        // Capture pre-flip value so the rollback path doesn't depend on stale closure
        // and the branching read isn't conflated with the optimistic state update.
        const wasJoined = isJoined;
        setIsJoined(!wasJoined);
        try {
            if (wasJoined) { await api.communities.unsubscribe(communityName); actions.trigger_snackbar(t("components.community.you_just_left_this_community")); }
            else { await api.communities.subscribe(communityName); actions.trigger_snackbar(t("components.community.welcome_in_this_community")); }
        } catch (e) {
            console.error('[Community] subscribe/unsubscribe failed:', e);
            setIsJoined(wasJoined);
            actions.trigger_snackbar(
                e?.code === 'NO_SESSION' ? t("components.community.you_need_to_be_logged_in_to") : t("components.community.could_not_update_membership_please_try_again")
            );
        }
    }, [api, communityName, loggedInUser, isJoined, userRole, members, refreshActiveAccount]);

    const confirmLeave = useCallback(async () => {
        if (!api?.communities || !communityName) return;
        setIsJoined(false);
        try { await api.communities.unsubscribe(communityName); actions.trigger_snackbar(t("components.community.you_just_left_this_community")); }
        catch (e) { console.error('[Community] unsubscribe failed:', e); setIsJoined(true); }
    }, [api, communityName]);

    // ── Seen mark (utils/portalSeen) ───────────────────────────────────
    // This portal's post list, in front of the reader, is what clears its
    // unseen badge in the drawer (MenuContent's Governance grid): the badge
    // counts the posts published since the portal's stamp, and the stamp is
    // taken here, for the account, once the list has painted.
    // Not stamped: a list still loading; a list under an open post
    // (/portal-N/@author/permlink — the reader came for that post; the stamp
    // follows when they close it onto the list); and a list in a tab that
    // isn't showing (a link opened in the background), until it is.
    // The stamp is the moment the list landed — or its newest post's
    // `created`, for a device clock running behind the chain's — and not the
    // moment the reader finally looks: what was published in between is not
    // in this list. A list is the same one while its newest post is, hence
    // the key. That also keeps the effect off `posts`, whose identity moves
    // with every vote and avatar patch: a newer post landing (a publish, a
    // pull to refresh) stamps again, those don't.
    const listHead = useMemo(() => {
        let head = 0;
        if (Array.isArray(posts)) for (const p of posts) { if (p && p.date > head) head = p.date; }
        return head;
    }, [posts]);
    const listStampRef = useRef({ key: '', at: 0 });
    useEffect(() => {
        if (!communityName || !loggedInUser || loading || isPostUrl(pathname)) return undefined;
        const key = communityName + '|' + listHead;
        if (listStampRef.current.key !== key) listStampRef.current = { key, at: Math.max(Date.now(), listHead) };
        const at = listStampRef.current.at;
        if (pageVisible()) { markPortalSeen(loggedInUser, communityName, at); return undefined; }
        const off = onPageVisibility((visible) => {
            if (!visible) return;
            off();
            markPortalSeen(loggedInUser, communityName, at);
        });
        return off;
    }, [communityName, loggedInUser, loading, listHead, pathname]);

    const reload = useCallback(() => loadCommunity(communityName, sorting), [communityName, sorting, loadCommunity]);

    // Pull-to-refresh: the portal's metadata, members, viewer state and the
    // post list for the current sort. Same list id → re-flowed in place.
    const refresh = useCallback(() => {
        refreshActiveAccount();
        return loadCommunity(communityName, sorting);
    }, [communityName, sorting, loadCommunity, refreshActiveAccount]);

    return {
        communityName, sorting, loading, community, posts, members, rules,
        isAdmin, isJoined, loggedInUser, userRole, layoutEpoch,
        // The list on screen is the portal's Promoted listing / was read /
        // is the one asked for last (false from a tab click or a switch of
        // portal until that list's own rows are committed).
        promotedListing: isPromotedListId(shownList.id), listRead: shownList.read,
        listCurrent: shownList.id !== '' && shownList.id === communityName + '|' + sorting,
        handleVoteChange, handlePostPromoted, patchPostStats, toggleJoined, confirmLeave, reload, refresh,
    };
};


// ╔══════════════════════════════════════════════════════════════════════╗
// ║  5. SUB-COMPONENTS                                                  ║
// ╚══════════════════════════════════════════════════════════════════════╝

// The desktop sidebar (community card, members, rules, its tabs). Its props
// — communityUIProps — are memoized and don't move with the scroll, but the
// page re-renders whenever a chrome flag flips (see COMMUNITY_CHROME_*), and
// the whole sidebar re-rendered with it — twice a second for as long as the
// reader scrolled, back when the page took the raw scroll numbers. memo
// stops that. useLanguage() keeps its text following a language switch on
// its own — it can't rely on incidental re-renders.
const CommunityInfoPanel = memo(function CommunityInfoPanel(props) {
    useLanguage();
    return <CommunityInfo {...props} />;
});

const LeaveConfirmDialog = memo(({ open, userRole, onCancel, onConfirm, dialogClass }) => {
        useLanguage();
        // One whole sentence per role: the article ("the owner", "an admin")
        // cannot be passed in as a word for the translator to place.
        const warning = userRole === 'owner'
            ? t("components.community.you_are_currently_the_owner_of_this_community")
            : userRole === 'admin'
                ? t("components.community.you_are_currently_an_admin_of_this_community")
                : t("components.community.you_are_currently_a_moderator_of_this_community");
        return (
            <Dialog open={open} keepMounted={false} PaperProps={{ classes: { root: dialogClass } }}
                    onClose={onCancel} maxWidth="xs" fullWidth
                    aria-labelledby="leave-dialog-title" aria-describedby="leave-dialog-desc">
                <DialogTitle id="leave-dialog-title">{t("components.community.do_you_really_want_to_leave_this")}</DialogTitle>
                <DialogContent>
                    <DialogContentText id="leave-dialog-desc">
                        {warning}
                    </DialogContentText>
                </DialogContent>
                <DialogActions>
                    <Button onClick={onCancel} color="primary">{t("words.cancel")}</Button>
                    <Button onClick={onConfirm} color="primary" variant="contained" autoFocus>{t("components.community.leave")}</Button>
                </DialogActions>
            </Dialog>
        );
    }, (prev, next) =>
        // Full shallow equality over every prop — correct and never stale. With
        // the parent now passing a stable onCancel/onConfirm, this lets the dialog
        // skip re-renders on unrelated parent renders (scroll, vote, tab changes)
        // and re-render only when open / userRole actually move.
        prev.open === next.open &&
        prev.userRole === next.userRole &&
        prev.onCancel === next.onCancel &&
        prev.onConfirm === next.onConfirm &&
        prev.dialogClass === next.dialogClass,
);


// ── Moderation reason dialog ───────────────────────────────────────────────
// Mirrors TextEditorDialog's LinkDialog: a small dark Dialog with labelled
// inputs and Cancel / confirm actions. Used for flagPost / mutePost /
// unmutePost which all take a free-text `notes` field on the custom_json op.
// Texts are tk() descriptors, resolved with tx() in the dialog's render.
const MOD_OP_COPY = {
    flagPost:    { title: tk("components.community.flag_this_post"),   desc: tk("components.community.flag_this_post_for_moderator_review_your_reason"), confirm: tk("components.community.flag"),   confirmColor: '#fff' },
    mutePost:    { title: tk("components.community.mute_this_post"),   desc: tk("components.community.muted_posts_are_hidden_from_the_community_feed"), confirm: tk("components.community.mute"),   confirmColor: '#fff' },
    unmutePost:  { title: tk("components.community.unmute_this_post"), desc: tk("components.community.restore_this_post_in_the_community_feed_you"), confirm: tk("components.community.unmute"), confirmColor: '#fff' },
};
const MOD_OP_FALLBACK = { title: tk("components.community.moderation"), desc: '', confirm: tk("words.confirm"), confirmColor: '#fff' };

const ModerationReasonDialog = memo(({
                                         classes,
                                         open,
                                         op,
                                         author,
                                         permlink,
                                         notes,
                                         onNotesChange,
                                         onCancel,
                                         onConfirm,
                                         submitting,
                                     }) => {
        useLanguage();
        const copy = MOD_OP_COPY[op] || MOD_OP_FALLBACK;
        const confirmTextColor = copy.confirmColor === '#fff' ? '#000' : '#fff';
        return (
            <Dialog
                PaperProps={{ classes: { root: classes.darkDialog } }}
                open={open}
                maxWidth="xs"
                fullWidth
                onClose={onCancel}
                aria-labelledby="moderation-dialog-title"
            >
                <DialogContent className={classes.darkDialogContent}>
                    <Typography variant="h6" gutterBottom id="moderation-dialog-title">
                        {tx(copy.title)}
                    </Typography>
                    {author && permlink && (
                        <Typography
                            variant="body2"
                            style={{ color: "rgba(255,255,255,0.6)", marginBottom: 12, wordBreak: "break-all" }}
                        >
                            @{author} / {permlink}
                        </Typography>
                    )}
                    <Typography variant="body2" style={{ color: "rgba(255,255,255,0.8)", marginBottom: 16 }}>
                        {tx(copy.desc)}
                    </Typography>
                    <TextField
                        className={classes.darkInput}
                        variant="outlined"
                        label={t("components.community.reason_optional")}
                        placeholder={op === 'mutePost' ? t("components.community.spam") : ''}
                        value={notes}
                        onChange={onNotesChange}
                        fullWidth
                        multiline
                        minRows={2}
                        maxRows={4}
                        autoFocus
                        disabled={submitting}
                    />
                </DialogContent>
                <DialogActions className={classes.darkDialogActions}>
                    <Button onClick={onCancel} disabled={submitting} style={{ color: "#ccc" }}>
                        {t("words.cancel")}
                    </Button>
                    <Button
                        variant="contained"
                        onClick={onConfirm}
                        disabled={submitting}
                        style={{ backgroundColor: copy.confirmColor, color: confirmTextColor }}
                    >
                        {submitting ? '…' : tx(copy.confirm)}
                    </Button>
                </DialogActions>
            </Dialog>
        );
    }, (prev, next) =>
        // Full shallow equality. onNotesChange/onCancel are stable ([] deps) and
        // onConfirm tracks modDialog, so any real change to the dialog's data
        // moves a value prop here too — letting it skip re-renders on unrelated
        // parent renders (scroll, votes, tab changes).
        prev.classes === next.classes &&
        prev.open === next.open &&
        prev.op === next.op &&
        prev.author === next.author &&
        prev.permlink === next.permlink &&
        prev.notes === next.notes &&
        prev.submitting === next.submitting &&
        prev.onNotesChange === next.onNotesChange &&
        prev.onCancel === next.onCancel &&
        prev.onConfirm === next.onConfirm,
);


// ╔══════════════════════════════════════════════════════════════════════╗
// ║  6. MAIN COMPONENT                                                  ║
// ╚══════════════════════════════════════════════════════════════════════╝

const Community = ({ classes, settings, pathname, api }) => {
    const { windowWidth, windowHeight, isMobile, overscanByPixels, artworkAheadPx } = useWindowDimensions();

    const {
        communityName, sorting, community, posts: loadedPosts, members, rules,
        isAdmin, isJoined, loggedInUser, userRole, layoutEpoch,
        promotedListing, listRead, listCurrent,
        handleVoteChange, handlePostPromoted, patchPostStats, toggleJoined, confirmLeave, reload, refresh,
    } = useCommunityData(api, pathname);
    // For the layout key below, which is created once.
    const promotedListingRef = useRef(promotedListing);
    promotedListingRef.current = promotedListing;

    // Delete animation (useCellExit): `exitingKeys` makes the masonry scale
    // the leaving card down and fade it out; `exitedKeys` keeps it out of
    // the list afterwards — the 6 s refetch drops it for good, and a refetch
    // landing before the bridge has caught up must not bring it back. Every
    // consumer below (grid, navigation, counts) reads `posts`, the list
    // without them.
    const { exitingKeys, exitedKeys, exitCell } = useCellExit();
    const posts = useMemo(
        () => (exitedKeys.size ? (loadedPosts || []).filter((p) => !exitedKeys.has(p.id)) : loadedPosts),
        [loadedPosts, exitedKeys]
    );

    const grid = useCommunityGrid({ windowWidth, windowHeight, isMobile, overscanByPixels, artworkAheadPx });

    // ── Community picture viewer ───────────────────────────────────────
    // Click on the community picture (CommunityHeader / CommunityInfo call
    // `onOpenPicture` with the click event) → "#picture" is pushed, the
    // picture hero-animates out of its element into PictureDialog, rendered
    // with the current renderer like an artwork; closing flies it back and
    // pops the entry. A deep-linked "/portal-N#picture" opens it once the
    // community image is known. Declared BEFORE usePostNavigation so its
    // open flag can suspend the feed's Enter/arrow shortcuts. Mounted lazily
    // on first open, kept mounted afterwards, chunk warmed on idle.
    const pictureNav = usePictureDialog(community?.image || '', { heroDelay: isMobile ? 0 : FAB_AWAY_MS + 30 });
    const [pictureDialogMounted, setPictureDialogMounted] = useState(false);
    useEffect(() => {
        if (pictureNav.open) setPictureDialogMounted(true);
    }, [pictureNav.open]);
    useEffect(() => {
        if (pictureDialogMounted) return;
        const id = idle(() => { loadPictureDialog().catch(() => {}); });
        return () => cancelIdle(id);
    }, [pictureDialogMounted]);
    // The write FAB steps aside for the whole viewer session — out before
    // the picture takes off (the dialog waits for it), still out while the
    // picture flies back and lands, back once the dialog has faded out.
    const [fabAway, setFabAway] = useState(false);
    useEffect(() => {
        if (pictureNav.open) { setFabAway(true); return undefined; }
        const t = setTimeout(() => setFabAway(false), FAB_RETURN_DELAY_MS);
        return () => clearTimeout(t);
    }, [pictureNav.open]);

    const postNav = usePostNavigation({
        api, posts, scrollToIndex: grid.scrollToIndex, setSelectedPostIndex: grid.setSelectedPostIndex,
        fallbackUrl: buildCommunityUrl(communityName, SORT_METHODS[sorting] || 'created'),
        keyboardSuspended: pictureNav.open,
    });

    const { dialogs, openDialog, closeDialog } = useDialogManager();

    // ── Local UI state ─────────────────────────────────────────────────
    const [mobileCardExpanded, setMobileCardExpanded] = useState(false);
    const [menuCardXY, setMenuCardXY] = useState([]);
    const [menuCardData, setMenuCardData] = useState({});
    const [tabValue, setTabValue] = useState(1);
    const [editorOpen, setEditorOpen] = useState(() => parseCommunityPathname(pathname).editor);
    // Edit-content mode: {author, permlink} of the post the editor is
    // updating, or null when writing a new post. Opening for an edit never
    // pushes the /editor URL, so the URL sync below must not slam the
    // dialog shut — the ref mirrors the state for the stable callbacks.
    const [editorTarget, setEditorTarget] = useState(null);
    const editorTargetRef = useRef(null);
    editorTargetRef.current = editorTarget;

    // ── Sync URL → editor state ────────────────────────────────────────
    useEffect(() => {
        const p = parseCommunityPathname(pathname);
        if (p.editor && !editorOpen) setEditorOpen(true);
        else if (!p.editor && editorOpen && !editorTargetRef.current) setEditorOpen(false);
    }, [pathname]);

    useEffect(() => {
        if (grid.shouldCollapseMobileCard) setMobileCardExpanded(false);
    }, [grid.shouldCollapseMobileCard]);

    // Full masonry reset when another list replaces the one on screen
    // (another community, another sort, the first load): its cards share
    // nothing with the previous ones, so the new list lays out from scratch.
    // A refetch of the same list — after a publish, an edit or a delete — is
    // re-flowed in place by MasonryExtended instead: only the cards past the
    // first change move, and nothing already measured is measured again. A
    // layout effect (as FeedPersonal's re-pack): the flush lands before the
    // commit paints, so a new list never shows a frame drawn on the previous
    // list's heights. Layout effects run before every passive effect, so it
    // still precedes the lighter [posts] forceUpdate below.
    useLayoutEffect(() => {
        grid.resetMasonry();
    }, [layoutEpoch]); // eslint-disable-line react-hooks/exhaustive-deps

    // A different community in this same mounted page (Index reconciles
    // same-name pages in place — a portal link from inside a post, say):
    // start it at the top. Its posts used to re-pack under the previous
    // community's scroll offset, landing the reader mid-list — or, with a
    // shorter list, at whatever bottom the clamped offset came to rest on.
    // A jump, not the container's smooth glide: a glide would travel up
    // through the outgoing community's cards (see useMasonryGrid).
    const shownCommunityRef = useRef(communityName);
    useEffect(() => {
        if (shownCommunityRef.current === communityName) return;
        shownCommunityRef.current = communityName;
        grid.scrollTo(0, 'instant');
    }, [communityName]); // eslint-disable-line react-hooks/exhaustive-deps

    // Force masonry to re-render when posts arrive or change — and when the
    // account resolves or changes, so every mounted card gets the new voter.
    // @pixagram/virtualized's Masonry doesn't auto-update when cellCount changes.
    useEffect(() => {
        const masonry = grid.masonryRef.current;
        if (masonry) masonry.forceUpdate();
    }, [posts, loggedInUser]);

    // Pull-to-refresh at the top of the post list (touch drag / wheel past
    // top). Off while a viewer, the picture or the editor is on top.
    const getScrollContainer = useCallback(
        () => (grid.masonryRef.current && grid.masonryRef.current._scrollingContainer) || null,
        [grid.masonryRef]
    );
    usePullToRefresh({
        getContainer: getScrollContainer,
        onRefresh: refresh,
        enabled: !postNav.artworkOpen && !pictureNav.open && !editorOpen,
    });

    const locales = settings._selected_locales_code;

    // The portal this page displays, handed to the cards ("… in Portal's
    // Name") and to BlogPostDialog. The feed's posts all live here, and a
    // deep-linked post (fetchOrphanPost → get_content) carries no community
    // title of its own, so this is how its proper name reaches the dialog.
    // Memoized on the two strings: PaperCardBlog compares the prop by
    // identity, and `community` is replaced wholesale on every load.
    const portal = useMemo(() => {
        const name = community?._name || '';
        return name ? { name, title: community?.name || name } : null;
    }, [community?._name, community?.name]);

    // ── Callbacks ──────────────────────────────────────────────────────
    const handleSortingChange = useCallback((e, value) => {
        // replace (not push) so mobile back doesn't walk through every sort
        // tab the user tapped. The pathname-change effect above observes the
        // new URL via parseCommunityPathname and calls refetchPosts itself.
        // No name means this component is mounted on a URL that is not a
        // community page (the feed owns /created/, /hot/ …). Rewriting the URL
        // from here would clobber the route the user is actually on.
        //
        // Every tab click starts at the top — a new sort as well as the
        // current one, like the feed's tabs. The new sort's list used to
        // re-pack under the old scroll offset: the reader landed mid-list
        // (or on a clamped bottom) of a listing they had just opened. A new
        // sort jumps (the list is about to be replaced; gliding up through
        // it is wasted motion and wasted card renders); the current one
        // keeps the smooth glide back to its top.
        grid.scrollTo(0, sorting !== value ? 'instant' : undefined);
        if (sorting !== value && communityName) HISTORY.replace(buildCommunityUrl(communityName, SORT_METHODS[value] || 'trending'));
        // grid.scrollTo is a stable callback; depending on it instead of the
        // whole grid object (whose identity changes with every chrome flip)
        // keeps SortingTabs' onSortingChange prop from churning while
        // scrolling — the same narrowing Feed applies to its tab handler.
    }, [sorting, communityName, grid.scrollTo]);

    // One address per sort tab — the one handleSortingChange writes — for
    // SortingTabs to print as that tab's href (utils/link), so a sort opens in
    // another tab on a Ctrl/Cmd+click, the middle button or the browser's
    // menu. A sort the router cannot load on its own gets none and stays a
    // plain tab — none is in that case any more: the fourth used to be
    // "votes", which the community route (PAGE_ROUTES) never listed.
    const sortTabHrefs = useMemo(() => SORT_METHODS.map((sort) => {
        if (!communityName) return null;
        const url = buildCommunityUrl(communityName, sort);
        return isRoutablePath(url) ? url : null;
    }), [communityName]);

    const handleTabChange = useCallback((e, value) => setTabValue(value), []);

    const handleToggleJoined = useCallback(async () => {
        if ((await toggleJoined()) === 'confirm_leave') openDialog('leaveConfirm');
    }, [toggleJoined, openDialog]);

    const handleLeaveConfirm = useCallback(async () => {
        closeDialog('leaveConfirm'); await confirmLeave();
    }, [confirmLeave, closeDialog]);

    // Stable so LeaveConfirmDialog's memo can bail — an inline arrow here
    // would change identity every render and defeat the comparator.
    const handleLeaveCancel = useCallback(() => closeDialog('leaveConfirm'), [closeDialog]);

    const handleTextEditor = useCallback(() => {
        setEditorTarget(null); // new post — never reuse a stale edit target
        const sort = SORT_METHODS[sorting] || 'created';
        if (communityName) HISTORY.push(buildCommunityUrl(communityName, sort, true));
        setEditorOpen(true);
    }, [communityName, sorting]);

    const handleTextEditorClose = useCallback(() => {
        setEditorOpen(false);
        if (editorTargetRef.current) {
            // Edit mode never pushed the /editor URL — just drop the target.
            setEditorTarget(null);
            return;
        }
        HISTORY.back();
    }, []);

    // Warm the text-editor chunk during idle time, but only for a logged-in
    // user — the only one who can post here — so the first open hydrates
    // instantly. Logged-out visitors never fetch it, preserving the lazy
    // default. Skipped when the editor is already open (cold-entry
    // /<community>/<sort>/editor), since React.lazy is loading it anyway.
    useEffect(() => {
        if (editorOpen || !loggedInUser) return;
        const id = idle(() => { loadTextEditorDialog().catch(() => {}); });
        return () => cancelIdle(id);
    }, [editorOpen, loggedInUser]);
    const toggleMobileCard = useCallback(() => setMobileCardExpanded(prev => !prev), []);
    const closeMobileCard = useCallback(() => setMobileCardExpanded(false), []);

    const openCardMenu = useCallback((event, data) => {
        setMenuCardXY(Int32Array.of(event.x - 24, event.y - 24)); setMenuCardData(data);
    }, []);
    const closeCardMenu = useCallback(() => {
        setMenuCardXY(Int32Array.of(0, 0)); setMenuCardData({});
    }, []);

    // ── Delete animation ───────────────────────────────────────────────
    // A post deleted while this page is up — from the card menu's dialog,
    // or anywhere else that broadcasts it (content_deleted, or a
    // content_updated carrying the `deleted` flag) — scales down and fades
    // out on the grid, then leaves the list, and the cards past it glide
    // into its place. The refetch scheduled for the same event confirms it
    // later without moving anything.
    const postsNowRef = useRef(posts);
    postsNowRef.current = posts;
    const exitPost = useCallback((post) => {
        if (post && post.id != null) exitCell(post.id, null, DELETE_EXIT_DELAY_MS);
    }, [exitCell]);
    useEffect(() => {
        if (!api?.on || !api?.off) return;
        const exitByRef = (payload) => {
            if (!payload?.permlink) return;
            exitPost((postsNowRef.current || []).find((p) => !!p && p.permlink === payload.permlink
                && ((p.author && typeof p.author === 'object') ? p.author.username : p.author) === payload.author));
        };
        const onContentDeleted = (payload) => exitByRef(payload);
        const onContentUpdated = (payload) => {
            if (payload?.jsonMetadata?.deleted === true) exitByRef(payload);
        };
        api.on('content_deleted', onContentDeleted);
        api.on('content_updated', onContentUpdated);
        return () => {
            api.off('content_deleted', onContentDeleted);
            api.off('content_updated', onContentUpdated);
        };
    }, [api, exitPost]);

    // ── Own-post management (card menu → page-level dialogs) ───────────
    const [editPostData, setEditPostData] = useState(null);
    const [deletePostData, setDeletePostData] = useState(null);
    // The post the delete dialog was opened for, kept past the dialog's
    // close for a success callback that arrives after it.
    const deleteTargetRef = useRef(null);
    const onEditPost = useCallback((data) => { setEditPostData(data); }, []);
    const onDeletePost = useCallback((data) => { deleteTargetRef.current = data; setDeletePostData(data); }, []);
    const closeEditPost = useCallback(() => { setEditPostData(null); }, []);
    const closeDeletePost = useCallback(() => { setDeletePostData(null); }, []);
    // "Edit Content" reuses the community's lazy TextEditorDialog in edit
    // mode — no URL push, the close handler knows the difference.
    const onEditContent = useCallback((data) => {
        const author = (data?.author && typeof data.author === 'object')
            ? (data.author.username || data.author.name || '')
            : (data?.author || '');
        if (!author || !data?.permlink) return;
        setEditorTarget({ author, permlink: data.permlink });
        setEditorOpen(true);
    }, []);
    // Broadcasts emit content_updated → the listener above refetches posts.
    const handlePostEdited = useCallback(() => {}, []);
    // The broadcast's content event usually starts the exit first; this
    // covers a delete that reports success without one. It runs once either
    // way (useCellExit ignores a key it already has).
    const handlePostDeleted = useCallback((deleted) => {
        exitPost(deleted && deleted.id != null ? deleted : deleteTargetRef.current);
    }, [exitPost]);
    const handleEditorUpdated = useCallback(() => {}, []);

    // ── Promote (card menu → page-level dialog) ────────────────────────
    // "Promote" on a post's menu opens PromotePostDialog, which owns the
    // amount, the checks and the broadcast. Mounted on first use and kept;
    // the post stays in state past the close, so the dialog fades out on
    // what it was showing.
    const [promotePost, setPromotePost] = useState(PROMOTE_CLOSED);
    const onPromotePost = useCallback((data) => { setPromotePost({ open: true, data }); }, []);
    const closePromotePost = useCallback(() => { setPromotePost((s) => (s.open ? { open: false, data: s.data } : s)); }, []);

    // Mount the (now-lazy) post viewer on first open and keep it mounted so
    // close/reopen and in-dialog next/prev stay instant. On a deep-link entry
    // (cold-entry community-post URL) artworkOpen flips true on the first
    // effects pass, so this mounts on the first commit while the orphan fetch
    // runs in parallel — the Suspense backdrop covers the chunk fetch.
    const [blogDialogMounted, setBlogDialogMounted] = useState(false);
    useEffect(() => {
        if (postNav.artworkOpen) setBlogDialogMounted(true);
    }, [postNav.artworkOpen]);

    // Warm the post-viewer chunk on idle for EVERYONE (anyone can open a
    // post), so the open-from-card transition isn't gated on a cold chunk
    // fetch. Skipped once mounted (React.lazy is fetching it anyway).
    useEffect(() => {
        if (blogDialogMounted) return;
        const id = idle(() => { loadBlogPostDialog().catch(() => {}); });
        return () => cancelIdle(id);
    }, [blogDialogMounted]);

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

    // ── Moderation (flag / mute / unmute / pin / unpin) ────────────────
    // PaperCardMenuOption fires onModerate(op, ctx). Pin/unpin broadcast
    // immediately; flag/mute/unmute open ModerationReasonDialog first to
    // collect a free-text `notes` field (matching the custom_json op spec).
    const [modDialog, setModDialog] = useState({
        open: false, op: null, community: '', author: '', permlink: '', notes: '', submitting: false,
    });

    const runModBroadcast = useCallback(async (op, ctx, notes = '') => {
        if (!api?.communities) return;
        try {
            switch (op) {
                case 'flagPost':
                    await api.communities.flagPost(ctx.community, ctx.author, ctx.permlink, notes);
                    actions.trigger_snackbar(t("components.community.post_flagged_for_review"));
                    break;
                case 'mutePost':
                    await api.communities.mutePost(ctx.community, ctx.author, ctx.permlink, notes);
                    patchPostStats(ctx.author, ctx.permlink, { gray: true, hide: true, mute_reason: notes || '' });
                    actions.trigger_snackbar(t("components.community.post_muted"));
                    break;
                case 'unmutePost':
                    await api.communities.unmutePost(ctx.community, ctx.author, ctx.permlink, notes);
                    patchPostStats(ctx.author, ctx.permlink, { gray: false, hide: false, mute_reason: '' });
                    actions.trigger_snackbar(t("components.community.post_unmuted"));
                    break;
                case 'pinPost':
                    await api.communities.pinPost(ctx.community, ctx.author, ctx.permlink);
                    patchPostStats(ctx.author, ctx.permlink, { is_pinned: true });
                    actions.trigger_snackbar(t("components.community.post_pinned"));
                    break;
                case 'unpinPost':
                    await api.communities.unpinPost(ctx.community, ctx.author, ctx.permlink);
                    patchPostStats(ctx.author, ctx.permlink, { is_pinned: false });
                    actions.trigger_snackbar(t("components.community.post_unpinned"));
                    break;
                default:
                    console.warn('[Community] Unknown moderation op:', op);
                    return;
            }
        } catch (e) {
            console.warn(`[Community] ${op} failed:`, e?.message || e);
            actions.trigger_snackbar(t("components.community.failed", {
                value: e?.message || t("components.create_account_dialog.unknown_error")
            }));
        }
    }, [api, patchPostStats]);

    const handleModerate = useCallback((op, ctx) => {
        // Pin / unpin: no notes field in the op, fire immediately.
        if (op === 'pinPost' || op === 'unpinPost') {
            runModBroadcast(op, ctx);
            return;
        }
        // Flag / mute / unmute: open the reason dialog.
        setModDialog({
            open: true, op, community: ctx.community, author: ctx.author,
            permlink: ctx.permlink, notes: '', submitting: false,
        });
    }, [runModBroadcast]);

    const handleModNotesChange = useCallback((e) => {
        const value = e?.target?.value ?? '';
        setModDialog(prev => ({ ...prev, notes: value }));
    }, []);

    const handleModCancel = useCallback(() => {
        setModDialog(prev => ({ ...prev, open: false, submitting: false }));
    }, []);

    const handleModConfirm = useCallback(async () => {
        setModDialog(prev => ({ ...prev, submitting: true }));
        const { op, community: cName, author, permlink, notes } = modDialog;
        await runModBroadcast(op, { community: cName, author, permlink }, notes.trim());
        setModDialog(prev => ({ ...prev, open: false, submitting: false }));
    }, [modDialog, runModBroadcast]);


    const onVoteChange = useCallback((permlink, voter, weight) => {
        handleVoteChange(permlink, voter, weight);
    }, [handleVoteChange]);

    // The edit may have renamed the portal: this page refetches it (reload),
    // and the cached title other pages' cards use is dropped so they do too.
    const handleEditCommunityClose = useCallback(() => {
        closeDialog('editCommunity'); forgetPortalTitle(communityName); reload();
    }, [closeDialog, reload, communityName]);
    const handleAddSomeoneSave = useCallback(() => { closeDialog('addSomeone'); reload(); }, [closeDialog, reload]);
    // Stable onClose for the two dialogs below: the previous inline
    // `() => closeDialog('…')` lambdas re-created a closure per render
    // (scroll ticks included), churning both dialogs' props for nothing.
    const handleAddSomeoneClose = useCallback(() => closeDialog('addSomeone'), [closeDialog]);
    const handleMembersListClose = useCallback(() => closeDialog('membersList'), [closeDialog]);

    // ── Cell renderer ──────────────────────────────────────────────────
    // Depend on the SPECIFIC grid fields the renderer reads, not the whole
    // `grid` object: the page rebuilds it on every render — every chrome
    // flip, and every scroll tick back when scrollTop/scrollY lived in it —
    // which used to re-create this renderer and hand MasonryExtended a new
    // cellRenderer prop each time. The fields below are all referentially
    // stable between layout changes.
    const {
        columnCount, columnWidth, trackElementPosition, cellMeasurerCache,
        selectedPostIndex, postListHeight,
    } = grid;
    const { openPost, openPostComments } = postNav;

    // The Masonry `keyMapper` (`index => posts[index]?.id`) was an inline
    // lambda — a fresh prop on every Community render, which alone fails
    // MasonryExtended's shallow prop compare. It now reads the list through a
    // ref refreshed during render (before the Masonry vnode is created), so
    // it is created once and never goes stale.
    const postsForKeysRef = useRef(posts);
    postsForKeysRef.current = posts;
    const masonryKeyMapper = useCallback((index) => postsForKeysRef.current?.[index]?.id, []);
    // What each card's height depends on (paperCardBlogLayoutKey: cover,
    // title, excerpt): an edit that changes it gets the card re-measured in
    // place and the cards past it re-flowed. Same ref as the key-mapper. In
    // the Promoted listing a card also has its "Promoted · …" line (the
    // same flag the card is handed).
    const masonryLayoutKey = useCallback((index) => paperCardBlogLayoutKey(postsForKeysRef.current?.[index], promotedListingRef.current), []);
    const cellRenderer = useCallback((data) => {
        const { index, key, parent, style, top: placedTop } = data;
        const item = posts[index | 0];
        if (!item) return null;

        const columnIndex = index % columnCount;
        const rowIndex = (index - columnIndex) / columnCount;
        style.width = columnWidth;

        // Where the cell sits: the Masonry's `top` param (under useTransform
        // the style's `top` is 0 and the position is a transform). NaN on the
        // measurement pass — ignored by the tracker, "not visible" below.
        // `style.top` is the fallback for a Masonry build without the param.
        const top = placedTop !== undefined ? +placedTop : +style.top;
        trackElementPosition(index, top, +style.height, rowIndex, columnIndex);

        // Artwork band — the card draws its artwork once it comes within
        // `artworkAheadPx` of the viewport, on either side (sticky: once
        // drawn, a card stays drawn). Shared with the feeds and Profile and
        // sized by useWindowDimensions against the Masonry's mount window.
        // Viewport height comes from the scroll container (`parent` is the
        // Masonry instance): the previous band was derived from
        // rootDimensions, but this page's root is a 0-height absolute
        // wrapper — the shared grid hook measures its width only — so the
        // band collapsed to the viewport's top edge and a card only turned
        // `visible` once it had been scrolled past.
        const container = parent._scrollingContainer;
        const st = container ? container.scrollTop : 0;
        const viewH = container ? container.clientHeight : postListHeight;
        const bottom = top + (+style.height);
        const visible = artworkAheadPx + bottom > st && top < st + viewH + artworkAheadPx;
        cellMeasurerCache.visible_ids[item.id] = visible || (cellMeasurerCache.visible_ids[item.id] || false);

        // Muted-by-mods styling: everyone sees a grayscale+dim filter on the
        // card; hover restores the full card (defined in PaperCardBlog's
        // `cardMuted` class). This preserves moderation state at a glance
        // while letting any viewer still read the content on demand.
        const stats = item.stats || {};
        const isMuted = Boolean(stats.hide || stats.gray);

        return (
            <CellMeasurer cache={cellMeasurerCache} index={index} key={key} parent={parent}>
                <PaperCardBlog
                    onOpen={openPost} onCommentsClick={openPostComments}
                    hrefOf={buildPostUrl}
                    locales={locales} data={item}
                    onMenuClick={openCardMenu}
                    selected={selectedPostIndex === index}
                    visible={cellMeasurerCache.visible_ids[item.id]}
                    column_width={columnWidth} id={item.id} key={item.id}
                    rowIndex={rowIndex} columnIndex={columnIndex} style={style}
                    api={api} voter={loggedInUser} onVoteChange={onVoteChange}
                    muted={isMuted}
                    portal={portal}
                    showPromoted={promotedListing}
                />
            </CellMeasurer>
        );
    }, [posts, columnCount, columnWidth, trackElementPosition, cellMeasurerCache,
        selectedPostIndex, postListHeight, artworkAheadPx, openPost, openPostComments,
        locales, openCardMenu, api, loggedInUser, onVoteChange, portal, promotedListing]);

    // ── Shared props for header/info ───────────────────────────────────
    // Keyed on the posts COUNT, not the array identity: header and sidebar
    // only display the count, but every vote and the phase-2 avatar patch
    // mint a new `posts` array, which used to rebuild this object (and its
    // inline handlers) and re-render CommunityHeader/CommunityInfo for a
    // number that hadn't changed.
    const postsCount = posts?.length;
    const communityUIProps = useMemo(() => ({
        community, members, rules, postsCount, joined: isJoined,
        tabValue, timeAgo, isAdmin,
        onToggleJoined: handleToggleJoined, onViewMembers: () => openDialog('membersList'),
        onTabChange: handleTabChange, onTextEditor: handleTextEditor,
        onEditCommunity: () => openDialog('editCommunity'), onAddSomeone: () => openDialog('addSomeone'),
        // Community picture click → PictureDialog. Pass the click event
        // itself (its currentTarget is the element the picture flies out of).
        onOpenPicture: pictureNav.openPicture,
        classes,
        // fabAway (the write FAB stepping aside for the picture's flight) is
        // handed to the sidebar alone, below: it flips as the viewer opens,
        // and in here it rebuilt this whole object — inline handlers
        // included — so the mobile card re-rendered on the picture's first
        // frame for a prop it never reads.
    }), [community, members, rules, postsCount, isJoined, tabValue, isAdmin,
        handleToggleJoined, handleTabChange, handleTextEditor, classes, openDialog, pictureNav.openPicture]);

    // ── Render ─────────────────────────────────────────────────────────
    return (
        <React.Fragment>
            <div className={classes.root}>
                {isMobile && (
                    <CommunityHeader {...communityUIProps}
                                     mobileCardExpanded={mobileCardExpanded}
                                     hidden={grid.headerHidden} height={windowHeight}
                                     onToggleMobileCard={toggleMobileCard} onCloseMobileCard={closeMobileCard}
                    />
                )}
                <div className={classes.viewRight}>
                    <SortingTabs sorting={sorting} onSortingChange={handleSortingChange}
                                 hrefs={sortTabHrefs}
                                 mainTabClass={classes.mainTab} lessThan960w={isMobile}
                                 hidden={grid.tabsHidden}
                    />
                    {/* The portal's Promoted listing, read and empty: nobody
                        is burning PXS for one of its posts right now. Says
                        so, and where promoting starts. Not while another
                        list is on its way (listCurrent): the tab, or the
                        portal, has moved on. */}
                    {promotedListing && listRead && listCurrent && (posts || []).length === 0 && <PromotedEmptyState />}
                </div>
                {!isMobile && <CommunityInfoPanel {...communityUIProps} fabAway={fabAway} />}
            </div>

            <div style={{ position: "absolute" }} ref={grid.setRootElement}>
                <div className={classes.viewRight} />
                <div className={classes.masonry} key="posts">
                    <MasonryExtended
                        key="masonry-extended-blog-posts"
                        scrollingResetTimeInterval={grid.scrollingResetTimeInterval}
                        cellCount={(posts || []).length | 0} items={posts}
                        keyMapper={masonryKeyMapper}
                        cellLayoutKey={masonryLayoutKey}
                        exitingKeys={exitingKeys}
                        onRelayout={grid.onRelayout}
                        cellMeasurerCache={grid.cellMeasurerCache}
                        cellPositioner={grid.cellPositioner}
                        cellRenderer={cellRenderer}
                        overscanByPixels={grid.overscanByPixels}
                        ref={grid.setMasonryElement}
                        width={grid.pageWidth} height={grid.postListHeight}
                    />
                </div>
            </div>

            <PaperCardMenuOption
                xy={menuCardXY} data={menuCardData} onClose={closeCardMenu}
                api={api} onModerate={handleModerate}
                viewer={loggedInUser} viewerRole={userRole}
                onEditPost={onEditPost} onEditContent={onEditContent} onDeletePost={onDeletePost}
                onPromotePost={onPromotePost}
            />

            {/* The one author hover card for every blog card on this page —
                the cards' <ProfileHoverAnchor>s only carry listeners. Renders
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

            <ModerationReasonDialog
                classes={classes}
                open={modDialog.open}
                op={modDialog.op}
                author={modDialog.author}
                permlink={modDialog.permlink}
                notes={modDialog.notes}
                submitting={modDialog.submitting}
                onNotesChange={handleModNotesChange}
                onCancel={handleModCancel}
                onConfirm={handleModConfirm}
            />

            {blogDialogMounted && (
                <React.Suspense fallback={DIALOG_FALLBACK}>
                    <LazyBlogPostDialog
                        data={postNav.currentPost} open={postNav.artworkOpen}
                        locales={locales} api={api} account={loggedInUser}
                        onVoteChange={onVoteChange} onClose={postNav.closePost}
                        onPrevious={postNav.previousPost} onNext={postNav.nextPost}
                        portal={portal}
                    />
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

            {isAdmin && (
                <EditCommunityDialog api={api} open={dialogs.editCommunity}
                                     communityName={communityName} onClose={handleEditCommunityClose} onSave={handleEditCommunityClose}
                />
            )}
            {isAdmin && (
                <AddSomeoneCommunityDialog api={api} open={dialogs.addSomeone}
                                           communityName={communityName} members={members}
                                           onClose={handleAddSomeoneClose} onSave={handleAddSomeoneSave}
                />
            )}
            <MembersListDialog api={api} open={dialogs.membersList}
                               onClose={handleMembersListClose} communityName={communityName}
            />
            <LeaveConfirmDialog open={dialogs.leaveConfirm} userRole={userRole}
                                onCancel={handleLeaveCancel} onConfirm={handleLeaveConfirm}
                                dialogClass={classes.whiteDialog}
            />

            {/* Deferred text editor: only loaded when first opened */}
            {editorOpen && (
                <React.Suspense fallback={DIALOG_FALLBACK}>
                    <LazyTextEditorDialog
                        api={api} open={editorOpen}
                        initialCommunity={communityName}
                        editPost={editorTarget}
                        onUpdated={handleEditorUpdated}
                        onClose={handleTextEditorClose}
                    />
                </React.Suspense>
            )}
        </React.Fragment>
    );
};

// memo comparator: these four props are referentially stable when unchanged
// (classes from withStyles, settings from Index's processedSettings, pathname
// a primitive, api the shared apiRef value), so this matches the default
// shallow check while documenting intent — consistent with Profile/Index.
export default withStyles(styles)(
    memo(Community, (prev, next) =>
        prev.classes === next.classes &&
        prev.settings === next.settings &&
        prev.pathname === next.pathname &&
        prev.api === next.api,
    ),
);