import * as React from 'preact/compat';
import { h } from 'preact';
import { memo } from 'preact/compat';
import { useCallback, useMemo, useRef, useState } from 'preact/hooks';
import withStyles from '@material-ui/core/styles/withStyles';
import Card from '@material-ui/core/Card';
import CardHeader from '@material-ui/core/CardHeader';
import CardContent from '@material-ui/core/CardContent';
import IconButton from '@material-ui/core/IconButton';
import Typography from '@material-ui/core/Typography';
import Chip from '@material-ui/core/Chip';
import ButtonBase from '@material-ui/core/ButtonBase';
import MoreVert from '@material-ui/icons/MoreVert';
import DateLabel from './DateLabel';
import usePostPortal from '../hooks/usePostPortal';
import { HISTORY, POST_DRAWER_TAB_HASHES, profilePath } from '../utils/constants';
import { postUrlOf } from '../utils/blogCard';
import { throughImageProxy } from '../utils/api/image-proxy';
import { link } from '../utils/link';
import * as actions from '../actions/utils';
import { voteSign } from '../utils/voteValue';
import { votesWithLocalVote } from '../utils/voteSync';
import { isPromoted } from '../utils/promotion';
import { isNftPost } from '../utils/nft';
import NftPill from './NftPill';
import PaperCardActions from './PaperCardActions';
import PaperCardMentions, { hasMentions, mentionsLayoutKey } from './PaperCardMentions';
import ProfileHoverAnchor from './ProfileHoverCard';
import FadeAvatar from './FadeAvatar';

import { t, tnode, useLanguage } from "../utils/text";

// Stable empty list for posts without tags — a fresh [] per render would
// re-run the header's tag memo on every render.
const EMPTY_TAGS = [];

// The "#tag" chips over the cover. Their two classes (`tags`, `tag` below)
// are `display: none`, so the chips were being built — one MUI Chip, i.e. a
// ButtonBase with its ripple, per tag, TWICE per card (inline cover + side
// cover) — for nothing to show. They are not rendered at all until this is
// flipped back on; the JSX and the classes are kept intact for that day.
const SHOW_COVER_TAGS = false;

// The actions bar's style object — a constant, not a literal in the JSX,
// so PaperCardActions isn't handed a fresh `style` on every render.
const ACTIONS_STYLE = { padding: '0px 16px 0px 4px', marginTop: 'auto' };

// The excerpt line under the cover, as the card derives it (see `excerpt`
// in the component).
const excerptOf = (data) =>
    data.excerpt || (data.content ? data.content.replace(/<[^>]*>/g, '').substring(0, 200) + '...' : '');

// ── Layout key ──────────────────────────────────────────────────────
// What a blog card's height depends on, for the masonry hosts'
// `cellLayoutKey` (FeedPersonal, Community): the cover — present or not; its
// box has a fixed size for a given column width — the title, the one header
// line that wraps, and the excerpt, clamped to three lines. When it changes
// for a card already on the grid (an edit, the cover dropped while "show
// NSFW" is off), MasonryExtended re-measures that card in place and re-flows
// the cards past it. Votes, payout, comment count, avatar, date, reading
// time and the portal name repaint inside the same box (the subheader is one
// ellipsized line), and muting only filters it. One string per card object.
//
// The line above the header (PaperCardMentions) counts too: "Reblogged by …"
// is the card's own data and is cached with the rest; "Promoted · …" only
// shows in a Promoted listing, which the host says with `showPromoted` — the
// value it hands the card — so that part is added per call.
//
// The "Is a NFT" pill floats over the cover and takes no room; on a card
// without a cover it has a line of its own, which does ('n').
const LAYOUT_KEYS = new WeakMap();
export function paperCardBlogLayoutKey(data, showPromoted) {
    if (!data) return undefined;
    let key = LAYOUT_KEYS.get(data);
    if (key === undefined) {
        key = (data.image ? '1' : (isNftPost(data) ? 'n' : '0')) + '|' + (data.title || '') + '|' + excerptOf(data)
            + '|' + mentionsLayoutKey(data, false);
        LAYOUT_KEYS.set(data, key);
    }
    return showPromoted && isPromoted(data) ? key + 'p' : key;
}

const styles = theme => ({
    card: {
        width: '100%',
        marginTop: '24px',
        userSelect: 'none',
        // No translateZ(0): it gave every card in view and overscan a
        // permanent GPU layer. contain: layout already makes the card a
        // stacking context and the containing block of its positioned
        // children, which is all the transform was providing for layout.
        contain: 'style layout',
        '&.MuiCard-root': {
            overflow: 'hidden',
            backgroundColor: '#101010',
            transition:
                'background-color 225ms cubic-bezier(0.4, 0, 0.2, 1) 75ms, box-shadow 225ms cubic-bezier(0.4, 0, 0.2, 1) 75ms',
            padding: 0,
        },
        '&.MuiCard-root:hover': {
            backgroundColor: '#000000',
            boxShadow:
                '0px 2px 4px -1px rgb(0 0 0 / 20%), 0px 4px 5px 0px rgb(0 0 0 / 14%), 0px 1px 10px 0px rgb(0 0 0 / 12%)',
            transition:
                'background-color 150ms cubic-bezier(0.4, 0, 0.2, 1) 10ms, box-shadow 150ms cubic-bezier(0.4, 0, 0.2, 1) 10ms',
        },
        '& .MuiCardActions-root': {
            fontFamily: 'Geist Mono',
            fontSize: '1.125rem',
            fontWeight: '300',
        },
    },
    // Applied when the post is muted by community moderators
    // (stats.hide or stats.gray). Grayscale+dim by default so the moderation
    // state is always visible at a glance; hover restores the full card so
    // users can still read the content on demand. Transition is smooth.
    // The transitions outrank the card's own by specificity (same selectors,
    // declared after `card`), not by !important: an !important here also
    // beat the masonry's inline transition — the card is the masonry cell —
    // so a muted card jumped instead of gliding, and vanished at once instead
    // of playing its delete exit.
    cardMuted: {
        filter: 'grayscale(1) brightness(0.5)',
        '&:hover': {
            filter: 'grayscale(0) brightness(1)',
        },
        '&.MuiCard-root': {
            transition: 'filter 225ms cubic-bezier(0.4, 0, 0.2, 1)',
        },
        '&.MuiCard-root:hover': {
            transition: 'filter 175ms cubic-bezier(0.4, 0, 0.2, 1)',
        },
    },
    // `noMargin`: drops the card's own spacing for hosts whose masonry spacer
    // already separates the cells. Declared after `card` so it wins.
    cardNoMargin: {
        margin: 0,
    },
    cardLayout: {
        display: 'flex',
        minHeight: '200px',
        '@media (max-width: 1199px)': {
            flexDirection: 'column',
            minHeight: 'auto',
        },
    },
    imageContainer: {
        width: '360px',
        marginRight: 4,
        flexShrink: 0,
        position: 'relative',
        cursor: 'pointer',
        '@media (max-width: 1599px)': {
            width: '180px',
        },
        '@media (max-width: 1199px)': {
            display: 'none',
        },
    },
    // Cover between the header and the excerpt. It takes over from the side
    // cover exactly where the side cover's media query hides it (< 1200px),
    // or at every width when the card is `stacked`. The width is explicit
    // because a <button> (ButtonBase) does not stretch to its container, and
    // aspect-ratio gives the box its height before the image has loaded —
    // CellMeasurer reads the card height once, so it must not grow on load.
    imageContainerInline: {
        display: 'block',
        width: 'calc(100% - 32px)',
        aspectRatio: '2 / 1',
        maxHeight: 240,
        margin: '8px 16px',
        flexShrink: 0,
        position: 'relative',
        cursor: 'pointer',
    },
    // Must stay declared AFTER imageContainerInline so `display: none` wins
    // over its `display: block` above the breakpoint.
    imageContainerInlineResponsive: {
        display: 'none',
        '@media (max-width: 1199px)': {
            display: 'block',
        },
    },
    contentContainer: {
        flex: 1,
        display: 'flex',
        flexDirection: 'column',
        minHeight: '200px',
        '@media (max-width: 1199px)': {
            minHeight: 'auto',
        },
    },
    // `stacked`: the column layout at EVERY width. A masonry host measures
    // the card once and never again unless its column width changes, and
    // the personal feed's column is capped at 720px, so a viewport crossing
    // the 1200px breakpoint would otherwise flip the min-heights above with
    // no re-measure to follow. Declared after cardLayout / contentContainer
    // so they win at equal specificity.
    cardLayoutStacked: {
        flexDirection: 'column',
        minHeight: 'auto',
    },
    contentContainerStacked: {
        minHeight: 'auto',
    },
    // Same header as PaperCard (48px avatar, 14px radius, 8px gap, white
    // bold title, one ellipsized "timeago by author in …" subheader line) so
    // a blog card and an artwork card read as siblings in a mixed feed. Two
    // deliberate differences: the 8px bottom padding (the inline cover or
    // the excerpt follows right below) and the title size — a blog card has
    // no artwork to carry it, so the title stays above the excerpt's
    // 0.9375rem rather than dropping to PaperCard's body2.
    cardHeader: {
        padding: "16px 16px 8px 16px",
        '& .MuiCardHeader-title': {
            fontWeight: 'bold',
            fontFamily: '"Industry Book", "Normative Pro"',
            color: '#fff',
            cursor: 'pointer',
            userSelect: 'none',
            fontSize: '1.125rem',
            lineHeight: '1.25rem',
        },
        // PaperCard's subheader is an inline-block ellipsis line; here it is
        // a flex row so the reading time can sit at the right edge without
        // ever being the part that gets ellipsized — the line itself
        // (subheaderLine below) truncates exactly like PaperCard's.
        '& .MuiCardHeader-subheader': {
            display: 'flex',
            alignItems: 'baseline',
            width: 'calc(100% - 16px)',
            userSelect: 'none',
        },
        '& .MuiAvatar-root': {
            cursor: 'pointer',
            borderRadius: '14px',
            width: 48,
            height: 48,
            userSelect: 'none',
        },
        '& .MuiCardHeader-avatar': {
            marginRight: '8px',
            userSelect: 'none',
        },
        '& .MuiCardHeader-content': {
            overflow: 'hidden',
        }
    },
    // Under the mentions line ("Reblogged by …", "Promoted · …") the header
    // gives up half of its top padding: the line already opens the card.
    // `&&` outranks cardHeader's own padding whatever their order.
    cardHeaderUnderMentions: { '&&': { paddingTop: 8 } },
    subheaderLine: {
        flex: 1,
        minWidth: 0,
        overflow: 'hidden',
        textOverflow: 'ellipsis',
        whiteSpace: 'nowrap',
    },
    subheaderName: { color: '#fff', cursor: 'pointer', userSelect: 'none' },
    subheaderBy: { color: '#aaa', userSelect: 'none' },
    subheaderDate: { color: '#ddd', userSelect: 'none' },
    // "#tag" fallback of the "in …" segment — a shade under the portal name
    // so a run of three tags does not read as one long proper name.
    subheaderTag: {
        color: '#ddd',
        cursor: 'pointer',
        userSelect: 'none',
        '&:hover': { color: '#fff' },
    },
    subheaderReadingTime: {
        flexShrink: 0,
        marginLeft: 8,
        color: '#888',
        userSelect: 'none',
    },
    cardContent: {
        padding: '8px 16px',
        flex: 1,
        cursor: 'pointer',
        '&:last-child': {
            paddingBottom: '16px',
        }
    },
    excerpt: {
        color: '#999',
        fontSize: '0.9375rem',
        lineHeight: '1.25rem',
        marginBottom: '0px',
        display: '-webkit-box',
        WebkitLineClamp: 3,
        WebkitBoxOrient: 'vertical',
        overflow: 'hidden',
        textOverflow: 'ellipsis',
    },
    metadata: {
        display: 'flex',
        alignItems: 'center',
        gap: '16px',
        marginTop: '12px',
        color: '#888',
        fontSize: '0.875rem',
        flexWrap: 'wrap',
    },
    metaItem: {
        display: 'flex',
        alignItems: 'center',
        gap: '4px',
        '& svg': {
            width: '18px',
            height: '18px',
        }
    },
    tags: {
        display: 'none',
        //display: 'flex',
        gap: '8px',
        flexWrap: 'wrap',
        marginTop: '12px',
    },
    tag: {
        display: 'none',
        height: '21px',
        fontSize: '0.75rem',
        backgroundColor: '#171717',
        color: '#999',
        borderRadius: '12px',
        padding: "0px 2px",
        '&:hover': {
            backgroundColor: '#1a1a1a',
            color: '#ccc',
        },
        '& .MuiChip-label': {
            paddingLeft: '8px',
            paddingRight: '8px',
        }
    },
    cardImage: {
        borderRadius: "24px",
        width: '100%',
        height: '100%',
        objectFit: 'cover',
        position: 'absolute',
        top: 0,
        left: 0,
    },
    cardImageMobile: {
        borderRadius: '24px',
        width: '100%',
        height: '100%',
        objectFit: 'cover',
        position: 'absolute',
        top: 0,
        left: 0,
    },
    cardImageElements: {
        width: '100%',
        height: '100%',
        objectFit: 'cover',
        position: 'absolute',
        boxSizing: "border-box",
        top: 0,
        left: 0,
        padding: 16,
    },
    // "Is a NFT" on a card without a cover: a line of its own under the
    // header, the pill at its right edge (where it sits on a cover).
    nftRow: {
        display: 'flex',
        justifyContent: 'flex-end',
        padding: '0px 16px',
    },
    actions: {
        color: '#666',
        padding: '0px 16px 0px 4px',
        marginTop: 'auto',
        '& .MuiIconButton-root': {
            padding: '12px 12px 12px 12px'
        },
    },
    tooltipRoot: {
        maxWidth: 'min(67vw, 325px)',
        backgroundColor: '#0e0e0e !important',
        borderRadius: '16px',
        color: '#dddddd !important',
    },
});

function PaperCardBlog({
                           classes,
                           style,
                           data = {},
                           id,
                           locales,
                           onOpen,
                           onMenuClick,
                           onCommentsClick,
                           // (data) => the address the host pushes when this card is
                           // opened. Only a host whose own builder is not postUrlOf
                           // hands one (Community), so the href and the click agree.
                           hrefOf,
                           column_width,
                           voter,
                           api,
                           onVoteChange,
                           muted = false,
                           // Always put the cover between header and excerpt instead of
                           // switching on the viewport — for narrow fixed-width columns
                           // (the personal feed caps its column at 720px).
                           stacked = false,
                           // No outer margin (the card's default 24px top margin is removed).
                           noMargin = false,
                           // { name: "portal-12", title: "Proper Name" } of the portal the
                           // host page is displaying, when it is one (Community passes it;
                           // FeedPersonal does not). Only a hint — see utils/portal.
                           portal = null,
                           // In a Promoted listing: the card says what was burned
                           // for its post (PaperCardMentions).
                           showPromoted = false,
                       }) {
    // Behind memo(withStyles(...)(PaperCardBlog)) — a language swap changes no
    // prop, so without this the reading-time line keeps its old wording.
    useLanguage();
    // The live relative date (and its full-date tooltip) is the shared
    // <DateLabel> leaf in the subheader, so its per-second / per-minute
    // ticks re-render that span only — never this card.
    // Detect initial vote state from active_votes (reactive to external changes)
    const initialVoted = useMemo(() => {
        if (!voter || !Array.isArray(data.active_votes)) return 0;
        const myVote = data.active_votes.find(v => v && v.voter === voter);
        // voteSign reads rshares before weight: bridge rows omit `weight`,
        // condenser rows may carry the (never negative) curation weight, and a
        // zeroed row — what hivemind keeps after an unvote — means NOT voted.
        return myVote ? voteSign(myVote) : 0;
    }, [voter, data.active_votes]);

    // Identity of the post this instance is currently pointed at. A sort change
    // or a virtualized-row recycle re-points a live instance at a different post
    // instead of remounting it, so every piece of local vote state is scoped to
    // this rather than to the component's lifetime.
    const postKey = ((data.author || {}).username || '') + '/' + (data.permlink || data.id || '');

    // Optimistic vote, tagged with the post it was cast on and with the chain
    // value it was cast against. Read, not synced: when the instance is
    // re-pointed — or when the chain catches up, or the same post is voted from
    // BlogPostDialog — the tag stops matching and initialVoted is used directly, in
    // the same render as the new data. The useEffect this replaces corrected
    // `voted` one commit *after* the new post had already rendered, and that late
    // 0 -> 1 flip was what the vote buttons read as a freshly cast vote.
    const [localVote, setLocalVote] = useState(null); // { key, base, voted } | null

    // Bumped only by a vote that succeeded in this session. This is the only
    // thing that can make a vote button animate — see VoteButton in
    // PaperCardActions. Monotonic on purpose: it is never reset, because the
    // buttons remount (and re-baseline) when postKey changes.
    const [voteNonce, setVoteNonce] = useState(0);

    const local = (localVote && localVote.key === postKey && localVote.base === initialVoted)
        ? localVote
        : null;
    const voted = local ? local.voted : initialVoted; // -1, 0, +1

    const applyVote = useCallback((w) => {
        setLocalVote({ key: postKey, base: initialVoted, voted: w > 0 ? 1 : w < 0 ? -1 : 0 });
        setVoteNonce((n) => n + 1);
    }, [postKey, initialVoted]);

    const [upvoteLoading, setUpvoteLoading] = useState(false);
    const [downvoteLoading, setDownvoteLoading] = useState(false);
    const votingRef = useRef(false);

    const rootRef = useRef(null);
    const historyRef = useRef(HISTORY);

    const openAuthor = useCallback((username) => {
        historyRef.current.push('/@' + username);
    }, []);

    // Portal name in the subheader → the portal's page. A no-op when that
    // page is exactly where we are (the Community feed rendering its own
    // cards), so the click does not stack a duplicate history entry; from
    // a sorted URL (/portal-12/hot) it is a real navigation to the default
    // sort, same as typing the portal's address.
    const openPortal = useCallback((name) => {
        if (!name) return;
        const target = '/' + name;
        if (historyRef.current.location.pathname === target) return;
        historyRef.current.push(target);
    }, []);

    // "#tag" in the subheader → the tag's feed, same route as the chips in
    // BlogPostDialog (_open_tag).
    const openTag = useCallback((tag) => {
        if (!tag) return;
        historyRef.current.push('/trending/' + String(tag).toLowerCase());
    }, []);

    const handleUpvote = useCallback(() => {
        if (!voter) return;
        if (votingRef.current) return;
        const authorUsername = (data.author || {}).username;
        const permlink = data.permlink;
        if (!authorUsername || !permlink) return;

        votingRef.current = true;
        setUpvoteLoading(true);
        // Intent weight — when the weight dialog is enabled the user may change
        // the percentage, flip the sign, or cancel, so the optimistic state below
        // is driven by what vote() reports it *actually* did, not this guess.
        const newVoted = voted !== 1 ? 1 : 0;
        const weight = newVoted === 1 ? 10000 : 0;

        if (api) {
            api.broadcast.vote(voter, authorUsername, permlink, weight)
                .then((res) => {
                    // res.outcome: 'nothing' | 'positive' | 'negative' | 'withdrawal'
                    if (!res || res.outcome === 'nothing') return; // cancelled — leave UI as-is
                    const w = res.weight || 0;
                    applyVote(w);
                    if (onVoteChange) onVoteChange(permlink, voter, w);
                })
                .catch((e) => { console.warn('[PaperCardBlog] vote failed:', e.message); })
                .finally(() => { votingRef.current = false; setUpvoteLoading(false); });
        } else {
            votingRef.current = false;
            setUpvoteLoading(false);
        }
    }, [voted, api, voter, data, applyVote, onVoteChange]);

    const handleDownvote = useCallback(() => {
        if (!voter) return;
        if (votingRef.current) return;
        const authorUsername = (data.author || {}).username;
        const permlink = data.permlink;
        if (!authorUsername || !permlink) return;

        votingRef.current = true;
        setDownvoteLoading(true);
        // Intent weight — see handleUpvote: real outcome comes from vote()'s result.
        const newVoted = voted !== -1 ? -1 : 0;
        const weight = newVoted === -1 ? -10000 : 0;

        if (api) {
            api.broadcast.vote(voter, authorUsername, permlink, weight)
                .then((res) => {
                    // res.outcome: 'nothing' | 'positive' | 'negative' | 'withdrawal'
                    if (!res || res.outcome === 'nothing') return; // cancelled — leave UI as-is
                    const w = res.weight || 0;
                    applyVote(w);
                    if (onVoteChange) onVoteChange(permlink, voter, w);
                })
                .catch((e) => { console.warn('[PaperCardBlog] vote failed:', e.message); })
                .finally(() => { votingRef.current = false; setDownvoteLoading(false); });
        } else {
            votingRef.current = false;
            setDownvoteLoading(false);
        }
    }, [voted, api, voter, data, applyVote, onVoteChange]);

    // active_votes reflecting the current local vote state. Once the page has
    // applied the vote to `data` (applyOptimisticVote → placeholder row with
    // the real weight, `_optimistic` and `_prev_rshares`), the rows are passed
    // through untouched so VotingListModal can price the pending vote. Only
    // the brief window where `local` is ahead of `data` synthesizes a row.
    const currentActiveVotes = useMemo(
        () => votesWithLocalVote(data.active_votes, voter, voted),
        [data.active_votes, voted, voter],
    );

    const triggerPositiveVotes = useCallback(() => actions.trigger_votes({sign: '+', votes: currentActiveVotes, voter_profiles: data._voter_profiles || {}}), [currentActiveVotes, data._voter_profiles]);
    const triggerNegativeVotes = useCallback(() => actions.trigger_votes({sign: '-', votes: currentActiveVotes, voter_profiles: data._voter_profiles || {}}), [currentActiveVotes, data._voter_profiles]);

    const handleMenuClick = useCallback((event) => {
        event.stopPropagation();
        onMenuClick?.(event, data);
    }, [onMenuClick, data]);

    const handleOpen = useCallback(() => {
        const rect = rootRef.current?.getBoundingClientRect() || {};
        onOpen?.(data, rect);
    }, [onOpen, data]);

    // The addresses this card leads to, printed in its links' href (utils/link):
    // title, cover and excerpt lead to the post, avatar and name to the
    // author, the portal and the tags to their pages. A Ctrl/Cmd+click, the
    // middle button or the browser's own menu opens them in another tab; a
    // plain click still runs the handlers above, untouched.
    const postHref = useMemo(
        () => (typeof hrefOf === 'function' ? hrefOf(data) : postUrlOf(data)),
        [hrefOf, data]
    );
    const authorHref = profilePath(data.author);

    const handleCommentsClick = useCallback(() => {
        onCommentsClick?.(data);
    }, [onCommentsClick, data]);

    const author = data.author || {};
    const payout = parseFloat((data.payout || '').replace('$', '')) || 0;
    const upVotesNumber = (data.upVotesNumber || 0) + (voted === 1 ? 1 : 0) - (initialVoted === 1 ? 1 : 0);
    const downVotesNumber = (data.downVotesNumber || 0) + (voted === -1 ? 1 : 0) - (initialVoted === -1 ? 1 : 0);
    const commentsNumber = data.commentsNumber || 0;
    const readTime = data.readTime || 5;
    const tags = data.tags || data._tags || EMPTY_TAGS;
    // Where the post lives, for the subheader: the portal's proper name (its
    // title back-filled from the chain when neither the page nor the post
    // has it — "" until then, and the segment waits), or — for a post that
    // is in no portal — its first three tags.
    const postPortal = usePostPortal(api, data, portal);
    const headerTags = useMemo(
        () => postPortal ? [] : tags.filter((tag) => typeof tag === 'string' && tag.trim()).slice(0, 3),
        [postPortal, tags]
    );
    const authorLabel = (typeof author.name === 'string' && author.name.trim()) || author.username || '';
    // Minted as an NFT (utils/nft): the pill on the cover, top right.
    const isNft = isNftPost(data);
    // Memoized: stripping tags out of the whole content string is the one
    // per-render cost worth pinning down (vote patches re-render the card).
    const excerpt = useMemo(
        () => excerptOf(data),
        [data.excerpt, data.content] // eslint-disable-line react-hooks/exhaustive-deps
    );

    // The subheader sentence's two fixed parts (see the subheader below).
    const dateNode = <DateLabel date={data.date} locales={locales} className={classes.subheaderDate} narrow />;
    // Rich author hover card instead of the old raw-@username Tooltip. The
    // anchor adds no element: it attaches its pointer listeners to this very
    // span, and the card itself is the page's single <ProfileHoverCardLayer/>.
    // Click behavior is unchanged.
    const authorNode = (
        <ProfileHoverAnchor api={api} author={author} onOpenProfile={openAuthor}>
            <a className={classes.subheaderName} {...link(authorHref, () => openAuthor(author.username))}>
                {authorLabel}
            </a>
        </ProfileHoverAnchor>
    );

    const renderImageContent = (isMobile = false) => (
        <>
            {/* The cover of a post written elsewhere is an address on another
                host: it is loaded through the image proxy, like the pictures
                inside the post (utils/api/image-proxy.js). */}
            <img
                src={throughImageProxy(data.image)}
                alt={data.title}
                className={isMobile ? classes.cardImageMobile : classes.cardImage}
                loading="lazy"
                decoding="async"
            />
            <div className={classes.cardImageElements}>
                {SHOW_COVER_TAGS && tags.length > 0 && (
                    <div className={classes.tags}>
                        {tags.map((tag, index) => (
                            <Chip
                                key={index}
                                label={"#"+tag}
                                size="small"
                                className={classes.tag}
                                clickable
                            />
                        ))}
                    </div>
                )}
            </div>
            {isNft && <NftPill />}
        </>
    );

    return (
        <Card
            ref={rootRef}
            key={id}
            className={`${classes.card}${muted ? ' ' + classes.cardMuted : ''}${noMargin ? ' ' + classes.cardNoMargin : ''}`}
            style={style}
        >
            <div className={stacked ? `${classes.cardLayout} ${classes.cardLayoutStacked}` : classes.cardLayout}>
                <div className={stacked ? `${classes.contentContainer} ${classes.contentContainerStacked}` : classes.contentContainer}>
                    {/* Why the card is here when its author and date do not
                        say: "Reblogged by …" on a profile or in a feed,
                        "Promoted · …" in a Promoted listing. Nothing at all
                        for any other card. */}
                    <PaperCardMentions data={data} showPromoted={showPromoted} />
                    <CardHeader
                        className={classes.cardHeader + (hasMentions(data, showPromoted) ? ' ' + classes.cardHeaderUnderMentions : '')}
                        avatar={
                            <FadeAvatar
                                component="a"
                                {...link(authorHref, () => openAuthor(author.username))}
                                src={author.image}
                            />
                        }
                        action={
                            <IconButton aria-label={t('words.settings')} onClick={handleMenuClick}>
                                <MoreVert />
                            </IconButton>
                        }
                        title={
                            /* display block = the click target spans the whole title
                               row, not just the glyphs of a (possibly short) title */
                            <a {...link(postHref, handleOpen)} style={{ display: 'block' }}>
                                {data.title}
                            </a>
                        }
                        subheader={
                            /* PaperCard's line — "timeago by author" — followed by where
                               the post lives: "in Portal's Name" for a portal post, or
                               "in #tag1 #tag2 #tag3" for one that is in no portal. One
                               ellipsized line; the reading time keeps the right edge.
                               Each variant is one sentence (tnode), so a translation can
                               reorder it; its words take subheaderBy's colour, the date,
                               name, portal and tags keep their own classes. */
                            <>
                                <span className={classes.subheaderLine + ' ' + classes.subheaderBy}>
                                    {postPortal ? (postPortal.title !== ''
                                        ? tnode('components.paper_card_blog.date_by_author_in_portal', {
                                            date: dateNode,
                                            author: authorNode,
                                            portal: (
                                                <a className={classes.subheaderName} {...link('/' + postPortal.name, () => openPortal(postPortal.name))}>
                                                    {postPortal.title}
                                                </a>
                                            ),
                                        })
                                        // Portal title still loading: the segment waits.
                                        : tnode('components.paper_card_blog.date_by_author', { date: dateNode, author: authorNode })
                                    ) : headerTags.length > 0
                                        ? tnode('components.paper_card_blog.date_by_author_in_tags', {
                                            date: dateNode,
                                            author: authorNode,
                                            tags: (
                                                <>
                                                    {headerTags.map((tag, i) => (
                                                        <React.Fragment key={i}>
                                                            {i > 0 ? ' ' : null}
                                                            <a className={classes.subheaderTag} {...link('/trending/' + String(tag).toLowerCase(), () => openTag(tag))}>
                                                                {'#' + tag}
                                                            </a>
                                                        </React.Fragment>
                                                    ))}
                                                </>
                                            ),
                                        })
                                        : tnode('components.paper_card_blog.date_by_author', { date: dateNode, author: authorNode })}
                                </span>
                                <span className={classes.subheaderReadingTime}>
                                    {t("components.paper_card_blog.min_read", {
                                        readTime: readTime
                                    })}
                                </span>
                            </>
                        }
                    />

                    {/* Inline cover — below the header, above the excerpt. Shown when
                        the side cover is hidden (< 1200px), or always when stacked. */}
                    {data.image && (
                        <ButtonBase
                            className={stacked
                                ? classes.imageContainerInline
                                : `${classes.imageContainerInline} ${classes.imageContainerInlineResponsive}`}
                            {...link(postHref, handleOpen)}
                            disableRipple
                        >
                            {renderImageContent(true)}
                        </ButtonBase>
                    )}

                    {/* No cover to carry the "Is a NFT" pill: it takes a line here. */}
                    {isNft && !data.image && (
                        <div className={classes.nftRow}><NftPill floating={false} /></div>
                    )}

                    {/* The whole content zone opens the post — the handler used to sit
                        on the excerpt Typography only, so short texts left most of the
                        (flex: 1) area dead. CardContent stretches between the header and
                        the actions bar, so clicking any empty space there now works too. */}
                    <CardContent component="a" className={classes.cardContent} {...link(postHref, handleOpen)}>
                        <Typography
                            variant="body1"
                            className={classes.excerpt}
                        >
                            {excerpt}
                        </Typography>
                    </CardContent>

                    <PaperCardActions
                        api={api}
                        voted={voted}
                        voteNonce={voteNonce}
                        upvoteLoading={upvoteLoading}
                        downvoteLoading={downvoteLoading}
                        handleUpvote={handleUpvote}
                        handleDownvote={handleDownvote}
                        upVotesNumber={upVotesNumber}
                        downVotesNumber={downVotesNumber}
                        triggerPositiveVotes={triggerPositiveVotes}
                        triggerNegativeVotes={triggerNegativeVotes}
                        commentsNumber={commentsNumber}
                        onCommentsClick={handleCommentsClick}
                        commentsHref={postHref ? postHref + POST_DRAWER_TAB_HASHES[1] : null}
                        showComments={true}
                        payout={payout}
                        data={data}
                        voter={voter}
                        style={ACTIONS_STYLE}
                    />
                </div>

                {/* Side cover — hidden below 1200px by its media query */}
                {!stacked && data.image && (
                    <ButtonBase
                        className={classes.imageContainer}
                        {...link(postHref, handleOpen)}
                        disableRipple
                    >
                        {renderImageContent(false)}
                    </ButtonBase>
                )}
            </div>
        </Card>
    );
}

// Same shallow style compare PaperCard uses: the masonry hands every cell a
// fresh style object per render, so identity would re-render on each
// scroll tick, while ignoring it (as this comparator did) is the opposite
// bug — see below.
function shallowEqual(a, b) {
    if (a === b) return true;
    if (typeof a !== 'object' || typeof b !== 'object' || !a || !b) return false;
    const keysA = Object.keys(a);
    const keysB = Object.keys(b);
    if (keysA.length !== keysB.length) return false;
    for (let i = 0; i < keysA.length; i++) {
        const k = keysA[i];
        if (a[k] !== b[k]) return false;
    }
    return true;
}

export default memo(withStyles(styles)(PaperCardBlog), (prev, next) => {
    // Always re-render if vote-related data changed
    if (prev.voter !== next.voter) return false;
    if (prev.data !== next.data) return false;
    if (prev.id !== next.id) return false;
    if (prev.locales !== next.locales) return false;
    if (prev.column_width !== next.column_width) return false;
    if (prev.selected !== next.selected) return false;
    if (prev.visible !== next.visible) return false;
    if (prev.stacked !== next.stacked) return false;
    if (prev.noMargin !== next.noMargin) return false;
    if (prev.muted !== next.muted) return false;
    if (prev.showPromoted !== next.showPromoted) return false;
    // Identity on purpose — Community memoizes it on the two strings inside.
    if (prev.portal !== next.portal) return false;
    if (!shallowEqual(prev.style, next.style)) return false;
    return true;
});