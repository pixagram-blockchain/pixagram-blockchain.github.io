import * as React from 'preact/compat';
import { h } from 'preact';
import { useState, useRef, useLayoutEffect } from 'preact/hooks';

import withStyles from '@material-ui/core/styles/withStyles';
import IconButton from '@material-ui/core/IconButton';
import CardActions from '@material-ui/core/CardActions';
import Tooltip from './LazyTooltip';
import CircularProgress from '@material-ui/core/CircularProgress';
import CommentRounded from '@material-ui/icons/CommentRounded';
import ArrowUpDropCircle from '../icons/ArrowUpDropCircle';
import ArrowUpDropCircleOutline from '../icons/ArrowUpDropCircleOutline';
import ArrowDownDropCircle from '../icons/ArrowDownDropCircle';
import ArrowDownDropCircleOutline from '../icons/ArrowDownDropCircleOutline';
import PixaSupra from '../icons/PixaSupra';
import PayoutSankey from './PayoutSankey';
import { usePrices } from '../hooks/usePrices';
import useVotePayoutEstimate from '../hooks/useVotePayoutEstimate';

import { t, useLanguage, getRevision } from "../utils/text";
import { link } from "../utils/link";

// Mirrors the synchronous seed in hooks/usePrices (PricesAPI's
// DESIGN_BIG_MAC_USD). Only reached when usePrices hands out 0.
const DESIGN_PXS_USD = 6.22;

// Style objects that used to be literals in the JSX — one allocation per
// element per render, and a changed identity for anything comparing props.
// Constants now; none of them depend on props.
const TOOLTIP_ANCHOR_STYLE = { display: 'inline-flex' };
const COUNT_STYLE = { cursor: 'pointer', marginRight: 4, marginLeft: -4 };
const COMMENTS_DISABLED_STYLE = { opacity: 0.5 };
const COMMENTS_ICON_STYLE = { color: 'inherit' };
const COMMENTS_COUNT_STYLE = { cursor: 'pointer', marginRight: 4, marginLeft: -4 };
const COMMENTS_COUNT_DISABLED_STYLE = { cursor: 'default', marginRight: 4, marginLeft: -4 };
const ESTIMATE_MARK_STYLE = { opacity: 0.666, marginRight: 2 };
const FIAT_MARK_STYLE = { opacity: 0.666 };
const SUPRA_ICON_STYLE = { width: '22px', height: '22px', verticalAlign: 'middle', marginLeft: -6 };

const styles = theme => ({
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
    comments: {
        color: '#666',
        transition: 'color 275ms cubic-bezier(0.4, 0, 0.2, 1) 5ms',
        '&:hover': {
            color: '#999',
            transition: 'color 275ms cubic-bezier(0.4, 0, 0.2, 1) 5ms',
        },
    },
    // A post that has replies: same #eee as a cast vote (see `voted`), so the
    // icon reads as "there is something here, click it" rather than as the
    // dim resting state of the vote buttons.
    commentsActive: {
        color: '#666',
        transition: 'color 275ms cubic-bezier(0.4, 0, 0.2, 1) 5ms',
        '&:hover': {
            color: '#999',
            transition: 'color 275ms cubic-bezier(0.4, 0, 0.2, 1) 5ms',
        },
    },
    payout: {
        pointer: 'cursor',
        marginLeft: 'auto',
        marginRight: 8,
        fontSize: "18px",
        color: '#555',
        fontWeight: '500',
    },
    // Right-aligned two-line payout stack: PXS amount on top, the same value
    // converted to the user's display currency underneath.
    payoutWrap: {
        marginLeft: 'auto',
        display: 'flex',
        flexDirection: 'column',
        alignItems: 'flex-end',
        lineHeight: 1.1,
        cursor: 'pointer',
    },
    payoutFiat: {
        marginRight: 11,
        marginTop: 2,
        fontSize: '12px',
        fontWeight: 400,
        color: '#ccc',
        transition: 'color 275ms cubic-bezier(0.4, 0, 0.2, 1) 5ms',
        '&:hover': {
            color: '#fff',
            transition: 'color 275ms cubic-bezier(0.4, 0, 0.2, 1) 5ms',
        },
    },
    actions: {
        color: '#666',
        '& .MuiIconButton-root': { padding: '12px 12px 12px 12px' },
    },
    tooltipRoot: {
        maxWidth: 'min(90vw, 300px)',
        backgroundColor: '#1a1a1a !important',
        borderRadius: '12px',
        color: '#ccc !important',
        padding: '8px 4px !important',
        boxShadow: '0 4px 20px rgba(0,0,0,0.45)',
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

    // --- Floating vote feedback ("+1" rises, "-1" falls) ---------------------
    // Standard JSS keyframes (scoped via $ref). They play once per fresh vote.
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
});

// VoteButton Component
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
    // Animation is driven by voteNonce, never derived from isVoted.
    //
    // Deriving it from a false -> true crossing looked equivalent but wasn't. That
    // crossing also happens when a card is *re-pointed* at a different post — a
    // sort change recycles keyed rows rather than remounting them — and when a
    // background refresh surfaces a vote the card didn't know about. Both are
    // first appearance, not user intent, and both used to bounce.
    //
    // The parent bumps voteNonce only inside a vote callback that succeeded, so a
    // change in it is proof of intent. The value present at mount is the silent
    // baseline, which covers a vote hydrated from active_votes and the remount
    // that a post-identity change forces (see the key= in VoteButtons below).
    const [animate, setAnimate] = useState(false);
    const [floats, setFloats] = useState([]);
    const prevNonce = useRef(voteNonce); // baseline = whatever we mounted with
    const idCounter = useRef(0);

    // useLayoutEffect so the class swap to votedAnimated and the float insertion
    // happen before paint — no intermediate static frame, so the bounce is clean.
    useLayoutEffect(() => {
        if (voteNonce !== prevNonce.current) {
            prevNonce.current = voteNonce;
            if (isVoted) {
                // the user cast this vote just now, on this post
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
        // Grow only for a vote cast in this session, on this post; hydrated
        // votes and re-pointed rows stay static.
        return animate ? classes.votedAnimated : classes.voted;
    };

    const floatClass = direction === 'up' ? classes.floatUp : classes.floatDown;
    const floatLabel = direction === 'up' ? '+1' : '−1';

    const button = (
        <div className={classes.voteButtonWrapper}>
            <IconButton
                className={getClassName()}
                aria-label={direction === 'up'
                    ? t("components.paper_card_actions.upvote")
                    : t("components.paper_card_actions.downvote")}
                onClick={loggedOut ? undefined : onVote}
                disabled={loggedOut || disabled || isLoading}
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
                <span style={TOOLTIP_ANCHOR_STYLE}>{button}</span>
            </Tooltip>
        );
    }

    return button;
});

// Vote count next to a vote button. (This component used to be called
// `Number`, which shadowed the global for the whole module — Payout below
// had to avoid Number.isFinite because of it.)
const VoteCount = React.memo(function VoteCount({
                       classes,
                       count,
                       isVoted,
                       onClick,
                   }) {
    return (
        <span
            onClick={onClick}
            className={'monospace ' + (isVoted ? classes.voted : classes.vote)}
            style={COUNT_STYLE}
        >
            {count}
        </span>
    );
});

// Comments Component
// Always rendered: a post with no replies yet still offers the way into its
// thread, which is where the first reply gets written. The count only shows
// once there is something to count — at 0 the icon stands alone, in the
// resting `comments` colour; with replies, icon and count take
// `commentsActive`. Both open the post on its replies tab through
// onCommentsClick. The dim/disabled look only survives for a host that
// renders the card without a handler.
// `commentsHref` is where that leads — the post's address with its replies
// hash — so both are links (utils/link): a Ctrl+click or the middle button
// opens the thread in a new tab. A card that hands none keeps plain buttons.
const Comments = React.memo(function Comments({ classes, commentsNumber, onCommentsClick, commentsHref }) {
    // Unary plus: the count may arrive as a string from older payloads.
    const count = +commentsNumber || 0;
    const hasReplies = count > 0;

    const disabled = typeof onCommentsClick !== 'function';
    const nav = disabled ? null : link(commentsHref, onCommentsClick);
    const colorClass = (disabled || !hasReplies) ? classes.comments : classes.commentsActive;
    return (
        <span className={colorClass} style={disabled ? COMMENTS_DISABLED_STYLE : undefined}>
            <IconButton
                aria-label={t("words.comments")}
                {...nav}
                disabled={disabled}
                style={COMMENTS_ICON_STYLE}
            >
                <CommentRounded />
            </IconButton>
            {hasReplies && (disabled ? (
                <span className={'monospace'} style={COMMENTS_COUNT_DISABLED_STYLE}>
                    {count}
                </span>
            ) : (
                <a {...nav} className={'monospace'} style={COMMENTS_COUNT_STYLE}>
                    {count}
                </a>
            ))}
        </span>
    );
});

// Payout Component — uses PayoutSankey inside the tooltip
const Payout = React.memo(function Payout({ classes, payout, isEstimate, data, pxsUsdPrice, pxaUsdPrice, currency, fiatRate }) {
    // The headline figure is the pending payout in PXS. Underneath we show the
    // same value in the user's display currency: payout(PXS) × USD/PXS × rate.
    // While the card's own vote is still waiting for the chain refresh,
    // `payout` already includes the estimated value of that vote (see
    // useVotePayoutEstimate in VoteButtons) and `isEstimate` marks the
    // headline with "≈" until the chain figure replaces it.
    const rate = (isFinite(fiatRate) && fiatRate > 0) ? fiatRate : 1;
    const cur = currency || 'USD';
    // Same last-resort seed as usePrices / PricesAPI (design Big Mac price),
    // so an unpriced card and a priced one never disagree by construction.
    const pxsRate = (isFinite(pxsUsdPrice) && pxsUsdPrice > 0) ? pxsUsdPrice : DESIGN_PXS_USD;
    const fiatValue = (payout * pxsRate * rate).toFixed(2);

    return (
        <Tooltip
            interactive
            arrow
            enterTouchDelay={200}
            leaveTouchDelay={5000}
            disableTouchListener={false}
            classes={{ tooltip: classes.tooltipRoot }}
            title={
                <PayoutSankey
                    payout={payout}
                    isEstimate={isEstimate}
                    data={data}
                    pxsUsdPrice={pxsUsdPrice}
                    pxaUsdPrice={pxaUsdPrice}
                    currency={cur}
                    fiatRate={rate}
                />
            }
        >
            <span className={classes.payoutWrap}>
                <span className={classes.payout + " monospace"}>
                    {isEstimate && <span style={ESTIMATE_MARK_STYLE}>≈</span>}
                    {payout.toFixed(1)} <PixaSupra style={SUPRA_ICON_STYLE} />
                </span>
                <span className={classes.payoutFiat + " monospace"}>
                    <span style={FIAT_MARK_STYLE}>≈</span> {fiatValue} {cur}
                </span>
            </span>
        </Tooltip>
    );
});

// VoteButtons Component
function VoteButtons({
                         classes,
                         api,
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
                         commentsNumber,
                         onCommentsClick,
                         commentsHref,
                         showComments = false,
                         payout,
                         data,
                         style,
                         voter,
                     }) {
    // Prices live on api.prices (the witness-feed-derived values with design fallback).
    // Hook pulls the current snapshot and re-renders when prices change live. It
    // also surfaces the user's display currency and the USD→currency rate so the
    // payout can be shown in local money.
    const prices = usePrices(api);
    const { pxsUsdPrice, pxaUsdPrice, currency, fiatRate } = prices;

    // The chain's pending payout plus the estimated value of THIS viewer's
    // still-unconfirmed vote (placeholder row in data.active_votes), so the
    // figure and the Sankey move the moment the vote is cast instead of
    // sitting at 0.0 until the ~6 s chain refresh lands (utils/voteSync).
    // The estimate is priced through the same `prices` as the headline, so
    // the two agree PXS-for-PXS.
    const payoutEstimate = useVotePayoutEstimate(api, voter, data, payout, prices);

    const loggedOut = !voter;

    // Handed to the leaves that print translated words: they are memoized, and
    // render again when the translations are others.
    useLanguage();
    const words = getRevision();

    // Identity of the post these buttons belong to. Sorting recycles keyed rows,
    // so a live VoteButton can be handed a different post; keying on identity
    // remounts it with a clean baseline and no leftover floating labels instead.
    // CommentInList already keys its vote row exactly this way.
    const d = data || {};
    const voteKey = (d.username || (d.author || {}).username || '')
        + '/' + (d.permlink || d.id || '');

    return (
        <CardActions disableSpacing className={classes.actions} style={style}>
            <VoteButton
                key={'up:' + voteKey}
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
            <VoteCount
                classes={classes}
                count={upVotesNumber}
                isVoted={voted > 0}
                onClick={triggerPositiveVotes}
            />
            <VoteButton
                key={'down:' + voteKey}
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
            <VoteCount
                classes={classes}
                count={downVotesNumber}
                isVoted={voted < 0}
                onClick={triggerNegativeVotes}
            />
            {showComments && (
                <Comments
                    classes={classes}
                    commentsNumber={commentsNumber}
                    onCommentsClick={onCommentsClick}
                    commentsHref={commentsHref}
                    words={words}
                />
            )}
            <Payout
                classes={classes}
                payout={payoutEstimate.payout}
                isEstimate={payoutEstimate.isEstimate}
                data={data}
                pxsUsdPrice={pxsUsdPrice}
                pxaUsdPrice={pxaUsdPrice}
                currency={currency}
                fiatRate={fiatRate}
                words={words}
            />
        </CardActions>
    );
}

// The row is the most expensive part of a card (five buttons, three of them
// in a tooltip) and a card renders several times without any of it changing:
// when it becomes visible, when its picture lands, when the grid moves it.
// Compared by its props, all of them stable in the cards, it renders when a
// vote, a count or a price does. What changes inside is narrowed down again
// by the leaves above: a price tick renders Payout, not the vote buttons.
export default React.memo(withStyles(styles)(VoteButtons));