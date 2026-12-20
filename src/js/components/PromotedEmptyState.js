import * as React from "preact/compat";
import withStyles from "@material-ui/core/styles/withStyles";
import MonetizationOnRounded from "@material-ui/icons/MonetizationOnRounded";
import { t, useLanguage } from "../utils/text";

// ── PromotedEmptyState ──────────────────────────────────────────────────
// What a Promoted listing shows when nothing is promoted: the Feed's
// "/promoted" tab and a portal's. Unlike the other sorts — which always
// have something to rank — this one is empty whenever nobody is burning
// PXS for a post still awaiting its payout, and an empty grid under the tab
// read as a broken page. It also says where promoting starts: a post's own
// menu.
//
// The pages mount it only for a listing that was READ and came back empty —
// never while it loads, and never for a listing that could not be read
// (that is not "nothing promoted").
//
// The look is the profile tabs' empty state (pages/Profile). It takes no
// pointer events: on both pages the grid's (empty) scroller is laid over it,
// and pull-to-refresh has to keep reaching that.

const styles = () => ({
    root: {
        display: "flex",
        flexDirection: "column",
        alignItems: "center",
        justifyContent: "center",
        boxSizing: "border-box",
        width: "100%",
        minHeight: "calc(var(--app-h, 100vh) - 200px)",
        padding: "112px 24px 48px 24px",
        textAlign: "center",
        userSelect: "none",
        pointerEvents: "none",
        animation: "$promotedEmptyIn 600ms cubic-bezier(0.4, 0, 0.2, 1) 0ms both",
    },
    "@keyframes promotedEmptyIn": {
        "0%": { opacity: 0, transform: "translateY(24px)" },
        "100%": { opacity: 1, transform: "translateY(0px)" },
    },
    icon: {
        width: 96,
        height: 96,
        borderRadius: "32px",
        // A shade above the profile's (#1a1a1a): these two pages are lighter
        // behind it than the profile's tabs, and the tile vanished.
        backgroundColor: "#262626",
        display: "flex",
        alignItems: "center",
        justifyContent: "center",
        marginBottom: 24,
        "& svg": { width: 48, height: 48, color: "#5a5a5a" },
    },
    title: {
        fontFamily: '"Industry Book", "Normative Pro", sans-serif',
        fontSize: "1.375rem",
        fontWeight: "bold",
        color: "#c7c7c7",
        marginBottom: 8,
    },
    hint: {
        fontSize: "0.925rem",
        color: "#666",
        maxWidth: 360,
        lineHeight: 1.5,
    },
});

function PromotedEmptyState({ classes, className }) {
    useLanguage();
    return (
        <div className={className ? `${classes.root} ${className}` : classes.root}>
            <div className={classes.icon}><MonetizationOnRounded /></div>
            <div className={classes.title}>{t("components.promoted_empty_state.nothing_is_promoted_right_now")}</div>
            <div className={classes.hint}>{t("components.promoted_empty_state.promote_a_post_from_its_menu")}</div>
        </div>
    );
}

export default withStyles(styles)(PromotedEmptyState);
