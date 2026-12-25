// ============================================================================
// PushInvite.js — the bell's invitation to get notifications on this device
// ----------------------------------------------------------------------------
// One line above the notification list, for someone who is logged in, on a
// browser that can receive pushes, on a site that sends them, and who has
// neither switched them on here nor closed this line before. "Turn on" does
// what the switch of Settings → Notifications does (components/PushSettings),
// with the default settings.
//
// On an iPhone or iPad in a browser tab the line says what is needed first:
// only a web app opened from the Home Screen may subscribe there.
//
// Small on purpose: the bell is part of the main bundle, the Settings dialog
// is not.
// ============================================================================

import * as React from "preact/compat";
import makeStyles from "@material-ui/core/styles/makeStyles";
import Button from "@material-ui/core/Button";
import IconButton from "@material-ui/core/IconButton";
import CloseIcon from "@material-ui/icons/Close";
import NotificationsActive from "@material-ui/icons/NotificationsActive";

import { t, useLanguage } from "../utils/text";
import * as actions from "../actions/utils";
import {
    PUSH_SUPPORT, pushSupport, getPushConfig, enablePush,
    isSubscribedLocally, isPushInviteDismissed, dismissPushInvite, onPushStateChange,
} from "../utils/push";

const { useState, useEffect, useCallback } = React;

const useStyles = makeStyles({
    root: {
        display: "flex",
        alignItems: "center",
        gap: 8,
        margin: "8px 8px 4px 8px",
        padding: "8px 4px 8px 12px",
        borderRadius: 12,
        background: "rgba(255, 255, 255, 0.06)",
        color: "#cfcfcf",
        fontSize: 12.5,
        lineHeight: 1.4
    },
    icon: {
        flex: "0 0 auto",
        fontSize: 18,
        color: "#ffffff"
    },
    text: {
        flex: "1 1 auto",
        minWidth: 0
    },
    // The button keeps its one line: the sentence beside it is what wraps.
    action: {
        flex: "0 0 auto",
        whiteSpace: "nowrap"
    },
    close: {
        flex: "0 0 auto",
        color: "#888",
        "&:hover": { color: "#ccc" }
    }
});

// `open`: the notification list is showing. Nothing is asked of the Worker
// before that.
const PushInvite = ({ api, account, open }) => {
    useLanguage();
    const classes = useStyles();
    const [offered, setOffered] = useState(false);
    const [busy, setBusy] = useState(false);
    const [, repaint] = useState(0);

    useEffect(() => onPushStateChange(() => repaint((n) => n + 1)), []);

    useEffect(() => {
        if (!open || !account) return undefined;
        let mounted = true;
        getPushConfig().then((config) => { if (mounted) setOffered(!!(config && config.enabled)); });
        return () => { mounted = false; };
    }, [open, account]);

    const handleTurnOn = useCallback(() => {
        if (busy || !account) return;
        actions.trigger_sfx("ui_lock");
        setBusy(true);
        // Straight from the click: the browser's permission question needs it.
        enablePush(api, account)
            .then(() => actions.trigger_snackbar(t("components.push_settings.now_on")))
            .catch((error) => {
                const code = error && error.code;
                if (code === "dismissed") return;
                const says = code === "blocked" ? "blocked" : code === "endpoint_not_allowed" ? "not_supported" : "failed";
                actions.trigger_snackbar(t("components.push_settings." + says), 7000);
            })
            .then(() => setBusy(false));
    }, [api, account, busy]);

    const handleDismiss = useCallback(() => dismissPushInvite(), []);

    if (!open || !account || !offered) return null;
    if (isPushInviteDismissed() || isSubscribedLocally(account)) return null;
    const support = pushSupport();
    if (support !== PUSH_SUPPORT.OK && support !== PUSH_SUPPORT.IOS_INSTALL) return null;

    return (
        <div className={classes.root} role="note">
            <NotificationsActive className={classes.icon} aria-hidden="true" />
            <span className={classes.text}>
                {t(support === PUSH_SUPPORT.OK ? "components.push_settings.get_them_here" : "components.push_settings.ios_install")}
            </span>
            {support === PUSH_SUPPORT.OK ? (
                <Button size="small" variant="contained" color="primary" className={classes.action} disabled={busy} onClick={handleTurnOn}>
                    {t("components.push_settings.turn_on")}
                </Button>
            ) : null}
            <IconButton size="small" className={classes.close} onClick={handleDismiss} aria-label={t("words.close")}>
                <CloseIcon fontSize="small" />
            </IconButton>
        </div>
    );
};

PushInvite.displayName = "PushInvite";

export default React.memo(PushInvite);
