import * as React from "preact/compat";
import withStyles from "@material-ui/core/styles/withStyles";
import Tooltip from "@material-ui/core/Tooltip";

import * as actions from "../actions/utils";
import { editedAtOf } from "../utils/postHistory";
import { formatDateTime } from "../utils/numberFormat";
import { t, useLanguage } from "../utils/text";

const { useCallback } = React;

/* ════════════════════════════════════════════════════════════════════════
 * EditedMark — "· Edited" after the date of a post or a comment.
 *
 * Shown when the content was changed after it was published (its last
 * update is later than its creation: utils/postHistory), and nothing
 * otherwise, so it can be placed unconditionally:
 *
 *   <EditedMark created={data.date} updated={data.last_update}
 *               author={username} permlink={data.permlink} />
 *
 * The tooltip says when; a click opens what changed (PostHistoryDialog,
 * through the POST_HISTORY event, so no host has to wire a handler — it is
 * a global dialog like the Data Inspector). The click does not reach what
 * the mark sits on: a card or a header that opens something of its own.
 *
 * Plain props on purpose (two times, two names): the hosts are memoized and
 * compare props one by one.
 * ════════════════════════════════════════════════════════════════════════ */

const styles = () => ({
    mark: {
        color: "#888",
        cursor: "pointer",
        whiteSpace: "nowrap",
        // The separator belongs to the mark: no mark, no dot left behind.
        "&::before": { content: "'·'", margin: "0 6px", color: "#666" },
        "&:hover, &:focus-visible": { color: "#ddd", outline: "none" },
    },
});

const EditedMark = React.memo(function EditedMark({ classes, created, updated, author, permlink, className }) {
    useLanguage();
    const at = editedAtOf({ created, last_update: updated });
    const name = String(author || "").replace(/^@+/, "");

    const open = useCallback((e) => {
        if (e) { e.preventDefault(); e.stopPropagation(); }
        actions.trigger_post_history({ author: name, permlink });
    }, [name, permlink]);
    const onKeyDown = useCallback((e) => {
        if (e.key === "Enter" || e.key === " ") open(e);
    }, [open]);

    if (!at || !name || !permlink) return null;
    return (
        <Tooltip arrow title={t("components.post_history_dialog.edited_on", { date: formatDateTime(at) })}>
            <span
                role="button"
                tabIndex={0}
                className={classes.mark + (className ? " " + className : "")}
                onClick={open}
                onKeyDown={onKeyDown}
            >
                {t("words.edited")}
            </span>
        </Tooltip>
    );
});

export default withStyles(styles)(EditedMark);
