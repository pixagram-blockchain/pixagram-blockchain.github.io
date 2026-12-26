// ============================================================================
// PushSettings.js — Settings → Notifications
// ----------------------------------------------------------------------------
// Push notifications on this device, for the logged-in account: the switch,
// how far apart they may be (1 to 8 hours), what they may be about, and a
// test. Everything it does goes through utils/push.js; the Worker decides
// what is sent and when (worker/src/push/digest.js).
//
// The switch turns notifications on from the click itself: the browser only
// shows its permission question while a click is being handled, so nothing
// is awaited before utils/push.js asks for it.
//
// A device can receive the notifications of several accounts, and of one
// that is no longer logged in here (a session that ran out keeps them). The
// section names those accounts and has one button that stops them all, also
// while nobody is logged in.
//
// The whole section, its title included, is only there when the site sends
// pushes (/_push/config): on a host without the Worker's keys there is
// nothing to offer, and nothing is shown.
// ============================================================================

import React, { useState, useEffect, useCallback, useRef } from "react";
import makeStyles from "@material-ui/core/styles/makeStyles";
import Typography from "@material-ui/core/Typography";
import FormControlLabel from "@material-ui/core/FormControlLabel";
import Switch from "@material-ui/core/Switch";
import Slider from "@material-ui/core/Slider";
import Chip from "@material-ui/core/Chip";
import Button from "@material-ui/core/Button";
import InfoIcon from "@material-ui/icons/InfoOutlined";

import { t, useLanguage } from "../utils/text";
import * as actions from "../actions/utils";
import useActiveAccount from "../hooks/useActiveAccount";
import {
    PUSH_SUPPORT, PUSH_CATEGORIES, PUSH_CATEGORY_ORDER, PUSH_ALL_CATEGORIES,
    getPushConfig, getPushState, enablePush, disablePush, disableAllPush, updatePushPrefs, sendPushTest, onPushStateChange,
} from "../utils/push";

const useStyles = makeStyles({
    switch: {
        margin: "16px 0px 8px 0px",
        width: "100%",
        textAlign: "right"
    },
    caption: {
        color: "#9d9d9d",
        margin: "8px 0px 0px 0px",
        lineHeight: 1.4
    },
    slider: {
        margin: "8px 16px 24px 16px",
        width: "calc(100% - 32px)",
        "& .MuiSlider-thumb": { boxShadow: "0px 0px 0px 14px rgb(255 255 255 / 16%)" },
        "& .MuiSlider-active.MuiSlider-thumb": { boxShadow: "0px 0px 0px 14px rgb(255 255 255 / 24%)" }
    },
    chips: {
        display: "flex",
        flexWrap: "wrap",
        gap: 8,
        margin: "8px 0px 0px 0px"
    },
    chipOff: {
        opacity: 0.45
    },
    actions: {
        display: "flex",
        flexWrap: "wrap",
        alignItems: "center",
        gap: 8,
        margin: "16px 0px 0px 0px"
    },
    // The other accounts this device receives notifications for, and the
    // one button that stops them all.
    others: {
        display: "flex",
        flexWrap: "wrap",
        alignItems: "center",
        justifyContent: "space-between",
        gap: 8,
        margin: "16px 0px 0px 0px"
    },
    othersButton: {
        flex: "0 0 auto",
        whiteSpace: "nowrap"
    },
    // Why the switch cannot be used here. Neutral, like the store notice of
    // the Settings dialog: nothing is wrong, it just does not apply.
    notice: {
        display: "flex",
        alignItems: "flex-start",
        gap: 8,
        margin: "8px 0px 4px 0px",
        padding: "10px 12px",
        borderRadius: 12,
        background: "rgba(255, 255, 255, 0.06)",
        color: "#cfcfcf",
        fontSize: 12,
        lineHeight: 1.45
    },
    noticeIcon: {
        flex: "0 0 auto",
        fontSize: 16,
        marginTop: 1,
        color: "#ffffff"
    }
});

const GAP_MARKS = [1, 2, 3, 4, 5, 6, 7, 8].map((h) => ({ value: h, label: h === 1 || h % 2 === 0 ? h + " h" : "" }));

// The label of each category. Four of them are words the app already had.
const CATEGORY_LABELS = {
    replies: "components.profile_tabs.replies",
    mentions: "components.push_settings.mentions",
    follows: "components.push_settings.new_followers",
    reblogs: "components.push_settings.reblogs",
    votes: "words.votes",
    community: "words.community",
};

// Why it is not possible here, for the cases that are not "off".
const SUPPORT_NOTES = {
    [PUSH_SUPPORT.BLOCKED]: "components.push_settings.blocked",
    [PUSH_SUPPORT.IOS_INSTALL]: "components.push_settings.ios_install",
    [PUSH_SUPPORT.STORE_APP]: "components.push_settings.store_app",
    [PUSH_SUPPORT.UNSUPPORTED]: "components.push_settings.not_supported",
};

const switchLabel = (title, subtitle) => (
    <span style={{ display: "block", textAlign: "right", lineHeight: 1.3 }}>
        <span style={{ display: "block" }}>{title}</span>
        <span style={{ display: "block", fontSize: 12, color: "#9d9d9d", marginTop: 2 }}>{subtitle}</span>
    </span>
);

// `titleClassName`: the Settings dialog's section title style.
const PushSettings = ({ api, titleClassName }) => {
    useLanguage();
    const classes = useStyles();
    const { user: account, resolved } = useActiveAccount(api);

    // Whether the site sends pushes at all: null until known.
    const [offered, setOffered] = useState(null);
    // null until the first answer for this account.
    const [state, setState] = useState(null);
    const [busy, setBusy] = useState(false);
    // The slider's position while it is dragged; the saved gap otherwise.
    const [gapDraft, setGapDraft] = useState(null);
    const alive = useRef(true);
    const reads = useRef(0);
    const busyRef = useRef(false);
    busyRef.current = busy;

    useEffect(() => {
        let mounted = true;
        getPushConfig().then((config) => { if (mounted) setOffered(!!(config && config.enabled)); });
        return () => { mounted = false; };
    }, []);

    // Also when nobody is logged in: the device may still receive the
    // notifications of an account whose session ran out, and this is where
    // that can be stopped. (No request is made for a device that never
    // subscribed.)
    const refresh = useCallback(() => {
        if (!resolved) return;
        const read = ++reads.current;
        getPushState(account || null)
            .then((next) => { if (alive.current && read === reads.current) setState(next); })
            .catch(() => { /* stays as it is */ });
    }, [account, resolved]);

    useEffect(() => {
        alive.current = true;
        setState(null);
        setGapDraft(null);
        refresh();
        // Turned on or off somewhere else on the page (the bell's invitation).
        const stop = onPushStateChange(() => { if (!busyRef.current) refresh(); });
        return () => { alive.current = false; stop(); };
    }, [refresh]);

    const fail = useCallback((error) => {
        const code = error && error.code;
        if (code === "blocked") { refresh(); return; }       // the notice below says it
        if (code === "dismissed") return;                    // the person closed the browser's question
        // A browser whose push service the site does not send to.
        actions.trigger_snackbar(t(code === "endpoint_not_allowed" ? "components.push_settings.not_supported" : "components.push_settings.failed"));
    }, [refresh]);

    const handleToggle = useCallback(() => {
        if (busy || !account || !state) return;
        actions.trigger_sfx("ui_lock");
        setBusy(true);
        const turningOn = !state.enabled;
        // Called here, not after an await: see the header.
        const work = turningOn ? enablePush(api, account, { gap: state.gap, cats: state.cats }) : disablePush(account);
        work.then((row) => {
            if (!alive.current) return;
            setState((prev) => prev && ({ ...prev, enabled: turningOn, ...(row || {}) }));
            actions.trigger_snackbar(t(turningOn ? "components.push_settings.now_on" : "components.push_settings.now_off"));
        }).catch(fail).then(() => { if (alive.current) setBusy(false); });
    }, [api, account, state, busy, fail]);

    const save = useCallback((prefs) => {
        if (!account) return;
        updatePushPrefs(account, prefs)
            .then((row) => { if (alive.current) setState((prev) => prev && ({ ...prev, ...row })); })
            .catch((error) => { fail(error); refresh(); });
    }, [account, fail, refresh]);

    const handleGapChange = useCallback((event, value) => setGapDraft(value), []);
    const handleGapCommit = useCallback((event, value) => {
        setGapDraft(null);
        setState((prev) => prev && ({ ...prev, gap: value }));
        save({ gap: value });
    }, [save]);

    const handleCategory = useCallback((bit) => {
        if (!state) return;
        const next = state.cats ^ bit;
        if (next === 0) return;   // on, with nothing to be notified about, would be off under another name
        actions.trigger_sfx("ui_lock");
        setState((prev) => prev && ({ ...prev, cats: next }));
        save({ cats: next });
    }, [state, save]);

    const handleTest = useCallback(() => {
        if (!account) return;
        sendPushTest(account)
            .then(() => actions.trigger_snackbar(t("components.push_settings.test_sent")))
            .catch(fail);
    }, [account, fail]);

    // Every account this device receives notifications for, the logged-in
    // one included.
    const handleAllOff = useCallback(() => {
        if (busy) return;
        actions.trigger_sfx("ui_lock");
        setBusy(true);
        disableAllPush().then(() => {
            if (!alive.current) return;
            setState((prev) => prev && ({ ...prev, enabled: false, others: [] }));
            actions.trigger_snackbar(t("components.push_settings.now_off"));
        }).catch(fail).then(() => { if (alive.current) setBusy(false); });
    }, [busy, fail]);

    // ── What the switch says ──
    const loggedOut = resolved && !account;
    const support = state ? state.support : null;
    const note = !loggedOut && support && SUPPORT_NOTES[support] ? SUPPORT_NOTES[support] : null;
    const usable = !!account && !!state && support === PUSH_SUPPORT.OK;
    const enabled = usable && state.enabled;
    const subtitle = loggedOut
        ? t("components.push_settings.log_in_first")
        : enabled
            ? t("components.push_settings.on_for_account", { account })
            : t("components.push_settings.off_on_this_device");
    const gap = gapDraft != null ? gapDraft : (state ? state.gap : 2);
    const summaryHours = state && state.config && state.config.summaryHours ? state.config.summaryHours : 8;
    const others = state && Array.isArray(state.others) ? state.others : [];

    if (offered !== true) return null;

    return (
        <React.Fragment>
            <Typography component={"h2"} variant={"h6"} className={titleClassName}>{t("components.menu_content.notifications")}</Typography>
            <FormControlLabel
                className={classes.switch}
                value={"push_notifications"}
                control={<Switch checked={enabled} onChange={handleToggle} color="primary" disabled={!usable || busy} />}
                label={switchLabel(t("components.push_settings.push_notifications"), subtitle)}
                labelPlacement="start"
            />
            {note ? (
                <div className={classes.notice} role="note">
                    <InfoIcon className={classes.noticeIcon} aria-hidden="true" />
                    <span>{t(note)}</span>
                </div>
            ) : null}
            {enabled ? (
                <React.Fragment>
                    <Typography variant="caption" component="p" className={classes.caption}>
                        {t("components.push_settings.at_most_every", { hours: gap })}
                    </Typography>
                    <Slider
                        color={"secondary"}
                        className={classes.slider}
                        value={gap}
                        min={state.config && state.config.gap ? state.config.gap.min : 1}
                        max={state.config && state.config.gap ? state.config.gap.max : 8}
                        step={1}
                        marks={GAP_MARKS}
                        // The line above says the hours as the thumb moves:
                        // a bubble over the thumb would cover that line.
                        valueLabelDisplay="off"
                        onChange={handleGapChange}
                        onChangeCommitted={handleGapCommit}
                        aria-label={t("components.push_settings.at_most_every", { hours: gap })}
                    />
                    <Typography variant="caption" component="p" className={classes.caption}>
                        {t("components.push_settings.spacing_hint", { hours: Math.max(summaryHours, gap) })}
                    </Typography>
                    <Typography variant="caption" component="p" className={classes.caption} style={{ marginTop: 16 }}>
                        {t("components.push_settings.notify_me_about")}
                    </Typography>
                    <div className={classes.chips}>
                        {PUSH_CATEGORY_ORDER.map((name) => {
                            const bit = PUSH_CATEGORIES[name];
                            const on = ((state.cats == null ? PUSH_ALL_CATEGORIES : state.cats) & bit) !== 0;
                            return (
                                <Chip
                                    key={name}
                                    size="small"
                                    label={t(CATEGORY_LABELS[name])}
                                    clickable
                                    onClick={() => handleCategory(bit)}
                                    variant={on ? "default" : "outlined"}
                                    className={on ? undefined : classes.chipOff}
                                    aria-pressed={on}
                                />
                            );
                        })}
                    </div>
                    <div className={classes.actions}>
                        <Button size={"small"} variant="text" color="primary" onClick={handleTest}>
                            {t("components.push_settings.send_test")}
                        </Button>
                    </div>
                </React.Fragment>
            ) : null}
            {others.length ? (
                <div className={classes.others}>
                    <Typography variant="caption" component="p" className={classes.caption} style={{ margin: 0 }}>
                        {t(loggedOut ? "components.push_settings.others_on_logged_out" : "components.push_settings.others_on", {
                            accounts: others.map((name) => "@" + name).join(", ")
                        })}
                    </Typography>
                    <Button size={"small"} variant="text" color="primary" className={classes.othersButton} onClick={handleAllOff} disabled={busy}>
                        {t("components.push_settings.turn_all_off")}
                    </Button>
                </div>
            ) : null}
        </React.Fragment>
    );
};

PushSettings.displayName = "PushSettings";

export default React.memo(PushSettings);
