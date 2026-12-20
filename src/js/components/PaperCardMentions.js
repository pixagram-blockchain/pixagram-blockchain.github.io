import * as React from 'preact/compat';
import withStyles from '@material-ui/core/styles/withStyles';
import RepeatRounded from '@material-ui/icons/RepeatRounded';
import MonetizationOnRounded from '@material-ui/icons/MonetizationOnRounded';
import { HISTORY, profilePath } from '../utils/constants';
import { link } from '../utils/link';
import { t, tnode } from '../utils/text';
import { formatAmount } from '../utils/numberFormat';
import { rebloggersOf } from '../utils/reblog';
import { promotedMillisOf, millisToNumber, PROMOTION_SYMBOL, PROMOTION_DECIMALS } from '../utils/promotion';

// ── PaperCardMentions ───────────────────────────────────────────────────
// The line above a card's header that says why the card is where it is, for
// the two cases where its author and date do not:
//
//   Reblogged by <name>     the post is on this profile, or in this feed,
//                           because <name> reblogged it — the author in the
//                           header is someone else (data.reblogged_by, see
//                           utils/reblog). With several rebloggers the first
//                           is named and the others counted: "… +2".
//   Promoted · 1.750 PXS    what was burned for the post, in a Promoted
//                           listing only (`showPromoted`): that total is
//                           what ranks the listing, so it is shown where it
//                           decides the order and nowhere else.
//
// Shared by PaperCard and PaperCardBlog, which render it first in the card.
// It renders nothing — no element at all — for a card with neither, so every
// other card keeps the height it had.
//
// The line adds to the card's height. mentionsLayoutKey() is that fact as a
// string, for the cards' layout keys (paperCardLayoutKey /
// paperCardBlogLayoutKey): a card that gains or loses its line while it is on
// the grid is re-measured in place.

const styles = () => ({
    root: {
        display: 'flex',
        flexWrap: 'wrap',
        alignItems: 'center',
        gap: '2px 12px',
        padding: '12px 16px 0px 16px',
        color: '#888',
        fontSize: '0.8125rem',
        lineHeight: '1.25rem',
        userSelect: 'none',
    },
    item: {
        display: 'inline-flex',
        alignItems: 'center',
        minWidth: 0,
        maxWidth: '100%',
    },
    icon: {
        flexShrink: 0,
        marginRight: 6,
        fontSize: '1rem',
        color: '#777',
    },
    text: {
        overflow: 'hidden',
        textOverflow: 'ellipsis',
        whiteSpace: 'nowrap',
    },
    name: {
        color: '#ddd',
        cursor: 'pointer',
        '&:hover': { color: '#fff' },
    },
});

/** What the line of a card holds: who reblogged it, what was burned for it. */
export const mentionsOf = (data, showPromoted) => ({
    rebloggers: rebloggersOf(data),
    promotedMillis: showPromoted ? promotedMillisOf(data) : 0,
});

/** Whether the card has the line at all. */
export const hasMentions = (data, showPromoted) => (
    rebloggersOf(data).length > 0 || (!!showPromoted && promotedMillisOf(data) > 0)
);

/** '' | 'r' | 'p' | 'rp' — the part of a card's layout key the line accounts for. */
export const mentionsLayoutKey = (data, showPromoted) => (
    (rebloggersOf(data).length > 0 ? 'r' : '')
    + (showPromoted && promotedMillisOf(data) > 0 ? 'p' : '')
);

// A reblogger's name leads to their profile. Not when that profile is the
// page already on screen (a profile's own reblogs): the click would stack a
// second entry for the same address.
const openProfile = (username) => {
    const target = '/@' + username;
    if (HISTORY.location.pathname === target) return;
    HISTORY.push(target);
};

function PaperCardMentions({ classes, data, showPromoted = false }) {
    const { rebloggers, promotedMillis } = mentionsOf(data, showPromoted);
    if (rebloggers.length === 0 && promotedMillis <= 0) return null;

    const first = rebloggers[0];
    const others = rebloggers.length - 1;

    return (
        <div className={classes.root}>
            {first && (
                <span className={classes.item}>
                    <RepeatRounded className={classes.icon} />
                    <span className={classes.text}>
                        {/* One sentence, so a translation can put the name where
                            its grammar wants it; the name keeps its own class. */}
                        {tnode('components.paper_card.reblogged_by', {
                            name: (
                                <a className={classes.name} {...link(profilePath(first.username), () => openProfile(first.username))}>
                                    {first.name || first.username}
                                </a>
                            ),
                        })}
                        {others > 0 ? ' +' + others : null}
                    </span>
                </span>
            )}
            {promotedMillis > 0 && (
                <span className={classes.item}>
                    <MonetizationOnRounded className={classes.icon} />
                    <span className={classes.text}>
                        {t('components.paper_card.promoted_amount', {
                            amount: formatAmount(millisToNumber(promotedMillis), PROMOTION_SYMBOL, PROMOTION_DECIMALS),
                        })}
                    </span>
                </span>
            )}
        </div>
    );
}

export default withStyles(styles)(PaperCardMentions);
