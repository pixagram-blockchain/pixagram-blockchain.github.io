import * as React from 'preact/compat';
import { h } from 'preact';
import { memo } from 'preact/compat';
import { useMemo, useRef } from 'preact/hooks';
import withStyles from '@material-ui/core/styles/withStyles';
import ButtonBase from '@material-ui/core/ButtonBase';
import ThumbUpAltRounded from '@material-ui/icons/ThumbUpAltRounded';
import ReplyRounded from '@material-ui/icons/ReplyRounded';
import AlternateEmailRounded from '@material-ui/icons/AlternateEmailRounded';
import PersonAddRounded from '@material-ui/icons/PersonAddRounded';
import RepeatRounded from '@material-ui/icons/RepeatRounded';
import ForumRounded from '@material-ui/icons/ForumRounded';
import ExploreRounded from '@material-ui/icons/ExploreRounded';
import ChevronRightRounded from '@material-ui/icons/ChevronRightRounded';
import { HISTORY, profilePath } from '../utils/constants';
import { link } from '../utils/link';
import { feedTagPath, useFeedSort } from '../utils/feedSort';
import { cssBackgroundImage } from '../utils/safeUrl';
import { t, useLanguage } from '../utils/text';
import { EASE } from '../theme/motion';
import FadeAvatar from './FadeAvatar';
import DateLabel from './DateLabel';
import ProfileHoverAnchor from './ProfileHoverCard';
import { isArtworkBlurred } from './PaperCard';
import { ErrorBoundary } from './ErrorBoundary';
import Community from '../icons/Community';
import NewBox from '../icons/NewBox';
import TrendingUp from '../icons/TrendingUp';
import {
    DISCOVERY_ROWS, ROW_ARTIST, ROW_CATEGORY, ROW_PORTAL,
    useDiscoveryAccount, useCategoryCover,
} from '../hooks/useFeedDiscovery';

// Version stamp — check in console: window.__PIXA_VERSIONS__
if (typeof window !== 'undefined') {
    if (!window.__PIXA_VERSIONS__) window.__PIXA_VERSIONS__ = {};
    window.__PIXA_VERSIONS__.DiscoveryCard = '1.0.0';
}

// ── DiscoveryCard ────────────────────────────────────────────────────
// The special card the feed threads between its artworks (see
// hooks/useFeedDiscovery, which decides where one goes and what is on it):
// a transparent card — a small heading and nothing else of its own — holding
// a short list whose items each look like a card. Three kinds of item:
//
//   artist     profile picture, name, "@account · when", and what brought
//              them here on the right: the kind of interaction, or the
//              artwork they just posted. Leads to the profile; the name has
//              the same hover card as on the artwork cards.
//   category   "#category" over the artwork of the category's trending post,
//              darkened so the text reads. Leads to the category's feed.
//   portal     the portal's profile picture, its title, and its description
//              on the second line. Leads to the portal.
//
// Every item is a link to the address its click opens (utils/link).
//
// ── One height, whatever is on it ────────────────────────────────────
// The heading and the items have fixed heights, so a card measures
// DISCOVERY_HEAD_PX + rows × DISCOVERY_ROW_PX + the gaps between them and
// nothing else: the placeholder a slot holds while the pools load is as tall
// as the card that replaces it, an avatar or an artwork arriving later
// changes nothing, and neither does a font. The masonry measures a card once
// (discoveryCardLayoutKey is its row count).
//
// ── Pictures ─────────────────────────────────────────────────────────
// A row reads its own picture (useDiscoveryAccount / useCategoryCover) once
// its card has come near the viewport — `visible`, the artwork band the
// artwork cards share, latched the same way. An artwork is only ever shown
// when it is not blurred on its own card (isArtworkBlurred): not labelled
// NSFW by its author — those never get here — and not flagged by the
// on-device detector while "show NSFW" is off. In a store build that also
// means classified, so there a category shows its artwork once the detector
// has seen that post, and its tint until then.

export const DISCOVERY_HEAD_PX = 40;
export const DISCOVERY_ROW_PX = 64;
export const DISCOVERY_GAP_PX = 8;

const FONT_TITLE = '"Industry Book", "Normative Pro"';
const FONT_TEXT = '"Normative Pro", "Industry Book"';
const ELLIPSIS = { overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' };

const styles = () => ({
    root: {
        width: '100%',
        userSelect: 'none',
        // Revealed like the artwork cards: with the card's first time in
        // the band. `opacity`, which every engine keeps on the compositor.
        opacity: 0,
        transition: `opacity 320ms ${EASE} 30ms`,
        '&.shown': { opacity: 1 },
    },
    head: {
        height: DISCOVERY_HEAD_PX,
        boxSizing: 'border-box',
        padding: '0 8px 8px 8px',
        display: 'flex',
        alignItems: 'center',
        color: '#989898',
        fontFamily: FONT_TITLE,
        fontSize: '0.8125rem',
        fontWeight: 'bold',
        letterSpacing: '0.06em',
        textTransform: 'uppercase',
        '& .MuiSvgIcon-root': { fontSize: '1.25rem', marginRight: 8, flex: 'none' },
    },
    headText: ELLIPSIS,
    list: {
        listStyle: 'none',
        margin: 0,
        padding: 0,
        '& > li': { display: 'block', height: DISCOVERY_ROW_PX },
        '& > li + li': { marginTop: DISCOVERY_GAP_PX },
    },
    // An item: the artwork card's surface, at list size.
    row: {
        '&.MuiButtonBase-root': {
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'flex-start',
            width: '100%',
            height: DISCOVERY_ROW_PX,
            boxSizing: 'border-box',
            padding: '0 12px 0 10px',
            borderRadius: '18px',
            overflow: 'hidden',
            position: 'relative',
            textAlign: 'left',
            color: '#fff',
            backgroundColor: '#101010',
            transition: `background-color 225ms ${EASE} 75ms, box-shadow 225ms ${EASE} 75ms`,
        },
        '&.MuiButtonBase-root:hover': {
            backgroundColor: '#000000',
            boxShadow:
                '0px 2px 4px -1px rgb(0 0 0 / 20%), 0px 4px 5px 0px rgb(0 0 0 / 14%), 0px 1px 10px 0px rgb(0 0 0 / 12%)',
        },
    },
    avatar: {
        '&.MuiAvatar-root': {
            width: 44,
            height: 44,
            flex: 'none',
            marginRight: 12,
            borderRadius: '14px',
            color: '#989898',
            backgroundColor: '#1c1c1c',
        },
    },
    text: {
        flex: '1 1 auto',
        minWidth: 0,
        display: 'flex',
        flexDirection: 'column',
        justifyContent: 'center',
    },
    primary: {
        ...ELLIPSIS,
        fontFamily: FONT_TITLE,
        fontSize: '0.9375rem',
        fontWeight: 'bold',
        lineHeight: '20px',
        color: '#fff',
    },
    secondary: {
        ...ELLIPSIS,
        fontFamily: FONT_TEXT,
        fontSize: '0.8125rem',
        lineHeight: '18px',
        color: '#aaa',
    },
    date: { color: '#ddd' },
    trailing: {
        flex: 'none',
        display: 'flex',
        alignItems: 'center',
        marginLeft: 12,
        color: '#666',
        '& .MuiSvgIcon-root': { fontSize: '1.25rem' },
    },
    // An artist's latest artwork, on the right of the row.
    thumb: {
        width: 44,
        height: 44,
        borderRadius: '10px',
        backgroundColor: '#1c1c1c',
        backgroundSize: 'cover',
        backgroundPosition: 'center',
        backgroundRepeat: 'no-repeat',
    },
    // A category: the tint, the artwork fading in over it, the dark overlay,
    // then the text.
    category: {
        '&.MuiButtonBase-root': { padding: '0 14px 0 18px' },
    },
    layer: {
        position: 'absolute',
        top: 0,
        right: 0,
        bottom: 0,
        left: 0,
        pointerEvents: 'none',
    },
    cover: {
        backgroundSize: 'cover',
        backgroundPosition: 'center',
        backgroundRepeat: 'no-repeat',
        opacity: 0,
        transition: `opacity 320ms ${EASE} 0ms`,
        '&.on': { opacity: 1 },
    },
    overlay: {
        background:
            'linear-gradient(90deg, rgba(0,0,0,0.82) 0%, rgba(0,0,0,0.62) 45%, rgba(0,0,0,0.38) 100%)',
        transition: `opacity 225ms ${EASE} 75ms`,
        // Over the tint alone — no artwork (yet) — it is lighter, or the
        // tint would not show at all.
        '&.soft': { opacity: 0.5 },
        '$row:hover &': { opacity: 0.8 },
        '$row:hover &.soft': { opacity: 0.4 },
    },
    tag: {
        ...ELLIPSIS,
        position: 'relative',
        flex: '1 1 auto',
        minWidth: 0,
        fontFamily: FONT_TITLE,
        fontSize: '1.0625rem',
        fontWeight: 'bold',
        lineHeight: '24px',
        color: '#fff',
        textShadow: '0 1px 2px rgba(0,0,0,0.85)',
    },
    hash: { color: '#c7c7c7', marginRight: 1 },
    categoryTrailing: {
        position: 'relative',
        color: '#fff',
        opacity: 0.7,
    },
    // What a slot holds while the pools load: the same boxes, empty.
    placeholderHead: {
        width: '45%',
        height: 12,
        borderRadius: 6,
        backgroundColor: '#101010',
    },
    placeholderRow: {
        height: DISCOVERY_ROW_PX,
        borderRadius: '18px',
        backgroundColor: '#101010',
    },
});

// A string of this component's namespace, with its English text for a build
// whose locale files predate it (utils/text.js answers a missing key with
// the key's last segment).
const tr = (key, fallback) => {
    let s = null;
    try { s = t(key); } catch (e) { s = null; }
    const last = key.slice(key.lastIndexOf('.') + 1);
    return typeof s === 'string' && s && s !== key && s !== last ? s : fallback;
};

// The heading of each recipe (hooks/useFeedDiscovery, DISCOVERY_RECIPES).
// Resolved at render, never at module scope: the language can change.
const HEADINGS = {
    interacted: { Icon: ForumRounded, text: () => tr('components.discovery_card.interacted_artists', 'Artists who interacted with you') },
    recent: { Icon: NewBox, text: () => tr('components.discovery_card.recent_artists', 'Artists who just posted') },
    categories: { Icon: TrendingUp, text: () => tr('components.menu_content.trending_categories', 'Trending Categories') },
    portals: { Icon: Community, text: () => tr('components.menu_content.trending_portals', 'Trending Portals') },
    mix: { Icon: ExploreRounded, text: () => tr('components.discovery_card.discover', 'Discover') },
};

// What brought an artist onto the card: the icon on the right of the row,
// and the words a screen reader gets for it.
const ACTIONS = {
    vote: { Icon: ThumbUpAltRounded, text: () => tr('components.discovery_card.action_vote', 'Voted on your post') },
    reply: { Icon: ReplyRounded, text: () => tr('components.discovery_card.action_reply', 'Replied to you') },
    reply_comment: { Icon: ReplyRounded, text: () => tr('components.discovery_card.action_reply', 'Replied to you') },
    mention: { Icon: AlternateEmailRounded, text: () => tr('components.discovery_card.action_mention', 'Mentioned you') },
    follow: { Icon: PersonAddRounded, text: () => tr('components.discovery_card.action_follow', 'Followed you') },
    reblog: { Icon: RepeatRounded, text: () => tr('components.discovery_card.action_reblog', 'Reblogged your post') },
};

const openProfile = (path) => { HISTORY.push('/@' + path); };

// Two muted colours from the category's own name: what the row shows until
// its artwork is in, and for a category that has none.
const tintOf = (tag) => {
    let hash = 0;
    for (let i = 0; i < tag.length; i++) hash = (Math.imul(hash, 31) + tag.charCodeAt(i)) | 0;
    const hue = ((hash % 360) + 360) % 360;
    return `linear-gradient(120deg, hsl(${hue}, 38%, 24%) 0%, hsl(${(hue + 48) % 360}, 34%, 13%) 100%)`;
};

// ── Rows ─────────────────────────────────────────────────────────────
const ArtistRow = memo(function ArtistRow({ classes, row, api, active, locales, nsfw }) {
    const account = useDiscoveryAccount(api, row.username, active);
    const name = (account && account.name) || row.username;
    const image = (account && account.image) || '';
    // The hover card's author, with a stable identity while nothing changed.
    const author = useMemo(() => ({ username: row.username, name, image }), [row.username, name, image]);
    const action = ACTIONS[row.action] || null;
    const artwork = row.artwork && !isArtworkBlurred(null, row.artwork.id, nsfw) ? row.artwork : null;
    const thumbStyle = useMemo(
        () => (artwork ? { backgroundImage: cssBackgroundImage(artwork.src) } : null),
        [artwork],
    );
    return (
        <ButtonBase className={classes.row} {...link(profilePath(row.username))}>
            <FadeAvatar className={classes.avatar} src={image} alt="" />
            <span className={classes.text}>
                <ProfileHoverAnchor api={api} author={author} onOpenProfile={openProfile}>
                    <span className={classes.primary}>{name}</span>
                </ProfileHoverAnchor>
                <span className={classes.secondary}>
                    {'@' + row.username}
                    {row.date > 0 && ' · '}
                    {row.date > 0 && <DateLabel date={row.date} locales={locales} className={classes.date} narrow />}
                </span>
            </span>
            {artwork
                ? <span className={classes.trailing}><span className={classes.thumb + ' pixelated'} style={thumbStyle} /></span>
                : action && (
                    <span className={classes.trailing} role="img" aria-label={action.text()} title={action.text()}>
                        <action.Icon />
                    </span>
                )}
        </ButtonBase>
    );
});

const CategoryRow = memo(function CategoryRow({ classes, row, api, active, nsfw }) {
    // The href follows the sort the reader keeps (utils/feedSort).
    useFeedSort();
    const cover = useCategoryCover(api, row.tag, active);
    const shown = cover && !isArtworkBlurred(null, cover.id, nsfw) ? cover : null;
    const tintStyle = useMemo(() => ({ background: tintOf(row.tag) }), [row.tag]);
    const coverStyle = useMemo(
        () => (shown ? { backgroundImage: cssBackgroundImage(shown.src) } : null),
        [shown],
    );
    return (
        <ButtonBase className={classes.row + ' ' + classes.category} {...link(feedTagPath(row.tag))}>
            <span className={classes.layer} style={tintStyle} />
            <span className={classes.layer + ' ' + classes.cover + ' pixelated' + (shown ? ' on' : '')} style={coverStyle} />
            <span className={classes.layer + ' ' + classes.overlay + (shown ? '' : ' soft')} />
            <span className={classes.tag}><span className={classes.hash}>#</span>{row.tag}</span>
            <span className={classes.trailing + ' ' + classes.categoryTrailing}><ChevronRightRounded /></span>
        </ButtonBase>
    );
});

const PortalRow = memo(function PortalRow({ classes, row, api, active }) {
    // The portal's profile picture is its account's; the community record's
    // own image stands in until that is read, or when there is none.
    const account = useDiscoveryAccount(api, row.name, active);
    const image = (account && account.image) || row.image || '';
    return (
        <ButtonBase className={classes.row} {...link('/' + row.name)}>
            <FadeAvatar className={classes.avatar + ' pixelated'} src={image} alt="">
                <Community />
            </FadeAvatar>
            <span className={classes.text}>
                <span className={classes.primary}>{row.title}</span>
                {row.about ? <span className={classes.secondary}>{row.about}</span> : null}
            </span>
        </ButtonBase>
    );
});

const ROWS = {
    [ROW_ARTIST]: ArtistRow,
    [ROW_CATEGORY]: CategoryRow,
    [ROW_PORTAL]: PortalRow,
};

const PLACEHOLDER_ROWS = Array.from({ length: DISCOVERY_ROWS }, (unused, i) => i);

// ── Card ─────────────────────────────────────────────────────────────
function DiscoveryCardInner({ classes, data, api, visible, locales, nsfw }) {
    // The headings are translated here, and the memo layers below compare
    // nothing language-related (same reason as in PaperCard).
    useLanguage();

    // The parent decides `visible`; the card latches it, during render (see
    // the same latch in PaperCard).
    const latchRef = useRef(!!visible);
    if (visible) latchRef.current = true;
    const active = latchRef.current;

    const rows = data && data.rows;
    const heading = (data && HEADINGS[data.recipe]) || null;

    if (!rows || !heading) {
        return (
            <div className={classes.root + (active ? ' shown' : '')} aria-hidden="true">
                <div className={classes.head}><span className={classes.placeholderHead} /></div>
                <ul className={classes.list}>
                    {PLACEHOLDER_ROWS.map((i) => <li key={i}><div className={classes.placeholderRow} /></li>)}
                </ul>
            </div>
        );
    }

    const title = heading.text();
    return (
        <section className={classes.root + (active ? ' shown' : '')} aria-label={title} data-discovery={data.recipe}>
            <div className={classes.head}>
                <heading.Icon />
                <span className={classes.headText}>{title}</span>
            </div>
            <ul className={classes.list}>
                {rows.map((row) => {
                    const Row = ROWS[row.type];
                    return Row ? (
                        <li key={row.key}>
                            <Row classes={classes} row={row} api={api} active={active} locales={locales} nsfw={nsfw} />
                        </li>
                    ) : null;
                })}
            </ul>
        </section>
    );
}

const DiscoveryCardStyled = withStyles(styles)(DiscoveryCardInner);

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

// `style` is the masonry cell's (position / transform, width, height): it
// goes on a wrapper of the card's own, as for the artwork cards. Everything
// the card shows comes from `data`, which keeps its identity while it does.
const DiscoveryCard = memo(
    ({ style, ...rest }) => (
        <div style={style}>
            <DiscoveryCardStyled {...rest} />
        </div>
    ),
    (prev, next) => (
        prev.data === next.data &&
        prev.visible === next.visible &&
        prev.api === next.api &&
        prev.locales === next.locales &&
        prev.nsfw === next.nsfw &&
        shallowEqual(prev.style, next.style)
    ),
);

// A crash in one card (a malformed row) costs that cell, not the feed.
const DiscoveryCardWithBoundary = React.forwardRef(function DiscoveryCardBoundary(props, ref) {
    return (
        <ErrorBoundary
            label={tr('components.discovery_card.card', 'discovery card')}
            resetKey={props && props.data}
        >
            <DiscoveryCard {...props} ref={ref} />
        </ErrorBoundary>
    );
});
DiscoveryCardWithBoundary.displayName = 'withErrorBoundary(DiscoveryCard)';

export default DiscoveryCardWithBoundary;
