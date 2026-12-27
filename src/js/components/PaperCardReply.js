import * as React from 'preact/compat';
import { h } from 'preact';
import { memo } from 'preact/compat';
import { useCallback, useMemo, useRef, useState } from 'preact/hooks';
import withStyles from '@material-ui/core/styles/withStyles';
import Card from '@material-ui/core/Card';
import CardHeader from '@material-ui/core/CardHeader';
import CardContent from '@material-ui/core/CardContent';
import IconButton from '@material-ui/core/IconButton';
import MoreVertIcon from '@material-ui/icons/MoreVert';
import Chip from '@material-ui/core/Chip';
import DateLabel from './DateLabel';
import { HISTORY, COMMUNITY_TAG_REGEX, buildCommentFocusHash, buildCommentThreadUrl, profilePath } from '../utils/constants';
import { link, deferredLink, pendingNavigation } from '../utils/link';
import { resolveThreadUrl } from '../utils/threadRoot';
import { t, tnode, useLanguage } from '../utils/text';
import * as actions from '../actions/utils';
import PaperCardActions from './PaperCardActions';
import ProfileHoverAnchor from './ProfileHoverCard';
import FadeAvatar from './FadeAvatar';
import { safeHTML } from '../utils/api/sanitizer';
import { voteSign } from '../utils/voteValue';
import { votesWithLocalVote } from '../utils/voteSync';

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

function renderPostBody(api, body) {
    if (!body) return "";
    if (api && typeof api.sanitizePostHTML === "function") return api.sanitizePostHTML(body);
    return safeHTML(body);
}

/**
 * Root-post identity: what the card's title actually opens — a pixel art
 * (<PostDialog>) or a blog post (<Community> + <BlogPostDialog>).
 *
 * The rule is the whole rule: anything inside a portal is a blog post.
 * Pixel art can wear any tag; blog posts always sit in a `portal-N`
 * community, and COMMUNITY_TAG_REGEX is the same predicate the router uses
 * to pick the host for a URL. Both the chip and the title click resolve
 * through rootIsBlog(), so the label can never disagree with where the
 * title actually leads.
 */

/**
 * Root triplet of a chain-shaped url: "/<category>/@<author>/<permlink>".
 * On a comment the pre-anchor triplet identifies the ROOT post — the
 * "#@author/permlink" tail (the comment itself) is ignored. The leading
 * segment is mandatory: pixaproxyapi fabricates segment-less "/@a/p" urls
 * when the raw url fails safe_url_path, and that shape points at the
 * comment itself, not the root, so it must never parse as a root triplet.
 */
const ROOT_URL_REGEX = /^\/([^\/@#?\s]+)\/@([\w.-]+)\/([^\/#?\s]+)/;

function parseRootUrl(url) {
    if (typeof url !== 'string') return null;
    const m = ROOT_URL_REGEX.exec(url);
    return m ? { category: m[1], author: m[2], permlink: m[3] } : null;
}

// Accounts arrive as plain names on raw chain fields and as profile objects
// after enrichment — accept both.
function accountName(v) {
    if (!v) return '';
    if (typeof v === 'string') return v;
    return v.username || v.name || '';
}

/**
 * true → blog post, false → pixel art, null → unknown.
 *
 * The host page resolves `_content_type` once during enrichment; `category`
 * is the standalone fallback for hosts that don't (a comment keeps its
 * ROOT's category on-chain), and the validated leading segment of `url`
 * (also the root's) is the last witness. Null when none of them speak — an
 * unlabelled card beats a mislabelled one.
 */
function rootIsBlog(data) {
    const d = data || {};
    if (d._content_type === 'blog' || d._content_type === 'pixel_art') return d._content_type === 'blog';
    if (d.category) return COMMUNITY_TAG_REGEX.test(d.category);
    const fromUrl = parseRootUrl(d.url);
    if (fromUrl) return COMMUNITY_TAG_REGEX.test(fromUrl.category);
    return null;
}

/**
 * "/portal-N/@rootAuthor/rootPermlink" for a blog root, or null when the
 * data cannot prove all three parts. The portal segment must itself pass
 * COMMUNITY_TAG_REGEX — never buildPostUrl's "general" fallback. Root
 * author/permlink resolve from the segmented url's root triplet, then
 * `root_author`/`root_permlink`, then — only when the data states
 * depth === 1 — `parent_author`/`parent_permlink`: at depth 1 the parent
 * IS the root, while any deeper it's the parent COMMENT, which is exactly
 * the wrong-parent bug. Roots this data can't prove are resolved from the
 * chain by openRoot instead of guessed here.
 */
function blogRootPath(data) {
    const d = data || {};
    const fromUrl = parseRootUrl(d.url);

    let category = null;
    if (fromUrl && COMMUNITY_TAG_REGEX.test(fromUrl.category)) category = fromUrl.category;
    else if (d.category && COMMUNITY_TAG_REGEX.test(d.category)) category = d.category;
    if (!category) return null;

    let author = fromUrl ? fromUrl.author : '';
    let permlink = fromUrl ? fromUrl.permlink : '';
    if (!author || !permlink) {
        author = accountName(d.root_author);
        permlink = d.root_permlink || '';
    }
    if ((!author || !permlink) && d.depth === 1) {
        author = accountName(d.parent_author);
        permlink = d.parent_permlink || '';
    }
    if (!author || !permlink) return null;

    return '/' + category + '/@' + author + '/' + permlink;
}

/**
 * Same contract as blogRootPath, but fed by the comment's own on-chain
 * record (api.content.getContent of THIS comment): every chain comment
 * names its thread root via root_author/root_permlink and carries the
 * root's category and chain-shaped url. The card's local data stays as the
 * last category witness.
 */
function blogRootPathFromChain(chainComment, data) {
    const c = chainComment || {};
    const d = data || {};
    const fromUrl = parseRootUrl(c.url);

    let category = null;
    const candidates = [c.category, fromUrl && fromUrl.category, d.category];
    for (let i = 0; i < candidates.length; i++) {
        if (candidates[i] && COMMUNITY_TAG_REGEX.test(candidates[i])) { category = candidates[i]; break; }
    }
    if (!category) return null;

    let author = accountName(c.root_author);
    let permlink = c.root_permlink || '';
    if ((!author || !permlink) && fromUrl) {
        author = fromUrl.author;
        permlink = fromUrl.permlink;
    }
    if (!author || !permlink) return null;

    return '/' + category + '/@' + author + '/' + permlink;
}

/**
 * The address the card's title leads to — its thread's root post, opened on
 * the replies with this comment pinned — for the title's href (utils/link),
 * or null when the local data cannot prove it. Same witnesses as the click
 * (openRoot): blogRootPath for a blog root, the root's category / author /
 * permlink for a pixel art one — which is the address the host flow ends up
 * pushing for it. Null means the title is not a link, only a click.
 */
function rootHref(data) {
    const d = data || {};
    if (rootIsBlog(d) === true) {
        const path = blogRootPath(d);
        return path ? path + buildCommentFocusHash(accountName(d.author), d.permlink) : null;
    }
    return buildCommentThreadUrl(d);
}

function rootTypeLabel(data) {
    const blog = rootIsBlog(data);
    if (blog === null) return null;
    return blog
        ? t('components.paper_card.root_type_blog_post')
        : t('components.paper_card.root_type_artwork');
}


const styles = theme => ({
    card: {
        '&.MuiCard-root': {
            width: '100%',
            borderRadius: '21px',
            marginTop: '24px',
            userSelect: 'none',
            overflow: 'hidden',
            backgroundColor: '#101010',
            transition: 'all 225ms cubic-bezier(0.4, 0, 0.2, 1) 75ms',
        },
        '&.MuiCard-root:hover': {
            backgroundColor: '#000000',
            contain: 'inherit',
            boxShadow: '0px 2px 4px -1px rgb(0 0 0 / 20%), 0px 4px 5px 0px rgb(0 0 0 / 14%), 0px 1px 10px 0px rgb(0 0 0 / 12%)',
            transition: 'all 150ms cubic-bezier(0.4, 0, 0.2, 1) 5ms',
        },
        // A long address or word wraps instead of running out of the card,
        // whose column is narrow in the profile's comments grid.
        "& .MuiCardContent-root": { overflowWrap: "anywhere" },
        "& .MuiCardContent-root p:first-child": {
            padding: 0,
            margin: 0
        },
        // The one image a comment may carry (comment tier, class
        // pixa-comment-image), as a fixed-height banner: the card's height
        // is the same before and after the picture loads, so the Masonry
        // cell measured at mount stays right.
        "& .MuiCardContent-root img.pixa-comment-image": {
            display: 'block',
            width: '100%',
            height: 180,
            objectFit: 'cover',
            margin: '8px 0 0',
            borderRadius: 16,
            backgroundColor: '#0c0c0c',
        },
    },
    titleText: { cursor: 'pointer' },
    typeChip: {
        '&.MuiChip-root': {
            height: '20px',
            marginLeft: '8px',
            verticalAlign: 'middle',
            cursor: 'default',
            backgroundColor: '#2b2b2b',
            color: '#bdbdbd',
            borderRadius: '10px',
            fontFamily: '"Industry Book", "Normative Pro"',
            fontWeight: 'normal',
            fontSize: '11px',
            letterSpacing: '0.4px',
            textTransform: 'uppercase',
        },
        '& .MuiChip-label': { paddingLeft: '8px', paddingRight: '8px' },
    },
    subheaderName: { color: '#fff', cursor: 'pointer' },
    subheaderBy: { color: '#aaa' },
    subheaderDate: { color: '#ddd' },
    cardHeader: {
        '& .MuiCardHeader-title': {
            fontWeight: 'bold',
            fontFamily: '"Industry Book", "Normative Pro"',
            color: '#fff',
            cursor: 'pointer',
        },
        '& .MuiAvatar-root': {
            cursor: 'pointer',
            borderRadius: '16px',
        },
    },
});

// Everything inside the card — header, body, actions, and all of the vote
// state. Split out of the Card shell (PaperCardReplyInner, below) so that
// the shell's one scroll-driven prop, is_scrolling, stops reaching it: the
// Masonry flips that flag on every mounted cell when a scroll starts and
// again when it settles, and each flip used to re-render every comment and
// reply card in full — header, chip, hover anchors, date, the actions row
// with its price hooks — on the very first frame of every scroll gesture.
// Now a flip re-renders the shell's Card and this bails on its memo.
const ReplyCardContent = memo(function ReplyCardContent({
                                                            classes, data = {}, locales, onOpen, onMenuClick, api, voter,
                                                        }) {
    // Re-render when the UI language changes, so the subheader and the
    // root-type chip follow a language switch without a remount.
    useLanguage();

    // Determine initial vote state from active_votes — same pattern as PaperCard
    const initialVoted = useMemo(() => {
        if (!voter || !Array.isArray(data.active_votes)) return 0;
        const myVote = data.active_votes.find(v => v && v.voter === voter);
        // voteSign reads rshares before weight: the curation `weight` is never
        // negative, so `weight < 0` can't detect a downvote — it lit the upvote
        // button on comments the viewer had actually downvoted.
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
    // a dialog — the tag stops matching and initialVoted is used directly, in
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
    const historyRef = useRef(HISTORY);

    // The live relative date (and its full-date tooltip) is the shared
    // <DateLabel> leaf in the subheader, so its per-second / per-minute
    // ticks re-render that span only — never this card.

    // Both sanitize passes, memoized together. The comment-tier render
    // (renderCommentBody) was already pinned to the body, but the POST-tier
    // safeHTML() that wraps it sat in the JSX, so that WASM pass ran on
    // every render of every card — every scroll-driven Masonry render of
    // the comments and replies tabs included. It now runs once per body.
    // The output is the same string it always was. The memo is the
    // dangerouslySetInnerHTML object itself: the JSX had kept a third
    // safeHTML() around it, per render.
    const bodyMarkup = useMemo(() => ({ __html: safeHTML(renderCommentBody(api, data.body)) }), [api, data.body]);


    const openAuthor = useCallback((username) => {
        historyRef.current.push('/@' + username);
    }, []);

    // Title click. A pixel art root keeps the host flow — onOpen opens the
    // host's PostDialog, which already works. A blog root is pushed as its
    // portal URL instead, so the router mounts <Community> +
    // <BlogPostDialog>: hosts like Profile carry no BlogPostDialog, and
    // routing a blog root through them lands on buildPostUrl's "/general/…"
    // fallback. The pushed URL carries "#replies&focus=<b64url(author/
    // permlink)>" — BlogPostDialog reads the same hash scheme as
    // PostDialog, so it opens scrolled onto THIS comment, pinned in its
    // hover state with the tree path down to it lit; when the comment's
    // identity is missing the hash degrades to bare "#replies", which just
    // scrolls the comments section into view.
    //
    // When the local data can't PROVE the root — the reply-of-a-reply
    // case: fabricated segment-less url, no root_* fields, parent_* naming
    // the parent COMMENT — the root is resolved from the chain: one
    // getContent of THIS comment yields root_author/root_permlink and the
    // root's category. Only if that too fails does the click fall back to
    // the host flow, so it can never navigate to the wrong parent.
    const openRoot = useCallback(() => {
        if (rootIsBlog(data) === true) {
            const anchor = buildCommentFocusHash(accountName(data.author), data.permlink);
            const path = blogRootPath(data);
            if (path) {
                historyRef.current.push(path + anchor);
                return;
            }
            const a = accountName(data.author);
            const p = data.permlink;
            if (api && api.content && a && p) {
                api.content.getContent(a, p)
                    .then((c) => {
                        const resolved = blogRootPathFromChain(c, data);
                        if (resolved) historyRef.current.push(resolved + anchor);
                        else onOpen?.(data);
                    })
                    .catch(() => { onOpen?.(data); });
                return;
            }
        }
        onOpen?.(data);
    }, [data, onOpen, api]);

    // The title is a link whenever the data proves where it leads (rootHref):
    // Ctrl/Cmd+click, the middle button and the browser's menu then open the
    // thread in another tab, and a plain click is openRoot as before.
    const titleHref = useMemo(() => rootHref(data), [data]);

    // When it cannot — which is every card of the Profile tabs today: a
    // sanitised comment keeps neither its root's category nor a chain-shaped
    // url — there is no href to carry a new-tab click, so the click itself
    // does (utils/link, pendingNavigation): the tab opened for the click is
    // pointed at the thread once the chain has named its root
    // (utils/threadRoot — the walk the host's own flow makes, so it is the
    // address a plain click ends up pushing), or closed again with the
    // host's "could not load" notice. Nothing moves in this tab.
    const openRootUnresolved = useCallback((event) => {
        const nav = pendingNavigation(event);
        if (!nav.newTab) { openRoot(); return; }
        resolveThreadUrl(api, accountName(data.author), data.permlink).then((url) => {
            if (!nav.go(url)) actions.trigger_snackbar(t('components.profile.could_not_load_the_original_post'));
        });
    }, [openRoot, data, api]);

    // Compute active_votes reflecting current local vote state — same as PaperCard
    const currentActiveVotes = useMemo(
        () => votesWithLocalVote(data.active_votes, voter, voted),
        [data.active_votes, voted, voter],
    );

    const triggerPositiveVotes = useCallback(() => actions.trigger_votes({ sign: '+', votes: currentActiveVotes, voter_profiles: data._voter_profiles || {} }), [currentActiveVotes, data._voter_profiles]);
    const triggerNegativeVotes = useCallback(() => actions.trigger_votes({ sign: '-', votes: currentActiveVotes, voter_profiles: data._voter_profiles || {} }), [currentActiveVotes, data._voter_profiles]);

    const handleUpvote = useCallback(() => {
        if (!voter) return;
        if (upvoteLoading || downvoteLoading) return;
        const authorUsername = (data.author || {}).username;
        const permlink = data.permlink;
        if (!authorUsername || !permlink) return;

        setUpvoteLoading(true);
        // Intent weight — the weight dialog (when enabled) may change the
        // percentage, flip the sign, or be cancelled, so the optimistic state
        // below is driven by what vote() reports it *actually* did.
        const newVoted = voted !== 1 ? 1 : 0;
        const weight = newVoted === 1 ? 10000 : 0;

        if (api) {
            api.broadcast.vote(voter, authorUsername, permlink, weight)
                .then((res) => {
                    // res.outcome: 'nothing' | 'positive' | 'negative' | 'withdrawal'
                    if (!res || res.outcome === 'nothing') return; // cancelled — leave UI as-is
                    const w = res.weight || 0;
                    applyVote(w);
                    // success toast shown centrally via the 'vote_done' event (Index)
                })
                .catch((e) => {
                    console.warn('[PaperCardReply] vote failed:', e.message);
                    actions.trigger_snackbar(e.message || t('components.paper_card.failed_to_vote'));
                })
                .finally(() => { setUpvoteLoading(false); });
        } else {
            setUpvoteLoading(false);
        }
    }, [voted, upvoteLoading, downvoteLoading, api, voter, data, applyVote]);

    const handleDownvote = useCallback(() => {
        if (!voter) return;
        if (upvoteLoading || downvoteLoading) return;
        const authorUsername = (data.author || {}).username;
        const permlink = data.permlink;
        if (!authorUsername || !permlink) return;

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
                    // success toast shown centrally via the 'vote_done' event (Index)
                })
                .catch((e) => {
                    console.warn('[PaperCardReply] vote failed:', e.message);
                    actions.trigger_snackbar(e.message || t('components.paper_card.failed_to_vote'));
                })
                .finally(() => { setDownvoteLoading(false); });
        } else {
            setDownvoteLoading(false);
        }
    }, [voted, upvoteLoading, downvoteLoading, api, voter, data, applyVote]);

    const author = data.author || {};
    // Same fallback as PaperCard: a name-less author still gets a hover
    // target (and a readable subheader) through its username.
    const authorName = (typeof author.name === 'string' && author.name.trim()) || author.username || '';
    const replyTo = data.replyTo || {};
    const replyToUsername = replyTo.username || replyTo.name || '';
    const replyToDisplayName = replyTo.name || replyTo.display_name || replyToUsername;
    // The "to" account in the author shape ProfileHoverAnchor expects. It is
    // memoized on its fields so the anchor sees a stable object across the
    // live-date ticks; the card fetches the profile itself, so a missing
    // image only means the initial shows until the bundle arrives.
    const replyToAuthor = useMemo(
        () => ({ username: replyToUsername, name: replyToDisplayName, image: replyTo.image || '' }),
        [replyToUsername, replyToDisplayName, replyTo.image]
    );

    const payout = parseFloat((data.payout || '').replace('$', '')) || 0;
    // Delta from initial state — avoids double-counting votes already in data
    const upVotesNumber = (data.upVotesNumber || 0) + (voted === 1 ? 1 : 0) - (initialVoted === 1 ? 1 : 0);
    const downVotesNumber = (data.downVotesNumber || 0) + (voted === -1 ? 1 : 0) - (initialVoted === -1 ? 1 : 0);

    const typeLabel = rootTypeLabel(data);

    // The subheader sentence's fixed parts (see the subheader below).
    const dateNode = <DateLabel date={data.date} locales={locales} className={classes.subheaderDate} />;
    // Rich author hover card instead of the old raw-@username Tooltip. The
    // anchor adds no element: it attaches its pointer listeners to this very
    // span (and to the "to" name), and the card itself is the page's single
    // <ProfileHoverCardLayer/>. Click behavior is unchanged.
    const authorHref = profilePath(author);
    const authorNode = (
        <ProfileHoverAnchor api={api} author={author} onOpenProfile={openAuthor}>
            <a className={classes.subheaderName} {...link(authorHref, () => openAuthor(author.username))}>
                {authorName}
            </a>
        </ProfileHoverAnchor>
    );

    return (
        <React.Fragment>
            <CardHeader
                className={classes.cardHeader}
                avatar={
                    <FadeAvatar
                        component="a"
                        {...link(authorHref, () => openAuthor(author.username))}
                        src={author.image}
                    />
                }
                action={
                    <IconButton onClick={(e) => onMenuClick(e, data)}>
                        <MoreVertIcon style={{ color: '#666' }} />
                    </IconButton>
                }
                title={
                    <span>
                        {titleHref ? (
                            <a className={classes.titleText} {...link(titleHref, openRoot)}>
                                {data.title}
                            </a>
                        ) : (
                            <span className={classes.titleText} {...deferredLink(openRootUnresolved)}>
                                {data.title}
                            </span>
                        )}
                        {typeLabel ? (
                            <Chip
                                component="span"
                                size="small"
                                className={classes.typeChip}
                                label={typeLabel}
                            />
                        ) : null}
                    </span>
                }
                subheader={
                    // One sentence per variant — "{{date}} by {{author}}" and
                    // "… to {{recipient}}" — so a translation can reorder it;
                    // its words take subheaderBy's colour, the date and the
                    // names keep their own classes.
                    <span className={classes.subheaderBy}>
                        {replyToUsername
                            ? tnode('components.paper_card.date_by_author_to_recipient', {
                                date: dateNode,
                                author: authorNode,
                                recipient: (
                                    <ProfileHoverAnchor api={api} author={replyToAuthor} onOpenProfile={openAuthor}>
                                        <a className={classes.subheaderName} {...link(profilePath(replyToUsername), () => openAuthor(replyToUsername))}>
                                            {replyToDisplayName}
                                        </a>
                                    </ProfileHoverAnchor>
                                ),
                            })
                            : tnode('components.paper_card.date_by_author', { date: dateNode, author: authorNode })}
                    </span>
                }
            />
            <CardContent>
                <div dangerouslySetInnerHTML={bodyMarkup} />
            </CardContent>
            <PaperCardActions
                api={api}
                upvoteLoading={upvoteLoading}
                downvoteLoading={downvoteLoading}
                voted={voted}
                voteNonce={voteNonce}
                handleUpvote={handleUpvote}
                handleDownvote={handleDownvote}
                upVotesNumber={upVotesNumber}
                downVotesNumber={downVotesNumber}
                triggerPositiveVotes={triggerPositiveVotes}
                triggerNegativeVotes={triggerNegativeVotes}
                showComments={false}
                payout={payout}
                data={data}
                voter={voter}
            />
        </React.Fragment>
    );
});

// The Card shell: the only part that reads is_scrolling (with the Masonry's
// style and the selection). Same Card, same DOM as before — the content
// renders straight into it.
function PaperCardReplyInner({
                                 classes, data, id, locales, selected, onOpen, onMenuClick,
                                 api, voter, style, is_scrolling,
                             }) {
    // While the list is scrolling the card ignores the pointer, so a fling
    // doesn't light up hover states under the finger. (`touchAction` — it
    // was spelled `touchActions`, a property no browser knows.) The style
    // object is only rebuilt while scrolling; at rest the Masonry's own
    // object is passed straight through.
    const cardStyle = is_scrolling ? { ...style, pointerEvents: 'none', touchAction: 'pan-y' } : style;

    return (
        <Card
            key={id}
            className={classes.card + (selected ? ' Mui-selected' : '')}
            style={cardStyle}
        >
            <ReplyCardContent
                classes={classes}
                data={data}
                locales={locales}
                onOpen={onOpen}
                onMenuClick={onMenuClick}
                api={api}
                voter={voter}
            />
        </Card>
    );
}

// Same shallow style compare PaperCard and PaperCardBlog use: the Masonry
// hands every cell a fresh style object per render, so identity would
// re-render on each scroll tick, while ignoring it is the opposite bug.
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

// This card was the only one of the four with no memo at all: every render
// of the Masonry above it — each scroll tick, each scroll-end settle —
// re-ran every visible comment card in full. Now it re-renders only when
// something it shows or handles actually changes. The handlers are
// compared by identity on purpose (Profile hands down stable useCallbacks),
// so a handler swap can never leave a card holding a stale one.
// `renderer` is received but never read, so it is not compared.
// is_scrolling (and style / selected) re-render the Card shell only — the
// content inside bails on its own memo (see ReplyCardContent).
const PaperCardReply = memo(withStyles(styles)(PaperCardReplyInner), (prev, next) =>
    prev.data === next.data &&
    prev.id === next.id &&
    prev.locales === next.locales &&
    prev.voter === next.voter &&
    prev.api === next.api &&
    prev.selected === next.selected &&
    prev.visible === next.visible &&
    prev.is_scrolling === next.is_scrolling &&
    prev.column_width === next.column_width &&
    prev.onOpen === next.onOpen &&
    prev.onMenuClick === next.onMenuClick &&
    shallowEqual(prev.style, next.style)
);

export default PaperCardReply;