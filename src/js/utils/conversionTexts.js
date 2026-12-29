// ═════════════════════════════════════════════════════════════════════════════
// utils/conversionTexts.js — the chain's rules on PXS, in the user's language
// ═════════════════════════════════════════════════════════════════════════════
// The sentences that more than one view shows, with the figures the chain
// answers: hardfork 32 changes them (utils/market.js).

import { t } from "./text";
import { formatDateTime, formatPercent } from "./numberFormat";
import { CONVERSION_LIMITS_HARDFORK, CONVERSION_LIMITS_TIME, WEEKLY_PERCENT, supplyLimitOf, taperStartOf } from "./market";

/** The limit on the PXS supply, "20%". `globalProps`: getDynamicGlobalProperties(). */
export const supplyLimitText = (globalProps) => formatPercent(supplyLimitOf(globalProps), 0);

/** What happens below that limit; "" while nothing does, that is before hardfork 32. */
export const taperText = (globalProps) => {
    const start = taperStartOf(globalProps);
    return start == null ? "" : t("components.conversion_rules.between_start_and_limit", {
        start: formatPercent(start, 0),
        limit: supplyLimitText(globalProps),
    });
};

/** What becomes of a conversion of PXS that still waits when hardfork 32 starts. */
export const waitingAtHardforkText = () => t("components.conversion_rules.still_waiting_at_the_hardfork", {
    hardfork: CONVERSION_LIMITS_HARDFORK,
    date: formatDateTime(CONVERSION_LIMITS_TIME),
});

/** How much an account converts in seven days. From hardfork 32 on: ask GlobalsAPI#isHardforkLive first. */
export const weeklyLimitText = () => t("components.conversion_rules.each_account_converts_by_its_pxp", {
    created: formatPercent(WEEKLY_PERCENT.PXA, 0),
    converted: formatPercent(WEEKLY_PERCENT.PXS, 0),
});
