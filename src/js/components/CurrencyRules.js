import * as React from "preact/compat";
import withStyles from "@material-ui/core/styles/withStyles";
import Typography from "@material-ui/core/Typography";
import ArrowForwardRounded from "@material-ui/icons/ArrowForwardRounded";

import { t } from "../utils/text";
import { formatPercent } from "../utils/numberFormat";
import { supplyLimitText } from "../utils/conversionTexts";
import { WEEKLY_PERCENT, printingStopped } from "../utils/market";

// What the three wallet info dialogs (PXA, PXP, PXS) have in common: the rules
// of the chain that concern more than one currency. They are those of hardfork
// 32; the convert dialog applies them to an account (utils/market.js).
//
// Plain functions inside a dialog: it renders them anew when the language
// changes (utils/withLanguage.js).

// Heading font stack. Body copy inherits the app's normative font.
const TITLE_FONT = '"Industry Book", "Normative Pro", sans-serif';

const styles = theme => ({
    ways: {display: "grid", gridTemplateColumns: "1fr 1fr", gap: 10, margin: "8px 0", [theme.breakpoints.down("xs")]: {gridTemplateColumns: "1fr"}},
    way: {backgroundColor: "#111", borderRadius: 16, padding: "18px 18px", display: "flex", flexDirection: "column", gap: 10},
    wayHead: {
        fontFamily: TITLE_FONT, fontSize: "0.95rem", fontWeight: 700, color: "#ffffff", margin: 0, lineHeight: 1.2,
        display: "flex", alignItems: "center", flexWrap: "wrap", gap: 6, minHeight: 22,
        "& svg": {width: 18, height: 18, fill: "#888"},
    },
    closed: {fontFamily: TITLE_FONT, fontSize: "0.62rem", fontWeight: 400, color: "#c7c7c7", letterSpacing: "0.05em", textTransform: "uppercase", backgroundColor: "#000", padding: "4px 8px", borderRadius: 6, marginLeft: "auto"},
    limit: {display: "flex", alignItems: "baseline", gap: 10},
    limitValue: {fontFamily: TITLE_FONT, fontSize: "2rem", fontWeight: 700, color: "#ffffff", lineHeight: 1, whiteSpace: "nowrap"},
    limitLabel: {fontFamily: TITLE_FONT, fontSize: "0.64rem", color: "#888", letterSpacing: "0.06em", textTransform: "uppercase", lineHeight: 1.35},
    wayText: {fontSize: "0.8rem", color: "#a5a5a5", lineHeight: 1.5, margin: 0},

    card: {backgroundColor: "#0a0a0a", borderRadius: 20, padding: "20px 22px", margin: "8px 0", display: "flex", flexDirection: "column", gap: 10},
    lead: {fontFamily: TITLE_FONT, fontSize: "1.1rem", fontWeight: 600, color: "#ffffff", lineHeight: 1.3, margin: 0},
    text: {fontSize: "0.85rem", color: "#c7c7c7", lineHeight: 1.6, margin: 0},
});

const _ConversionRules = ({classes, globalProps}) => {
    const limit = supplyLimitText(globalProps);
    const ways = [
        {
            from: "PXA", to: "PXS", closed: printingStopped(globalProps),
            label: t("components.conversion_rules.limit_for_new_pxs"),
            texts: [
                t("components.conversion_rules.half_is_converted_at_once"),
                t("components.conversion_rules.own_pxp_worth_more_than_your_pxs"),
                t("components.conversion_rules.only_below_the_debt_limit", {limit}),
            ],
        },
        {
            from: "PXS", to: "PXA", closed: false,
            label: t("components.conversion_rules.limit_for_converted_pxs"),
            texts: [
                t("components.conversion_rules.the_pxa_arrives_later"),
                t("components.conversion_rules.never_more_than_when_you_asked"),
            ],
        },
    ];
    return (
        <React.Fragment>
            <div className={classes.ways}>
                {ways.map(({from, to, closed, label, texts}) => (
                    <div key={from} className={classes.way}>
                        <Typography component={"h4"} className={classes.wayHead}>
                            {from} <ArrowForwardRounded/> {to}
                            {closed && <span className={classes.closed}>{t("components.conversion_rules.closed_right_now")}</span>}
                        </Typography>
                        <div className={classes.limit}>
                            <span className={classes.limitValue}>{formatPercent(WEEKLY_PERCENT[from], 0)}</span>
                            <span className={classes.limitLabel}>{label}</span>
                        </div>
                        {texts.map((text) => (<Typography key={text} component={"p"} className={classes.wayText}>{text}</Typography>))}
                    </div>
                ))}
            </div>
            <div className={classes.card}>
                <Typography component={"p"} className={classes.text}>{t("components.conversion_rules.both_ways_share_one_limit")}</Typography>
                <Typography component={"p"} className={classes.text}>{t("components.conversion_rules.the_pxp_that_counts")}</Typography>
                <Typography component={"p"} className={classes.text}>{t("components.conversion_rules.without_pxp_you_can_still")}</Typography>
            </div>
        </React.Fragment>
    );
};

const _RestrictionRules = ({classes}) => (
    <div className={classes.card}>
        <Typography component={"p"} className={classes.lead}>{t("components.conversion_rules.witnesses_can_restrict_an_account")}</Typography>
        <Typography component={"p"} className={classes.text}>{t("components.conversion_rules.each_witness_publishes_two_lists")}</Typography>
        <Typography component={"p"} className={classes.text}>{t("components.conversion_rules.nobody_can_take_what_it_holds")}</Typography>
    </div>
);

/** How PXA becomes PXS and back, and how much of it. `globalProps`: getDynamicGlobalProperties(), or null. */
export const ConversionRules = withStyles(styles)(_ConversionRules);

/** What the two lists of the witnesses do to an account. */
export const RestrictionRules = withStyles(styles)(_RestrictionRules);
