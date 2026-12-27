// ============================================================================
// MenuContent.js - Single main view (Optimized)
// ----------------------------------------------------------------------------
// Optimization summary:
//   1. The exported MenuContent is wrapped in React.memo() with a custom comparator
//      so a parent re-render with the same props never re-renders this tree.
//      (The component is "always mounted" and rarely changes meaningfully.)
//   2. Every sub-component is memoized with a TARGETED comparator that only
//      checks the props that actually drive its visual output - stable refs
//      from withStyles / useCallback are skipped, so they never cause false
//      cache invalidations.
//   3. The UI is split into independent leaves:
//        MainView, CommunityItem, TagChip, TagChipIcon, ProfileImage,
//        ActionButtons, ProfileHeader, CTASection, ProposalsTile, PortalIconTile,
//        SeeAllPortalsTile, FriendTile, FeedTile, AskHelpTile, InfoTile,
//        DevelopersTile,
//        LoginView, LoggedOutHeader, LoadingView, NotificationsLayer, AppsMenu,
//        AppsMenuEntry, AccountsMenu, AccountsMenuEntry.
//      Each one re-renders only when its own slice of state changes - chips,
//      communities, notif badge, profile header, etc. are skipped entirely.
//   4. Per-item leaves (TagChip, CommunityItem) bind their click handler with
//      a stable `data` prop instead of inline arrows, so the .map() output is
//      stable across renders of their parent view.
//   5. `debugMsg` is moved out of React state into a ref - it was triggering
//      whole-tree re-renders for an invisible value.
//   6. All inline style objects are hoisted to module-level constants so
//      their identity is stable.
//   7. CSS `contain: layout style paint` is added to the scroll view, chip
//      wrap, and lists, so scrolling and per-section updates isolate
//      paint/layout work.
//   8. Per-render allocations (the outer container's style, the isMobile-
//      dependent height) are memoized.
//
// Multi-account (pixaproxyapi v4.8 / session-manager v7):
//   - A third header button sits under Notifications and Apps: "Add account"
//     (PersonAdd) while one account is logged in — it opens the log-in for
//     another account — and "Switch account" (SupervisorAccount) once several
//     are: a menu of the OTHER logged-in accounts, each with its session's
//     time left as secondary text, and "Add account" at the bottom.
//   - The active session's time left (days + hours) is the tooltip of
//     @username — it used to be a line printed under it — along with the
//     lock mark of a session whose keys are locked.
//   - The header follows `account_switched`, and a logout that hands over to
//     another account (session_ended { switching }) no longer flashes the
//     logged-out header.
//
// Help & info (the toolbar's former Ask Help, Governance and Info buttons):
//   - The main view closes on a "Help & info" section, shown logged in or
//     out: "Ask Help", a link to the community's Telegram group;
//     "Governance", which opens the governance overlay (+governance);
//     "Info", which opens the app-info overlay (+info); and "Developers", a
//     link to pixa.org. The first three keep their button's icon, label and
//     tooltip.
//
// Collapsing header (logged in):
//   - The header (picture, the three buttons beside it, @username, log-out)
//     now sits INSIDE the scrolling view, stuck to its top, and hands its
//     room to the list as the reader scrolls: over the first 168px it folds
//     into a 64px bar — the picture at 40px with @username on the same line,
//     log-out still closing that line — while the three buttons scroll away.
//     Back at the top it opens again. The banner follows the header in the
//     flow and scrolls with the sections.
//   - The fold is scroll-linked: one passive scroll listener writes a few
//     custom properties on the header and CSS does the rest with transforms
//     and opacity — no layout, no React render. See "Collapsing header".
//   - In the drawer (phones) the logo and wordmark above the menu are this
//     component's to place (`wordmark`, handed over by Index's DrawerSlot):
//     once the header has folded, the next 90px of scroll take them away
//     too, and the bar rises to the top of the drawer.
//
// The bell, opened by a push notification:
//   - Tapping a push notification opens the app with the bell open (/pwa.js:
//     the "pixagram:open-notifications" event, and a mark for a menu that
//     mounts after it). Only the copy the layout shows answers: on a phone
//     the rail's copy is mounted too, hidden. With the session still being
//     restored the bell opens once the account is known; a notification of
//     another account logged in on this device switches to that account
//     first.
//
// Governance unseen badges:
//   - Each tile of the Governance grid carries, top left, the number of
//     posts published in its portal since the account last opened it
//     (utils/portalSeen — the Community page stamps the visit): 1 to 9, then
//     "9+". Ten posts per portal are read, never more: one past the nine
//     that can be printed is enough to know there are more.
// ============================================================================

import * as React from "preact/compat";
import withStyles from "@material-ui/core/styles/withStyles";
import Badge from "@material-ui/core/Badge";
import IconButton from "@material-ui/core/IconButton";
import Notifications from "@material-ui/icons/Notifications";
import AccountBalanceWallet from "@material-ui/icons/AccountBalanceWallet"; // eslint-disable-line no-unused-vars
import ExitToApp from "@material-ui/icons/ExitToApp";
import Tooltip from "@material-ui/core/Tooltip";
import * as actions from "../actions/utils";
import { HISTORY, PROPOSALS_PORTAL, COMMUNITY_PORTALS, buildFeedFocusHash, HELP_TELEGRAM_URL, DEVELOPERS_URL, profilePath, isDeletedPost } from "../utils/constants";
import { feedTagPath, useFeedSort } from "../utils/feedSort";
import { link, useLink, wantsNewTab, openInNewTab } from "../utils/link";
import ChipLink from "./ChipLink";
import NewspaperVariant from "../icons/NewspaperVariant";
import Chip from "@material-ui/core/Chip";
import Typography from "@material-ui/core/Typography";
import CloseIcon from "@material-ui/icons/Close";
import AccountPlus from "../icons/AccountPlus";
import AccountLockOpen from "../icons/AccountLockOpen";
import Collapse from "@material-ui/core/Collapse";
import getIt from "../data/linkedinBanner";
import * as legacyApi from "../utils/settings";
import ButtonBase from "@material-ui/core/ButtonBase";
import Button from "@material-ui/core/Button";
import CircularProgress from "@material-ui/core/CircularProgress";
import Skeleton from "@material-ui/lab/Skeleton";
import LogoutModal from "./LogoutModal";
import NotificationsDialog from "./NotificationsDialog";
import Fade from "@material-ui/core/Fade";
import BallotRounded from "@material-ui/icons/BallotRounded";
import ForumRounded from "@material-ui/icons/ForumRounded";
import HowToVoteRounded from "@material-ui/icons/HowToVoteRounded";
import TrendingUpRounded from "@material-ui/icons/TrendingUpRounded";
import AccountBalanceRounded from "@material-ui/icons/AccountBalanceRounded";
import WarningRounded from "@material-ui/icons/WarningRounded";
import SecurityRounded from "@material-ui/icons/SecurityRounded";
import BugReportRounded from "@material-ui/icons/BugReportRounded";
import CodeRounded from "@material-ui/icons/CodeRounded";
import ExploreRounded from "@material-ui/icons/ExploreRounded";
// The Help & info rows wear the icons their toolbar buttons had.
import TelegramIcon from "@material-ui/icons/Telegram";
import HelpIcon from "@material-ui/icons/Help";
import DeveloperModeRounded from "@material-ui/icons/DeveloperModeRounded";
import VoteIcon from "../icons/Vote";
import Community from "../icons/Community";
import Avatar from "@material-ui/core/Avatar";
import List from "@material-ui/core/List";
import ListSubheader from "@material-ui/core/ListSubheader";
import ListItem from "@material-ui/core/ListItem";
import ListItemAvatar from "@material-ui/core/ListItemAvatar";
import ListItemText from "@material-ui/core/ListItemText";
import { useTheme } from "@material-ui/core/styles";
import useMediaQuery from "@material-ui/core/useMediaQuery";
import HomeRounded from "@material-ui/icons/HomeRounded";
import AppsRounded from "@material-ui/icons/AppsRounded";
import FavoriteRounded from "@material-ui/icons/FavoriteRounded";
import Menu from "@material-ui/core/Menu";
import MenuItem from "@material-ui/core/MenuItem";
import ListItemIcon from "@material-ui/core/ListItemIcon";
import Divider from "@material-ui/core/Divider";
import PersonAddRounded from "@material-ui/icons/PersonAddRounded";
import SupervisorAccountRounded from "@material-ui/icons/SupervisorAccountRounded";
import TimerOutlined from "@material-ui/icons/TimerOutlined";
import LockRounded from "@material-ui/icons/LockRounded";
import dispatcher from "../dispatcher";
import { cssBackgroundImage } from "../utils/safeUrl";
import { readFeedSeen, isFeedPostSeen, subscribeFeedSeen, toMs } from "../utils/feedSeen";
import { readPortalSeen, isPortalPostSeen, subscribePortalSeen } from "../utils/portalSeen";
import { idle, cancelIdle } from "../utils/idle";
import { loadAvatars, rememberAccounts } from "../utils/avatarCache";
import apiReady from "../utils/apiReady";
import { onPageVisibility } from "../utils/visibility";

import { t, useLanguage } from "../utils/text";

const { useMemo, useCallback, memo, useState, useEffect, useLayoutEffect, useRef } = React;

// Safe Banner Load
let linkedinBanner = "";
try { linkedinBanner = getIt(); } catch (e) { }

// ============================================================================
// Collapsing header — geometry
// ----------------------------------------------------------------------------
// The logged-in header is a sticky box at the top of the scrolling view. The
// box itself never moves or resizes (so the list's scroll range is constant
// and nothing feeds back into the scroll); what folds is what it shows.
// MenuContent's scroll listener turns the view's scrollTop into three
// progress values, written on the box as custom properties:
//
//   --p    0 → 1 over HEADER_RANGE px of scroll: the fold as a whole. Drives
//          what travels with the list — the @username row rising into the
//          bar, the three buttons leaving by the top, the backdrop's bottom
//          edge following the first section up.
//   --ps   0 → 1 over the first HEADER_SHRINK_END of it: the picture
//          shrinking to bar size, and @username stepping right and down to
//          18px to make room for it.
//   --pf   0 → 1 over the first HEADER_ICONS_END of it: the buttons fading.
//   --pw   drawer only. 0 → 1 over the HEADER_WORDMARK px of scroll that
//          FOLLOW the fold: the logo and wordmark above the header leaving
//          by the top, and the folded bar rising into their place. The
//          sticky box is taller by that zone there, and just as constant.
//
// Two phases keep the picture and the name off each other. While it shrinks,
// the picture's bottom edge rides the name row's top edge, exactly as the
// two touch when open — HEADER_SHRINK_END is where that leaves it at bar
// size. By then the name stands clear of it on the right, and the row
// finishes its rise beside the picture instead of under it.
//
// Everything is a transform or an opacity: no layout while scrolling.
// ============================================================================
const HEADER_PICTURE = 160;             // the picture, open
const HEADER_PICTURE_TOP = 16;          // …and its top / left margins
const HEADER_PICTURE_LEFT = 24;
const HEADER_PICTURE_RADIUS = 32;
const HEADER_NAME_ROW = 56;             // the @username row
const HEADER_NAME_LEFT = 24;            // …where the name starts in it
const HEADER_NAME_WIDTH = 172;          // …and the room it has before log-out
const HEADER_EXPANDED = HEADER_PICTURE_TOP + HEADER_PICTURE + HEADER_NAME_ROW;      // 232
const HEADER_BAR = 64;                  // the folded bar
const HEADER_BAR_PICTURE = 40;          // the picture in it: the toolbar avatar's size…
const HEADER_BAR_PICTURE_RADIUS = 12;   // …and radius (Index, toolbarMenuAvatar)
const HEADER_BAR_INSET = 16;            // its left inset: the section headers' own
const HEADER_BAR_GAP = 12;              // picture → @username
const HEADER_BAR_NAME_SCALE = 0.75;     // 24px → 18px
const HEADER_RANGE = HEADER_EXPANDED - HEADER_BAR;                                  // 168px of scroll
const HEADER_ICONS_END = 0.35;          // share of the fold over which the buttons fade
const HEADER_WORDMARK = 90;             // the drawer's logo + wordmark zone, above the header
// Travels, open → folded.
const HEADER_PICTURE_SCALE = HEADER_BAR_PICTURE / HEADER_PICTURE;                   // 0.25
const HEADER_PICTURE_DX = HEADER_BAR_INSET - HEADER_PICTURE_LEFT;                   // -8
const HEADER_PICTURE_DY = (HEADER_BAR - HEADER_BAR_PICTURE) / 2 - HEADER_PICTURE_TOP;                   // -4
const HEADER_ROW_DY = (HEADER_BAR - HEADER_NAME_ROW) / 2 - (HEADER_PICTURE_TOP + HEADER_PICTURE);       // -172
const HEADER_NAME_DX = HEADER_BAR_INSET + HEADER_BAR_PICTURE + HEADER_BAR_GAP - HEADER_NAME_LEFT;       // 44
// Picture bottom = row top, solved for the picture at bar size (see above).
const HEADER_SHRINK_END = (HEADER_PICTURE - HEADER_BAR_PICTURE) / (HEADER_PICTURE_DY - HEADER_ROW_DY);  // 120 / 168

// ============================================================================
// Styles
// ============================================================================
const styles = theme => ({
    // ── Collapsing header (see "Collapsing header — geometry") ─────────────
    // The sticky box: as tall as the open header, always. Once folded it
    // still overlies the top of the list below the bar, so it takes no
    // pointer events itself — its controls opt back in — and a click or a
    // wheel there goes to the row underneath. Being inside the scrolling
    // view, a wheel or a drag over the controls scrolls it too.
    menuHeader: {
        position: "sticky", top: 0, zIndex: 2, height: HEADER_EXPANDED, pointerEvents: "none",
        "--p": "0", "--ps": "0", "--pf": "0", "--pw": "0",
        // Faded out, the three buttons also leave the tab order and stop
        // taking clicks (the listener sets the attribute at --pf = 1).
        "&[data-icons='off'] $menuButtons": { visibility: "hidden" }
    },
    // What hides the list as it passes under the header: the menu's own
    // background (--menu-bg, read from the page by the listener — the rail
    // and the drawer don't share one), its bottom edge following the first
    // section up, and a short fade under that edge once folded so rows
    // slide out of sight rather than being cut.
    menuHeaderBackdrop: {
        position: "absolute", top: 0, left: 0, right: 0, height: "100%",
        backgroundColor: "var(--menu-bg, #151515)",
        transform: `translateY(calc(var(--p) * ${-HEADER_RANGE}px + var(--pw) * ${-HEADER_WORDMARK}px))`,
        "&::after": {
            content: "''", position: "absolute", top: "100%", left: 0, right: 0, height: 16,
            background: "linear-gradient(to bottom, var(--menu-bg, #151515), transparent)",
            opacity: "var(--p)"
        }
    },
    // In the drawer the sticky box starts under the logo and wordmark: it
    // is taller by their zone (the padding; the backdrop covers it too), and
    // once folded its content rises through that zone as they leave (--pw).
    // border-box said outright, so the height is the whole box whatever the
    // page's box-sizing is.
    menuHeaderUnderWordmark: { boxSizing: "border-box", height: HEADER_EXPANDED + HEADER_WORDMARK, paddingTop: HEADER_WORDMARK },
    menuHeaderBody: { transform: `translateY(calc(var(--pw) * ${-HEADER_WORDMARK}px))` },
    // The drawer's logo and wordmark (Index's Wordmark, as `wordmark`): a
    // fixed zone at the top of the menu — the 90px the drawer always kept
    // for them. Logged out it is simply the first block of the column.
    // Logged in (menuWordmarkOver) it lies OVER the top of the scrolling
    // view instead, which then runs the drawer's full height, and leaves by
    // the top once the header has folded (--pw, written by the same
    // listener). Not a child of the scrolling view, so that it keeps its
    // place in the tree — and its fade-ins don't replay — when a session
    // starts or ends; only the logo and the wordmark take pointer events.
    menuWordmark: { flex: "none", height: HEADER_WORDMARK, boxSizing: "border-box", paddingTop: 8, "--pw": "0" },
    menuWordmarkOver: {
        position: "absolute", top: 0, left: 0, right: 0, zIndex: 3, pointerEvents: "none",
        transform: `translateY(calc(var(--pw) * ${-HEADER_WORDMARK}px))`,
        opacity: "calc(1 - var(--pw))",
        "& > *": { pointerEvents: "auto" }
    },
    menuUserProfile: { display: "flex", position: "relative" },
    menuProfileImage: {
        position: "relative", margin: `${HEADER_PICTURE_TOP}px 16px 0px ${HEADER_PICTURE_LEFT}px`, width: HEADER_PICTURE, height: HEADER_PICTURE, cursor: "pointer",
        pointerEvents: "auto",
        // Scaled from its top-left corner; the radius grows as it shrinks so
        // the 40px picture ends on the 12px corners of the app's small avatars.
        borderRadius: `calc(${HEADER_PICTURE_RADIUS}px + var(--ps) * ${HEADER_BAR_PICTURE_RADIUS / HEADER_PICTURE_SCALE - HEADER_PICTURE_RADIUS}px)`,
        transformOrigin: "0 0",
        transform: `translate(calc(var(--ps) * ${HEADER_PICTURE_DX}px), calc(var(--p) * ${HEADER_PICTURE_DY}px)) scale(calc(1 - var(--ps) * ${1 - HEADER_PICTURE_SCALE}))`,
        "& > div": { borderRadius: "inherit", width: "100%", height: "100%", backgroundPosition: "50% 50%", backgroundSize: "cover" }
    },
    // The three buttons leave with the list — same travel as the name row,
    // so log-out, rising under them, never runs into them — and fade early.
    menuButtons: {
        margin: "0px 0px 0px 8px", alignContent: "space-around", pointerEvents: "auto",
        opacity: "calc(1 - var(--pf))",
        transform: `translateY(calc(var(--p) * ${HEADER_ROW_DY}px))`
    },
    menuButton: { color: "#888", display: "block" },
    badge: { "& .MuiBadge-colorPrimary": { color: "#ffffff75", backgroundColor: "#ffffff21" } },
    // The name row rises into the bar as a whole (log-out with it).
    menuProfileTextContainer: {
        position: "relative", display: "flex", lineHeight: "48px",
        transform: `translateY(calc(var(--p) * ${HEADER_ROW_DY}px))`
    },
    // …and the name steps right, clear of the folded picture, and down a size.
    // Its width is the 172px the 284px menu always squeezed the old 192px
    // into, now said outright and held (no shrink): the row lives in the
    // scrolling view, and that view's scrollbar would otherwise take its
    // width out of the name and pull log-out out of line with the three
    // buttons above it. Log-out's right margin went for the same reason —
    // the row has to fit beside a scrollbar without the name giving way.
    menuProfileText: {
        fontWeight: "400 !important", marginLeft: HEADER_NAME_LEFT, verticalAlign: "middle", fontSize: "24px !important", cursor: "pointer",
        width: HEADER_NAME_WIDTH, flexShrink: 0, height: HEADER_NAME_ROW, lineHeight: `${HEADER_NAME_ROW}px`, wordWrap: "break-word", whiteSpace: "nowrap", textOverflow: "ellipsis",
        pointerEvents: "auto",
        transformOrigin: "0 50%",
        transform: `translateX(calc(var(--ps) * ${HEADER_NAME_DX}px)) scale(calc(1 - var(--ps) * ${1 - HEADER_BAR_NAME_SCALE}))`
    },
    // The fade a long name runs out under, at the row's right end and on
    // past log-out. It was the heading's ::after; the heading moves now, and
    // a transformed element positions its own pseudo-elements, so the fade
    // is a box of the row's instead — same place, same click (ProfileHeader).
    menuProfileFade: {
        position: "absolute", width: 96, height: HEADER_NAME_ROW, top: 0, right: 0, cursor: "pointer", pointerEvents: "auto",
        background: "linear-gradient(to right, transparent 0%, var(--menu-bg, #151515) 50%)"
    },
    exitButton: { verticalAlign: "middle", float: "right", margin: "0px 0px 0px 8px", color: "#7f7f7f90", width: "56px", height: "56px", pointerEvents: "auto", "& svg": { width: "1.125em", height: "1.125em" } },
    // The @username tooltip: the session's time left, and its lock mark.
    sessionTip: {
        display: "inline-flex", alignItems: "center", gap: "4px",
        "& svg": { width: 14, height: 14 }
    },
    // …placed closer than MUI's 14px: the gap is measured from the name's
    // whole 56px line, not from the text in the middle of it. (A margin, not
    // a Popper offset: pulled over its anchor, Popper flips the tooltip up.)
    sessionTipBelow: { margin: "2px 0" },
    chips: {
        padding: "8px 16px 16px 16px", display: "flex", columnGap: "8px", rowGap: "8px", flexFlow: "wrap",
        // contain isolates paint/layout for the chip wrap, so toggling chips
        // doesn't dirty the rest of the panel.
        contain: "layout style paint",
        "& .MuiChip-root": { transition: "background-color 250ms cubic-bezier(0.4, 0, 0.2, 1) 0ms", backgroundColor: "#000 !important", color: "#ccc", flex: "auto", paddingBottom: 4 },
        "& .MuiChip-root:hover": { transition: "background-color 250ms cubic-bezier(0.4, 0, 0.2, 1) 0ms", backgroundColor: "#000 !important", color: "#fff" },
        "& .MuiChip-root > .MuiChip-label": { padding: "4px 6px 4px 6px", fontSize: "13px" },
        // The home chip's icon (TagChipIcon). MUI gives .MuiChip-icon its own
        // colour — grey 700 on a light-type theme, near-invisible on the
        // black chip — and the icon used to carry an inline "… !important"
        // colour, which React drops as an invalid value. Styled here instead,
        // where it outranks MUI's rule: #ccc like the label chips, #fff on
        // hover like them.
        "& .MuiChip-root .MuiChip-icon": { transition: "color 250ms cubic-bezier(0.4, 0, 0.2, 1) 0ms", color: "#ccc", fill: "#ccc" },
        "& .MuiChip-root:hover .MuiChip-icon": { color: "#fff", fill: "#fff" }
    },
    CTAinfo: { position: "relative", backgroundColor: "#212121", borderRadius: "21px", overflow: "hidden", margin: "16px 16px 0px 16px", height: "144px" },
    loginButton: {
        transition: "background-color 250ms cubic-bezier(0.4, 0, 0.2, 1) 0ms,box-shadow 250ms cubic-bezier(0.4, 0, 0.2, 1) 0ms,border 250ms cubic-bezier(0.4, 0, 0.2, 1) 0ms,filter 250ms cubic-bezier(0.4, 0, 0.2, 1) 0ms",
        backgroundColor: "#222",
        color: "#ffffffab",
        boxShadow: "none",
        fontWeight: 600,
        padding: "12px 16px",
        fontSize: "14px",
        borderRadius: "21px !important",
        textTransform: "none",
        "&:hover": { transition: "background-color 250ms cubic-bezier(0.4, 0, 0.2, 1) 0ms,box-shadow 250ms cubic-bezier(0.4, 0, 0.2, 1) 0ms,border 250ms cubic-bezier(0.4, 0, 0.2, 1) 0ms,filter 250ms cubic-bezier(0.4, 0, 0.2, 1) 0ms", backgroundColor: "#2d2d2d", color: "#ffffffba" },
        '& .MuiTouchRipple-child': {
            backgroundImage: `
            radial-gradient(
              circle at 50% 50% in hsl shorter hue,
              #f000ff6b, #0095ffdb, #0cffe9ba, #d8ff00b5, #f59300c2, #6f0000c7, transparent, transparent
            )`,
        }
    },
    signupButton: {
        fontWeight: 600,
        fontSize: "14px",
        padding: "12px 16px",
        borderRadius: "21px !important",
        textTransform: "none",
        '& .MuiTouchRipple-child': {
            backgroundImage: `
            radial-gradient(
              circle at 50% 50% in hsl shorter hue,
              #f000ff6b, #0095ffdb, #0cffe9ba, #d8ff00b5, #f59300c2, #6f0000c7, transparent, transparent
            )`,
        }
    },
    loginContainer: { display: "flex", flexDirection: "row", alignItems: "center", justifyContent: "center", padding: "12px 24px 12px 24px", flexFlow: "row", gap: "16px" },
    loadingContainer: { display: "flex", alignItems: "center", justifyContent: "center", padding: "48px 24px", width: "100%", height: "200px" },
    loaderColor: { color: "#e0e0e0" },
    mainScroll: {
        // The single scrolling view: flex-fills the column under the header
        // and scrolls internally. Paint/layout is isolated so section updates
        // (chip toggles, list enrichment) never dirty the header above.
        flex: 1,
        overflowY: "auto",
        overflowX: "hidden",
        contain: "layout style"
    },
    // With the header stuck over its top (logged in): whatever is scrolled
    // into view — a focused row, the tour's Info step — stops below the bar.
    mainScrollHeaded: { scrollPaddingTop: HEADER_BAR },
    communitiesList: { padding: "0px", contain: "layout style" },
    communityListItem: {
        padding: "4px 16px",
        "& .MuiAvatar-root": { width: 48, height: 48, borderRadius: "14px" },
        "& .MuiListItemAvatar-root": { minWidth: 64 }
    },
    communityBadge: { "& .MuiBadge-badge": { display: "none" } },
    communityAvatar: {
        width: 40, height: 40, borderRadius: "12px", backgroundColor: "#101010", marginRight: "12px", backgroundSize: "cover", backgroundPosition: "center"
    },
    communityInfo: { flex: 1, overflow: "hidden" },
    communityName: { fontWeight: 600, fontSize: "14px", color: "#fff", whiteSpace: "nowrap", overflow: "hidden", textOverflow: "ellipsis" },
    communityMembers: { fontSize: "12px", color: "#888" },
    metaListHeader: { fontSize: "14px", fontWeight: 600, color: "#dcdcdc", lineHeight: "36px", backgroundColor: "#1d1d1d", borderRadius: 14, margin: "8px 16px" },
    // ── Main view (discover sections) ──────────────────────────────────────────────────────
    discoverGrid: {
        display: "grid",
        gridTemplateColumns: "repeat(4, 1fr)",
        gap: "12px",
        padding: "4px 16px 12px 16px",
        justifyItems: "center",
        contain: "layout style"
    },
    discoverTile: { borderRadius: "16px" },
    discoverTileAvatar: {
        width: 56, height: 56, borderRadius: "16px", backgroundColor: "#101010",
        fontSize: "20px", color: "#888"
    },
    // The proposals row leading the Governance grid: spans all four columns
    // (the grid centres its items, so it must also stretch itself), keeps the
    // tiles' 56px height and radius, and carries a label + one-line hint
    // beside the avatar square instead of hiding the name in a tooltip.
    // Also the shape of the Help & info rows. border-box is spelled out for
    // the Ask Help and Developers rows, which are links: an <a> is sized by
    // its content box unless told otherwise (a <button> is not), and width:
    // 100% plus the right padding would then stick out of the grid.
    discoverWideTile: {
        gridColumn: "1 / -1", justifySelf: "stretch", width: "100%", height: 56, boxSizing: "border-box",
        display: "flex", alignItems: "center", justifyContent: "flex-start", textAlign: "left",
        gap: "12px", paddingRight: "16px", backgroundColor: "#101010",
        transition: "background-color 250ms cubic-bezier(0.4, 0, 0.2, 1) 0ms",
        "&:hover": {
            transition: "background-color 250ms cubic-bezier(0.4, 0, 0.2, 1) 0ms",
            backgroundColor: "#171717"
        }
    },
    discoverWideText: { display: "flex", flexDirection: "column", flex: 1, minWidth: 0 },
    // The "See all portals" row closing the Trending Portals list: a wide
    // tile (discoverWideTile) in a list item of its own, inset like the grids.
    seeAllPortals: { listStyle: "none", padding: "8px 16px 4px 16px" },
    discoverWideTitle: { fontWeight: 600, fontSize: "14px", lineHeight: "18px", color: "#fff", whiteSpace: "nowrap", overflow: "hidden", textOverflow: "ellipsis" },
    discoverWideSub: { fontSize: "12px", lineHeight: "16px", color: "#888", whiteSpace: "nowrap", overflow: "hidden", textOverflow: "ellipsis" },
    // The feed button leading the "Friends" row: a 56px rounded square like
    // the friend tiles (carrying the old header-highlight treatment) when the
    // row is full, stretched across the columns the friend tiles leave free
    // otherwise — see FeedTile / FEED_TILE_SPAN_STYLES.
    feedTile: {
        width: 56, height: 56, color: "#fff", backgroundColor: "#0c0c0c",
        transition: "background-color 250ms cubic-bezier(0.4, 0, 0.2, 1) 0ms",
        "&:hover": {
            transition: "background-color 250ms cubic-bezier(0.4, 0, 0.2, 1) 0ms",
            backgroundColor: "#1d1d1d",
        }
    },
    // The stretched form: same height and background, the icon kept in a
    // 56px square at the left so it sits exactly where the square form's
    // icon sits, the label beside it (discoverWideTitle) in the gained room.
    // border-box spelled out as on discoverWideTile, and for the same reason:
    // the tile is a link now (FeedTile).
    feedWideTile: {
        justifySelf: "stretch", width: "100%", boxSizing: "border-box",
        display: "flex", alignItems: "center", justifyContent: "flex-start", textAlign: "left",
        gap: "12px", paddingRight: "16px"
    },
    feedTileIcon: { width: 56, height: 56, flexShrink: 0, display: "flex", alignItems: "center", justifyContent: "center" },
    friendBadge: {
        "& .MuiBadge-badge": {
            backgroundColor: "#c7c7c7", color: "#101010", fontWeight: 600,
            fontSize: "10px", height: "18px", minWidth: "18px", borderRadius: "9px",
            padding: "0 5px", transform: "scale(1) translate(-35%, -35%)"
        }
    },
    // The unseen-posts badge of a Governance tile: the friend badge's look,
    // top left like it. The corner offset is left off the hidden state — MUI
    // scales an empty badge to nothing there, and that is how a count
    // falling to zero pops out. No pointer events: the badge overlaps the
    // tile's corner, which stays the tile's to click.
    portalBadge: {
        "& .MuiBadge-badge": {
            backgroundColor: "#333", color: "#ccc", fontWeight: 600,
            fontSize: "10px", height: "18px", minWidth: "18px", borderRadius: "9px",
            padding: "0 5px", pointerEvents: "none"
        },
        "& .MuiBadge-badge:not(.MuiBadge-invisible)": { transform: "scale(1) translate(-35%, -35%)" }
    },
    // Around the proposals row the badge wrapper is the grid item, so it is
    // the one that spans the four columns (discoverWideTile fills it).
    portalBadgeWide: { gridColumn: "1 / -1", justifySelf: "stretch", display: "flex" },
    // ── Apps menu (popover behind the grid button in the header) ───────────
    appsMenuPaper: {
        backgroundColor: "#212121",
        color: "#fff",
        borderRadius: "16px",
        minWidth: 232,
        boxShadow: "0 12px 32px #000000b0",
        "& .MuiList-padding": { padding: "8px 0px" }
    },
    appsMenuItem: {
        padding: "10px 20px 10px 16px",
        "&:hover": { backgroundColor: "#ffffff0d" },
        "&.Mui-focusVisible": { backgroundColor: "#ffffff14" },
        "& .MuiListItemIcon-root": { minWidth: 44, color: "#bbb" }
    },
    appsMenuTitle: { display: "block", fontSize: "14px", fontWeight: 600, color: "#fff", lineHeight: "20px" },
    appsMenuSub: { display: "block", fontSize: "12px", color: "#888", lineHeight: "16px" },
    // ── Accounts menu (behind the third header button) ─────────────────────
    accountsMenuAvatar: { width: 32, height: 32, borderRadius: "10px", backgroundColor: "#333", fontSize: "14px", color: "#bbb" },
    accountsMenuDivider: { backgroundColor: "#ffffff14", margin: "6px 0px" },
    accountsMenuSub: {
        display: "flex", alignItems: "center", gap: "4px", fontSize: "12px", color: "#888", lineHeight: "16px",
        "& svg": { width: 12, height: 12 }
    }
});

// ============================================================================
// Module-level constants (stable identity across renders)
// ============================================================================
const TAGS = ["selfies", "gaming", "fantasy", "landscape", "retro", "couples", "technology", "animals", "family", "sport", "holidays", "work", "pets", "abstract", "nude", "friends", "drawing", "vehicules", "events", "hobbies", "art", "myself", "fun", "intro", "travel", "fashion", "nature", "space", "comics"];

// ── Discover sections configuration ──────────────────────────────────────────
// The official governance portals: the proposals row (full width) followed
// by the eight topical portals as an icon-only grid (2 rows × 4). Ids and
// order are owned by utils/constants (PROPOSALS_PORTAL, COMMUNITY_PORTALS) —
// this map only attaches, per portal `name`, what the drawer adds on top of
// `{ name, id }`: the themed icon and the label (plus the one-line hint of
// the proposals row). Labels are thunks over t(), resolved by the tiles at
// render time — NOT inside the `governance` memo, which doesn't re-run on a
// language switch; portal names live in `words` because the Disruptions
// grid prints the same ones. The section is ALWAYS displayed while logged
// in, even before the portals exist on-chain. A preset portal ALWAYS shows
// its themed icon — never the community's avatar image — so the grid reads
// the same before and after enrichment; the on-chain community, once it
// shows up in the listCommunities result under the portal id, contributes
// its title only. Enriched or not, every tile links to its portal.
const PORTAL_PRESENTATION = {
    proposals:   { label: () => t("words.proposals"),   sublabel: () => t("components.menu_content.create_discuss_and_vote"), icon: BallotRounded },
    discussions: { label: () => t("words.discussion"),  icon: ForumRounded },
    governance:  { label: () => t("words.governance"),  icon: HowToVoteRounded },
    marketing:   { label: () => t("words.marketing"),   icon: TrendingUpRounded },
    legal:       { label: () => t("words.legal"),       icon: AccountBalanceRounded },
    risks:       { label: () => t("words.risks"),       icon: WarningRounded },
    security:    { label: () => t("words.security"),    icon: SecurityRounded },
    bugs:        { label: () => t("words.bug_reports"), icon: BugReportRounded },
    development: { label: () => t("words.development"), icon: CodeRounded },
};

// A tile's display name: the on-chain community title once enriched, else
// the drawer's own translated label, else the bare id. Called at render /
// click time so it always reflects the current language.
const portalTitle = (portal) => portal.title || (portal.label ? portal.label() : portal.id);

// ── Apps menu configuration ──────────────────────────────────────────────────
// Entries behind the grid ("Apps") button in the logged-in header — the old
// standalone create-account button now lives here as the first row. Adding a
// tool = adding a row: it renders automatically, in this order. Entries
// flagged `comingSoon` stay visible (secondary text words.coming_soon) but
// answer clicks with the same "opens soon" snackbar the unlinked governance
// tiles use; when a tool goes live, drop the flag and give it a real case in
// handleAppSelect. Title and description are thunks over t(), like
// PORTAL_PRESENTATION, resolved by AppsMenuEntry at render time so a language
// switch re-labels the rows.
const MENU_APPS = [
    {
        id: "create-account",
        title:       () => t("components.menu_content.create_account"),
        description: () => t("components.menu_content.use_your_credits"),
        icon: AccountPlus,
    },
    {
        id: "bookmarks",
        title:       () => t("components.menu_content.favorites"),
        description: () => t("components.menu_content.your_saved_posts"),
        icon: FavoriteRounded,
    },
];
// Popover geometry hoisted so the <Menu> props keep a stable identity.
const APPS_MENU_ANCHOR_ORIGIN = { vertical: "bottom", horizontal: "right" };
const APPS_MENU_TRANSFORM_ORIGIN = { vertical: "top", horizontal: "right" };

// ── Multi-account ────────────────────────────────────────────────────────────
// Session events after which the list of logged-in accounts (and their time
// left) is read again from api.listAccounts().
const ACCOUNT_LIST_EVENTS = [
    "accounts_changed", "account_switched", "session_created", "session_restored",
    "session_ended", "session_refreshed", "pin_locked", "pin_unlocked",
];
// The time-left labels move by the hour; a minute tick is plenty.
const TIME_LEFT_TICK_MS = 60 * 1000;

// Multi-account strings (components.menu_content.*: add_account,
// add_account_hint, switch_account, session_time_left_dh, session_time_left_h,
// session_time_left_soon, session_tab_only, session_locked, switch_failed),
// with an English fallback for a build whose locale files predate them.
const tr = (key, fallback, params) => {
    let s = null;
    try { s = t(key, params); } catch (e) { s = null; }
    // utils/text.js renders a missing key as its last segment ("title_account").
    const last = key.slice(key.lastIndexOf(".") + 1);
    return typeof s === "string" && s && s !== key && s !== last ? s : fallback;
};

// The time-left line of one session (listAccounts() entry) at `now`, in days
// and hours: "6d 23h left", "5h left", "Less than 1h left" — the units are in
// the locale strings.
const sessionTimeLabel = (session, now) => {
    if (!session) return null;
    if (!session.persistent || !session.expiresAt) return tr("components.menu_content.session_tab_only", "This tab only");
    const ms = session.expiresAt - now;
    const hours = ms > 0 ? Math.floor(ms / 3600000) : 0;
    const days = Math.floor(hours / 24);
    const h = hours % 24;
    if (days > 0) return tr("components.menu_content.session_time_left_dh", days + "d " + h + "h left", { days, hours: h });
    if (h > 0) return tr("components.menu_content.session_time_left_h", h + "h left", { hours: h });
    return tr("components.menu_content.session_time_left_soon", "Less than 1h left");
};

const FRIENDS_ROW_COLUMNS = 4;  // the Friends grid (discoverGrid): the feed
                                // tile plus up to FRIENDS_MAX author tiles;
                                // the feed tile spans whatever the authors
                                // leave free (see FeedTile)
const FRIENDS_MAX = 3;          // recent-author tiles after the leading feed
                                // tile — 1 + 3 fills one row
const FEED_PAGE_SIZE = 20;      // posts per feed page
const FEED_MAX_PAGES = 3;       // hard cap: 3 × 20 = 60 posts scanned
const DISCOVER_TAGS_MAX = 24;   // random trending tags shown in "Trending"
const DISCOVER_PORTALS_MAX = 6; // random trending portals (must stay < 8)

// Chain ids of the official governance portals (the proposals row plus the
// eight topical portals). They never appear among the random "Trending
// portals" — they already have their own grid below — so the trending
// sample draws from the fetched page MINUS this set.
const GOVERNANCE_PORTALS = [PROPOSALS_PORTAL, ...COMMUNITY_PORTALS];
const GOVERNANCE_PORTAL_IDS = new Set(GOVERNANCE_PORTALS.map(p => p.id));

// listCommunities page size (sorted by rank): the trending sample plus one
// slot per governance portal, so that even in the worst case — all nine
// governance portals occupying the top nine ranks — the page still holds
// DISCOVER_PORTALS_MAX non-governance portals to sample from.
const COMMUNITIES_FETCH_LIMIT = DISCOVER_PORTALS_MAX + GOVERNANCE_PORTAL_IDS.size;

// ── Governance unseen badges ─────────────────────────────────────────────────
// A tile's badge prints the unseen posts of its portal up to PORTAL_UNSEEN_MAX,
// then "9+". Telling "more than nine" takes one post past the nine, so the
// scan asks each portal for its ten newest and stops there — the count is
// never chased down the list.
// Not every one of the ten can count: the account's own posts, muted and
// deleted ones are skipped. They still use up the window, so a window that
// was full and whose oldest post is itself newer than the last visit may
// have unseen posts past it. The badge then says so the way the friend
// badges do — "6+": six counted, maybe more — instead of passing the six off
// as the whole count.
const PORTAL_UNSEEN_MAX = 9;
const PORTAL_SCAN_LIMIT = PORTAL_UNSEEN_MAX + 1;
const PORTAL_SCAN_PARALLEL = 3;             // portals read at a time (every post read is sanitized)
const PORTAL_SCAN_IDLE_TIMEOUT_MS = 4000;   // the scan waits for idle time, this long at most
const PORTAL_SCAN_SHARE_MS = 30 * 1000;     // a scan this fresh is reused, not redone
const PORTAL_RESCAN_MS = 10 * 60 * 1000;    // back on a tab whose scan is older: scan again

// What a tile's badge prints: nothing at 0, the count, "9+" past nine.
// `atLeast`: the count is a floor (see above) — "6+".
const portalBadgeLabel = (unseen, atLeast) =>
    (unseen > PORTAL_UNSEEN_MAX ? PORTAL_UNSEEN_MAX + "+" : unseen > 0 ? unseen + (atLeast ? "+" : "") : null);

// The scan: for each governance portal, its window of newest posts as
//   created  the `created` of the ones that can count as unseen for
//            `account` — not their own, not muted, not deleted;
//   tail     the `created` of the window's oldest post, countable or not
//            (pinned posts aside: they lead the list whatever their age);
//   full     whether the portal filled the window.
// A plain function over a module-level slot rather than a hook, because the
// menu is mounted twice on the compact layout (the hidden rail and the
// drawer): both copies ask at the same moments, and the second one gets the
// first one's promise. Resolves `{ [portalId]: { created, tail, full } }`; a
// portal whose read failed is simply absent (no badge).
let sharedPortalScan = null;   // { api, account, at, promise }
const scanGovernancePortals = (pixaAPI, account) => {
    const live = sharedPortalScan;
    if (live && live.api === pixaAPI && live.account === account && Date.now() - live.at < PORTAL_SCAN_SHARE_MS) {
        return live.promise;
    }
    const promise = (async () => {
        const posts = {};
        const read = async (portal) => {
            try {
                const page = await pixaAPI.communities.getRankedPosts({ sort: "created", tag: portal.id, limit: PORTAL_SCAN_LIMIT });
                const rows = (Array.isArray(page) ? page : []).filter(p => p && p._entity_type !== "comment");
                const created = [];
                let tail = 0;
                for (const p of rows) {
                    const at = toMs(p.created);
                    if (!at) continue;   // no usable date: it can't be placed against a visit
                    const stats = p.stats || {};
                    if (!stats.is_pinned) tail = at;   // newest first: the last one read is the oldest
                    if (p.author && p.author !== account && !stats.hide && !stats.gray && !isDeletedPost(p)) created.push(at);
                }
                posts[portal.id] = { created, tail, full: rows.length >= PORTAL_SCAN_LIMIT };
            } catch (e) {
                console.log("[MenuContent] Portal scan failed:", portal.id, e.message);
            }
        };
        for (let i = 0; i < GOVERNANCE_PORTALS.length; i += PORTAL_SCAN_PARALLEL) {
            await Promise.all(GOVERNANCE_PORTALS.slice(i, i + PORTAL_SCAN_PARALLEL).map(read));
        }
        return posts;
    })();
    sharedPortalScan = { api: pixaAPI, account, at: Date.now(), promise };
    return promise;
};

// Badge labels by portal id ("3", "6+", "9+"), portals with nothing unseen
// left out. MainView compares the object by reference, so a re-derivation
// that moved nothing must hand the previous one back (samePortalLabels).
const NO_PORTAL_UNSEEN = Object.freeze({});
const samePortalLabels = (a, b) => {
    const keys = Object.keys(a);
    if (keys.length !== Object.keys(b).length) return false;
    for (let i = 0; i < keys.length; i++) if (a[keys[i]] !== b[keys[i]]) return false;
    return true;
};

// Which feed posts count as seen — the floor and the scrolled-through ranges
// FeedPersonal records as the reader rests on cards — is read through
// utils/feedSeen (readFeedSeen / isFeedPostSeen); `toMs` comes from there
// too, so both files read a post's `created` the same way.

// gridColumn spans of the feed tile, one frozen style per column count so
// the prop identity is stable per span (index 0 is unused: a span is ≥ 1).
const FEED_TILE_SPAN_STYLES = Array.from({ length: FRIENDS_ROW_COLUMNS + 1 }, (_, n) =>
    Object.freeze({ gridColumn: `span ${Math.max(1, n)}` })
);

// Fisher–Yates over indices. Sampling INDICES keyed on source LENGTH keeps
// the random pick stable across the async image-enrichment pass (which swaps
// array identity but not length), so tiles don't reshuffle mid-glance.
const sampleIndices = (length, count) => {
    const idx = Array.from({ length }, (_, i) => i);
    for (let i = length - 1; i > 0; i--) {
        const j = (Math.random() * (i + 1)) | 0;
        const tmp = idx[i]; idx[i] = idx[j]; idx[j] = tmp;
    }
    return idx.slice(0, Math.min(count, length));
};

// ── Section fade-in ──────────────────────────────────────────────────────────
// Main-view sections fade in TOP → BOTTOM: every section shares one duration
// and gets an index-based transitionDelay (the documented MUI v4 stagger
// pattern — getTransitionProps reads the delay from `style`, on the appear
// transition too, so the cascade plays once at startup).
const SECTION_FADE_MS = 350;
const SECTION_STAGGER_MS = 100;
const SECTION_FADE_STYLES = Array.from({ length: 5 }, (_, i) =>
    Object.freeze({ transitionDelay: (i * SECTION_STAGGER_MS) + "ms" })
);

// The home chip's icon, hoisted so the `icon` prop TagChipIcon's comparator
// checks keeps one identity across MainView renders (an inline element was
// a fresh one every time — a memo miss on each render). Its colour comes
// from styles.chips (.MuiChip-icon), not from the element.
const HOME_CHIP_ICON = <HomeRounded />;

const CONTAINER_STYLE_BASE = { width: "100%", display: "flex", position: "relative", flexDirection: "column" };
const TOP_CONTAINER_STYLE = { position: "relative", width: "100%" };
const CLOSE_BUTTON_STYLE = { position: "absolute", top: 8, right: 8 };
const PROFILE_TEXT_STYLE = { display: "block" };
const ICON_MR_STYLE = { marginRight: 8 };
const BANNER_IMG_STYLE = { cursor: "pointer", width: "100%", filter: "invert(1)" };
const BADGE_ANCHOR = { vertical: "bottom", horizontal: "right" };
// Where the count badges sit — friend tiles and Governance tiles: the tile's
// top left corner. (The notification bell's keeps MUI's top right.)
const BADGE_TOP_LEFT = { vertical: "top", horizontal: "left" };
const COMMUNITY_AVATAR_STYLE = { backgroundColor: "#333" };
const COMMUNITY_AVATAR_LINK_STYLE = { cursor: "pointer" };
const COMMUNITY_TITLE_STYLE = { cursor: "pointer", lineHeight: "1.618rem", display: "block", fontWeight: "bold", fontSize: "14px", color: "#fff" };
const COMMUNITY_LABEL_STYLE = { color: "#717171" };
const COMMUNITY_NAME_STYLE = { marginRight: "8px" };
const COMMUNITY_ABOUT_STYLE = { fontSize: "12px", color: "#ccc", lineHeight: "1rem" };
const PROFILE_LOADER_BOX = { display: "flex", alignItems: "center", justifyContent: "center", width: "100%", height: "100%" };

// The colour the menu is painted on: the first painted background up from
// `el`. The rail sits on the shell's and the drawer on its own paper's, a
// shade apart, and neither is this file's to know — so the collapsing
// header, which has to hide the list passing under it, reads it off the page
// (once, when the header mounts). "" when none is found: the styles fall
// back to the shell's.
const backdropColorOf = (el) => {
    try {
        for (let n = el; n && n.nodeType === 1; n = n.parentElement) {
            const c = window.getComputedStyle(n).backgroundColor;
            if (c && c !== "transparent" && !/^rgba\([^)]*,\s*0\s*\)$/.test(c)) return c;
        }
    } catch (e) { /* no computed style: fall back */ }
    return "";
};

// ============================================================================
// Comparators - shallow-equal on a hand-picked subset of props.
// Skipping `classes` and stable callbacks avoids unnecessary re-renders, since
// withStyles emits a stable `classes` ref and useCallback handlers are stable.
// ============================================================================
const cmpKeys = (keys) => (prev, next) => {
    for (let i = 0; i < keys.length; i++) {
        if (prev[keys[i]] !== next[keys[i]]) return false;
    }
    return true;
};

// Shallow array equality (reference check on elements). Adequate because tag
// lists and community lists are produced atomically by setState.
const shallowArrayEqual = (a, b) => {
    if (a === b) return true;
    if (!a || !b || a.length !== b.length) return false;
    for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) return false;
    return true;
};

// The Friends row is re-derived on every seen-mark while the feed is read
// (applyFriends). Reusing the previous element objects wherever a tile's
// data didn't move keeps MainView's shallowArrayEqual bailing and the
// untouched FriendTiles on their memo hit; the list identity only changes
// when a tile actually changes.
const sameFriend = (a, b) =>
    !!a && !!b && a.name === b.name && a.unseen === b.unseen && a.permlink === b.permlink && a.image === b.image;
const mergeFriends = (prev, next) => {
    if (prev.length === next.length && next.every((f, i) => sameFriend(prev[i], f))) return prev;
    return next.map((f, i) => (sameFriend(prev[i], f) ? prev[i] : f));
};

// ============================================================================
// Sub-components
// ============================================================================

const LoadingView = React.memo(({ classes }) => (
    <div className={classes.loadingContainer}>
        <CircularProgress className={classes.loaderColor} />
    </div>
));
LoadingView.displayName = "LoadingView";

// The drawer's navigation elements are links (utils/link): each prints the
// address its click pushes as an href, so Ctrl/Cmd+click, the middle button
// and the browser's own menu open it in another tab. A plain click still runs
// the handler it was given, unchanged. `href` on the picture and the name
// below: the session's own profile.
const ProfileImage = React.memo(({ classes, onClick, href, imageUrl, loading }) => {
    useLanguage();
    // Stable style object per imageUrl change only.
    const bgStyle = useMemo(
        () => {
            // Chain-controlled profile_image: must not reach a CSS url() raw.
            const bg = cssBackgroundImage(imageUrl);
            return { backgroundImage: bg, backgroundColor: bg === "none" ? "#333" : "#000" };
        },
        [imageUrl]
    );
    return (
        <ButtonBase className={classes.menuProfileImage} {...(loading ? null : link(href, onClick))}>
            {loading
                ? <div style={PROFILE_LOADER_BOX}><Skeleton variant="rect" width="100%" height="100%" style={{ borderRadius: 32 }} /></div>
                : <div style={bgStyle} className={"pixelated"} />}
        </ButtonBase>
    );
}, cmpKeys(["imageUrl", "loading", "onClick", "href"]));
ProfileImage.displayName = "ProfileImage";

const NotificationBadge = React.memo(React.forwardRef(({ classes, onClick, count }, ref) => {
    useLanguage();
    return (
        <Badge badgeContent={count > 0 ? count : null} color="primary" className={classes.badge}>
            <Tooltip title={t("components.menu_content.notifications")}>
                <IconButton ref={ref} className={classes.menuButton} onClick={onClick}><Notifications /></IconButton>
            </Tooltip>
        </Badge>
    );
}), (prev, next) => prev.count === next.count && prev.onClick === next.onClick);
NotificationBadge.displayName = "NotificationBadge";

const ActionButtons = React.memo(React.forwardRef(({
                                                       classes, onWalletClick, onNotificationClick, onAppsClick, appsButtonRef, notificationCount,
                                                       accountCount, onAccountsClick, accountsButtonRef
                                                   }, notifRef) => {
    useLanguage();
    // Under Notifications and Apps: "Add account" while one account is logged
    // in (opens the log-in straight away), "Switch account" once several are
    // (opens AccountsMenu).
    const several = accountCount > 1;
    return (
        (<div className={classes.menuButtons}>
            <NotificationBadge ref={notifRef} classes={classes} onClick={onNotificationClick} count={notificationCount} />
            <Tooltip title={t("components.menu_content.apps")}>
                <IconButton ref={appsButtonRef} className={classes.menuButton} onClick={onAppsClick}><AppsRounded /></IconButton>
            </Tooltip>
            <Tooltip title={several
                ? tr("components.menu_content.switch_account", "Switch account")
                : tr("components.menu_content.add_account", "Add account")}>
                <IconButton
                    ref={accountsButtonRef}
                    className={classes.menuButton}
                    onClick={onAccountsClick}
                    aria-haspopup={several ? "menu" : undefined}
                >
                    {several ? <SupervisorAccountRounded /> : <PersonAddRounded />}
                </IconButton>
            </Tooltip>
        </div>)
        // appsButtonRef / accountsButtonRef / notifRef are stable ref objects —
        // skipped by the comparator on purpose, same as `classes`.
        // The feed button moved out of the header: it now leads the "Friends"
        // row in MainView (see FeedTile).
    );
}), cmpKeys(["notificationCount", "onWalletClick", "onNotificationClick", "onAppsClick", "accountCount", "onAccountsClick"]));
ActionButtons.displayName = "ActionButtons";

// `timeLeft`: the active session's remaining lifetime ("6d 23h left", or
// "This tab only") — the tooltip of @username, where it used to be a line
// under it; `locked` adds the lock mark of a PIN-protected session whose keys
// are not unlocked, with its word, to the same tooltip. No `timeLeft` (the
// session isn't listed yet): an empty title, and MUI shows no tooltip.
const ProfileHeader = React.memo(({ classes, onProfileClick, onLogoutClick, username, timeLeft, locked }) => {
    useLanguage();
    const profileHref = profilePath(username);
    // The fade lies over the row's right end and runs on past the log-out
    // button. It opened the profile when it was part of the heading and the
    // heading carried the click, so it still does: here, or in a new tab
    // when the click asks for one (utils/link).
    const onFadeClick = (event) => {
        if (wantsNewTab(event)) { openInNewTab(profileHref); return; }
        onProfileClick(event);
    };
    const sessionTip = timeLeft ? (
        <span className={classes.sessionTip}>
            <TimerOutlined />
            <span>{timeLeft}</span>
            {locked && <LockRounded />}
            {locked && <span>{tr("components.menu_content.session_locked", "Locked")}</span>}
        </span>
    ) : "";
    return (
        <div className={classes.menuProfileTextContainer}>
            {/* The link fills the heading's box (display: block). */}
            <Typography style={PROFILE_TEXT_STYLE} component="h2" variant="h6" className={classes.menuProfileText}>
                <Tooltip title={sessionTip} placement="bottom-start" classes={{ tooltipPlacementBottom: classes.sessionTipBelow }}>
                    <a style={PROFILE_TEXT_STYLE} {...link(profileHref, onProfileClick)}>@{username}</a>
                </Tooltip>
            </Typography>
            {/* Before log-out in the row, so the button paints over it. */}
            <span className={classes.menuProfileFade} onClick={onFadeClick} aria-hidden="true" />
            <Tooltip title={t("components.menu_content.logging_out")}><IconButton className={classes.exitButton} onClick={onLogoutClick}><ExitToApp /></IconButton></Tooltip>
        </div>
    );
}, cmpKeys(["username", "onProfileClick", "onLogoutClick", "timeLeft", "locked"]));
ProfileHeader.displayName = "ProfileHeader";

const CTASection = React.memo(({ classes, closed, onLinkedInClick, onClose, bannerUrl }) => {
    useLanguage();
    return (
        <Collapse in={!closed}>
            <div className={classes.CTAinfo}>
                {bannerUrl && <img onClick={onLinkedInClick} style={BANNER_IMG_STYLE} src={bannerUrl} alt={t("components.menu_content.banner")} />}
                <Tooltip title={t("components.menu_content.close_and_hide_this_banner_forever")}><IconButton onClick={onClose} style={CLOSE_BUTTON_STYLE}><CloseIcon /></IconButton></Tooltip>
            </div>
        </Collapse>
    );
}, cmpKeys(["closed", "bannerUrl", "onLinkedInClick", "onClose"]));
CTASection.displayName = "CTASection";

// ----- Individual chip - memoized so the .map() in MainView returns stable
// children. We bind the tag via a data prop instead of an inline arrow.
// Links to the tag's feed in the kept sort (feedTagPath): useFeedSort
// re-renders the chip when that sort changes, so its href stays the address
// the click pushes. ChipLink keeps the chip a ButtonBase — ripple and look.
const TagChip = React.memo(({ tag, onClick }) => {
    useLanguage();
    useFeedSort();
    const handle = useCallback(() => onClick(tag), [tag, onClick]);
    return <Chip component={ChipLink} label={"#" + tag} {...link(feedTagPath(tag), handle)} />;
}, cmpKeys(["tag", "onClick"]));
TagChip.displayName = "TagChip";

const TagChipIcon = React.memo(({ icon, tag, onClick }) => {
    useLanguage();
    useFeedSort();
    const handle = useCallback(() => onClick(tag), [tag, onClick]);
    return <Chip component={ChipLink} icon={icon} {...link(feedTagPath(tag), handle)} />;
}, cmpKeys(["icon", "tag", "onClick"]));
TagChipIcon.displayName = "TagChipIcon";


// ----- Individual community row - memoized so reordering / appending the list
// doesn't re-render rows whose data didn't change.
const CommunityItem = React.memo(({ classes, community, onGoToCommunity }) => {
        useLanguage();
        const image = community.image || community.avatar_url || community.avatar || "";
        if (!image || !community.title) return null;
        const handleClick = useCallback(() => onGoToCommunity(community.name), [community.name, onGoToCommunity]);
        return (
            <ListItem className={classes.communityListItem}>
                <ListItemAvatar style={COMMUNITY_AVATAR_LINK_STYLE}>
                    <Badge className={classes.communityBadge} anchorOrigin={BADGE_ANCHOR} overlap="rectangular" color="primary">
                        <Avatar
                            src={image || undefined}
                            className={"pixelated"}
                            style={image ? COMMUNITY_AVATAR_STYLE : undefined}
                        >
                            {!image && <Community />}
                        </Avatar>
                    </Badge>
                </ListItemAvatar>
                <ListItemText
                    primary={
                        <Typography component="a" {...link("/" + community.name, handleClick)} style={COMMUNITY_TITLE_STYLE} variant="body2">
                            <span style={COMMUNITY_LABEL_STYLE}>{t("words.portal")} </span>
                            <span style={COMMUNITY_NAME_STYLE}>{community.title || community.name}</span>
                        </Typography>
                    }
                    secondary={community.about ? (
                        <Typography style={COMMUNITY_ABOUT_STYLE} component="span" variant="body1">
                            {community.about}
                        </Typography>
                    ) : null}
                />
            </ListItem>
        );
    }, (prev, next) =>
        prev.onGoToCommunity === next.onGoToCommunity &&
        prev.community === next.community
);
CommunityItem.displayName = "CommunityItem";


// ============================================================================
// Main view
// ============================================================================

// ----- Shared click handler of the governance tiles: every tile links to
// its canonical portal id, enriched or not — the ids are reserved at
// genesis, so there is no "opens soon" state to fall back to. Keyed on the
// id rather than the tile object so enrichment re-renders keep the handler.
const usePortalClick = (portal, onGoToCommunity) =>
    useCallback(() => onGoToCommunity(portal.id), [portal.id, onGoToCommunity]);

// ----- Unseen badge of the governance tiles. `unseen` is what the badge
// prints — the posts published in the tile's portal since the account last
// opened it, as portalBadgeLabel words them ("3", "6+", "9+") — or null for
// none (MenuContent, applyPortalUnseen). It is a prop of its own, beside
// `portal`, so a count that moves re-renders that one tile and the tile
// objects keep the identity enrichment gave them. The badge wraps the
// button the way the friend tiles' does, which takes the tooltip's native
// title off the link — so the link says its name itself, count included
// ("Discussion (3)": no word to translate).
const portalAriaLabel = (title, unseen) => (unseen ? title + " (" + unseen + ")" : title);

// ----- Governance portal tile: icon-only rounded square, no title or
// description — the portal name lives in the tooltip. A preset portal
// always shows its themed icon, never the community's avatar image, so
// the tile looks the same whether or not the portal exists on-chain yet;
// either way it links to the portal's canonical id. Top left, its unseen
// badge.
const PortalIconTile = React.memo(({ classes, portal, unseen, onGoToCommunity }) => {
    useLanguage();
    const handleClick = usePortalClick(portal, onGoToCommunity);
    const Icon = portal.icon || Community;
    const title = portalTitle(portal);
    return (
        <Tooltip title={title}>
            <Badge className={classes.portalBadge} overlap="rectangular" anchorOrigin={BADGE_TOP_LEFT} badgeContent={unseen}>
                <ButtonBase
                    className={classes.discoverTile}
                    aria-label={portalAriaLabel(title, unseen)}
                    {...link("/" + portal.id, handleClick)}
                >
                    <Avatar className={classes.discoverTileAvatar}>
                        <Icon />
                    </Avatar>
                </ButtonBase>
            </Badge>
        </Tooltip>
    );
}, (prev, next) => prev.portal === next.portal && prev.unseen === next.unseen && prev.onGoToCommunity === next.onGoToCommunity);
PortalIconTile.displayName = "PortalIconTile";

// ----- Proposals tile: the full-width row that leads the Governance grid,
// above the eight portal tiles. Same anatomy as a portal tile (icon
// square — themed icon always, never the avatar image — same click gate)
// stretched into a labelled row, because proposals are the one governance
// portal that asks for an action rather than a topic — so the label and
// its hint are printed instead of tucked into a tooltip. Its unseen badge
// sits on the row's top left corner; the link reads its own text, and is
// only given a spoken label while there is a count to add to it.
const ProposalsTile = React.memo(({ classes, portal, unseen, onGoToCommunity }) => {
    useLanguage();
    const handleClick = usePortalClick(portal, onGoToCommunity);
    const Icon = portal.icon || BallotRounded;
    const title = portalTitle(portal);
    return (
        <Badge className={classes.portalBadge + " " + classes.portalBadgeWide} overlap="rectangular" anchorOrigin={BADGE_TOP_LEFT} badgeContent={unseen}>
            <ButtonBase
                className={classes.discoverTile + " " + classes.discoverWideTile}
                aria-label={unseen ? portalAriaLabel(title, unseen) : undefined}
                {...link("/" + portal.id, handleClick)}
            >
                <Avatar className={classes.discoverTileAvatar}>
                    <Icon />
                </Avatar>
                <span className={classes.discoverWideText}>
                    <span className={classes.discoverWideTitle}>{title}</span>
                    {portal.sublabel && <span className={classes.discoverWideSub}>{portal.sublabel()}</span>}
                </span>
            </ButtonBase>
        </Badge>
    );
}, (prev, next) => prev.portal === next.portal && prev.unseen === next.unseen && prev.onGoToCommunity === next.onGoToCommunity);
ProposalsTile.displayName = "ProposalsTile";

// ----- "See all portals": the last row of the Trending Portals list, opening
// the portal directory (PortalsDialog — every portal, searchable, with the
// button to create one). The proposals tile's anatomy (icon square, label,
// one-line hint), since it too asks for an action rather than naming a
// portal. A list item of its own: the list is a <ul>.
const SeeAllPortalsTile = React.memo(({ classes, onClick }) => {
    useLanguage();
    return (
        <li className={classes.seeAllPortals}>
            <ButtonBase className={classes.discoverTile + " " + classes.discoverWideTile} onClick={onClick}>
                <Avatar className={classes.discoverTileAvatar}>
                    <ExploreRounded />
                </Avatar>
                <span className={classes.discoverWideText}>
                    <span className={classes.discoverWideTitle}>{t("components.menu_content.see_all_portals")}</span>
                    <span className={classes.discoverWideSub}>{t("components.menu_content.browse_search_or_create_one")}</span>
                </span>
            </ButtonBase>
        </li>
    );
}, cmpKeys(["onClick"]));
SeeAllPortalsTile.displayName = "SeeAllPortalsTile";

// ----- Friend tile: a recent feed author as a rounded square with an
// unseen-posts badge ("4+"). Clicking it opens the personal feed — the same
// page as the feed tile leading the row, NOT the author's profile — scrolled
// to this friend's NEWEST unseen post (`friend.permlink`, kept by
// applyFriends): the badge counts posts sitting unseen in /feed, so that is
// where the click lands, with the older unseen ones reading on below it.
// Both move as the reader reads: a viewed post leaves the count, the
// permlink steps to the next unseen one, and a fully-read author's tile
// leaves the row (the feed tile grows into its column).
// The author name only survives in the tooltip. Bound with a stable data
// prop, like TagChip, so the .map() in MainView returns stable children.
const FriendTile = React.memo(({ classes, friend, onGoToFeedPost }) => {
    useLanguage();
    const handleClick = useCallback(
        () => onGoToFeedPost(friend.name, friend.permlink),
        [friend.name, friend.permlink, onGoToFeedPost]
    );
    return (
        <Tooltip title={"@" + friend.name}>
            <Badge
                className={classes.friendBadge}
                overlap="rectangular"
                anchorOrigin={BADGE_TOP_LEFT}
                badgeContent={friend.unseen > 0 ? (<span><span>{friend.unseen}</span><sup style={{marginTop: -6}}>+</sup></span>) : null}
            >
                <ButtonBase
                    className={classes.discoverTile}
                    {...link("/feed" + (friend.permlink ? buildFeedFocusHash(friend.name, friend.permlink) : ""), handleClick)}
                >
                    <Avatar src={friend.image || undefined} className={"pixelated " + classes.discoverTileAvatar}>
                        {!friend.image && "@"}
                    </Avatar>
                </ButtonBase>
            </Badge>
        </Tooltip>
    );
}, (prev, next) => prev.friend === next.friend && prev.onGoToFeedPost === next.onGoToFeedPost);
FriendTile.displayName = "FriendTile";

// ----- Feed tile: the relocated feed button. Always the FIRST element of the
// "Friends" row, followed by up to FRIENDS_MAX recent-author tiles. Clicking
// it opens /feed — the personal feed, i.e. the `feedpersonal` page of
// PAGE_ROUTES — at the top. Every button of the Friends row is an entry to
// that one page; the friend tiles just add where in it to land.
// `span` is the number of grid columns the tile takes: the row's
// FRIENDS_ROW_COLUMNS minus the friend tiles beside it, so the feed button
// always fills the remaining space of the row — a single 56px square (the
// icon in a tooltip) when three friends sit next to it, a stretched row
// carrying the icon square plus its label when fewer or none do. The row
// re-lays out as friends are read (their tiles leave) and the tile grows
// into the freed columns.
const FeedTile = React.memo(({ classes, onGoToFeed, span }) => {
    useLanguage();
    const nav = useLink("/feed", onGoToFeed);
    if (!(span > 1)) {
        return (
            <Tooltip title={t("components.menu_content.feed")}>
                <ButtonBase className={classes.discoverTile + " " + classes.feedTile} {...nav}>
                    <NewspaperVariant />
                </ButtonBase>
            </Tooltip>
        );
    }
    return (
        <ButtonBase
            className={classes.discoverTile + " " + classes.feedTile + " " + classes.feedWideTile}
            style={FEED_TILE_SPAN_STYLES[Math.min(span, FRIENDS_ROW_COLUMNS)]}
            {...nav}
        >
            <span className={classes.feedTileIcon}><NewspaperVariant /></span>
            <span className={classes.discoverWideText}>
                <span className={classes.discoverWideTitle}>{t("components.menu_content.feed")}</span>
            </span>
        </ButtonBase>
    );
}, cmpKeys(["onGoToFeed", "span"]));
FeedTile.displayName = "FeedTile";

// ----- Help & info rows: the toolbar's former "Ask Help", "Governance" and
// "Info" buttons, now the first three rows of the section closing the main
// view, in that order, and "Developers" (pixa.org) after them. Each of the
// three keeps what its button had — icon, label, and the
// tooltip saying where it leads — in the wide-tile anatomy (the proposals
// row's icon square and label, without a hint line). The strings are the
// buttons' own (words.ask_help, words.governance, components.index.*), so
// the rows read as the buttons did in every locale.
// The tooltips open to the RIGHT of the row: below (the default) one row's
// tooltip lands on the next row's label, the rows being stacked.

// Ask Help: the community's Telegram group. A real link (href → ButtonBase
// renders an <a>) rather than a window.open handler, so it keeps link
// behaviour — middle-click, copy link, and phones handing t.me to the
// Telegram app. data-nav gives it the typeface of the buttons below it
// (theme/overrides). No prop drives it: it re-renders on a language switch
// only.
const AskHelpTile = React.memo(({ classes }) => {
    useLanguage();
    return (
        <Tooltip title={t("components.index.ask_the_community_on_telegram")} placement="right">
            <ButtonBase
                className={classes.discoverTile + " " + classes.discoverWideTile}
                href={HELP_TELEGRAM_URL}
                target="_blank"
                rel="noopener noreferrer"
                data-nav=""
            >
                <Avatar className={classes.discoverTileAvatar}>
                    <TelegramIcon />
                </Avatar>
                <span className={classes.discoverWideText}>
                    <span className={classes.discoverWideTitle}>{t("words.ask_help")}</span>
                </span>
            </ButtonBase>
        </Tooltip>
    );
}, cmpKeys([]));
AskHelpTile.displayName = "AskHelpTile";

// Governance: the governance dialog — witnesses, proposals and the rest —
// by its overlay (`onClick` — handleOpenGovernance). Not to be confused with
// the Governance PORTALS grid above this section, whose tiles are portals;
// this row is the toolbar's Governance button, and carries the tour anchor
// that button had: Index's first-visit tour points its Governance step at
// "nav-governance".
const GovernanceTile = React.memo(({ classes, onClick }) => {
    useLanguage();
    return (
        <Tooltip title={t("components.index.elect_the_blockchain_guardians")} placement="right">
            <ButtonBase
                className={classes.discoverTile + " " + classes.discoverWideTile}
                onClick={onClick}
                data-tour="nav-governance"
            >
                <Avatar className={classes.discoverTileAvatar}>
                    <VoteIcon />
                </Avatar>
                <span className={classes.discoverWideText}>
                    <span className={classes.discoverWideTitle}>{t("words.governance")}</span>
                </span>
            </ButtonBase>
        </Tooltip>
    );
}, cmpKeys(["onClick"]));
GovernanceTile.displayName = "GovernanceTile";

// Info: the app-info dialog, by its overlay (`onClick` — handleOpenInfo).
// It carries the tour anchor its toolbar button had: Index's first-visit
// tour points its Info step at "nav-info".
const InfoTile = React.memo(({ classes, onClick }) => {
    useLanguage();
    return (
        <Tooltip title={t("components.index.navigate_through_the_information")} placement="right">
            <ButtonBase
                className={classes.discoverTile + " " + classes.discoverWideTile}
                onClick={onClick}
                data-tour="nav-info"
            >
                <Avatar className={classes.discoverTileAvatar}>
                    <HelpIcon />
                </Avatar>
                <span className={classes.discoverWideText}>
                    <span className={classes.discoverWideTitle}>{t("components.index.info")}</span>
                </span>
            </ButtonBase>
        </Tooltip>
    );
}, cmpKeys(["onClick"]));
InfoTile.displayName = "InfoTile";

// Developers: pixa.org, the developer site of the chain behind the app. A
// real link in a new tab, like Ask Help above and for the same reasons.
const DevelopersTile = React.memo(({ classes }) => {
    useLanguage();
    return (
        <Tooltip title={t("components.menu_content.build_on_pixa")} placement="right">
            <ButtonBase
                className={classes.discoverTile + " " + classes.discoverWideTile}
                href={DEVELOPERS_URL}
                target="_blank"
                rel="noopener noreferrer"
                data-nav=""
            >
                <Avatar className={classes.discoverTileAvatar}>
                    <DeveloperModeRounded />
                </Avatar>
                <span className={classes.discoverWideText}>
                    <span className={classes.discoverWideTitle}>{t("components.menu_content.developers")}</span>
                </span>
            </ButtonBase>
        </Tooltip>
    );
}, cmpKeys([]));
DevelopersTile.displayName = "DevelopersTile";

// ----- The main view: Friends row (led by the feed tile), random trending
// tags (led by the home chip), random trending portals (closed by the "See
// all portals" row, `onSeeAllPortals`), then the Governance
// grid (full-width proposals row, then the 2 × 4 portal icons), and Help &
// info closing the view (Ask Help link, Governance row —
// `onOpenGovernance`, Info row — `onOpenInfo`, Developers link). Every
// section carries its own <Fade> — one shared duration, index-staggered
// transitionDelay — so they appear TOP → BOTTOM once at startup. Sections
// with no data (e.g. Governance while logged out) simply never render. The
// Friends section is the exception: it hosts the relocated feed button, so
// it is gated on `feedEnabled` (logged in), NOT on the friend count — the
// feed must stay reachable even when no recent friend activity exists
// (friends is always empty while logged out). Every button of that row
// leads to the personal feed (/feed): the feed tile to its top
// (`onGoToFeed`), each badged friend tile to that friend's newest unseen
// post in it (`onGoToFeedPost`). The feed tile spans the columns the friend
// tiles leave free, so the row is always full. Help & info needs no data and
// no session, so it renders in every state — always as the last section.
// `portalUnseen` maps a governance portal's id to its unseen-posts badge
// label (absent: none) — each Governance tile gets its own as `unseen`.
const MainView = React.memo(({
                                 classes, proposalsPortal, governancePortals, portalUnseen, friends, feedEnabled,
                                 trendingTags, trendingPortals,
                                 onGoToCommunity, onGoToFeed, onGoToFeedPost, onTagClick, onSeeAllPortals,
                                 onOpenGovernance, onOpenInfo
                             }) => {
        useLanguage();
        const feedSpan = Math.max(1, FRIENDS_ROW_COLUMNS - friends.length);
        return (
            <React.Fragment>
                {feedEnabled && (
                    <Fade in timeout={SECTION_FADE_MS} style={SECTION_FADE_STYLES[0]}>
                        <div>
                            <ListSubheader className={classes.metaListHeader}>{t("components.menu_content.friends")}</ListSubheader>
                            <div className={classes.discoverGrid}>
                                <FeedTile classes={classes} onGoToFeed={onGoToFeed} span={feedSpan} />
                                {friends.map(f => (
                                    <FriendTile key={"friend-" + f.name} classes={classes} friend={f} onGoToFeedPost={onGoToFeedPost} />
                                ))}
                            </div>
                        </div>
                    </Fade>
                )}
                {trendingTags.length > 0 && (
                    <Fade in timeout={SECTION_FADE_MS} style={SECTION_FADE_STYLES[1]}>
                        <div data-tour="menu-categories">
                            <ListSubheader className={classes.metaListHeader}>{t("components.menu_content.trending_categories")}</ListSubheader>
                            <div className={classes.chips} style={{ paddingBottom: 8 }}>
                                {/* The icon's colour is styles.chips' .MuiChip-icon rule. */}
                                <TagChipIcon key={"disc-chiphome"} icon={HOME_CHIP_ICON} tag={""} onClick={onTagClick} />
                                {trendingTags.map(t => <TagChip key={"disc-chip-" + t} tag={t} onClick={onTagClick} />)}
                            </div>
                        </div>
                    </Fade>
                )}
                {trendingPortals.length > 0 && (
                    <Fade in timeout={SECTION_FADE_MS} style={SECTION_FADE_STYLES[2]}>
                        <List dense className={classes.communitiesList} data-tour="menu-communities">
                            <ListSubheader className={classes.metaListHeader}>{t("components.menu_content.trending_portals")}</ListSubheader>
                            {trendingPortals.map((c, i) => (
                                <CommunityItem key={"disc-" + (c.name || i)} classes={classes} community={c} onGoToCommunity={onGoToCommunity} />
                            ))}
                            <SeeAllPortalsTile classes={classes} onClick={onSeeAllPortals} />
                        </List>
                    </Fade>
                )}
                {governancePortals.length > 0 && (
                    <Fade in timeout={SECTION_FADE_MS} style={SECTION_FADE_STYLES[3]}>
                        <div>
                            <ListSubheader className={classes.metaListHeader}>{t("components.menu_content.governance_portals")}</ListSubheader>
                            <div className={classes.discoverGrid}>
                                {proposalsPortal && (
                                    <ProposalsTile classes={classes} portal={proposalsPortal} unseen={portalUnseen[proposalsPortal.id] || null} onGoToCommunity={onGoToCommunity} />
                                )}
                                {governancePortals.map(p => (
                                    <PortalIconTile key={"gov-" + p.key} classes={classes} portal={p} unseen={portalUnseen[p.id] || null} onGoToCommunity={onGoToCommunity} />
                                ))}
                            </div>
                        </div>
                    </Fade>
                )}
                {/* Help & info: no gate — none of its rows needs data or a
                    session. The last of the five staggered sections. */}
                <Fade in timeout={SECTION_FADE_MS} style={SECTION_FADE_STYLES[4]}>
                    <div>
                        <ListSubheader className={classes.metaListHeader}>{tr("components.menu_content.help_and_info", "Help & Info")}</ListSubheader>
                        <div className={classes.discoverGrid}>
                            <AskHelpTile classes={classes} />
                            <GovernanceTile classes={classes} onClick={onOpenGovernance} />
                            <InfoTile classes={classes} onClick={onOpenInfo} />
                            <DevelopersTile classes={classes} />
                        </div>
                    </div>
                </Fade>
            </React.Fragment>
        );
    }, (prev, next) =>
        prev.onGoToCommunity === next.onGoToCommunity &&
        prev.onGoToFeed === next.onGoToFeed &&
        prev.onGoToFeedPost === next.onGoToFeedPost &&
        prev.onTagClick === next.onTagClick &&
        prev.onSeeAllPortals === next.onSeeAllPortals &&
        prev.onOpenGovernance === next.onOpenGovernance &&
        prev.onOpenInfo === next.onOpenInfo &&
        prev.feedEnabled === next.feedEnabled &&
        prev.proposalsPortal === next.proposalsPortal &&
        prev.portalUnseen === next.portalUnseen &&
        shallowArrayEqual(prev.governancePortals, next.governancePortals) &&
        shallowArrayEqual(prev.friends, next.friends) &&
        shallowArrayEqual(prev.trendingTags, next.trendingTags) &&
        shallowArrayEqual(prev.trendingPortals, next.trendingPortals)
);
MainView.displayName = "MainView";

const LoginView = React.memo(({ classes, onLogin, onSignup }) => {
    useLanguage();
    return (
        <Fade in timeout={300}>
            <div className={classes.loginContainer} data-tour="menu-login">
                <Button variant="contained" className={classes.loginButton} onClick={onLogin}><AccountLockOpen style={ICON_MR_STYLE} /> {t("components.menu_content.login")}</Button>
                <Button variant="text" className={classes.signupButton} onClick={onSignup}><AccountPlus style={ICON_MR_STYLE} /> {t("components.menu_content.signup")}</Button>
            </div>
        </Fade>
    );
}, cmpKeys(["onLogin", "onSignup"]));
LoginView.displayName = "LoginView";


// ----- One row of the Apps menu. forwardRef + prop spread keep MUI's
// MenuList focus management intact (it clones the active item to inject
// autoFocus/tabIndex, which must reach the underlying MenuItem); the click
// handler is bound with a stable `app` data prop so the .map() in AppsMenu
// returns stable children. Default shallow memo compare — every prop is
// stable module data or a stable callback.
const AppsMenuEntry = React.memo(React.forwardRef(({ classes, app, onSelect, ...other }, ref) => {
    useLanguage();
    const handleClick = useCallback(() => onSelect(app), [app, onSelect]);
    const Icon = app.icon;
    return (
        <MenuItem ref={ref} className={classes.appsMenuItem} onClick={handleClick} {...other}>
            <ListItemIcon><Icon /></ListItemIcon>
            <ListItemText
                disableTypography
                primary={<span className={classes.appsMenuTitle}>{app.title()}</span>}
                secondary={<span className={classes.appsMenuSub}>{app.comingSoon ? t("words.coming_soon") : app.description()}</span>}
            />
        </MenuItem>
    );
}));
AppsMenuEntry.displayName = "AppsMenuEntry";

// ----- The Apps popover: isolated like NotificationsLayer so opening /
// closing it never repaints the main tree. Anchored to the grid button in
// ActionButtons through the same ref-at-render-time mechanism as the
// notifications dialog. Rows come straight from MENU_APPS.
const AppsMenu = React.memo(({ classes, open, anchorEl, onClose, onSelect }) => (
    <Menu
        open={open}
        anchorEl={anchorEl}
        onClose={onClose}
        getContentAnchorEl={null}
        anchorOrigin={APPS_MENU_ANCHOR_ORIGIN}
        transformOrigin={APPS_MENU_TRANSFORM_ORIGIN}
        classes={{ paper: classes.appsMenuPaper }}
    >
        {MENU_APPS.map(app => (
            <AppsMenuEntry key={"app-" + app.id} classes={classes} app={app} onSelect={onSelect} />
        ))}
    </Menu>
), cmpKeys(["open", "anchorEl", "onClose", "onSelect"]));
AppsMenu.displayName = "AppsMenu";

// ----- One logged-in account in the Accounts menu: avatar, @name, and the
// session's time left as secondary text (plus a lock while its PIN is
// needed). forwardRef + prop spread for MenuList focus management, like
// AppsMenuEntry. `now` is the menu's minute tick.
const AccountsMenuEntry = React.memo(React.forwardRef(({ classes, session, image, now, disabled, onSelect, ...other }, ref) => {
    useLanguage();
    const handleClick = useCallback(() => onSelect(session.account), [session.account, onSelect]);
    return (
        <MenuItem ref={ref} className={classes.appsMenuItem} onClick={handleClick} disabled={disabled} {...other}>
            <ListItemIcon>
                <Avatar src={image || undefined} className={"pixelated " + classes.accountsMenuAvatar}>
                    {!image && "@"}
                </Avatar>
            </ListItemIcon>
            <ListItemText
                disableTypography
                primary={<span className={classes.appsMenuTitle}>@{session.account}</span>}
                secondary={
                    <span className={classes.accountsMenuSub}>
                        <span>{sessionTimeLabel(session, now)}</span>
                        {session.locked && <LockRounded aria-label={tr("components.menu_content.session_locked", "Locked")} />}
                    </span>
                }
            />
        </MenuItem>
    );
}));
AccountsMenuEntry.displayName = "AccountsMenuEntry";

// ----- "Add account", the last row of the Accounts menu.
const AddAccountMenuEntry = React.memo(React.forwardRef(({ classes, onSelect, ...other }, ref) => {
    useLanguage();
    return (
        <MenuItem ref={ref} className={classes.appsMenuItem} onClick={onSelect} {...other}>
            <ListItemIcon><PersonAddRounded /></ListItemIcon>
            <ListItemText
                disableTypography
                primary={<span className={classes.appsMenuTitle}>{tr("components.menu_content.add_account", "Add account")}</span>}
                secondary={<span className={classes.appsMenuSub}>{tr("components.menu_content.add_account_hint", "Log in with another account")}</span>}
            />
        </MenuItem>
    );
}));
AddAccountMenuEntry.displayName = "AddAccountMenuEntry";

// ----- The Accounts popover (header button while several accounts are logged
// in): the OTHER logged-in accounts, most recently used first, then "Add
// account". Isolated like AppsMenu. Children are a flat array — MUI's Menu
// does not accept a Fragment child.
const AccountsMenu = React.memo(({ classes, open, anchorEl, onClose, accounts, images, now, switching, onSwitch, onAdd }) => {
    const others = accounts.filter(a => !a.active);
    const items = others.map(a => (
        <AccountsMenuEntry
            key={"acc-" + a.account}
            classes={classes}
            session={a}
            image={images[a.account] || ""}
            now={now}
            disabled={!!switching}
            onSelect={onSwitch}
        />
    ));
    if (items.length > 0) items.push(<Divider key="acc-divider" className={classes.accountsMenuDivider} />);
    items.push(<AddAccountMenuEntry key="acc-add" classes={classes} onSelect={onAdd} />);
    return (
        <Menu
            open={open}
            anchorEl={anchorEl}
            onClose={onClose}
            getContentAnchorEl={null}
            anchorOrigin={APPS_MENU_ANCHOR_ORIGIN}
            transformOrigin={APPS_MENU_TRANSFORM_ORIGIN}
            classes={{ paper: classes.appsMenuPaper }}
        >
            {items}
        </Menu>
    );
}, cmpKeys(["open", "anchorEl", "onClose", "accounts", "images", "now", "switching", "onSwitch", "onAdd"]));
AccountsMenu.displayName = "AccountsMenu";

// ----- Notifications + logout modal isolated so opening/closing them doesn't
// repaint the main tree.
const NotificationsLayer = React.memo(({
                                           logoutModalOpen, logoutAccount, pixaAPI, onLogoutModalClose, onLogoutConfirm,
                                           notifOpen, notifAnchor, onNotificationClose, accountName, onUnreadCountChange
                                       }) => (
    <React.Fragment>
        <LogoutModal open={logoutModalOpen} account={logoutAccount} api={pixaAPI} onClose={onLogoutModalClose} onConfirm={onLogoutConfirm} />
        <NotificationsDialog
            open={notifOpen}
            anchorEl={notifAnchor}
            onClose={onNotificationClose}
            pixaAPI={pixaAPI}
            account={accountName}
            onUnreadCountChange={onUnreadCountChange}
        />
    </React.Fragment>
), cmpKeys([
    "logoutModalOpen", "logoutAccount", "pixaAPI", "onLogoutModalClose", "onLogoutConfirm",
    "notifOpen", "notifAnchor", "onNotificationClose", "accountName", "onUnreadCountChange"
]));
NotificationsLayer.displayName = "NotificationsLayer";

// ----- The logged-in header block: the collapsing header (see "Collapsing
// header — geometry"). It is the first child of the scrolling view, stuck to
// its top; `headerRef` hands its box to MenuContent's scroll listener, which
// is all that drives the fold — this component never re-renders for it.
// Isolated so list updates skip it. The banner is no longer part of it: it
// follows in the flow (MenuContent) and scrolls with the sections.
// The picture, the buttons and the name row used to be wrapped in a <Fade>
// each. Those never faded anything — the wrapped components don't take the
// `style` a Fade animates through — but each did leave an inline opacity
// transition on the part's root, which would now ease the buttons'
// scroll-linked fade behind the scroll. The parts are rendered bare.
// `underWordmark`: this is the drawer's copy, with the logo and wordmark
// lying over the top of the box (see menuHeaderUnderWordmark).
const LoggedInHeader = React.memo(({
                                       classes, headerRef, underWordmark, profileImage, onProfileClick, notifAnchorRef, appsButtonRef,
                                       onWalletOpen, onNotificationOpen, onAppsOpen, notifCount,
                                       accountCount, onAccountsOpen, accountsButtonRef, sessionTimeLeft, sessionLocked,
                                       username, onLogoutClick
                                   }) => (
    <div ref={headerRef} className={underWordmark ? classes.menuHeader + " " + classes.menuHeaderUnderWordmark : classes.menuHeader}>
        <div className={classes.menuHeaderBackdrop} />
        <div className={classes.menuHeaderBody}>
            <div className={classes.menuUserProfile}>
                <ProfileImage classes={classes} onClick={onProfileClick} href={profilePath(username)} imageUrl={profileImage} loading={false} />
                <ActionButtons
                    ref={notifAnchorRef}
                    classes={classes}
                    onWalletClick={onWalletOpen}
                    onNotificationClick={onNotificationOpen}
                    onAppsClick={onAppsOpen}
                    appsButtonRef={appsButtonRef}
                    notificationCount={notifCount}
                    accountCount={accountCount}
                    onAccountsClick={onAccountsOpen}
                    accountsButtonRef={accountsButtonRef}
                />
            </div>
            <ProfileHeader classes={classes} onProfileClick={onProfileClick} onLogoutClick={onLogoutClick} username={username} timeLeft={sessionTimeLeft} locked={sessionLocked} />
        </div>
    </div>
    // headerRef is a stable ref object — skipped by the comparator, like the
    // button refs and `classes`.
), cmpKeys([
    "underWordmark", "profileImage", "onProfileClick",
    "onWalletOpen", "onNotificationOpen", "onAppsOpen", "notifCount",
    "accountCount", "onAccountsOpen", "sessionTimeLeft", "sessionLocked",
    "username", "onLogoutClick"
]));
LoggedInHeader.displayName = "LoggedInHeader";

// ----- The logged-out header block: login/signup CTAs plus the LinkedIn
// banner. The banner is intentionally NOT gated behind a session — visitors
// see it too. It honors the exact same "close forever" flag
// (closed_menu_ads) and close handler as the logged-in variant, so
// dismissing it in either state hides it everywhere, permanently.
const LoggedOutHeader = React.memo(({
                                        classes, onLogin, onSignup,
                                        closedMenuAds, onLinkedInClick, onCloseMenuAds, bannerUrl
                                    }) => (
    <div style={TOP_CONTAINER_STYLE}>
        <LoginView classes={classes} onLogin={onLogin} onSignup={onSignup} />
        <Fade in timeout={600}><CTASection classes={classes} closed={closedMenuAds} onLinkedInClick={onLinkedInClick} onClose={onCloseMenuAds} bannerUrl={bannerUrl} /></Fade>
    </div>
), cmpKeys([
    "onLogin", "onSignup",
    "closedMenuAds", "onLinkedInClick", "onCloseMenuAds", "bannerUrl"
]));
LoggedOutHeader.displayName = "LoggedOutHeader";

// How long a tapped push notification's request to open the bell stands while
// the session is restored (or the person logs in).
const BELL_REQUEST_TTL_MS = 2 * 60 * 1000;

// ============================================================================
// Main Component
// ============================================================================

// `wordmark`: the drawer's logo + wordmark element (Index's DrawerSlot), for
// this copy to place above itself; the rail's copy gets none.
const MenuContent = ({ classes, closed_menu_ads, pixaAPI, wordmark }) => {
    useLanguage();
    // ---- UI State (only state that actually drives visible UI lives here) ----
    const [loading, setLoading] = useState(true);
    const [accountData, setAccountData] = useState(null);
    const [profileImage, setProfileImage] = useState(null);
    const [logoutModalOpen, setLogoutModalOpen] = useState(false);
    const [communities, setCommunities] = useState([]);
    const [tags, setTags] = useState([]);
    const [friends, setFriends] = useState([]);
    // Unseen-posts badge label per governance portal, by portal id (see applyPortalUnseen).
    const [portalUnseen, setPortalUnseen] = useState(NO_PORTAL_UNSEEN);
    const [notifOpen, setNotifOpen] = useState(false);
    const [notifCount, setNotifCount] = useState(0);
    const [appsOpen, setAppsOpen] = useState(false);
    // Multi-account: every logged-in account (api.listAccounts()), the
    // Accounts menu, the account being switched to, avatars of the listed
    // accounts, and a minute tick for the time-left labels.
    const [accounts, setAccounts] = useState([]);
    const [accountsOpen, setAccountsOpen] = useState(false);
    const [switchingTo, setSwitchingTo] = useState(null);
    const [accountImages, setAccountImages] = useState({});
    const [now, setNow] = useState(() => Date.now());

    // ---- Refs (no re-renders) ----
    // debugMsg was state - now a ref. It never rendered, so it was causing
    // pure-overhead re-renders on every fetch step.
    const debugMsgRef = useRef("Initializing...");
    const setDebugMsg = useCallback((m) => { debugMsgRef.current = m; }, []);

    const isMounted = useRef(true);
    const fetchInProgress = useRef(false);
    const fetchedUsername = useRef(null);
    const loggedOutRef = useRef(false);
    const accountDataRef = useRef(null);
    const notifAnchorRef = useRef(null);
    const appsButtonRef = useRef(null);
    const accountsButtonRef = useRef(null);
    const accountsToken = useRef(0);           // retires a superseded listAccounts()
    const switchingRef = useRef(null);         // the account a switch is under way to (guards double clicks)
    // Friends row (see fetchFriends / applyFriends below):
    const feedScanRef = useRef(null);          // { account, head, posts: [{ author, permlink, created }] }
    const friendsScanToken = useRef(0);        // retires a superseded scan
    const rescanHeadRef = useRef(0);           // newest feed head a seen-mark already triggered a rescan for
    const avatarCacheRef = useRef(new Map());  // author → profile image ("" when none), across scans
    // Governance unseen badges (see fetchPortalUnseen / applyPortalUnseen below):
    const portalScanRef = useRef(null);        // { account, at, posts: { [portalId]: { created, tail, full } } }
    const portalScanToken = useRef(0);         // retires a superseded scan
    // Collapsing header: the scrolling view and the header box stuck in it.
    const scrollRef = useRef(null);
    const headerRef = useRef(null);
    const wordmarkRef = useRef(null);          // the drawer's logo + wordmark zone

    useEffect(() => { accountDataRef.current = accountData; }, [accountData]);

    // ---- Fetch: account ----
    const fetchAccountDetails = useCallback(async (username, forceRefresh = false) => {
        if (!pixaAPI || !username) {
            setDebugMsg(`Skip fetch: ${!pixaAPI ? "no API" : "no user"}`);
            return;
        }
        if (fetchInProgress.current && !forceRefresh) {
            setDebugMsg(`Fetch in progress, skipping: ${username}`);
            return;
        }
        if (!forceRefresh && fetchedUsername.current === username) {
            setDebugMsg(`Already loaded: ${username}`);
            setLoading(false);
            return;
        }

        fetchInProgress.current = true;
        setDebugMsg(`Fetching: ${username}`);

        try {
            const accounts = await pixaAPI.accounts.getAccounts([username], true);
            if (!isMounted.current) return;

            if (accounts && accounts.length > 0 && accounts[0]) {
                const account = accounts[0];
                rememberAccounts(accounts);
                setAccountData(account);
                fetchedUsername.current = username;
                setDebugMsg(`Loaded: ${username}`);
                setProfileImage((account._profile && account._profile.profile_image) || null);
            } else {
                setDebugMsg(`User ${username} not found`);
                setAccountData({ name: username });
                fetchedUsername.current = username;
                setProfileImage(null);
            }
        } catch (error) {
            setDebugMsg(`Fetch Error: ${error.message}`);
            if (isMounted.current) {
                setAccountData({ name: username });
                fetchedUsername.current = username;
                setProfileImage(null);
            }
        } finally {
            if (isMounted.current) {
                setLoading(false);
                fetchInProgress.current = false;
            }
        }
    }, [pixaAPI, setDebugMsg]);

    // ---- Fetch: communities ----
    const fetchCommunities = useCallback(async (username) => {
        if (!pixaAPI) return;
        try {
            if (pixaAPI.communities && pixaAPI.communities.listCommunities) {
                const result = await pixaAPI.communities.listCommunities({ sort: "rank", limit: COMMUNITIES_FETCH_LIMIT });
                const list = Array.isArray(result) ? result : [];
                if (isMounted.current) setCommunities(list);

                if (list.length > 0 && pixaAPI.accounts) {
                    const names = list.map(c => c.name).filter(Boolean);
                    if (names.length > 0) {
                        try {
                            const portalAccounts = await loadAvatars(pixaAPI, names);
                            if (portalAccounts && portalAccounts.length > 0 && isMounted.current) {
                                const imageMap = {};
                                portalAccounts.forEach(pa => {
                                    if (pa && pa.name) {
                                        imageMap[pa.name] = (pa._profile && pa._profile.profile_image) || "";
                                    }
                                });
                                setCommunities(prev => prev.map(c => {
                                    const img = imageMap[c.name];
                                    return img ? { ...c, image: img } : c;
                                }));
                            }
                        } catch (e) {
                            console.log("[MenuContent] Portal account enrichment failed:", e.message);
                        }
                    }
                }
            }
        } catch (e) {
            console.log("[MenuContent] Failed to fetch communities:", e.message);
            setCommunities([]);
        }
    }, [pixaAPI]);

    // ---- Fetch: trending tags ----
    const fetchTags = useCallback(async () => {
        if (!pixaAPI || !pixaAPI.tags || !pixaAPI.tags.getTrendingTags) return;
        try {
            const result = await pixaAPI.tags.getTrendingTags(null, 100);
            if (Array.isArray(result) && result.length > 0 && isMounted.current) {
                const names = result
                    .map(t => (typeof t === "string" ? t : t.name))
                    .filter(n => n && n.length > 0)
                    .filter(n => !n.startsWith("portal-"));
                if (names.length > 0) setTags(names);
            }
        } catch (e) {
            console.log("[MenuContent] Failed to fetch trending tags:", e.message);
        }
    }, [pixaAPI]);

    // ---- Friends: recent feed authors + unseen counts ----
    // Two halves. fetchFriends (the scan) walks the personal feed newest →
    // oldest in pages of FEED_PAGE_SIZE, down to the seen floor of
    // utils/feedSeen or the FEED_MAX_PAGES cap (3 × 20 = 60 posts), whichever
    // comes first, and keeps every post above the floor in feedScanRef:
    // author, permlink, created. applyFriends then folds the CURRENT seen
    // state over that scan — a post is unseen while it is above the floor and
    // inside no range the reader scrolled through (isFeedPostSeen) — and keeps
    // the FRIENDS_MAX most recently active authors with their unseen counts
    // and the permlink of their newest unseen post: the card a tile scrolls
    // the feed to (see handleFeedFocus). Splitting the two is what makes the
    // row live: FeedPersonal marks posts seen as the reader rests on them,
    // feedSeen notifies (the subscription below), and the row re-derives from
    // the cached scan without another fetch. The scan itself is redone on
    // session events, and when a mark reports a feed head newer than the one
    // scanned — posts published since the scan ran.
    const applyFriends = useCallback(async (username) => {
        const scan = feedScanRef.current;
        if (!scan || scan.account !== username) return;
        const seen = readFeedSeen(username);

        // Aggregate per author: unseen count + most recent activity, and
        // which post that activity is.
        const byAuthor = new Map();
        for (const p of scan.posts) {
            if (isFeedPostSeen(seen, p.created)) continue;
            const entry = byAuthor.get(p.author);
            if (entry) {
                entry.unseen += 1;
                if (p.created > entry.latest) { entry.latest = p.created; entry.permlink = p.permlink; }
            } else {
                byAuthor.set(p.author, { name: p.author, unseen: 1, latest: p.created, permlink: p.permlink });
            }
        }
        const top = Array.from(byAuthor.values())
            .sort((a, b) => b.latest - a.latest)
            .slice(0, FRIENDS_MAX);

        // Profile images (same path as portals/profile), cached per author so
        // a re-derivation on a seen-mark never fetches; only a scan that
        // surfaces a new author pays the round-trip — before its single
        // paint, as before, so a tile never flashes its "@" placeholder.
        const avatars = avatarCacheRef.current;
        const commit = () => {
            if (!isMounted.current || feedScanRef.current !== scan) return;
            const next = top.map(f => ({ name: f.name, unseen: f.unseen, permlink: f.permlink, image: avatars.get(f.name) || "" }));
            setFriends(prev => mergeFriends(prev, next));
        };
        const missing = top.map(f => f.name).filter(n => !avatars.has(n));
        if (missing.length > 0 && pixaAPI && pixaAPI.accounts) {
            try {
                const accounts = await loadAvatars(pixaAPI, missing);
                (accounts || []).forEach(a => {
                    if (a && a.name) avatars.set(a.name, (a._profile && a._profile.profile_image) || "");
                });
            } catch (e) {
                console.log("[MenuContent] Friend avatar enrichment failed:", e.message);
            }
            // Not resolved (lookup failed, or the account came back empty):
            // remembered as image-less, as a scan used to leave it, so a
            // failing node isn't asked again on every seen-mark while the
            // reader scrolls. The cache is dropped with the session.
            missing.forEach(n => { if (!avatars.has(n)) avatars.set(n, ""); });
        }
        commit();
    }, [pixaAPI]);

    const fetchFriends = useCallback(async (username) => {
        if (!pixaAPI || !username || !pixaAPI.content || !pixaAPI.content.getDiscussionsByFeed) return;
        const token = ++friendsScanToken.current;
        try {
            const floor = readFeedSeen(username).floor;
            const scanned = [];
            let head = 0;   // `created` of the newest post scanned
            let cursor = null;

            for (let pageNum = 0; pageNum < FEED_MAX_PAGES; pageNum++) {
                // The pagination cursor is inclusive, so paginated pages ask
                // for one extra row and drop the repeated head below.
                const query = { tag: username, limit: cursor ? FEED_PAGE_SIZE + 1 : FEED_PAGE_SIZE };
                if (cursor) {
                    query.start_author = cursor.author;
                    query.start_permlink = cursor.permlink;
                }
                const page = await pixaAPI.content.getDiscussionsByFeed(query);
                if (!Array.isArray(page) || page.length === 0) break;

                const fresh = cursor ? page.slice(1) : page;
                let reachedFloor = false;
                for (const post of fresh) {
                    if (!post || !post.author) continue;
                    const createdMs = toMs(post.created);
                    if (!head && createdMs) head = createdMs;
                    // At or below the floor: seen for good, and so is
                    // everything older — the scan can stop here.
                    if (floor && createdMs && createdMs <= floor) { reachedFloor = true; break; }
                    scanned.push({ author: post.author, permlink: post.permlink || "", created: createdMs });
                }
                if (reachedFloor || fresh.length < FEED_PAGE_SIZE) break; // floor or feed exhausted
                cursor = page[page.length - 1];
                if (!cursor || !cursor.author || !cursor.permlink) break;
            }

            if (!isMounted.current || token !== friendsScanToken.current) return;
            feedScanRef.current = { account: username, head, posts: scanned };
            await applyFriends(username);
        } catch (e) {
            console.log("[MenuContent] Failed to fetch friends:", e.message);
            if (isMounted.current && token === friendsScanToken.current) {
                feedScanRef.current = null;
                setFriends([]);
            }
        }
    }, [pixaAPI, applyFriends]);

    // Live updates. A mark from FeedPersonal (the reader rested on some
    // cards) re-derives the row from the cached scan — no fetch. A mark whose
    // feed head is newer than the scanned one means posts were published
    // since the scan: rescan, once per new head, so a scan that cannot see
    // that head yet (a cached page) doesn't loop on every further mark.
    useEffect(() => subscribeFeedSeen((account, state, meta) => {
        const scan = feedScanRef.current;
        if (!isMounted.current || !scan || scan.account !== account) return;
        const head = (meta && meta.head) || 0;
        if (head > scan.head && head > rescanHeadRef.current) {
            rescanHeadRef.current = head;
            fetchFriends(account);
            return;
        }
        if (!meta || meta.changed) applyFriends(account);
    }), [fetchFriends, applyFriends]);

    // ---- Session check ----
    const checkForActiveSession = useCallback(async () => {
        if (!pixaAPI || !pixaAPI.sessionManager) return null;
        try {
            return await pixaAPI.sessionManager.getActiveAccount();
        } catch (e) {
            return null;
        }
    }, [pixaAPI]);

    // ---- Initial load ----
    useEffect(() => {
        isMounted.current = true;

        const initializeSession = async () => {
            setDebugMsg("Checking for existing session...");
            const activeUser = await checkForActiveSession();

            if (activeUser && isMounted.current) {
                await Promise.all([
                    fetchAccountDetails(activeUser),
                    fetchCommunities(activeUser),
                    fetchTags(),
                    fetchFriends(activeUser)
                ]);
            } else if (isMounted.current) {
                setDebugMsg("No active session");
                setLoading(false);
                // The menu mounts before the api has connected. Asked right
                // away, portals and tags were skipped, and a visitor without
                // a session (nothing below loads them again) was left with
                // the default tags and no portals.
                if (!(await apiReady(pixaAPI)) || !isMounted.current || accountDataRef.current) return;
                await Promise.all([
                    fetchCommunities(),
                    fetchTags()
                ]);
            }
        };

        const timeoutId = setTimeout(initializeSession, 0);

        return () => {
            isMounted.current = false;
            clearTimeout(timeoutId);
        };
    }, [pixaAPI, checkForActiveSession, fetchAccountDetails, fetchCommunities, fetchTags, fetchFriends, setDebugMsg]);

    // ---- Session events ----
    useEffect(() => {
        if (!pixaAPI || !pixaAPI.eventEmitter) return;

        let debounceTimeout = null;

        const handleSessionEvent = (eventType, account) => {
            if (debounceTimeout) clearTimeout(debounceTimeout);
            debounceTimeout = setTimeout(async () => {
                console.log(`[MenuContent] ${eventType}:`, account);
                setDebugMsg(`${eventType}: ${account}`);
                loggedOutRef.current = false;
                if (isMounted.current && account) {
                    fetchedUsername.current = null;
                    fetchInProgress.current = false;
                    setLoading(true);
                    setAccountData(null);
                    setProfileImage(null);
                    setCommunities([]);
                    setFriends([]);
                    feedScanRef.current = null;   // the scan belongs to the outgoing account
                    rescanHeadRef.current = 0;
                    avatarCacheRef.current = new Map();
                    setTimeout(async () => {
                        if (isMounted.current) {
                            await Promise.all([
                                fetchAccountDetails(account, true),
                                fetchCommunities(account),
                                fetchTags(),
                                fetchFriends(account)
                            ]);
                        }
                    }, 10);
                }
            }, 50);
        };

        const onSessionCreated = (data) => {
            const account = data?.account || data;
            console.log("[MenuContent] session_created event received:", account);
            handleSessionEvent("Session created", account);
        };
        const onSessionRestored = (data) => {
            const account = data?.account || data;
            console.log("[MenuContent] session_restored event received:", account);
            handleSessionEvent("Session restored", account);
        };
        // Another account takes over (pixaproxyapi logout → switch): stay on
        // the loader until its `account_switched`, instead of flashing the
        // logged-out header in between.
        const onAccountSwitched = (data) => {
            const account = data?.account || data;
            console.log("[MenuContent] account_switched event received:", account);
            handleSessionEvent("Account switched", account);
        };
        const onSessionEnded = (data) => {
            if (debounceTimeout) clearTimeout(debounceTimeout);
            if (data && data.switching && data.next) {
                if (isMounted.current) setLoading(true);
                return;
            }
            console.log("[MenuContent] Session ended");
            setDebugMsg("Session ended");
            loggedOutRef.current = true;
            if (isMounted.current) {
                setAccountData(null);
                setProfileImage(null);
                setLoading(false);
                setFriends([]);
                feedScanRef.current = null;
                rescanHeadRef.current = 0;
                fetchedUsername.current = null;
                fetchInProgress.current = false;
                fetchCommunities();
                fetchTags();
            }
        };

        pixaAPI.eventEmitter.on("session_created", onSessionCreated);
        pixaAPI.eventEmitter.on("session_restored", onSessionRestored);
        pixaAPI.eventEmitter.on("account_switched", onAccountSwitched);
        pixaAPI.eventEmitter.on("session_ended", onSessionEnded);

        const onProfileUpdated = async (data) => {
            // Its picture among the other accounts is read again as well.
            if (data?.account) delete accountImagesRef.current[data.account];
            if (data?.account && accountDataRef.current?.name === data.account) {
                await fetchAccountDetails(data.account, true);
            }
        };
        pixaAPI.eventEmitter.on("profile_updated", onProfileUpdated);

        return () => {
            if (debounceTimeout) clearTimeout(debounceTimeout);
            pixaAPI.eventEmitter.off("session_created", onSessionCreated);
            pixaAPI.eventEmitter.off("session_restored", onSessionRestored);
            pixaAPI.eventEmitter.off("account_switched", onAccountSwitched);
            pixaAPI.eventEmitter.off("session_ended", onSessionEnded);
            pixaAPI.eventEmitter.off("profile_updated", onProfileUpdated);
        };
    }, [pixaAPI, fetchAccountDetails, fetchCommunities, fetchTags, fetchFriends, setDebugMsg]);

    // ---- Logged-in accounts (multi-account) ----
    // api.listAccounts() is read at mount and after every session event that
    // can change the set or an expiry; the labels are re-derived each minute
    // from `expiresAt`, without a read.
    const refreshAccounts = useCallback(async () => {
        if (!pixaAPI || typeof pixaAPI.listAccounts !== "function") return;
        const token = ++accountsToken.current;
        let list = [];
        try { list = await pixaAPI.listAccounts(); } catch (e) { list = []; }
        if (!isMounted.current || token !== accountsToken.current) return;
        setAccounts(Array.isArray(list) ? list : []);
        setNow(Date.now());
    }, [pixaAPI]);

    useEffect(() => {
        if (!pixaAPI || !pixaAPI.eventEmitter) return undefined;
        let timer = null;
        const onChange = () => {
            if (timer) clearTimeout(timer);
            timer = setTimeout(() => { timer = null; refreshAccounts(); }, 50);
        };
        ACCOUNT_LIST_EVENTS.forEach(ev => pixaAPI.eventEmitter.on(ev, onChange));
        refreshAccounts();
        return () => {
            if (timer) clearTimeout(timer);
            ACCOUNT_LIST_EVENTS.forEach(ev => pixaAPI.eventEmitter.off(ev, onChange));
        };
    }, [pixaAPI, refreshAccounts]);

    const hasAccounts = accounts.length > 0;
    useEffect(() => {
        if (!hasAccounts) return undefined;
        const id = setInterval(() => setNow(Date.now()), TIME_LEFT_TICK_MS);
        return () => clearInterval(id);
    }, [hasAccounts]);

    // Avatars of the other accounts, fetched when the menu opens (one
    // getAccounts for the names not seen yet; kept for the component's life).
    const accountImagesRef = useRef({});
    useEffect(() => {
        if (!accountsOpen || !pixaAPI || !pixaAPI.accounts) return;
        const missing = accounts.map(a => a.account).filter(n => !(n in accountImagesRef.current));
        if (missing.length === 0) return;
        let cancelled = false;
        loadAvatars(pixaAPI, missing).then(rows => {
            const next = { ...accountImagesRef.current };
            (rows || []).forEach(a => { if (a && a.name) next[a.name] = (a._profile && a._profile.profile_image) || ""; });
            missing.forEach(n => { if (!(n in next)) next[n] = ""; });
            accountImagesRef.current = next;
            if (!cancelled && isMounted.current) setAccountImages(next);
        }).catch(() => {});
        return () => { cancelled = true; };
    }, [accountsOpen, accounts, pixaAPI]);

    // ---- Deferred session retry ----
    useEffect(() => {
        if (!pixaAPI || !pixaAPI.sessionManager) return;
        if (accountData) return;

        const retryTimeout = setTimeout(async () => {
            if (accountData || loggedOutRef.current) return;
            try {
                const currentSession = await pixaAPI.sessionManager.getCurrentSession();
                if (currentSession && currentSession.expires_at && currentSession.expires_at > Date.now()) {
                    const activeUser = currentSession.account || (await pixaAPI.sessionManager.getActiveAccount());
                    if (activeUser && isMounted.current && !accountDataRef.current) {
                        setDebugMsg(`Deferred found: ${activeUser}`);
                        setLoading(true);
                        await Promise.all([
                            fetchAccountDetails(activeUser, true),
                            fetchCommunities(activeUser),
                            fetchTags(),
                            fetchFriends(activeUser)
                        ]);
                    }
                }
            } catch (e) {
                console.log("[MenuContent] Deferred check error (ignored):", e.message);
            }
        }, 1500);

        return () => clearTimeout(retryTimeout);
    }, [pixaAPI, accountData, fetchAccountDetails, fetchCommunities, fetchTags, fetchFriends, setDebugMsg]);

    // ---- Handlers (all stable) ----
    // A tag chip (the home chip passes "") opens the feed in the sort the
    // reader is browsing: trending until they pick another on the feed, then
    // that one — the chip changes the tag, never the sort (utils/feedSort).
    const handleTagNavigation = useCallback((tag) => HISTORY.push(feedTagPath(tag)), []);
    const handleProfileClick = useCallback(() => {
        if (accountDataRef.current) HISTORY.push("/@" + accountDataRef.current.name);
    }, []);
    const handleLogin = useCallback(() => actions.trigger_login(), []);
    const handleSignup = useCallback(() => actions.trigger_account(), []);
    // The account shown when "log out" was clicked is the one logged out —
    // not one that took over while the dialog was open (an expiry, a logout
    // in another tab). The modal names it.
    const logoutAccountRef = useRef(null);
    const [logoutAccount, setLogoutAccount] = useState(null);
    const handleLogoutClick = useCallback(() => {
        let account = accountDataRef.current?.name || null;
        if (!account) { try { account = pixaAPI?.sessionManager?.currentAccount || null; } catch (e) { account = null; } }
        logoutAccountRef.current = account;
        setLogoutAccount(account);
        setLogoutModalOpen(true);
    }, [pixaAPI]);
    const handleLogoutModalClose = useCallback(() => setLogoutModalOpen(false), []);
    // LogoutModal waits for this: the whole logout is pixaproxyapi's (the
    // modal used to end the session a second time, which defeated the
    // hand-over to another logged-in account). A failure goes back to the
    // modal, which shows it with "Retry".
    const handleLogoutConfirm = useCallback(async () => {
        if (!pixaAPI) { setLogoutModalOpen(false); return; }
        const account = logoutAccountRef.current;
        setLoading(true);
        let res = null;
        try {
            res = await pixaAPI.logout(account ? { account } : {});
        } catch (e) {
            if (isMounted.current) setLoading(false);
            throw e;
        }
        if (isMounted.current) {
            setLogoutModalOpen(false);
            // Not the active account by then (already logged out elsewhere,
            // or parked by a switch a moment before): no session event
            // follows to end the loader. The active one's logout is followed
            // by session_ended, or by account_switched after a hand-over.
            if (!(res && res.wasActive)) setLoading(false);
        }
    }, [pixaAPI]);
    const handleWalletOpen = useCallback(() => actions.trigger_account(), []);
    const handleAppsOpen = useCallback(() => setAppsOpen(true), []);
    const handleAppsClose = useCallback(() => setAppsOpen(false), []);
    // ── Accounts button / menu ──
    // The log-in, flagged as adding an account (LoginDialog `addingAccount`):
    // the account logged in now is kept and becomes switchable.
    const handleAddAccount = useCallback(() => {
        setAccountsOpen(false);
        dispatcher.dispatch({ type: "LOGIN", data: { addingAccount: true } });
    }, []);
    const accountsRef = useRef(accounts);
    accountsRef.current = accounts;
    const handleAccountsOpen = useCallback(() => {
        // One account: the button IS "Add account". Several: the menu.
        if (accountsRef.current.filter(a => !a.active).length === 0) { handleAddAccount(); return; }
        setAccountsOpen(true);
    }, [handleAddAccount]);
    const handleAccountsClose = useCallback(() => setAccountsOpen(false), []);
    const handleSwitchAccount = useCallback(async (account) => {
        if (!pixaAPI || typeof pixaAPI.switchAccount !== "function" || switchingRef.current) return;
        switchingRef.current = account;
        setSwitchingTo(account);
        try {
            await pixaAPI.switchAccount(account);
            if (isMounted.current) setAccountsOpen(false);
            // The "Switched to @…" toast is Index's (account_switched), so it
            // covers every way a switch happens.
        } catch (e) {
            actions.trigger_snackbar(
                tr("components.menu_content.switch_failed", "Couldn't switch to @" + account, { account }) +
                (e && e.message ? " — " + e.message : "")
            );
            refreshAccounts();
        } finally {
            switchingRef.current = null;
            if (isMounted.current) setSwitchingTo(null);
        }
    }, [pixaAPI, refreshAccounts]);
    // One dispatcher for every Apps-menu row. New tools plug in as new cases;
    // rows flagged `comingSoon` short-circuit into the shared snackbar
    // (mirrors the unlinked governance tiles).
    const handleAppSelect = useCallback((app) => {
        setAppsOpen(false);
        if (app.comingSoon) {
            actions.trigger_snackbar(t("components.menu_content.opens_soon", {
                title: (app.title ? app.title() : t("components.menu_content.this_tool"))
            }));
            return;
        }
        switch (app.id) {
            case "create-account":
                if (!accountDataRef.current) { actions.trigger_login(); return; }
                actions.trigger_add_account();
                return;
            case "bookmarks":
                // FavoriteManagerDialog — favorites also work logged-out
                // (guest bucket in the store), so no login gate here.
                actions.trigger_favorites();
                return;
            default:
                return;
        }
    }, []);
    const handleNotificationOpen = useCallback(() => {
        if (!accountDataRef.current) { actions.trigger_login(); return; }
        setNotifOpen(true);
    }, []);
    const handleNotificationClose = useCallback(() => setNotifOpen(false), []);
    const handleUnreadCountChange = useCallback((count) => setNotifCount(count), []);
    // The Friends row's navigation. Both push /feed, which PAGE_ROUTES
    // resolves to the `feedpersonal` page (the personal feed, never the
    // public /created etc. feeds); that page marks the cards the reader
    // rests on as seen (utils/feedSeen), which is what clears the friend
    // badges — live, as the reader scrolls (see applyFriends).
    //   handleFeedOpen  — the feed tile: the top of the feed. Ignores its
    //                     arguments on purpose (handed straight to onClick).
    //   handleFeedFocus — a friend tile: "/feed#focus=<author/permlink>",
    //                     the friend's newest unseen post; FeedPersonal pages
    //                     until that post is loaded and scrolls its card into
    //                     view (buildFeedFocusHash documents why it is a hash
    //                     and how FeedPersonal picks it up whether or not it
    //                     is already the mounted page). A friend with no
    //                     permlink falls back to the plain feed.
    const handleFeedOpen = useCallback(() => HISTORY.push("/feed"), []);
    const handleFeedFocus = useCallback((author, permlink) => {
        HISTORY.push("/feed" + (permlink ? buildFeedFocusHash(author, permlink) : ""));
    }, []);
    const handleLinkedInClick = useCallback(() => window.open("https://www.linkedin.com/company/pixagram-blockchain/?viewAsMember=true", "_blank", "noopener,noreferrer"), []);
    const handleCloseMenuAds = useCallback(() => {
        legacyApi.set_settings({ closed_menu_ads: true }, () => {
            actions.trigger_settings_update();
            actions.trigger_snackbar(t("components.menu_content.banner_closed"));
        });
    }, []);
    const handleGoToCommunity = useCallback((communityName) => { HISTORY.push("/" + communityName); }, []);
    // "See all portals": the portal directory, by its overlay ("+portals").
    // The META event is Index's way to open any overlay by its meta, so this
    // row lands on the address the ⋮ menu's Portals entry opens. On desktop
    // it is the directory's way in: the toolbar no longer has a Portals
    // button.
    const handleSeeAllPortals = useCallback(() => {
        dispatcher.dispatch({ type: "META", data: { kind: "portals" } });
    }, []);
    // The Help & info section's Governance row: the governance dialog, by
    // its overlay ("+governance"). The META event again, so the row lands on
    // the very address the toolbar's Governance button opened (no tab named:
    // the dialog's first). Ignores its arguments on purpose (handed straight
    // to onClick).
    const handleOpenGovernance = useCallback(() => {
        dispatcher.dispatch({ type: "META", data: { kind: "governance" } });
    }, []);
    // The Help & info section's Info row: the app-info dialog, by its overlay
    // ("+info"). The META event again, so the row lands on the very address
    // the toolbar's Info button opened. Ignores its arguments on purpose
    // (handed straight to onClick).
    const handleOpenInfo = useCallback(() => {
        dispatcher.dispatch({ type: "META", data: { kind: "info" } });
    }, []);

    // ---- Derived ----
    const theme = useTheme();
    const isMobile = useMediaQuery(theme.breakpoints.down("sm"));
    const isLoggedIn = !!accountData;
    const accountName = accountData?.name || null;
    const username = accountData?.name || "user";
    // The active session as listAccounts() reported it (time left, lock).
    const activeSession = useMemo(
        () => accounts.find(a => a.active && a.account === accountName) || null,
        [accounts, accountName]
    );
    const sessionTimeLeft = activeSession ? sessionTimeLabel(activeSession, now) : null;
    const sessionLocked = !!(activeSession && activeSession.locked);

    // Memoize the outer container style so its identity is stable across renders
    // when isMobile is unchanged. Handed the drawer's wordmark, the column
    // holds it and takes the drawer's whole height; without it, on a phone,
    // it leaves the 90px a wordmark rendered above it would take.
    const hasWordmark = !!wordmark;

    // ---- The bell, opened by a push notification (see the header) ----
    // The drawer's copy (the one with the wordmark) is the menu of the
    // compact layout, the rail's copy the menu of the wide one. Which layout
    // it is, is asked when the request comes, not read from `isMobile`: that
    // hook answers "wide" on every first render.
    //
    // A request stands until it can be answered, for BELL_REQUEST_TTL_MS at
    // most: the session may still be being restored, and on a device with
    // several accounts the notification may be another account's. That
    // account is switched to first (the list is the active account's); if
    // it is no longer logged in here, the app has been opened and that is
    // all, rather than another account's list under this notification.
    const compactQuery = useMemo(() => theme.breakpoints.down("sm").replace(/^@media\s*/, ""), [theme]);
    const bellRequest = useRef(null);   // { at, account, switching } while one waits
    const serveBellRequest = useCallback(() => {
        const request = bellRequest.current;
        if (!request) return;
        if (Date.now() - request.at > BELL_REQUEST_TTL_MS) { bellRequest.current = null; return; }
        const active = accountDataRef.current ? accountDataRef.current.name : null;
        if (!active) return;                                   // not logged in yet
        if (!request.account || request.account === active) {
            bellRequest.current = null;
            setNotifOpen(true);
            return;
        }
        const sessions = accountsRef.current;
        if (!sessions.some(a => a.account === active)) return;  // the list of sessions is not in yet
        if (request.switching) return;                          // asked: answered when the account has changed
        if (sessions.some(a => a.account === request.account)) {
            request.switching = true;
            handleSwitchAccount(request.account);
            return;
        }
        bellRequest.current = null;
    }, [handleSwitchAccount]);
    useEffect(() => {
        const isShownCopy = () => hasWordmark === window.matchMedia(compactQuery).matches;
        const onRequest = () => {
            if (!isShownCopy()) return;
            const mark = window.__pxgOpenNotifications;
            window.__pxgOpenNotifications = null;
            if (!mark || Date.now() - (Number(mark.at) || 0) > BELL_REQUEST_TTL_MS) return;
            bellRequest.current = { at: Number(mark.at) || Date.now(), account: mark.account || null, switching: false };
            serveBellRequest();
        };
        window.addEventListener("pixagram:open-notifications", onRequest);
        // The event may have fired before this menu was mounted (a cold start).
        onRequest();
        return () => window.removeEventListener("pixagram:open-notifications", onRequest);
    }, [hasWordmark, compactQuery, serveBellRequest]);
    // The account arrived, changed, or the list of sessions came in. After
    // accountDataRef's own effect (declared above), so it reads today's account.
    useEffect(() => { serveBellRequest(); }, [isLoggedIn, accountName, accounts, serveBellRequest]);
    const containerStyle = useMemo(
        () => ({ ...CONTAINER_STYLE_BASE, height: hasWordmark ? "100%" : `calc(100% - ${!isMobile ? 0 : 90}px)` }),
        [isMobile, hasWordmark]
    );

    // ---- Collapsing header: the scroll link ----
    // The header is in the tree only while logged in and loaded; whenever it
    // mounts, the view's scroll position is turned into the fold's
    // progress values (see "Collapsing header — geometry"), on mount and on
    // every scroll after. A layout effect, so a header that mounts over an
    // already-scrolled view is folded in its first paint. The listener writes
    // custom properties and one attribute on the header box — no state, no
    // render — and reads nothing but scrollTop; scroll events are already
    // paced to the frame, so the writes go out as they come.
    const headerShown = !loading && isLoggedIn;
    useLayoutEffect(() => {
        const scroller = scrollRef.current;
        const header = headerRef.current;
        if (!headerShown || !scroller || !header) return undefined;
        const backdrop = backdropColorOf(scroller);
        if (backdrop) header.style.setProperty("--menu-bg", backdrop);
        // The drawer's logo and wordmark, when this copy places them: they
        // leave over the HEADER_WORDMARK px of scroll that follow the fold.
        // Their zone is not inside the header box, so it is told too.
        const zone = wordmarkRef.current;
        let last = -1;
        let lastZone = -1;
        let iconsOff = false;
        const sync = () => {
            const top = scroller.scrollTop;
            const p = top <= 0 ? 0 : top >= HEADER_RANGE ? 1 : top / HEADER_RANGE;
            const pw = !zone || top <= HEADER_RANGE ? 0 : Math.min(1, (top - HEADER_RANGE) / HEADER_WORDMARK);
            if (pw !== lastZone) {
                lastZone = pw;
                header.style.setProperty("--pw", pw.toFixed(4));
                if (zone) zone.style.setProperty("--pw", pw.toFixed(4));
            }
            if (p === last) return;
            last = p;
            const fade = Math.min(1, p / HEADER_ICONS_END);
            header.style.setProperty("--p", p.toFixed(4));
            header.style.setProperty("--ps", Math.min(1, p / HEADER_SHRINK_END).toFixed(4));
            header.style.setProperty("--pf", fade.toFixed(4));
            if ((fade >= 1) !== iconsOff) {
                iconsOff = fade >= 1;
                if (iconsOff) header.setAttribute("data-icons", "off");
                else header.removeAttribute("data-icons");
            }
        };
        sync();
        scroller.addEventListener("scroll", sync, { passive: true });
        return () => {
            scroller.removeEventListener("scroll", sync);
            if (zone) zone.style.removeProperty("--pw");   // back to a plain block (logged out)
        };
    }, [headerShown, hasWordmark]);

    // ---- Governance portals: unseen posts ----
    // Two halves, like the Friends row. fetchPortalUnseen (the scan) reads
    // the ten newest posts of each governance portal — scanGovernancePortals,
    // shared with the menu's other mounted copy — and keeps the windows in
    // portalScanRef. applyPortalUnseen folds the CURRENT stamps of
    // utils/portalSeen over that scan: a post is unseen while it is newer
    // than the moment the account last had its portal open, and the count
    // is a floor ("6+") while the window's own oldest post is — unseen posts
    // may then lie past it. The split is what makes the badges live: the
    // Community page stamps a portal as its list paints, portalSeen
    // notifies (the subscription below), and that tile's badge clears from
    // the cached scan, without a fetch.
    const applyPortalUnseen = useCallback((username) => {
        const scan = portalScanRef.current;
        if (!isMounted.current || !scan || scan.account !== username) return;
        const seen = readPortalSeen(username);
        const next = {};
        for (const id of Object.keys(scan.posts)) {
            const { created, tail, full } = scan.posts[id];
            let unseen = 0;
            for (let i = 0; i < created.length; i++) {
                if (!isPortalPostSeen(seen, id, created[i])) unseen++;
            }
            const label = portalBadgeLabel(unseen, full && tail > 0 && !isPortalPostSeen(seen, id, tail));
            if (label) next[id] = label;
        }
        setPortalUnseen(prev => (samePortalLabels(prev, next) ? prev : next));
    }, []);

    const fetchPortalUnseen = useCallback(async (username) => {
        if (!pixaAPI || !username || !pixaAPI.communities || typeof pixaAPI.communities.getRankedPosts !== "function") return;
        const token = ++portalScanToken.current;
        let posts = null;
        try { posts = await scanGovernancePortals(pixaAPI, username); } catch (e) { posts = null; }
        if (!posts || !isMounted.current || token !== portalScanToken.current) return;
        portalScanRef.current = { account: username, at: Date.now(), posts };
        applyPortalUnseen(username);
    }, [pixaAPI, applyPortalUnseen]);

    // Keyed on the account the header shows, so every way a session starts,
    // switches or ends is covered without a line in the session handlers:
    // they set or clear accountData, and this follows. The scan waits for
    // idle time — the badges are the last thing the drawer needs, and every
    // post a scan reads goes through the sanitizer. It is redone when the
    // reader comes back to a tab whose scan has aged (posts published
    // meanwhile); a scan that never landed is retried the same way.
    useEffect(() => {
        const held = portalScanRef.current;
        if (!accountName || (held && held.account !== accountName)) {
            portalScanRef.current = null;
            setPortalUnseen(NO_PORTAL_UNSEEN);
        }
        if (!accountName) return undefined;
        const handle = idle(() => { fetchPortalUnseen(accountName); }, { timeout: PORTAL_SCAN_IDLE_TIMEOUT_MS });
        const offVisibility = onPageVisibility((visible) => {
            const scan = portalScanRef.current;
            if (visible && (!scan || Date.now() - scan.at > PORTAL_RESCAN_MS)) fetchPortalUnseen(accountName);
        });
        const offSeen = subscribePortalSeen((account) => {
            if (account === accountName) applyPortalUnseen(account);
        });
        return () => {
            cancelIdle(handle);
            offVisibility();
            offSeen();
            portalScanToken.current++;   // a scan still out belongs to the outgoing account
        };
    }, [accountName, fetchPortalUnseen, applyPortalUnseen]);

    // ---- Discover data (derived) ----
    // Governance portals: logged-in users only — MainView drops the
    // section when the array is empty (same mechanism as Friends while
    // logged out). When logged in: ALWAYS the proposals row plus all eight
    // portals, in utils/constants order. A tile always shows its themed
    // icon and carries its translated label (a thunk — see portalTitle);
    // once a fetched community whose chain name equals the portal id
    // appears, only its title is taken over — a preset portal never shows
    // the community's avatar image — so the grid is visible and looks the
    // same from the very first paint. Enrichment only changes what a tile
    // is called, never where it links: every tile navigates to its
    // canonical id.
    const governance = useMemo(() => {
        if (!isLoggedIn) return { proposals: null, portals: [] };
        const byId = new Map();
        for (const c of communities) {
            if (c && c.name) byId.set(c.name, c);
        }
        const tile = (def) => {
            const match = byId.get(def.id);
            const look = PORTAL_PRESENTATION[def.name] || {};
            return {
                key: def.name,
                id: def.id,
                title: (match && match.title) || null,
                label: look.label || null,
                sublabel: look.sublabel || null,
                icon: look.icon || Community
            };
        };
        return { proposals: tile(PROPOSALS_PORTAL), portals: COMMUNITY_PORTALS.map(tile) };
    }, [isLoggedIn, communities]);
    const proposalsPortal = governance.proposals;
    const governancePortals = governance.portals;

    // Random samples for the two "Trending" sections. Indices are keyed on
    // LENGTH so the image-enrichment pass (new array identity, same length)
    // re-reads fresh objects without reshuffling the visible pick.
    // Tags fall back to the curated TAGS constant when the trending fetch
    // returned nothing, so tag navigation (and the home chip leading it)
    // never disappears — the fallback used to sit in the "Recommended tags"
    // closer, which is gone along with "Recommended portals": the view shows
    // the two random samples only, not the full fetched lists behind them.
    const tagSource = tags.length > 0 ? tags : TAGS;
    const trendingTagIdx = useMemo(() => sampleIndices(tagSource.length, DISCOVER_TAGS_MAX), [tagSource.length]);
    const discoverTags = useMemo(
        () => trendingTagIdx.map(i => tagSource[i]).filter(Boolean),
        [trendingTagIdx, tagSource]
    );
    // Portals: the fetched page minus the governance portals, which have
    // their own grid below and never repeat here. The page is sized
    // (COMMUNITIES_FETCH_LIMIT) so this source keeps at least
    // DISCOVER_PORTALS_MAX entries even when every governance portal sits at
    // the top of the ranking. The filter keeps order and is keyed on the
    // chain name, which the enrichment pass never touches — so the source
    // length (and with it the sampled indices) stays put across it.
    const trendingPortalSource = useMemo(
        () => communities.filter(c => c && !GOVERNANCE_PORTAL_IDS.has(c.name)),
        [communities]
    );
    const trendingPortalIdx = useMemo(() => sampleIndices(trendingPortalSource.length, DISCOVER_PORTALS_MAX), [trendingPortalSource.length]);
    const discoverPortals = useMemo(
        () => trendingPortalIdx.map(i => trendingPortalSource[i]).filter(Boolean),
        [trendingPortalIdx, trendingPortalSource]
    );

    return (
        <React.Fragment>
            <div style={containerStyle}>
                {/* The drawer's logo and wordmark: first in the column, and
                    over the top of the scrolling view while the header is
                    in it (menuWordmark / menuWordmarkOver). */}
                {wordmark ? (
                    <div
                        ref={wordmarkRef}
                        className={headerShown ? classes.menuWordmark + " " + classes.menuWordmarkOver : classes.menuWordmark}
                    >
                        {wordmark}
                    </div>
                ) : null}
                {loading ? (
                    <LoadingView classes={classes} />
                ) : !isLoggedIn ? (
                    <LoggedOutHeader
                        classes={classes}
                        onLogin={handleLogin}
                        onSignup={handleSignup}
                        closedMenuAds={closed_menu_ads}
                        onLinkedInClick={handleLinkedInClick}
                        onCloseMenuAds={handleCloseMenuAds}
                        bannerUrl={linkedinBanner}
                    />
                ) : null}

                {/* The single scrolling view. Logged out (or loading) it
                    flex-fills under the header above; logged in it is the
                    whole panel, and the header is its first child — stuck to
                    its top and folding as it scrolls (LoggedInHeader), with
                    the banner next in the flow.
                    data-tour marks it for Index's first-visit tour, whose
                    Info step scrolls it down to the last section: the tour's
                    end brings it back to the top (resetMenuScroll). */}
                <div
                    ref={scrollRef}
                    className={headerShown ? classes.mainScroll + " " + classes.mainScrollHeaded : classes.mainScroll}
                    data-tour="menu-scroll"
                >
                    {headerShown && (
                        <LoggedInHeader
                            classes={classes}
                            headerRef={headerRef}
                            underWordmark={hasWordmark}
                            profileImage={profileImage}
                            onProfileClick={handleProfileClick}
                            notifAnchorRef={notifAnchorRef}
                            onWalletOpen={handleWalletOpen}
                            onNotificationOpen={handleNotificationOpen}
                            onAppsOpen={handleAppsOpen}
                            appsButtonRef={appsButtonRef}
                            notifCount={notifCount}
                            accountCount={accounts.length}
                            onAccountsOpen={handleAccountsOpen}
                            accountsButtonRef={accountsButtonRef}
                            sessionTimeLeft={sessionTimeLeft}
                            sessionLocked={sessionLocked}
                            username={username}
                            onLogoutClick={handleLogoutClick}
                        />
                    )}
                    {headerShown && (
                        <Fade in timeout={600}><CTASection classes={classes} closed={closed_menu_ads} onLinkedInClick={handleLinkedInClick} onClose={handleCloseMenuAds} bannerUrl={linkedinBanner} /></Fade>
                    )}
                    <MainView
                        classes={classes}
                        proposalsPortal={proposalsPortal}
                        governancePortals={governancePortals}
                        portalUnseen={portalUnseen}
                        friends={friends}
                        feedEnabled={isLoggedIn}
                        trendingTags={discoverTags}
                        trendingPortals={discoverPortals}
                        onGoToCommunity={handleGoToCommunity}
                        onGoToFeed={handleFeedOpen}
                        onGoToFeedPost={handleFeedFocus}
                        onTagClick={handleTagNavigation}
                        onSeeAllPortals={handleSeeAllPortals}
                        onOpenGovernance={handleOpenGovernance}
                        onOpenInfo={handleOpenInfo}
                    />
                </div>
            </div>

            <NotificationsLayer
                logoutModalOpen={logoutModalOpen}
                logoutAccount={logoutAccount}
                pixaAPI={pixaAPI}
                onLogoutModalClose={handleLogoutModalClose}
                onLogoutConfirm={handleLogoutConfirm}
                notifOpen={notifOpen}
                notifAnchor={notifAnchorRef.current}
                onNotificationClose={handleNotificationClose}
                accountName={accountName}
                onUnreadCountChange={handleUnreadCountChange}
            />

            <AppsMenu
                classes={classes}
                open={appsOpen}
                anchorEl={appsButtonRef.current}
                onClose={handleAppsClose}
                onSelect={handleAppSelect}
            />

            <AccountsMenu
                classes={classes}
                open={accountsOpen && isLoggedIn}
                anchorEl={accountsButtonRef.current}
                onClose={handleAccountsClose}
                accounts={accounts}
                images={accountImages}
                now={now}
                switching={switchingTo}
                onSwitch={handleSwitchAccount}
                onAdd={handleAddAccount}
            />
        </React.Fragment>
    );
};

MenuContent.displayName = "MenuContent";

// ----------------------------------------------------------------------------
// Memoize the entire export.
//
// MenuContent is "always mounted" per the parent. The parent's frequent
// re-renders pass the same props identity (`classes` is stable from
// withStyles, `pixaAPI` is a long-lived singleton, `closed_menu_ads` is a
// small primitive flag, and the drawer's `wordmark` is an element Index
// memoizes), so a memo with a tight comparator gives us a free
// short-circuit at the boundary.
// ----------------------------------------------------------------------------
const MenuContentMemo = React.memo(MenuContent, (prev, next) =>
    prev.closed_menu_ads === next.closed_menu_ads &&
    prev.wordmark === next.wordmark &&
    prev.pixaAPI?.initialized === next.pixaAPI?.initialized &&
    prev.classes === next.classes
);
MenuContentMemo.displayName = "MenuContent(memo)";

export default withStyles(styles)(MenuContentMemo);