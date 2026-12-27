import * as React from "preact/compat";
import { useState, useRef, useLayoutEffect } from "preact/hooks";
import withStyles from "@material-ui/core/styles/withStyles";
import Avatar from "@material-ui/core/Avatar";
import IconButton from "@material-ui/core/IconButton";
import Tooltip from "./LazyTooltip";
import ListItemAvatar from "@material-ui/core/ListItemAvatar";
import ListItem from "@material-ui/core/ListItem";
import ListItemText from "@material-ui/core/ListItemText";
import ListItemIcon from "@material-ui/core/ListItemIcon";
import Menu from "@material-ui/core/Menu";
import MenuItem from "@material-ui/core/MenuItem";
import Divider from "@material-ui/core/Divider";
import Typography from "@material-ui/core/Typography";
import ReplyRounded from "@material-ui/icons/ReplyRounded";
import MoreVertRounded from "@material-ui/icons/MoreVertRounded";
import EditRounded from "@material-ui/icons/EditRounded";
import DeleteOutlineRounded from "@material-ui/icons/DeleteOutlineRounded";
import CodeIcon from "@material-ui/icons/Code";
import LinkIcon from "@material-ui/icons/Link";
import HistoryRounded from "@material-ui/icons/HistoryRounded";
import CircularProgress from '@material-ui/core/CircularProgress';
import * as clipboard from "clipboard-polyfill";
import ArrowUpDropCircle from '../icons/ArrowUpDropCircle';
import ArrowUpDropCircleOutline from '../icons/ArrowUpDropCircleOutline';
import ArrowDownDropCircle from '../icons/ArrowDownDropCircle';
import ArrowDownDropCircleOutline from '../icons/ArrowDownDropCircleOutline';
import useLiveTimeAgo from "../hooks/useLiveTimeAgo";
import { HISTORY, buildCommentFocusHash, parsePostUrl, profilePath } from "../utils/constants";
import { link } from "../utils/link";
import * as actions from "../actions/utils";
import { voteSign } from "../utils/voteValue";
import { votesWithLocalVote } from "../utils/voteSync";
import { safeHTML } from "../utils/api/sanitizer";
import ProfileHoverAnchor from "./ProfileHoverCard";
import ImageLightbox from "./ImageLightbox";
import EditedMark from "./EditedMark";
import { isEdited } from "../utils/postHistory";

import { t, tnode, getRevision } from "../utils/text";

import { withLanguage } from "../utils/withLanguage";

// Hoisted static styles — were inline literals re-created on every render.
const ST_D_INLINE_FLEX = { display: 'inline-flex' };
const ST_CUR_POINTER__MR_NEG4__ML_4 = { cursor: 'pointer', marginRight: 4, marginLeft: -4 };
const ST_ML_AUTO__D_FLEX__AI_CENTER = { marginLeft: 'auto', display: 'flex', alignItems: 'center', gap: '8px' };
const ST_D_FLEX__AI_FLEX_START = { display: "flex", alignItems: "flex-start" };
const ST_MB_4__D_BLOCK__FLEX_1 = { marginBottom: 4, display: "block", flex: 1, minWidth: 0 };
const ST_C_999 = { color: "#999" };
const ST_C_DDD__FS_14 = { color: "#ddd", fontSize: 14 };
const ST_LH_1REM__LS_0__D_BLOCK = { lineHeight: "1rem", letterSpacing: 0, display: "block" };

// ── Image lightbox on comment images ──
// Same viewer, same rule as the article images in BlogPostDialog: emoji-sized
// inline images stay put, and an image wrapped in a link navigates.
const LIGHTBOX_MIN_SOURCE_PX = 48;
// The viewer is portaled to <body>, because a comment can sit inside a
// transformed or clipping ancestor (virtualized rows, drawers) that would
// trap its position: fixed. This layer lifts it above the hosts it opens
// from — the post / blog backdrops (drawer + 1 = 1201) and MUI dialogs
// (1300) — and stays below snackbars (1400) and tooltips (1500). It has no
// box of its own; the viewer inside is fixed to the viewport.
const LIGHTBOX_LAYER_STYLE = { position: "relative", zIndex: 1350 };

/** Nearest ancestor of `el` that actually scrolls vertically, or null. */
function scrollParentOf(el) {
    let node = el && el.parentElement;
    while (node && node !== document.body && node !== document.documentElement) {
        if (node.scrollHeight > node.clientHeight) {
            const overflowY = window.getComputedStyle(node).overflowY;
            if (overflowY === "auto" || overflowY === "scroll" || overflowY === "overlay") return node;
        }
        node = node.parentElement;
    }
    return null;
}
const ST_C_888 = { color: '#888' };
const ST_ML_8 = { marginLeft: 8 };

// tnode() hands a sentence back as [text, element, text, …]. The words take
// `style` (the muted colour the lone " said " span used to have); the
// elements spliced in keep their own styles.
const mutedWords = (parts, style) => (Array.isArray(parts)
    ? parts.map((p, i) => (typeof p === "string" ? <span key={"w" + i} style={style}>{p}</span> : p))
    : <span style={style}>{parts}</span>);

/**
 * Render user-supplied markdown at the correct trust tier.
 *
 * pixaproxyapi documents four WASM-backed tiers and states that every string
 * reaching dangerouslySetInnerHTML must pass through one of them. Until now
 * none of them had a single caller: every site used safeHTML(), which applies
 * the POST allowlist — headings, tables, images — to comment bodies, and does
 * no markdown rendering at all.
 *
 * sanitizeCommentHTML() renders AND sanitises at the comment tier in one
 * synchronous call. safeHTML stays as the fallback for the case where `api`
 * has not been threaded in yet, so this can never render less safely than it
 * did before.
 */
function renderCommentBody(api, body) {
    if (!body) return "";
    if (api && typeof api.sanitizeCommentHTML === "function") return api.sanitizeCommentHTML(body);
    return safeHTML(body);
}

const DATE_TOOLTIP_FORMAT = {
    weekday: 'long',
    year: 'numeric',
    month: 'long',
    day: 'numeric',
    hour: 'numeric',
    minute: 'numeric'
};

function renderPostBody(api, body) {
    if (!body) return "";
    if (api && typeof api.sanitizePostHTML === "function") return api.sanitizePostHTML(body);
    return safeHTML(body);
}

// CommentInList is a class component, so the live-timeago hook can't run in
// it directly — this leaf carries it instead. Each mounted comment holds one
// watcher (age-scaled cadence: per-second under a minute old, per-minute
// under an hour, per-hour under a day, then daily), released when the
// comment unmounts. A tick re-renders ONLY this span: the comment's
// WASM-sanitized body never re-renders on the clock. The prop spread carries
// the listeners LazyTooltip gives its child.
function LiveTimeAgoSpan({ date, options, ...rest }) {
    const label = useLiveTimeAgo(date, options);
    return <span {...rest}>{label}</span>;
}


// How many comment levels to render inline before navigation is required.
// 3 -> the comment itself (level 1), its direct replies (level 2) and their
// replies (level 3). Deeper levels are reached via "Show Replies".
// Exported: a host that opens a thread on a pinned comment (PostDialog's
// "#replies&focus=…") needs it to know which level is the last one drawn.
export const MAX_VISIBLE_DEPTH = 3;

/**
 * Shareable link to one comment. A comment has no page of its own: its link
 * is the post it sits under, opened on the thread with this comment pinned —
 * "#replies&focus=<b64url(author/permlink)>", the deep-link PostDialog and
 * BlogPostDialog both read (PaperCardReply and Profile build the same one).
 *
 * CommentInList only renders inside those two dialogs, and they keep the
 * address bar on the open post's URL — their own "copy link" copies it — so
 * the post part comes from there, through parsePostUrl: canonical, with any
 * "+meta" overlay suffix and the current drawer hash left behind. Off a post
 * URL there is no thread to point at, so no link (null) rather than a wrong one.
 */
function commentLinkOf(c) {
    const d = c || {};
    const author = d.username || (d.author || {}).username || "";
    const permlink = d.permlink || "";
    const post = parsePostUrl(HISTORY.location && HISTORY.location.pathname);
    if (!post || !author || !permlink) return null;
    const origin = (typeof window !== "undefined" && window.location && window.location.origin) || "";
    return origin + "/" + post.tag + "/@" + post.author + "/" + post.permlink
        + buildCommentFocusHash(author, permlink);
}

/* ── Live comment edits ────────────────────────────────────────────────
 * A host dialog patches its own top level after api.broadcast.updateComment,
 * but the replies rendered inline below a comment live in that comment's
 * _loadedReplies — out of the host's reach — so an edited reply kept its old
 * text. Hosts report each edit through applyCommentEdit(): mounted nodes swap
 * the new body into the replies they loaded, at once, and withCommentEdits()
 * replays it over freshly fetched comments for LIVE_EDIT_TTL_MS, so a fetch
 * that lands before the chain / indexer serves the edit (the comment poll
 * after posting, a breadcrumb hop, an inline reload) can't put the old text
 * back. Past that window the server is authoritative again.
 * Keys are the global "author/permlink" identity.
 * An edit applied this way also dates the comment (`last_update`), so its
 * "Edited" mark shows at once.
 */
const LIVE_EDIT_TTL_MS = 2 * 60 * 1000;
const liveEdits = new Map();            // "author/permlink" → { body, at }
const liveEditListeners = new Set();    // one per mounted CommentInList

function commentKeyOf(c) {
    const d = c || {};
    return (d.username || (d.author || {}).username || "") + "/" + (d.permlink || "");
}

function liveEditFor(key) {
    const e = liveEdits.get(key);
    if (!e) return null;
    if (Date.now() - e.at > LIVE_EDIT_TTL_MS) { liveEdits.delete(key); return null; }
    return e;
}

/** Record an edit that landed on chain. `body` is in the form the host keeps
 *  in its comment objects (sanitized HTML). Updates every mounted thread. */
export function applyCommentEdit(author, permlink, body) {
    if (!author || !permlink || typeof body !== "string") return;
    liveEdits.set(author + "/" + permlink, { body, at: Date.now() });
    liveEditListeners.forEach((fn) => {
        try { fn(); } catch (e) { console.warn("[CommentInList] live edit listener failed:", e && e.message); }
    });
}

/** `comments` with live edits applied — the same array when none applies,
 *  so memoized consumers keep their identity. */
export function withCommentEdits(comments) {
    if (!Array.isArray(comments) || liveEdits.size === 0) return comments;
    let out = null;
    for (let i = 0; i < comments.length; i++) {
        const c = comments[i];
        const e = c ? liveEditFor(commentKeyOf(c)) : null;
        if (e && c.body !== e.body) {
            if (!out) out = comments.slice();
            out[i] = { ...c, body: e.body, last_update: Math.max(c.last_update || 0, e.at) };
        }
    }
    return out || comments;
}

const styles = theme => ({
    // The comment's text. Images big enough to open in the lightbox (see
    // _on_body_click) say so with the cursor; a linked image navigates.
    commentBody: {
        "& img": { cursor: "zoom-in" },
        "& a img": { cursor: "pointer" },
        "& img.emoji, & img[width='16'], & img[width='20']": { cursor: "inherit" },
    },
    card: {
        width: "100%",
        position: "relative",
        borderRadius: "21px",
        transition: 'background-color 275ms cubic-bezier(0.4, 0, 0.2, 1) 5ms',
        "&:hover": {
            backgroundColor: "#29292958",
            transition: 'background-color 275ms cubic-bezier(0.4, 0, 0.2, 1) 275ms',
        },
        "& .MuiAvatar-root": {
            cursor: "pointer",
            borderRadius: "14px"
        },
        "& .MuiListItemAvatar-root": {
            minWidth: "48px"
        },
        "& .MuiListItem-gutters": {
            padding: "0px"
        },
    },
    commentNode: {
        width: "100%",
        // The tree connectors (::before/::after below) sit at z-index -1.
        // Without a stacking context on the thread root they escape to the
        // nearest ancestor context — in BlogPostDialog that is a wrapper
        // OUTSIDE the opaque #101010 comments card, so the whole tree painted
        // underneath the card and was invisible. (PostDialog only worked
        // because its comments panel happens to form a stacking context via
        // will-change/contain.) Isolating the thread root keeps the
        // connectors inside it, in any host.
        position: "relative",
        zIndex: 0,
        isolation: "isolate",
    },
    // Root of a thread: drop a stem from the parent's avatar down to the replies'
    // trunk, so the parent visibly connects to its branches.
    cardHasReplies: {
        "&::before": {
            content: "''",
            position: "absolute",
            left: 32,
            top: 30,
            bottom: 0,
            width: 4,
            backgroundColor: "#202020",
            zIndex: -1
        },
    },
    repliesContainer: {
        position: "relative",
        marginLeft: 32,
    },
    // A single reply in the tree. ::after is the rounded elbow joining it to the
    // trunk; ::before is the trunk continuing down to the next sibling (hidden on
    // the last child, so the branch ends cleanly).
    replyNode: {
        position: "relative",
        paddingLeft: 4,
        "&::before": {
            content: "''",
            position: "absolute",
            left: 0,
            top: 0,
            bottom: 0,
            width: 4,
            backgroundColor: "#202020",
            zIndex: -1
        },
        "&::after": {
            content: "''",
            position: "absolute",
            left: 0,
            top: 0,
            width: 24,
            height: 30,
            borderLeft: "4px solid #202020",
            borderBottom: "4px solid #202020",
            borderBottomLeftRadius: 14,
            zIndex: -1
        },
        "&:last-child::before": {
            display: "none",
        },
    },
    // ── Focused-comment highlight (deep-link "#replies&focus=…") ──────────
    // The pinned comment renders in its hover state permanently, and every
    // connector segment on the path from the thread root down to it swaps
    // #202020 for a brighter grey so the eye can follow the branch. These
    // classes sit AFTER their base classes on purpose: same specificity,
    // later in the sheet wins.
    cardFocused: {
        backgroundColor: "#29292958",
    },
    // Stem of an on-path parent — the vertical drop from its avatar into the
    // replies that lead to the focused comment.
    cardHasRepliesFocusPath: {
        "&::before": { backgroundColor: "#4d4d4d" },
    },
    // The on-path reply itself: its elbow (the vertical + the turn into the
    // comment) brightens. Its own downward trunk stays dim — the path ends at
    // it (or continues through its OWN stem), never past it to later siblings.
    replyNodeFocusElbow: {
        "&::after": {
            borderLeftColor: "#4d4d4d",
            borderBottomColor: "#4d4d4d",
        },
    },
    // Siblings ABOVE the on-path reply: the trunk running alongside them is
    // part of the path, so their vertical segments brighten — the trunk and
    // the vertical half of their elbow — while the turn into them stays dim.
    replyNodeFocusTrunk: {
        "&::before": { backgroundColor: "#4d4d4d" },
        "&::after": { borderLeftColor: "#4d4d4d" },
    },
    repliesLoading: {
        display: "flex",
        alignItems: "center",
        padding: "8px 0 8px 28px",
        color: "#888",
    },
    subheaderName: {
        color: "#aaa",
        cursor: "pointer",
        fontWeight: "bold"
    },
    replyText: {
        color: "#666"
    },
    replyTextPointer: {
        cursor: "pointer",
        color: "#666"
    },
    replyButton: {
        cursor: "pointer",
        color: "#999"
    },
    subheaderBy: {
        color: "#aaa"
    },
    subheaderDate: {
        color: "#ddd"
    },
    voted: {
        color: '#eee',
        transition: 'color 275ms cubic-bezier(0.4, 0, 0.2, 1) 5ms',
        "& svg": {
            transform: "scale(1)",
        }
    },
    votedAnimated: {
        color: '#eee',
        transition: 'color 275ms cubic-bezier(0.4, 0, 0.2, 1) 5ms',
        "& svg": {
            animation: "$growOnce both 350ms cubic-bezier(0.4, 0, 0.2, 1) 0ms",
            "@global": {
                "@keyframes growOnce": {
                    "0%": {
                        transform: "scale(1)",
                    },
                    "25%": {
                        transform: "scale(.85)",
                    },
                    "50%": {
                        transform: "scale(1.3)",
                    },
                    "100%": {
                        transform: "scale(1)",
                    },
                }
            },
        }
    },
    vote: {
        color: '#888',
        transition: 'color 275ms cubic-bezier(0.4, 0, 0.2, 1) 5ms',
        '&:hover': {
            color: '#bbb',
            transition: 'color 275ms cubic-bezier(0.4, 0, 0.2, 1) 5ms',
        },
    },
    voteLoading: {
        color: '#888',
        transition: 'color 275ms cubic-bezier(0.4, 0, 0.2, 1) 5ms',
        '&:hover': {
            color: '#bbb',
            transition: 'color 275ms cubic-bezier(0.4, 0, 0.2, 1) 5ms',
        },
    },
    voteButtonWrapper: {
        position: 'relative',
        display: 'inline-flex',
        // Let the floating +1 / -1 escape the button bounds without clipping.
        overflow: 'visible',
    },
    voteProgress: {
        position: 'absolute',
        top: '50%',
        left: '50%',
        marginTop: -14,
        marginLeft: -14,
        color: '#bbb'
    },
    // Floating "+1" rises / "-1" falls while fading — shown only for a fresh vote.
    '@keyframes floatUp': {
        '0%':   { opacity: 0, transform: 'translateX(-50%) translateY(2px) scale(0.7)' },
        '20%':  { opacity: 1, transform: 'translateX(-50%) translateY(-2px) scale(1.1)' },
        '100%': { opacity: 0, transform: 'translateX(-50%) translateY(-22px) scale(1)' },
    },
    '@keyframes floatDown': {
        '0%':   { opacity: 0, transform: 'translateX(-50%) translateY(-2px) scale(0.7)' },
        '20%':  { opacity: 1, transform: 'translateX(-50%) translateY(2px) scale(1.1)' },
        '100%': { opacity: 0, transform: 'translateX(-50%) translateY(22px) scale(1)' },
    },
    floatUp: {
        position: 'absolute',
        left: '50%',
        top: '50%',
        marginTop: '-0.5em',
        pointerEvents: 'none',
        userSelect: 'none',
        whiteSpace: 'nowrap',
        fontWeight: 700,
        fontSize: '0.8rem',
        lineHeight: 1,
        color: '#eee', // soft green; set to '#eee' to match the monochrome palette
        willChange: 'transform, opacity',
        animation: '$floatUp 800ms cubic-bezier(0.22, 1, 0.36, 1) both',
    },
    floatDown: {
        position: 'absolute',
        left: '50%',
        top: '50%',
        marginTop: '-0.5em',
        pointerEvents: 'none',
        userSelect: 'none',
        whiteSpace: 'nowrap',
        fontWeight: 700,
        fontSize: '0.8rem',
        lineHeight: 1,
        color: '#eee', // soft red; set to '#eee' to match the monochrome palette
        willChange: 'transform, opacity',
        animation: '$floatDown 800ms cubic-bezier(0.22, 1, 0.36, 1) both',
    },
    voteActions: {
        display: 'flex',
        alignItems: 'center',
        gap: '4px',
        marginTop: '8px',
    },
    menuButton: {
        color: '#666',
        padding: 4,
        marginLeft: 8,
        '&:hover': {
            color: '#999',
        },
    },
    // The ⋮ menu every comment carries: Copy link and Inspect for everyone,
    // Edit / Delete for the author. The divider between the two groups
    // matches the post card's menu (PaperCardMenuOption).
    commentMenu: {
        '& .MuiPaper-root': {
            backgroundColor: '#1a1a1a',
            borderRadius: '12px',
        },
        '& .MuiMenuItem-root': {
            '&:hover': { backgroundColor: '#2a2a2a' },
        },
        '& .MuiListItemIcon-root': {
            color: '#999',
            minWidth: 36,
        },
        '& .MuiDivider-root': {
            backgroundColor: '#2a2a2a',
            margin: '4px 0',
        },
    }
});

// VoteButton Component (from PaperCardActions)
const VoteButton = React.memo(function VoteButton({
                        classes,
                        direction, // 'up' or 'down'
                        isVoted,
                        isLoading,
                        onVote,
                        disabled,
                        loggedOut,
                        voteNonce = 0,
                    }) {
    // Animation is driven by voteNonce, never derived from isVoted — same
    // contract as VoteButton in PaperCardActions, kept in step deliberately.
    //
    // A false -> true crossing on isVoted is not evidence of a click: it also
    // fires when a recycled row is re-pointed at a different comment and when a
    // background refresh surfaces a vote this instance didn't know about. The
    // class bumps voteNonce only inside a vote callback that succeeded, so a
    // change in it is proof of intent. The mount value is the silent baseline,
    // which covers hydrated votes and the remount that a comment-identity change
    // forces (CommentVoteActions is keyed on author/permlink).
    const [animate, setAnimate] = useState(false);
    const [floats, setFloats] = useState([]);
    const prevNonce = useRef(voteNonce); // baseline = the value we mounted with
    const idCounter = useRef(0);

    // useLayoutEffect so the class swap to votedAnimated and the float insertion
    // happen before paint — no intermediate static frame, so the bounce is clean.
    useLayoutEffect(() => {
        if (voteNonce !== prevNonce.current) {
            prevNonce.current = voteNonce;
            if (isVoted) {
                // the user cast this vote just now, on this comment
                setAnimate(true);
                setFloats((prev) => [...prev, ++idCounter.current]);
                return;
            }
        }
        // Hydrated, refreshed, unvoted, or switched away: stay static, and reset
        // so the next real vote can animate again.
        if (!isVoted) setAnimate(false);
    }, [voteNonce, isVoted]);

    const removeFloat = (id) =>
        setFloats((prev) => prev.filter((f) => f !== id));

    const getIcon = () => {
        if (direction === 'up') {
            return isVoted ? <ArrowUpDropCircle /> : <ArrowUpDropCircleOutline />;
        }
        return isVoted ? <ArrowDownDropCircle /> : <ArrowDownDropCircleOutline />;
    };

    const getClassName = () => {
        if (isLoading) return classes.voteLoading;
        if (!isVoted) return classes.vote;
        // Bounce only for a vote cast in this session, on this comment;
        // hydrated votes and re-pointed rows stay static.
        return animate ? classes.votedAnimated : classes.voted;
    };

    const floatClass = direction === 'up' ? classes.floatUp : classes.floatDown;
    const floatLabel = direction === 'up' ? '+1' : '−1';

    const button = (
        <div className={classes.voteButtonWrapper}>
            <IconButton
                className={getClassName()}
                aria-label={direction === 'up'
                    ? t("components.comment_in_list.upvote")
                    : t("components.comment_in_list.downvote")}
                onClick={loggedOut ? undefined : onVote}
                disabled={loggedOut || disabled || isLoading}
                size="small"
            >
                {getIcon()}
            </IconButton>
            {isLoading && (
                <CircularProgress
                    size={28}
                    thickness={4}
                    className={classes.voteProgress}
                />
            )}
            {floats.map((id) => (
                <span
                    key={id}
                    className={floatClass}
                    onAnimationEnd={() => removeFloat(id)}
                    aria-hidden="true"
                >
                    {floatLabel}
                </span>
            ))}
        </div>
    );

    if (loggedOut) {
        return (
            <Tooltip title={t("words.log_in_or_create_an_account_to_2")} arrow>
                <span style={ST_D_INLINE_FLEX}>{button}</span>
            </Tooltip>
        );
    }

    return button;
});

// Number Component (from PaperCardActions)
const Number = React.memo(function Number({
                    classes,
                    count,
                    isVoted,
                    onClick,
                }) {
    return (
        <span
            onClick={onClick}
            className={'monospace ' + (isVoted ? classes.voted : classes.vote)}
            style={ST_CUR_POINTER__MR_NEG4__ML_4}
        >
            {count}
        </span>
    );
});

// CommentVoteActions Component
// Memoized: a comment renders again for each of its replies loads, its menu and
// its viewer, and none of them concern the votes. `words` (the revision of the
// translations) is there to be compared.
const CommentVoteActions = React.memo(function CommentVoteActions({
                                classes,
                                upvoteLoading,
                                downvoteLoading,
                                voted,
                                voteNonce = 0,
                                handleUpvote,
                                handleDownvote,
                                upVotesNumber,
                                downVotesNumber,
                                triggerPositiveVotes,
                                triggerNegativeVotes,
                                numberReplies,
                                onShowReplies,
                                canShowReplies,
                                onReply,
                                loggedOut,
                                words,
                            }) {
    return (
        <div className={classes.voteActions}>
            <VoteButton
                classes={classes}
                direction="up"
                isVoted={voted > 0}
                isLoading={upvoteLoading}
                onVote={handleUpvote}
                disabled={upvoteLoading || downvoteLoading}
                loggedOut={loggedOut}
                voteNonce={voteNonce}
                words={words}
            />
            <Number
                classes={classes}
                count={upVotesNumber}
                isVoted={voted > 0}
                onClick={triggerPositiveVotes}
            />
            <VoteButton
                classes={classes}
                direction="down"
                isVoted={voted < 0}
                isLoading={downvoteLoading}
                onVote={handleDownvote}
                disabled={upvoteLoading || downvoteLoading}
                loggedOut={loggedOut}
                voteNonce={voteNonce}
                words={words}
            />
            <Number
                classes={classes}
                count={downVotesNumber}
                isVoted={voted < 0}
                onClick={triggerNegativeVotes}
            />
            <span style={ST_ML_AUTO__D_FLEX__AI_CENTER}>
                {canShowReplies && numberReplies > 0 && (
                    <Tooltip arrow title={t("components.comment_in_list.show_all_replies")}>
                        <span
                            className={classes.replyTextPointer}
                            onClick={onShowReplies}
                        >
                            {t("components.comment_in_list.show_replies", {
                                numberReplies: numberReplies
                            })}
                        </span>
                    </Tooltip>
                )}
                <Tooltip arrow title={t("components.comment_in_list.reply_to_the_comment")}>
                    <IconButton aria-label={t("components.comment_in_list.reply_to_comment")} onClick={onReply} size="small">
                        <ReplyRounded className={classes.replyButton} />
                    </IconButton>
                </Tooltip>
            </span>
        </div>
    );
});

class CommentInList extends React.PureComponent {

    constructor(props) {
        super(props);

        // Resolve initial vote from active_votes
        const initialVoted = this._resolve_initial_voted(props.data, props.account);

        this.st4te = {
            classes: props.classes,
            data: props.data,
            api: props.api || null,
            account: props.account || null,
            visible: props.visible,
            is_scrolling: props.is_scrolling,
            locales: props.locales,
            // Everything componentWillReceiveProps compares is set right here,
            // so the first render of the host is no reason to render again.
            _init: true,
            selected: props.selected,
            column_width: props.column_width,
            key: props.key,
            id: props.id,
            rowIndex: props.rowIndex,
            columnIndex: props.columnIndex,
            style: props.style || {},
            _history: HISTORY,
            _root: undefined,
            _has_been_visible: false,
            voted: initialVoted,
            _initialVoted: initialVoted,
            // Bumped only by a vote that succeeded in this session; the sole
            // trigger for the vote-button animation.
            _voteNonce: 0,
            upvoteLoading: false,
            downvoteLoading: false,
            _menu_anchor: null,
            // The ⋮ Menu mounts on its first open and then stays (see _open_menu).
            _menu_mounted: false,
            depth: props.depth || 0,
            _loadedReplies: undefined,
            // data.children as it was when _loadedReplies was asked for: the
            // list is only good for that count (see _maybe_load_replies).
            _loadedChildren: undefined,
            _repliesLoading: false,
        };
        // One number per reply load: an answer is only taken by the load that
        // is still the current one.
        this._repliesTicket = 0;
        this._unmounted = false;
        // { id, source, src, alt } while ImageLightbox shows one of this
        // comment's images. Kept off st4te: componentWillReceiveProps
        // rebuilds that from props, and the viewer is not a prop.
        this._lightbox = null;
        this._lightboxSeq = 0;   // remounts ImageLightbox for every opening
    };

    componentDidMount() {
        liveEditListeners.add(this._on_live_edit);
        this._maybe_load_replies();
    }

    componentWillUnmount() {
        this._unmounted = true;
        liveEditListeners.delete(this._on_live_edit);
    }

    // A host reported an edit (applyCommentEdit): swap it into the replies
    // this node loaded itself. Its own row is its parent's data — the host's
    // list or the parent node's _loadedReplies — patched there and handed down.
    _on_live_edit = () => {
        const loaded = this.st4te._loadedReplies;
        const patched = withCommentEdits(loaded);
        if (patched !== loaded) this.setSt4te({ _loadedReplies: patched }, () => { this.forceUpdate(); });
    };

    componentWillReceiveProps(new_props) {
        var must_init = !this.st4te._init;
        var id_changed = new_props.id !== this.st4te.id;
        var is_scrolling_changed = new_props.is_scrolling !== this.st4te.is_scrolling;
        var visible_changed = new_props.visible !== this.st4te.visible;
        var column_width_changed = new_props.column_width !== this.st4te.column_width;
        var style_changed = column_width_changed;
        var selected_changed = new_props.selected !== this.st4te.selected;
        var locales_changed = new_props.locales !== this.st4te.locales;
        var api_changed = new_props.api !== this.st4te.api;
        var account_changed = new_props.account !== this.st4te.account;
        var data_changed = new_props.data !== this.st4te.data;

        var cb = () => {}

        // Always sync api/account
        const extraState = {};
        if (api_changed) extraState.api = new_props.api;
        if (account_changed) extraState.account = new_props.account;

        // Re-resolve vote state when data or account changes
        if (data_changed || account_changed || id_changed) {
            const resolved = this._resolve_initial_voted(new_props.data, new_props.account || this.st4te.account);
            extraState.voted = resolved;
            extraState._initialVoted = resolved;
        }

        // When the underlying comment changes *identity* (different permlink),
        // drop any replies we lazily loaded for the previous one so they re-fetch.
        // A new object for the *same* comment — e.g. a silent background refresh —
        // keeps its loaded replies, so we don't re-hit the network on every poll:
        // _maybe_load_replies (below) only reloads them when that new object
        // carries another `children` count, i.e. when the thread under this
        // comment really changed.
        if (data_changed || id_changed) {
            const prevPermlink = (this.st4te.data || {}).permlink || "";
            const nextPermlink = (new_props.data || {}).permlink || "";
            if (prevPermlink !== nextPermlink) {
                extraState._loadedReplies = undefined;
                extraState._loadedChildren = undefined;
                extraState._repliesLoading = false;
            }
        }

        if(must_init || visible_changed || id_changed || is_scrolling_changed || style_changed || selected_changed || locales_changed || api_changed || account_changed || data_changed){
            this.setSt4te({...new_props, ...extraState, ...{_has_been_visible: visible_changed || this.st4te._has_been_visible, _init: true}}, () => {
                if (must_init || visible_changed || is_scrolling_changed || selected_changed || locales_changed || data_changed) {
                    this.forceUpdate(cb);
                }else if(style_changed){
                    if(typeof this.st4te._root !== "undefined"){
                        var style = new_props.style;
                        this.st4te._root.style.width = style.width + "px";
                        this.st4te._root.style.height = style.height + "px";
                        cb();
                    }else {
                        this.forceUpdate(cb);
                    }
                }
                this._maybe_load_replies(new_props);
            });
        }
    }

    /* ── Image lightbox ────────────────────────────────────────────────
     * A comment's images open in the same near-full-screen viewer as the
     * images of a blog post. The body is sanitized HTML, so its <img> tags
     * carry no handlers of their own: one delegated click picks them up.
     */
    _on_body_click = (e) => {
        const target = e.target;
        if (!target || target.tagName !== "IMG") return;
        if (this._lightbox) return;
        if (target.closest && target.closest("a")) return;   // linked images navigate
        const rect = target.getBoundingClientRect();
        if (rect.width < LIGHTBOX_MIN_SOURCE_PX || rect.height < LIGHTBOX_MIN_SOURCE_PX) return;
        // The click is spent on the picture: a host that reacts to clicks on
        // the comment (selecting it, opening its post) must not also fire.
        e.stopPropagation();
        this._lightboxSeq += 1;
        this._lightbox = {
            id: this._lightboxSeq,
            source: target,
            src: target.currentSrc || target.src,
            alt: target.alt || "",
        };
        this.forceUpdate();
    }

    // The viewer landed back in the comment (or faded out) — unmount it.
    _on_lightbox_closed = () => {
        if (!this._lightbox) return;
        this._lightbox = null;
        if (!this._unmounted) this.forceUpdate();
    }

    // Drag-away (touch) and wheel-away keep the comments moving under the
    // viewer, as the article does in BlogPostDialog. The scroller is looked
    // up from the image each time: the same comment renders in several hosts.
    _on_lightbox_scroll = (dy) => {
        const source = this._lightbox && this._lightbox.source;
        const scroller = dy && source ? scrollParentOf(source) : null;
        if (scroller) scroller.scrollTop += dy;
    }

    setSt4te = (state, callback) => {
        this.st4te = Object.assign(this.st4te, state);
        if(typeof callback == "function"){
            callback();
        }
    }

    _set_root_ref = (element) => {
        if(element === null) { return}
        this.setSt4te({_root: element});
    };

    _open_author = (username) => {
        this.st4te._history.push("/@"+username);
    }

    _show_replies = () => {
        const data = this.st4te.data || {};
        if((data.children || 0) > 0) {
            // Hand the clicked comment (the *parent* of the replies we want to
            // reveal) up to the host. The host re-roots the thread on it, so the
            // Hand the clicked comment up to the host together with its ancestors
            // that are shown inline but aren't in the breadcrumb yet (its
            // inline-shown parents, root-first). The host re-roots the thread on
            // the clicked comment, so it becomes the new top level and its own
            // replies become the next visible
            // level — and the breadcrumb now reflects the full path (…<-parent<-clicked)
            // instead of dropping a level.
            this.props.onShowReplies && this.props.onShowReplies(data, this._ancestor_path());
        }
    };

    // Inline replies render MAX_VISIBLE_DEPTH levels deep, so a nested reply's
    // inline-shown ancestors (its depth-0 root, depth-1 parent, ...) are on
    // screen but not yet in the host's breadcrumb. Surface the whole chain,
    // root-first, so navigation records the complete path rather than skipping
    // levels. `parentData` is kept as a single-ancestor fallback.
    _ancestor_path = () => {
        if (Array.isArray(this.props.ancestorChain)) return this.props.ancestorChain;
        const parent = this.props.parentData;
        return parent ? [parent] : [];
    };

    // Global comment identity — the same "author/permlink" key the focus
    // deep-link encodes (see buildCommentFocusHash in utils/constants).
    _comment_key = (d) => commentKeyOf(d);

    _is_focused = () => !!this.props.focusKey && this._comment_key(this.st4te.data) === this.props.focusKey;

    _is_on_focus_path = () => {
        const keys = this.props.focusPathKeys;
        return Array.isArray(keys) && keys.indexOf(this._comment_key(this.st4te.data)) !== -1;
    };

    // Replies may be supplied eagerly on the data object as `data.replies`, or
    // fetched lazily via an `onLoadReplies(data) => Promise<replies[]>` prop.
    _get_replies = () => {
        const data = this.st4te.data || {};
        if (Array.isArray(data.replies)) return data.replies;
        if (Array.isArray(this.st4te._loadedReplies)) return this.st4te._loadedReplies;
        return [];
    };

    /* Loads the replies this node draws inline — and loads them AGAIN when the
     * comment's `children` count moves.
     *
     * They used to be loaded once per comment and kept for as long as the node
     * stayed mounted, whatever the host's refreshes said. `children` (every
     * descendant, as the indexer counts them) is the one thing a refreshed copy
     * of the comment tells us about the thread below it: a count that moved
     * means a reply was added or removed somewhere under this comment, and the
     * list loaded earlier is no longer that thread. So a reply — the reader's
     * own, sent a moment ago and indexed after this node had loaded, or anyone
     * else's — never appeared under a comment that already had replies; only a
     * comment going from none to some loaded (its first load). A refresh that
     * carries the same count still costs nothing.
     *
     * The reload cascades by itself: this node's new list hands each child a
     * new `data`, whose count is compared the same way.
     */
    _maybe_load_replies = (props) => {
        if (this._unmounted) return;
        const depth = this.st4te.depth || 0;
        const data = this.st4te.data || {};
        const children = data.children || 0;

        // Only levels that render replies inline need the data.
        if (depth >= (MAX_VISIBLE_DEPTH - 1)) return;

        // Supplied eagerly by the host.
        if (Array.isArray(data.replies)) return;

        // Nothing below (any more): whatever was loaded is gone with it.
        if (children <= 0) {
            if (Array.isArray(this.st4te._loadedReplies) && this.st4te._loadedReplies.length > 0) {
                this._repliesTicket++;
                this.setSt4te({ _loadedReplies: undefined, _loadedChildren: undefined, _repliesLoading: false }, () => { this.forceUpdate(); });
            }
            return;
        }

        // A load is out: its answer re-checks the count when it lands.
        if (this.st4te._repliesLoading) return;
        // Loaded, and for this very count. (An answer that came back EMPTY for
        // a comment that has replies settles nothing — _loadedChildren stays
        // unset — so the host's next refresh asks again instead of leaving the
        // comment without its replies for as long as it stays mounted.)
        if (Array.isArray(this.st4te._loadedReplies) && this.st4te._loadedChildren === children) return;

        // From componentWillReceiveProps `this.props` is still the previous
        // set: take the loader of the props being received, or a host that
        // swaps it (PostDialog's is rebuilt when its api arrives) is asked
        // through the one it has just retired.
        const loader = (props || this.props).onLoadReplies;
        if (typeof loader !== "function") return;

        const ticket = ++this._repliesTicket;
        const key = commentKeyOf(data);
        // The list on screen stays up while its replacement loads.
        this.setSt4te({ _repliesLoading: true }, () => { this.forceUpdate(); });

        const settle = (replies) => {
            // Not this node's current load any more: the slot was re-pointed at
            // another comment while the request was out (it has its own load),
            // or the node is gone. The answer used to be taken regardless — the
            // previous comment's replies under the new one.
            if (this._unmounted || ticket !== this._repliesTicket || commentKeyOf(this.st4te.data) !== key) return;
            this.setSt4te(
                // A reload inside the edit window may still serve the old body.
                { _loadedReplies: withCommentEdits(replies), _loadedChildren: replies.length > 0 ? children : undefined, _repliesLoading: false },
                () => { this.forceUpdate(); }
            );
            // The count moved again while this load was out: its answer may
            // predate that. (Only then — an empty answer is retried by the next
            // refresh, never from here, or it would ask in a loop.)
            if (((this.st4te.data || {}).children || 0) !== children) this._maybe_load_replies();
        };

        Promise.resolve(loader(data))
            .then((replies) => { settle(Array.isArray(replies) ? replies : []); })
            .catch((e) => {
                console.warn("[CommentInList] failed to load replies:", e && e.message);
                settle([]);
            });
    };

    /**
     * Rendered + sanitised body, cached per (api, body). This node re-renders on
     * scroll-state flips, visibility, hover-focus, votes and reply loads — and
     * every one of those re-ran the WASM markdown render AND a second safeHTML
     * pass over the result. The body string is immutable for a given comment,
     * so the cache invalidates only when the comment is edited or the slot is
     * re-pointed at another comment. Kept as the object dangerouslySetInnerHTML
     * takes: what is in it has been through safeHTML.
     */
    _body_html = (api, body) => {
        if (this._bodyCacheBody !== body || this._bodyCacheApi !== api) {
            this._bodyCacheBody = body;
            this._bodyCacheApi = api;
            this._bodyCacheHtml = { __html: safeHTML(renderCommentBody(api, body)) };
        }
        return this._bodyCacheHtml;
    };

    /** Locale-formatted date for the timestamp tooltip, cached per (date, locales). */
    _date_tooltip = (date, locales) => {
        if (this._dateCacheDate !== date || this._dateCacheLocales !== locales) {
            this._dateCacheDate = date;
            this._dateCacheLocales = locales;
            this._dateCacheText = new Date(date).toLocaleDateString(locales, DATE_TOOLTIP_FORMAT);
        }
        return this._dateCacheText;
    };

    /** Stable avatar/name click handler — was two fresh closures per render. */
    _open_comment_author = () => {
        const author = (this.st4te.data || {}).author || {};
        this._open_author(author.username);
    };

    /** The ancestors of this comment's replies: a new array only when they are
     *  others, or every render of a comment renders its whole subtree. */
    _chain_for_replies = () => {
        const above = this.props.ancestorChain, data = this.st4te.data;
        if (!this._chain || this._chainAbove !== above || this._chainData !== data) {
            this._chainAbove = above;
            this._chainData = data;
            this._chain = (Array.isArray(above) ? above : []).concat([data]);
        }
        return this._chain;
    };

    _render_reply = (reply, connectorAbove, connectorOnPath) => {
        const { classes, api, account, locales, is_scrolling } = this.st4te;
        const depth = this.st4te.depth || 0;
        const key = (reply && (reply.permlink || reply.id))
            || (reply && reply.author && reply.author.username)
            || undefined;

        // Recurse with the *raw* class and pass `classes` explicitly: withStyles
        // is only applied to the default export, so nested instances would not
        // otherwise receive the injected classes. Grid-only props (style,
        // column_width, rowIndex...) are intentionally omitted — nested replies
        // are not virtualization cells.
        return (
            <CommentInList
                key={key}
                classes={classes}
                data={reply}
                api={api}
                account={account}
                locales={locales}
                is_scrolling={is_scrolling}
                depth={depth + 1}
                parentData={this.st4te.data}
                ancestorChain={this._chain_for_replies()}
                __i18nRev={this.props.__i18nRev}
                onShowReplies={this.props.onShowReplies}
                onReply={this.props.onReply}
                onEdit={this.props.onEdit}
                onDelete={this.props.onDelete}
                onLoadReplies={this.props.onLoadReplies}
                focusKey={this.props.focusKey}
                focusPathKeys={this.props.focusPathKeys}
                connectorAbove={connectorAbove}
                connectorOnPath={connectorOnPath}
            />
        );
    };

    _handle_reply = () => {
        this.props.onReply && this.props.onReply(this.st4te.data, this._ancestor_path());
    };

    // ── 3-dot menu: copy link + inspect (everyone), edit / delete (own) ──
    // Every comment shows the button now, so the Menu is not rendered until
    // the first open: a long thread would otherwise carry one closed
    // Menu → Popover → Modal per comment, re-run on each of its re-renders.
    // Once mounted it stays, so the close transition still plays.
    _open_menu = (e) => {
        if (e && e.stopPropagation) e.stopPropagation();
        this.setSt4te({ _menu_anchor: e.currentTarget, _menu_mounted: true }, () => { this.forceUpdate(); });
    };

    _close_menu = () => {
        this.setSt4te({ _menu_anchor: null }, () => { this.forceUpdate(); });
    };

    _handle_edit = () => {
        const data = this.st4te.data;
        this.setSt4te({ _menu_anchor: null }, () => { this.forceUpdate(); });
        this.props.onEdit && this.props.onEdit(data);
    };

    _handle_delete = () => {
        const data = this.st4te.data;
        this.setSt4te({ _menu_anchor: null }, () => { this.forceUpdate(); });
        this.props.onDelete && this.props.onDelete(data);
    };

    // Inspect: the comment's raw chain payload in the Data Inspector — the
    // same dialog a post card's "Inspect Data" opens (PaperCardMenuOption).
    // A comment is chain content like a post, so DataViewerDialog reads
    // author.username / permlink off `data` and fetches it fresh
    // (get_content, raw). It is a global dialog, so no host has to wire a
    // handler, and inspecting needs no login.
    _handle_inspect = () => {
        const data = this.st4te.data;
        this.setSt4te({ _menu_anchor: null }, () => { this.forceUpdate(); });
        if (data) actions.trigger_data_viewer(data);
    };

    // Edit history: what the comment said before it was edited, version by
    // version (PostHistoryDialog) — the entry a post card's menu has for an
    // edited post, on an edited comment. A global dialog like the inspector:
    // no host to wire, no login needed.
    _handle_history = () => {
        const data = this.st4te.data || {};
        this.setSt4te({ _menu_anchor: null }, () => { this.forceUpdate(); });
        const author = (data.author || {}).username || data.username || "";
        if (author && data.permlink) actions.trigger_post_history({ author, permlink: data.permlink });
    };

    // Copy link: the comment's deep-link (commentLinkOf), built at click time
    // and written inside the click itself — browsers only let the clipboard be
    // written during the user gesture. Copied through clipboard-polyfill like
    // the host dialogs' own link, with the post card menu's snackbars.
    _handle_copy_link = () => {
        const link = commentLinkOf(this.st4te.data);
        this.setSt4te({ _menu_anchor: null }, () => { this.forceUpdate(); });
        if (!link) return;
        clipboard.writeText(link).then(
            () => { actions.trigger_snackbar(t("words.link_copied_to_clipboard")); },
            () => { actions.trigger_snackbar(t("components.paper_card_menu_option.failed_to_copy_link")); }
        );
    };

    // Edit / Delete are for the comment's own author only — and only when
    // the parent dialog actually wired the handlers (modifications are
    // dialog-only by design). Copy link and Inspect are for everyone.
    _is_own_comment = () => {
        const { data, account } = this.st4te;
        if (!account || !data) return false;
        const authorUsername = (data.author || {}).username || data.username || "";
        return !!authorUsername && authorUsername === account;
    };

    _resolve_initial_voted = (data, account) => {
        if (!account || !data || !Array.isArray(data.active_votes)) return 0;
        const myVote = data.active_votes.find(v => v && v.voter === account);
        // rshares first, then percent/weight — see voteSign in utils/voteValue.
        return myVote ? voteSign(myVote) : 0;
    }

    _resolveVoter = () => {
        const { account, api } = this.st4te;
        if (account) return account;
        if (api) {
            if (api.keyManager && api.keyManager.activeAccount) return api.keyManager.activeAccount;
            if (api.keyManager && api.keyManager.getActiveAccount) {
                const km = api.keyManager.getActiveAccount();
                if (km) return km;
            }
            if (api.sessionManager && api.sessionManager.currentAccount) return api.sessionManager.currentAccount;
        }
        return null;
    }

    _handleUpvote = () => {
        const { api, data, voted, upvoteLoading, downvoteLoading } = this.st4te;
        if (upvoteLoading || downvoteLoading) return;

        const voter = this._resolveVoter();
        if (!voter) return;
        if (!api) return;

        const authorUsername = data.username || (data.author || {}).username || "";
        const permlink = data.permlink;
        if (!authorUsername || !permlink) return;

        const newVoted = voted !== 1 ? 1 : 0;
        const weight = newVoted === 1 ? 10000 : 0;

        this.setSt4te({ upvoteLoading: true }, () => { this.forceUpdate(); });

        api.broadcast.vote(voter, authorUsername, permlink, weight)
            .then((res) => {
                // res.outcome: 'nothing' | 'positive' | 'negative' | 'withdrawal'
                if (!res || res.outcome === 'nothing') {
                    // cancelled — clear the loading flag, leave the vote unchanged
                    this.setSt4te({ upvoteLoading: false }, () => { this.forceUpdate(); });
                    return;
                }
                const w = res.weight || 0;
                this.setSt4te({
                    voted: w > 0 ? 1 : w < 0 ? -1 : 0,
                    _voteNonce: (this.st4te._voteNonce || 0) + 1,
                    upvoteLoading: false,
                }, () => { this.forceUpdate(); });
            })
            .catch((e) => {
                console.warn('[CommentInList] upvote failed:', e.message);
                actions.trigger_snackbar(t("components.comment_in_list.vote_failed"));
                this.setSt4te({ upvoteLoading: false }, () => { this.forceUpdate(); });
            });
    };

    _handleDownvote = () => {
        const { api, data, voted, upvoteLoading, downvoteLoading } = this.st4te;
        if (upvoteLoading || downvoteLoading) return;

        const voter = this._resolveVoter();
        if (!voter) return;
        if (!api) return;

        const authorUsername = data.username || (data.author || {}).username || "";
        const permlink = data.permlink;
        if (!authorUsername || !permlink) return;

        const newVoted = voted !== -1 ? -1 : 0;
        const weight = newVoted === -1 ? -10000 : 0;

        this.setSt4te({ downvoteLoading: true }, () => { this.forceUpdate(); });

        api.broadcast.vote(voter, authorUsername, permlink, weight)
            .then((res) => {
                // res.outcome: 'nothing' | 'positive' | 'negative' | 'withdrawal'
                if (!res || res.outcome === 'nothing') {
                    // cancelled — clear the loading flag, leave the vote unchanged
                    this.setSt4te({ downvoteLoading: false }, () => { this.forceUpdate(); });
                    return;
                }
                const w = res.weight || 0;
                this.setSt4te({
                    voted: w > 0 ? 1 : w < 0 ? -1 : 0,
                    _voteNonce: (this.st4te._voteNonce || 0) + 1,
                    downvoteLoading: false,
                }, () => { this.forceUpdate(); });
            })
            .catch((e) => {
                console.warn('[CommentInList] downvote failed:', e.message);
                actions.trigger_snackbar(t("components.comment_in_list.vote_failed"));
                this.setSt4te({ downvoteLoading: false }, () => { this.forceUpdate(); });
            });
    };

    // Voter lists for a comment — the same VotingListModal the post cards
    // open (Index.js → openVotingList), so each vote shows what it is worth.
    // The viewer's own fresh vote rides along as a priced placeholder row.
    _open_votes_list = (sign) => {
        const data = this.st4te.data || {};
        actions.trigger_votes({
            sign,
            votes: votesWithLocalVote(data.active_votes, this._resolveVoter(), this.st4te.voted),
            voter_profiles: data._voter_profiles || {},
        });
    };

    _triggerPositiveVotes = () => { this._open_votes_list('+'); };

    _triggerNegativeVotes = () => { this._open_votes_list('-'); };

    render() {
        const {
            classes,
            style,
            id,
            locales,
            selected,
            is_scrolling,
            _has_been_visible,
            voted,
            _initialVoted,
            upvoteLoading,
            downvoteLoading
        } = this.st4te;

        const data = this.st4te.data || {};
        const author = data.author || {};
        const numberReplies = data.children || 0;
        // The ⋮ menu is always shown: Copy link and Inspect are for everyone.
        // Edit / Delete join it on the viewer's own comment, when the host
        // wired them. The link is only worked out once the menu has mounted
        // (first open), and stays through the close animation; the click
        // builds it afresh.
        const isOwnComment = this._is_own_comment();
        const canEdit = isOwnComment && typeof this.props.onEdit === "function";
        const canDelete = isOwnComment && typeof this.props.onDelete === "function";
        const commentLink = this.st4te._menu_mounted ? commentLinkOf(data) : null;
        // Edited after it was posted (utils/postHistory): "· Edited" follows
        // the date, and the menu offers the history.
        const authorUsername = author.username || data.username || "";
        const wasEdited = isEdited(data);

        const depth = this.st4te.depth || 0;
        const replies = this._get_replies();
        const inlineLevel = depth < (MAX_VISIBLE_DEPTH - 1);
        const renderRepliesInline = inlineLevel && replies.length > 0;
        // Replies on their way: a load is out, or the first one is about to
        // start (componentDidMount / a re-pointed slot).
        const repliesLoading = !!this.st4te._repliesLoading
            || (inlineLevel && numberReplies > 0 && !Array.isArray(data.replies)
                && !Array.isArray(this.st4te._loadedReplies) && typeof this.props.onLoadReplies === "function");
        // "Show Replies" is the way down to replies that are NOT drawn here.
        // That is always the case on the deepest visible level (depth
        // MAX_VISIBLE_DEPTH - 1), whose replies are never rendered. Above it
        // the replies are inline — unless their load came back empty or failed
        // (a network error, an indexer that is behind, a host that wires no
        // loader): the comment then said nothing of its replies and offered no
        // way to reach them. It offers the same link, and the host opens the
        // thread with a fetch of its own.
        const showRepliesButton = numberReplies > 0 && !renderRepliesInline && !repliesLoading
            && (!inlineLevel || typeof this.props.onShowReplies === "function");

        // Delta from initial state — avoids double-counting votes already in data counts
        const upVotesNumber = (data.upVotesNumber || 0) + (voted === 1 ? 1 : 0) - (_initialVoted === 1 ? 1 : 0);
        const downVotesNumber = (data.downVotesNumber || 0) + (voted === -1 ? 1 : 0) - (_initialVoted === -1 ? 1 : 0);

        // Deep-linked focus ("#replies&focus=…"): the pinned comment keeps its
        // hover look permanently, and an on-path ANCESTOR brightens the stem
        // that drops into the replies leading to it.
        const commentKey = this._comment_key(data);
        const isFocused = this._is_focused();
        const onFocusPath = isFocused || this._is_on_focus_path();

        const commentItem = (
            <ListItem
                key={id}
                className={classes.card
                    + (renderRepliesInline ? " " + classes.cardHasReplies : "")
                    + (renderRepliesInline && onFocusPath && !isFocused ? " " + classes.cardHasRepliesFocusPath : "")
                    + (isFocused ? " " + classes.cardFocused : "")
                    + (selected ? " Mui-selected": "")}
                alignItems="flex-start"
                component={depth > 0 ? "div" : "li"}
            >
                <ListItemAvatar>
                    {/* Avatar and name are links to the author's profile
                        (utils/link): a plain click is _open_comment_author. */}
                    <Avatar
                        component="a"
                        alt={author.name}
                        {...link(profilePath(author), this._open_comment_author)}
                        src={author.image}
                    />
                </ListItemAvatar>
                <ListItemText
                    primary={
                        <span style={ST_D_FLEX__AI_FLEX_START}>
                            <Typography
                                component="span"
                                variant="body2"
                                color="textPrimary"
                                style={ST_MB_4__D_BLOCK__FLEX_1}
                            >
                                {mutedWords(tnode("components.comment_in_list.author_said_time", {
                                    // Rich author hover card instead of the old
                                    // raw-@username Tooltip, as on the post and
                                    // reply cards. The anchor adds no element: it
                                    // attaches its pointer listeners to this very
                                    // span. The card is the host page's single
                                    // <ProfileHoverCardLayer/> (Feed, FeedPersonal,
                                    // Profile and Community mount it around both
                                    // dialogs). Click behavior is unchanged.
                                    author: (
                                        <ProfileHoverAnchor api={this.st4te.api} author={author} onOpenProfile={this._open_author}>
                                            <a
                                                className={classes.subheaderName}
                                                {...link(profilePath(author), this._open_comment_author)}
                                            >
                                                {author.name && author.name !== author.username ? author.name : ("@" + (author.username || ""))}
                                            </a>
                                        </ProfileHoverAnchor>
                                    ),
                                    time: (
                                        <Tooltip arrow title={this._date_tooltip(data.date, locales)}>
                                            <LiveTimeAgoSpan date={data.date} />
                                        </Tooltip>
                                    ),
                                }), ST_C_999)}
                                {wasEdited && (
                                    <EditedMark created={data.date} updated={data.last_update}
                                                author={authorUsername} permlink={data.permlink} />
                                )}
                            </Typography>
                            <Tooltip arrow title={t("components.comment_in_list.comment_options")}>
                                <IconButton
                                    size="small"
                                    className={classes.menuButton}
                                    aria-label={t("components.comment_in_list.comment_options")}
                                    onClick={this._open_menu}
                                >
                                    <MoreVertRounded fontSize="small" />
                                </IconButton>
                            </Tooltip>
                            {this.st4te._menu_mounted && (
                                <Menu
                                    className={classes.commentMenu}
                                    anchorEl={this.st4te._menu_anchor}
                                    open={Boolean(this.st4te._menu_anchor)}
                                    onClose={this._close_menu}
                                    keepMounted={false}
                                    MenuListProps={{ dense: true }}
                                >
                                    {/* Copy link and Inspect: the post card menu's
                                        entries, icons and labels, in its order,
                                        so they read the same everywhere. */}
                                    {commentLink && (
                                        <MenuItem onClick={this._handle_copy_link}>
                                            <ListItemIcon>
                                                <LinkIcon fontSize="small" />
                                            </ListItemIcon>
                                            <ListItemText primary={<span style={ST_C_DDD__FS_14}>{t("components.paper_card_menu_option.copy_link")}</span>} />
                                        </MenuItem>
                                    )}
                                    <MenuItem onClick={this._handle_inspect}>
                                        <ListItemIcon>
                                            <CodeIcon fontSize="small" />
                                        </ListItemIcon>
                                        <ListItemText primary={<span style={ST_C_DDD__FS_14}>{t("components.paper_card_menu_option.inspect_data")}</span>} />
                                    </MenuItem>
                                    {wasEdited && (
                                        <MenuItem onClick={this._handle_history}>
                                            <ListItemIcon>
                                                <HistoryRounded fontSize="small" />
                                            </ListItemIcon>
                                            <ListItemText primary={<span style={ST_C_DDD__FS_14}>{t("components.paper_card_menu_option.edit_history")}</span>} />
                                        </MenuItem>
                                    )}
                                    {(canEdit || canDelete) && <Divider />}
                                    {canEdit && (
                                        <MenuItem onClick={this._handle_edit}>
                                            <ListItemIcon>
                                                <EditRounded fontSize="small" />
                                            </ListItemIcon>
                                            <ListItemText primary={<span style={ST_C_DDD__FS_14}>{t("components.comment_in_list.edit_comment")}</span>} />
                                        </MenuItem>
                                    )}
                                    {canDelete && (
                                        <MenuItem onClick={this._handle_delete}>
                                            <ListItemIcon>
                                                <DeleteOutlineRounded fontSize="small" />
                                            </ListItemIcon>
                                            <ListItemText primary={<span style={ST_C_DDD__FS_14}>{t("components.comment_in_list.delete_comment")}</span>} />
                                        </MenuItem>
                                    )}
                                </Menu>
                            )}
                        </span>
                    }
                    secondary={
                        <React.Fragment>
                            <Typography
                                component="span"
                                variant="body1"
                                color="textSecondary"
                                style={ST_LH_1REM__LS_0__D_BLOCK}
                                className={classes.commentBody}
                                onClick={this._on_body_click}
                                dangerouslySetInnerHTML={this._body_html(this.st4te.api, data.body)}
                            />
                            {this._lightbox && React.createPortal(
                                <div style={LIGHTBOX_LAYER_STYLE}>
                                    <ImageLightbox
                                        key={this._lightbox.id}
                                        source={this._lightbox.source}
                                        src={this._lightbox.src}
                                        alt={this._lightbox.alt}
                                        onClosed={this._on_lightbox_closed}
                                        onDragScroll={this._on_lightbox_scroll}
                                    />
                                </div>,
                                document.body
                            )}

                            {/* Keyed by comment identity: when a host reuses this
                                slot for a DIFFERENT comment (index-keyed lists on
                                sort change, recycled grid cells), the vote buttons
                                remount and silently re-baseline — mounting state
                                never animates. Only a genuine false -> true vote
                                transition on the SAME comment fires the bounce. */}
                            <CommentVoteActions
                                key={(data.username || (data.author || {}).username || "") + "/" + (data.permlink || "")}
                                classes={classes}
                                voted={voted}
                                voteNonce={this.st4te._voteNonce || 0}
                                upvoteLoading={upvoteLoading}
                                downvoteLoading={downvoteLoading}
                                handleUpvote={this._handleUpvote}
                                handleDownvote={this._handleDownvote}
                                upVotesNumber={upVotesNumber}
                                downVotesNumber={downVotesNumber}
                                triggerPositiveVotes={this._triggerPositiveVotes}
                                triggerNegativeVotes={this._triggerNegativeVotes}
                                numberReplies={numberReplies}
                                onShowReplies={this._show_replies}
                                canShowReplies={showRepliesButton}
                                onReply={this._handle_reply}
                                loggedOut={!this.st4te.account}
                                words={getRevision()}
                            />
                        </React.Fragment>
                    }
                />
            </ListItem>
        );

        // Inline subtree: every level below the cap renders its own replies
        // (and their loading indicator), so intermediate levels branch exactly
        // like the root does.
        // Which child (if any) continues the focus path: its elbow brightens,
        // and the trunk running through every sibling ABOVE it brightens too,
        // so the lit line is continuous from this node down to the target.
        const fkeys = this.props.focusPathKeys;
        let focusChildIdx = -1;
        if (renderRepliesInline && Array.isArray(fkeys) && fkeys.length) {
            focusChildIdx = replies.findIndex((r) => fkeys.indexOf(this._comment_key(r)) !== -1);
        }
        const inlineReplies = renderRepliesInline && (
            <div className={classes.repliesContainer}>
                {replies.map((reply, i) => this._render_reply(
                    reply,
                    focusChildIdx !== -1 && i < focusChildIdx,
                    i === focusChildIdx
                ))}
            </div>
        );
        // Only while there is nothing to show yet: a reload keeps the current
        // list up and swaps it when the new one lands.
        const repliesLoadingIndicator = repliesLoading && !renderRepliesInline && (
            <div className={classes.repliesLoading}>
                <CircularProgress size={18} thickness={4} style={ST_C_888} />
                <span style={ST_ML_8}>{t("components.comment_in_list.loading_replies")}</span>
            </div>
        );

        // Nested replies are not virtualization cells, so they render without the
        // host's grid style. Each one is wrapped in a replyNode that draws its tree
        // connector — and carries its own subtree. The root (depth 0) owns the
        // measured row and carries the ref the host uses to size it.
        if (depth > 0) {
            return (
                <div
                    className={classes.replyNode
                        + (this.props.connectorOnPath ? " " + classes.replyNodeFocusElbow : "")
                        + (this.props.connectorAbove ? " " + classes.replyNodeFocusTrunk : "")}
                    data-comment-key={commentKey}
                >
                    {commentItem}
                    {inlineReplies}
                    {repliesLoadingIndicator}
                </div>
            );
        }

        return (
            <div ref={this._set_root_ref} className={classes.commentNode} data-comment-key={commentKey}>
                {commentItem}
                {inlineReplies}
                {repliesLoadingIndicator}
            </div>
        );
    }
}

export default withLanguage(withStyles(styles)(CommentInList));