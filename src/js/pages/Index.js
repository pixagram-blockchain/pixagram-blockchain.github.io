"use strict";;
import React, {
    Suspense,
    memo,
    useCallback,
    useEffect,
    useMemo,
    useReducer,
    useRef,
    useState,
} from "preact/compat";

import JSLoader from "../utils/JSLoader";
import withStyles from "@material-ui/core/styles/withStyles";
import Slide from "@material-ui/core/Slide";
import Snackbar from "@material-ui/core/Snackbar";
import SwipeableDrawer from "@material-ui/core/SwipeableDrawer";
import Tooltip from "@material-ui/core/Tooltip";
import IconButton from "@material-ui/core/IconButton";
import MoreVertIcon from "@material-ui/icons/MoreVert";
import CloseIcon from "@material-ui/icons/Close";
import MenuIcon from "@material-ui/icons/Menu";
import Avatar from "@material-ui/core/Avatar";

import dispatcher from "../dispatcher";
import * as actions from "../actions/utils";
import * as api from "../utils/settings";
import { has_open_work } from "../utils/openWork";
import { update_meta_title } from "../utils/meta-tags";
import {
    PAGE_ROUTES, isPostUrl, hostPageForPostUrl,
    splitMetaPath, parseMeta, formatMeta, isHomePath, parseFeedFocusHash,
    BROWSE_PATH, entryMeta, DEFAULT_NODES, profilePath,
} from "../utils/constants";
// The sort tag links open on: trending until the reader picks another on the
// feed. Imported here, at boot, so it follows the address from the first
// navigation on.
import { feedTagPath, useFeedSort } from "../utils/feedSort";
import { link } from "../utils/link";

import LogoutModal from "../components/LogoutModal";
import MenuContent from "../components/MenuContent";
import ToolbarMenuOption from "../components/ToolbarMenuOption";
// The toolbar search (hook, bar, dropdown, rows, artwork masonry) lives in
// components/search. useSearch keeps useBlockchainSearch's contract and adds
// user/community profiles and the artwork leg (pixagram-search Worker).
// sectionMark marks the History subheader, which Index renders, as a section of
// the results list like the search's own (sections.js): the list's subheader
// in focus is part of the search's address (§8d).
import { useSearch, SearchBar, artworkPath, compactFilters, sectionMark } from "../components/search";
// The toolbar's Apps button and its ⋮-menu entry wear the same grid icon.
import AppsIcon from "@material-ui/icons/AppsRounded";
import SettingsIcon from "@material-ui/icons/Settings";
import Button from "@material-ui/core/Button";
import ListSubheader from "@material-ui/core/ListSubheader";
import ListItem from "@material-ui/core/ListItem";
import ListItemText from "@material-ui/core/ListItemText";
import List from "@material-ui/core/List";
import Portal from "@material-ui/core/Portal";
import ListItemIcon from "@material-ui/core/ListItemIcon";
import Backdrop from "@material-ui/core/Backdrop";
import Fade from "@material-ui/core/Fade";
import CircularProgress from "@material-ui/core/CircularProgress";
import shareContent from "../utils/share";
import { idle, cancelIdle, warm } from "../utils/idle";
import { bindAvatarCache, cachedAvatars, rememberAccounts } from "../utils/avatarCache";
import { createShareFlow } from "../utils/shareArtwork";
import getIT from "../data/pixaLogoWhite";
// No static sanitizer import anymore. `safeHTML` was only used to highlight
// the search-term match in usernames/tags via dangerouslySetInnerHTML, and a
// static import here welded the ENTIRE sanitizer module into the entry
// bundle — while client.js dutifully "warmed" it as a lazy chunk that could
// never exist. The highlight is now built from React nodes (highlightNode
// below, same pattern the communities rows already used), which needs no
// sanitizer at all; the sanitizer loads lazily with the API layer.
// Home is the landing route — eagerly imported so it mounts on first paint
// instead of arriving asynchronously after the app shell. Every other page
// stays lazy via PAGE_IMPORTERS below.
import HomeEager from "./Home";

import { t, errorText, tk, setLanguage, subscribe as subscribe_language, useLanguage } from "../utils/text";

const pixaLogoWhite = getIT();

// Multi-account strings (components.index.*: switched_to_account,
// logged_out_switched, session_expired_switched, logged_out_elsewhere_switched,
// pin_wipe_switched, session_expired, logged_out_elsewhere), with an English
// fallback for a build whose locale files predate them.
const tr = (key, fallback, params) => {
    let s = null;
    try { s = t(key, params); } catch (e) { s = null; }
    // utils/text.js renders a missing key as its last segment ("title_account").
    const last = key.slice(key.lastIndexOf(".") + 1);
    return typeof s === "string" && s && s !== key && s !== last ? s : fallback;
};

// ── Boot hint (written by utils/settings on every emitted settings bag) ──────
// The app renders BEFORE the async settings load completes, which means
// usePixaAPI kicks off its first connection while `_api_node_url` is still
// unknown. Without a hint that first init would always target the default
// node, then change to another one the moment settings land for anyone who
// picked a different one. This synchronous localStorage read lets the very
// first init aim at the saved endpoint. Post-hydration, normalizeSettings
// always yields a truthy `_api_node_url`, so the hint only ever applies
// pre-hydration. The legacy id-shaped pair older client.js builds wrote is
// still understood as a fallback (resolved exactly like a legacy settings
// document); absent/unreadable storage falls through to the default.
let BOOT_API_NODE_URL_HINT = null;
try {
    BOOT_API_NODE_URL_HINT = api.normalize_node_url(localStorage.getItem("pixa_api_node_url_hint"));
    if (!BOOT_API_NODE_URL_HINT) {
        const legacyId = localStorage.getItem("pixa_api_node_hint");
        if (legacyId) {
            BOOT_API_NODE_URL_HINT = api.resolve_api_node_url({
                api_node: legacyId,
                api_node_custom_url: localStorage.getItem("pixa_api_node_custom_url_hint") || "",
            });
        }
    }
    if (api.is_retired_node_url(BOOT_API_NODE_URL_HINT)) BOOT_API_NODE_URL_HINT = null;
} catch (e) { /* private mode / storage disabled */ }

// ─── Constants ────────────────────────────────────────────────────────────────

// Route/page Suspense fallback — shown only on a COLD page-chunk load (rare,
// since sibling routes are idle-prefetched). It must NOT be a fixed full-screen
// backdrop: the toolbar is a persistent shell sibling of the page content, so a
// fixed overlay would dim/cover it during the swap. Instead this fills the
// content area below the toolbar with a centered spinner, leaving the shell
// intact. (Was a bare <div/>, i.e. a blank flash.)
const SUSPENSE_FALLBACK = (
    <div style={{ display: "flex", alignItems: "center", justifyContent: "center", minHeight: "60vh", width: "100%" }}>
        <CircularProgress />
    </div>
);

// Dialog Suspense fallback — for the shell-level lazy dialog slot, which IS a
// full-screen overlay. A dim backdrop appears instantly on a cold open so the
// action reads as "opening…" instead of blank; the real dialog replaces it once
// its chunk resolves. Warm opens never hit this.
const DIALOG_FALLBACK = (
    <div style={{ position: "fixed", inset: 0, background: "rgba(0,0,0,0.5)", zIndex: 1300 }} />
);
const DRAWER_TRANSITION = { enter: 125, exit: 75 };
const EASE = "cubic-bezier(0.4, 0, 0.2, 1)";
const EMPTY_ARRAY = Object.freeze([]);
const EMPTY_I32 = new Int32Array(0);

// ── Hoisted static props (avoid re-creation inside memoized components) ───
const SNACKBAR_TRANSITION_PROPS = Object.freeze({ direction: "up" });
const SNACKBAR_ANCHOR = Object.freeze({ vertical: "bottom", horizontal: "center" });
const SNACKBAR_STYLE = Object.freeze({ zIndex: 2147483647 });

// Aligned with _get_default_settings() in utils/settings.js — that table is
// the source of truth, since its values are what actually get persisted and
// what every resolved settings bag is merged over. These backstops only fill
// keys MISSING from an arriving raw bag, but keeping the two tables identical
// guarantees a first-run user sees no value flip between the pre-hydration
// window and the moment the real bag lands. If you change a default, change
// it in BOTH files.
const SETTINGS_DEFAULTS = {
    activation_enabled: true,
    sfx_enabled: true,
    closed_menu_ads: false,
    renderer: "xbrz",
    payout: "share",
    voting: 100,
    format: "webp",
    mode: "CPU",
    askvote: false,
    voice_enabled: true,
    nsfw_enabled: false,
    nsfw_filter: true,
    toxicity_enabled: true,
    locales: "en-US",
    pdf_page_size: "A4",
    // The node is stored as its URL plus who chose it — see utils/settings.js.
    api_node_url: api.DEFAULT_API_NODE_URL,
    api_node_source: api.API_NODE_SOURCE.DEFAULT,
    // Default NFT license for new posts, one object or null (= standard
    // terms). An object-valued setting: settingsChanged compares it by value.
    default_license: null,
};

// Which already-mounted page is allowed to host a post URL as an overlay
// without being unmounted. Feed renders <PostDialog>; Community renders
// <BlogPostDialog>. FeedPersonal and Profile render BOTH — the personal feed
// and a profile's posts tab mix portal blog posts in between artworks, and
// Profile's comments, replies and history tabs open blog posts too — so they
// host community-post URLs as well, and a blog post opened there stays on
// that page. Only a page already on screen is kept: a cold entry on a post
// URL (shared link, reload) mounts the default host instead (setPageComponent
// below), so a blog post's default page stays Community. The page on screen
// decides, not where the history entry was made: Back or Forward onto a blog
// post while a profile is showing opens it over that profile, as on the
// personal feed. A community-post URL pushed from inside Feed must still
// unmount it and mount Community so the correct dialog can take over (and a
// regular post URL pushed from Community swaps back to Feed).
const OVERLAY_HOSTS_BY_POST_KIND = {
    feed: ["feed", "feedpersonal", "profile"],
    community: ["community", "feedpersonal", "profile"],
};

// ═════════════════════════════════════════════════════════════════════════════
// §0b — First-visit tour (lazy)
// ═════════════════════════════════════════════════════════════════════════════
// Guided tour for first visits to Feed / Community / Profile. The engine
// (components/Tour.js) only ships when a tour actually fires, so returning
// visitors never download it. Seen/skipped state is one localStorage entry:
//   { intro: true, feed: true, community: true, profile: true }
// Completing OR skipping a page's tour marks that page seen; the intro steps
// (the left menu down to its Governance and Info rows, then settings in the
// toolbar) are prepended once, to whichever tourable page is visited first.

const LazyTour = React.lazy(() => import("../components/Tour"));

// Post-publish WebGL logo overlay — only ever mounted AFTER a successful
// broadcast, so its shader/animation code has no business in the main chunk
// (it was pure evaluation weight on every cold start, including for visitors
// who never log in). Conditionally mounted behind Suspense at the bottom of
// the tree; its chunk is warmed in the idle sibling-prefetch chain so the
// post-publish moment never waits on a download.
const LazyPublishLogoLoader = React.lazy(() => import("../components/PublishLogoLoader"));

// "Share your creation" — the dialog opened a few seconds after the publish
// animation, and the render of its watermarked image (§9f). Neither ships
// before someone publishes: both are fetched the moment the broadcast
// succeeds, while the animation plays.
const loadShareArtworkDialog = () => import("../components/ShareArtworkDialog");
const LazyShareArtworkDialog = React.lazy(loadShareArtworkDialog);

// The portal directory ("+portals", §8e): every portal, searchable, with the
// Create button. Mounted at the shell rather than in the dialog slot; its
// chunk is warmed on idle with the apps dialog's (§12).
const loadPortalsDialog = () => import("../components/PortalsDialog");
const LazyPortalsDialog = React.lazy(loadPortalsDialog);
const loadShareArtworkRender = () => JSLoader(() => import("../utils/shareArtworkRender"));

const TOUR_STORAGE_KEY = "pixagram_tour_v1";
const TOURABLE_PAGES = { feed: true, community: true, profile: true };

function readTourState() {
    try {
        const raw = window.localStorage.getItem(TOUR_STORAGE_KEY);
        return raw ? JSON.parse(raw) : {};
    } catch (e) {
        return {};
    }
}

function writeTourState(patch) {
    try {
        window.localStorage.setItem(
            TOUR_STORAGE_KEY,
            JSON.stringify({ ...readTourState(), ...patch }),
        );
    } catch (e) {}
}

// Dev helper: run window.__pixaResetTour() in the console to replay the tour.
if (typeof window !== "undefined" && !window.__pixaResetTour) {
    window.__pixaResetTour = () => {
        try { window.localStorage.removeItem(TOUR_STORAGE_KEY); } catch (e) {}
    };
}

// Dev helper: window.__pixaLeakProbe() starts the leak probe, then
// window.__pixaLeaks() lists what outlived the page it belonged to (usage in
// utils/leakProbe.js). The probe is a separate chunk, fetched on the first
// call: a normal session never downloads it. It reads the API's event
// emitter through Index's apiRef (set below, in Index).
let leakProbeApiRef = null;
if (typeof window !== "undefined" && !window.__pixaLeakProbe) {
    window.__pixaLeakProbe = () => import(/* webpackChunkName: "leak-probe" */ "../utils/leakProbe")
        .then((probe) => probe.start({
            dispatcher,
            getEmitter: () => (leakProbeApiRef && leakProbeApiRef.current && leakProbeApiRef.current.eventEmitter) || null,
        }));
}

// Drive a profile tab through its real DOM button so Profile's own handler
// (state + URL rewrite) runs — the tour has no access to the page's state.
function clickProfileTab(i) {
    const tabs = document.querySelectorAll('[data-tour="profile-tabs"] .MuiTab-root');
    if (tabs[i]) tabs[i].click();
}

// On mobile the wallet / write buttons only exist while the profile or
// community card is expanded (Grow + unmountOnExit). If a step's anchor is
// missing, click the card header to expand it — the tour's retry loop then
// picks the button up once it has grown in. On desktop the anchor is always
// mounted (and the toggle isn't), so this is a no-op both ways.
function expandCardIfNeeded(anchorSelector, toggleSelector) {
    try {
        const anchors = document.querySelectorAll(anchorSelector);
        for (let i = 0; i < anchors.length; i++) {
            const r = anchors[i].getBoundingClientRect();
            if (r.width > 1 && r.height > 1) return;
        }
        const toggle = document.querySelector(toggleSelector);
        if (toggle) toggle.click();
    } catch (e) {}
}

// The Governance and Info rows close the left menu's scrolling view
// (MenuContent's Help & info section, the last one), so on most screens they
// sit below the fold. Each one's step brings its row into view as it starts
// — at once, not with a smooth scroll, so the row is in place by the time
// the tour looks for it. Only an anchor that has a box is scrolled: on the
// compact layout the desktop rail stays mounted, hidden, next to the
// drawer's copy of the menu.
function revealMenuAnchor(anchorSelector) {
    try {
        const anchors = document.querySelectorAll(anchorSelector);
        for (let i = 0; i < anchors.length; i++) {
            const r = anchors[i].getBoundingClientRect();
            if (r.width > 1 && r.height > 1) {
                anchors[i].scrollIntoView({ block: "nearest" });
                return;
            }
        }
    } catch (e) {}
}

// …and the menu's scrolling view (MenuContent marks it "menu-scroll") goes
// back to its top once the tour is over — see finishTour.
function resetMenuScroll() {
    try {
        const views = document.querySelectorAll('[data-tour="menu-scroll"]');
        for (let i = 0; i < views.length; i++) views[i].scrollTop = 0;
    } catch (e) {}
}

// ── Step builders ────────────────────────────────────────────────────────────
// Steps whose anchor isn't in the DOM (wrong layout, or a data-tour attribute
// not wired up yet in a sibling component) are skipped by the engine after a
// short retry, so these lists are safe to build optimistically.
//
// Copy resolves when a tour is ARMED, not at module scope: these builders run
// inside the arming effect, after setLanguage() has swapped the locale bundle
// in, so t() returns the user's language rather than whatever was loaded when
// this module was first parsed.
//
// Where a step points at a labelled control, its title reuses the very key that
// control renders with (words.governance for the governance button, and so on),
// and the sorting blurb interpolates the four tab names instead of repeating
// them. A step can therefore never call a control something the control doesn't
// call itself — including after a translator revises one and not the other.

function buildIntroSteps(compact) {
    if (compact) {
        return [
            {
                target: '[data-tour="nav-menu-button"]',
                title: t("components.tour.your_menu"),
                content: t("components.tour.everything_lives_in_here_log_in_or"),
            },
            {
                target: '[data-tour="nav-more"]',
                title: t("components.tour.more_options"),
                content: t("components.tour.settings_governance_and_app_info_are_tucked"),
            },
        ];
    }
    return [
        {
            target: '[data-tour="menu-login"]',
            placement: "right",
            title: t("components.tour.log_in"),
            content: t("components.tour.sign_in_or_create_an_account_right"),
        },
        {
            target: '[data-tour="menu-communities"]',
            placement: "right",
            title: t("components.tour.communities"),
            content: t("components.tour.the_portals_themed_communities_you_can_browse"),
        },
        {
            target: '[data-tour="menu-categories"]',
            placement: "right",
            title: t("components.tour.categories"),
            content: t("components.tour.tag_chips_that_filter_what_you_see"),
        },
        // Governance and Info are rows of the left menu now (its last
        // section, Help & info), so their steps come with the other menu
        // steps, in the rows' own order, before the tour moves up to the
        // toolbar.
        {
            target: '[data-tour="nav-governance"]',
            placement: "right",
            title: t("words.governance"),
            content: t("components.tour.pixagram_runs_on_its_own_blockchain_vote"),
            onEnter: () => revealMenuAnchor('[data-tour="nav-governance"]'),
        },
        {
            target: '[data-tour="nav-info"]',
            placement: "right",
            title: t("components.index.info"),
            content: t("components.tour.guides_and_details_about_how_the_platform"),
            onEnter: () => revealMenuAnchor('[data-tour="nav-info"]'),
        },
        {
            target: '[data-tour="nav-settings"]',
            title: t("words.settings"),
            content: t("components.tour.tune_the_interface_content_filters_and_blockchain"),
        },
    ];
}

// Was a module-level const, which froze the English copy at parse time. It has
// to be a call so both the sentence and the four tab names inside it resolve in
// the active locale — and so a locale that reorders the clauses can move the
// placeholders along with them.
const sortingCopy = () => t("components.tour.these_tabs_sort_what_you_see_for", {
    newer: t("words.newer"),
    hottest: t("words.hottest"),
    trending: t("words.trending"),
    promoted: t("words.promoted"),
});

function buildPageSteps(pageName) {
    switch (pageName) {
        case "feed":
            return [
                {
                    target: '[data-tour="feed-tabs"]',
                    title: t("components.tour.sort_the_feed"),
                    content: sortingCopy(),
                },
                {
                    placement: "center",
                    title: t("components.tour.every_post_is_an_artwork"),
                    content: t("components.tour.what_youre_browsing_are_pixel_art_nfts"),
                },
            ];
        case "community":
            return [
                {
                    target: '[data-tour="sorting-tabs"]',
                    title: t("components.tour.sort_the_community"),
                    content: sortingCopy(),
                },
                {
                    target: '[data-tour="community-write"]',
                    title: t("components.tour.write_a_post"),
                    content: t("components.tour.share_your_own_pixel_art_with_this"),
                    onEnter: () => expandCardIfNeeded('[data-tour="community-write"]', '[data-tour="community-card-toggle"]'),
                },
            ];
        case "profile":
            // Titles here are the profile tabs' own labels, so the tooltip and
            // the tab it spotlights always read the same in every locale.
            return [
                {
                    target: '[data-tour="profile-tabs"] .MuiTab-root:nth-child(1)',
                    title: t("components.profile_tabs.posts"),
                    content: t("components.tour.everything_this_user_has_published_their_gallery"),
                    onEnter: () => clickProfileTab(0),
                },
                {
                    target: '[data-tour="profile-tabs"] .MuiTab-root:nth-child(2)',
                    title: t("components.pixa_wallet_dialog.nfts"),
                    content: t("components.tour.every_nft_this_user_created_with"),
                    onEnter: () => clickProfileTab(1),
                },
                {
                    target: '[data-tour="profile-tabs"] .MuiTab-root:nth-child(3)',
                    title: t("words.comments"),
                    // The tab holds both: what they wrote and what they were answered.
                    content: `${t("components.tour.comments_theyve_written_on_other_peoples_posts")} ${t("components.tour.replies_other_people_have_left_them")}`,
                    onEnter: () => clickProfileTab(2),
                },
                {
                    target: '[data-tour="profile-tabs"] .MuiTab-root:nth-child(4)',
                    title: t("words.history"),
                    content: t("components.tour.their_on_chain_account_activity_votes_transfers"),
                    onEnter: () => clickProfileTab(3),
                },
                {
                    target: '[data-tour="profile-wallet"]',
                    title: t("components.tour.wallet"),
                    content: t("components.tour.balances_and_token_transfers_live_in_the"),
                    onEnter: () => expandCardIfNeeded('[data-tour="profile-wallet"]', '[data-tour="profile-card-toggle"]'),
                },
            ];
        default:
            return [];
    }
}

// ═════════════════════════════════════════════════════════════════════════════
// §1 — Settings normalizer (pure)
// ═════════════════════════════════════════════════════════════════════════════

function normalizeSettings(raw) {
    if (!raw) return null;
    const s = {};
    for (const key of Object.keys(SETTINGS_DEFAULTS)) {
        const val = raw[key];
        const def = SETTINGS_DEFAULTS[key];
        s["_" + key] = typeof def === "boolean"
            ? (val !== undefined ? Boolean(val) : def)
            : (val !== undefined ? val : def);
    }
    s._selected_locales_code = s._locales;
    s._language = s._selected_locales_code.split("-")[0];
    delete s._locales;
    // A raw bag can still arrive in the legacy id shape (api_node +
    // api_node_custom_url, from a store that hasn't been rewritten yet).
    // The shared resolver prefers a valid api_node_url, then maps the legacy
    // id through DEFAULT_NODES, then falls back to the default — so the
    // backstop above never overrides a node the user actually picked.
    s._api_node_url = api.resolve_api_node_url(raw);
    s._know_the_settings = true;
    return s;
}

// By VALUE, not identity: `_default_license` is an object and every settings
// read deserializes a fresh one, so `!==` would report a change on each
// re-read and processedSettings would lose its stable identity for nothing.
function settingsChanged(prev, next) {
    if (!prev || !next) return true;
    for (const key of Object.keys(next)) {
        if (key === "_know_the_settings") continue;
        if (!api.same_setting_value(prev[key], next[key])) return true;
    }
    return false;
}

// ═════════════════════════════════════════════════════════════════════════════
// §2 — Dialog Registry (static, no instance binding)
// ═════════════════════════════════════════════════════════════════════════════

const DIALOG_REGISTRY = {
    wallet: {
        load: () => import("../components/PixaWalletDialog"),
        props: (api, close) => ({ api, open: true, onClose: close }),
        sfxOpen: "state-change_confirm-down",
        sfxClose: "labactive",
    },
    // login and account are meta overlays too (+login, +signup — §8b): open
    // them with the LOGIN / ACCOUNT dispatcher events or openMeta, never
    // openDialog. The sign-up closes through the address, and can hold the
    // address back (registerCloseGuard, §8c) while the person has typed
    // something they would lose, or has a backup PDF still to save.
    account: {
        load: () => import("../components/CreateAccountDialog"),
        props: (api, close, options) => ({
            open: true,
            api,
            onClose: options.onClose || close,
            registerCloseGuard: options.registerCloseGuard || null,
        }),
        sfxOpen: "state-change_confirm-down",
        sfxClose: "labactive",
    },
    add_account: {
        load: () => import("../components/AddAccountDialog"),
        props: (api, close) => ({ open: true, api, onClose: close }),
        sfxOpen: "state-change_confirm-down",
        sfxClose: "labactive",
    },
    login: {
        load: () => import("../components/LoginDialog"),
        // `options` is what the LOGIN event asked for (defaultUsername,
        // requiredKeyType, onLogin…), which useMetaDialogs carries over, plus
        // the overlay's own routing — of which the dialog only takes onClose.
        props: (api, close, options) => {
            const {
                meta, onMetaChange, onFail, registerCloseGuard, onClose, onLogin, ...asked
            } = options;
            const leave = onClose || (() => close(null));
            return {
                ...asked,
                open: true,
                api,
                onClose: leave,
                // A caller's own onLogin is handed straight to the dialog,
                // which closes itself a beat after reporting; without one the
                // dialog goes as soon as the login is in.
                onLogin: typeof onLogin === "function" ? onLogin : () => leave(),
                // "New Here? Create Account." — the ACCOUNT case swaps +login
                // for +signup in place, exactly like every other entry point,
                // so the page underneath stays one step back.
                onOpenCreateAccount: () => dispatcher.dispatch({ type: "ACCOUNT" }),
            };
        },
        sfxOpen: "state-change_confirm-down",
        sfxClose: "labactive",
    },
    unlock: {
        load: () => import("../components/UnlockKeyDialog"),
        props: (api, close, { onCancel, onUnlock, onKeyAdded, ...options }) => {
            // Closed without a PIN or key: whoever waits for it hears so now
            // (onCancel), not when the wait runs out. The dialog also closes
            // itself a beat after it reported an answer.
            let answered = false;
            const answer = (handler) => (result) => {
                answered = true;
                handler(result);
            };
            return {
                open: true,
                api,
                onClose: () => {
                    if (!answered && typeof onCancel === "function") onCancel();
                    close(null);
                },
                onUnlock: answer(onUnlock || ((result) => close({ unlocked: true, ...result }))),
                onKeyAdded: answer(onKeyAdded || ((result) => close({ keyAdded: true, ...result }))),
                ...options,
            };
        },
        sfxOpen: "state-change_confirm-down",
        sfxClose: "labactive",
    },
    // settings, witnesses and appinfo are meta overlays (§8b), like login and
    // account above: the address drives them. useMetaDialogs opens them with
    // `meta` (the address's overlay, parsed), `onMetaChange` for tab moves and
    // an `onClose` that goes through the address. Open them with openMeta or
    // the META dispatcher event, never openDialog: a dialog the address
    // doesn't name is taken down again by useMetaDialogs.
    settings: {
        load: () => import("../components/SettingsDialog"),
        props: (api, close, options, settings) => ({
            open: true,
            // For the Notifications section (components/PushSettings).
            api,
            settings,
            onClose: options.onClose || close,
            meta: options.meta || null,
            // Node failover state (useNodeFailover, §9g): the in-memory
            // fallback endpoint, if one is active, and the way back to the
            // configured one. Reaches the open dialog live via updateDialog.
            fallbackNode: options.fallbackNode || null,
            onRetryConfiguredNode: options.onRetryConfiguredNode || null,
        }),
        sfxOpen: "state-change_confirm-down",
        sfxClose: "labactive",
    },
    qr: {
        load: () => import("../components/QrScanner"),
        props: (api, close) => ({
            open: true,
            onClose: close,
            onScanResult: close,
        }),
        sfxOpen: "state-change_confirm-down",
        sfxClose: "labactive",
    },
    edit_profile: {
        load: () => import("../components/EditProfileDialog"),
        props: (api, close) => ({
            open: true,
            onClose: close,
            api,
        }),
        sfxOpen: "state-change_confirm-down",
        sfxClose: "labactive",
    },
    witnesses: {
        load: () => import("../components/GovernanceDialog"),
        props: (api, close, options) => ({
            open: true,
            api,
            onClose: options.onClose || close,
            meta: options.meta || null,
            onMetaChange: options.onMetaChange || null,
        }),
    },
    favorites: {
        load: () => import("../components/FavoriteManagerDialog"),
        props: (api, close) => ({ open: true, api, onClose: close }),
        sfxOpen: "state-change_confirm-down",
        sfxClose: "labactive",
    },
    // The apps dialog behind the toolbar's Apps button: the ecosystem's
    // apps, games and exchanges, the last being the exchange picker's own
    // list (EXCHANGES), so it and the wallet's Trade dialog agree.
    apps: {
        load: () => import("../components/AppsDialog"),
        props: (api, close) => ({ open: true, onClose: close }),
        sfxOpen: "state-change_confirm-down",
        sfxClose: "labactive",
    },
    // The exchange picker on its own — the very dialog the wallet's Trade
    // button opens (PixaWalletDialog). No longer behind the toolbar, which
    // now opens the apps dialog above.
    exchanges: {
        load: () => import("../components/PixaWalletExchangesDialog"),
        props: (api, close) => ({ open: true, onClose: close }),
        sfxOpen: "state-change_confirm-down",
        sfxClose: "labactive",
    },
    appinfo: {
        load: () => import("../components/AppInfoDialog.js"),
        props: (api, close, options) => ({
            api,
            open: true,
            onClose: options.onClose || close,
            meta: options.meta || null,
            onMetaChange: options.onMetaChange || null,
        }),
    },
    voting: {
        load: () => import("../components/VotingListModal"),
        // custom props via options
    },
    vote_weight: {
        load: () => import("../components/VoteWeightDialog"),
        // custom props via options
    },
    data_viewer: {
        load: () => import("../components/DataViewerDialog"),
        props: (api, close, options) => ({
            open: true,
            // Pass api + identifiers so the dialog can fetch fresh,
            // un-sanitized data straight from the chain.
            api,
            author: options.author || null,
            permlink: options.permlink || null,
            // Legacy direct-data path: still supported when no identifiers
            // are supplied (e.g. inspecting an arbitrary in-memory object).
            data: options.data || null,
            onClose: close,
        }),
    },
    // The edit history of a post or a comment, behind the card and comment
    // menus' "Edit History" and the "Edited" mark (actions.trigger_post_history).
    // Like the Data Inspector it reads the chain itself, so it takes the api
    // and what names the content. `nsfw` is the "show NSFW" setting, as the
    // pages hand it to their cards: the pictures of earlier versions are held
    // to it too.
    post_history: {
        load: () => import("../components/PostHistoryDialog"),
        props: (api, close, options, settings) => ({
            open: true,
            api,
            author: options.author || null,
            permlink: options.permlink || null,
            data: options.data || null,
            nsfw: !!(settings && settings._nsfw_enabled),
            onClose: close,
        }),
    },
};

// ═════════════════════════════════════════════════════════════════════════════
// §3 — useDialogManager: single-slot dialog system
//
//   Only ONE dialog is ever mounted per slot. Opening a new dialog unmounts
//   the previous one, freeing its component tree and all captured closures.
//   There are two slots: the dialogs of the page, and above them the prompts
//   of the API (PIN, key, vote weight).
// ═════════════════════════════════════════════════════════════════════════════

const DIALOG_IDLE = { name: null, Component: null, props: null };

function dialogReducer(state, action) {
    switch (action.type) {
        case "open":
            return {
                name: action.name,
                Component: action.Component,
                props: action.props,
            };
        case "close":
            // Only close if it's the dialog we think is open (prevents stale closes)
            if (state.name === action.name || action.name == null) return DIALOG_IDLE;
            return state;
        case "update": {
            // Merge into the open dialog's props — only for the named dialog,
            // and only when a value actually differs, so a no-op update is no
            // render at all.
            if (state.name !== action.name || !state.props) return state;
            const patch = action.patch || {};
            const changed = Object.keys(patch).some((key) => !Object.is(state.props[key], patch[key]));
            return changed ? { ...state, props: { ...state.props, ...patch } } : state;
        }
        case "settle":
            // An open failed: same slot, new identity, so whatever was waiting
            // on that open (useMetaDialogs) runs again.
            return { ...state };
        default:
            return state;
    }
}

function useDialogManager(apiRef, settingsRef) {
    const [dialog, dispatch] = useReducer(dialogReducer, DIALOG_IDLE);
    const lockRef = useRef(null); // prevents double-open of same dialog
    const cancelledAtRef = useRef(0); // vote-weight cancel suppression
    const dialogNameRef = useRef(null);
    // The dialog whose chunk is loading (null when none), and a ticket per
    // open: only the LATEST open may land, so two opens racing on their
    // chunks end on the one asked for last, not on the one that loaded last.
    const pendingRef = useRef(null);
    const ticketRef = useRef(0);

    // Passive mirror — no render, just keeps the ref current
    dialogNameRef.current = dialog.name;

    const closeDialog = useCallback((name, result) => {
        const resolvedName = name || dialogNameRef.current;
        const entry = DIALOG_REGISTRY[resolvedName];
        dispatch({ type: "close", name: resolvedName });
        lockRef.current = null;
        if (entry?.sfxClose) actions.trigger_sfx(entry.sfxClose);
        return result;
    }, []); // ← stable: reads dialogNameRef, never closes over dialog.name

    const openDialog = useCallback((name, options = {}) => {
        const entry = DIALOG_REGISTRY[name];
        if (!entry) return;

        // Re-entrance guard
        if (lockRef.current === name) return;
        lockRef.current = name;
        pendingRef.current = name;
        const ticket = ++ticketRef.current;

        entry.load().then((module) => {
            // Superseded by a later open, or cancelled: land nowhere.
            if (ticket !== ticketRef.current) return;
            pendingRef.current = null;
            const Component = module.default;
            const api = apiRef.current;
            const settings = settingsRef.current;

            // Build close handler that can carry a result back to the caller
            const close = (result) => {
                // Propagate result to original caller options
                if (result && options) {
                    if (name === "login" && typeof options.onLogin === "function") {
                        options.onLogin(result);
                    } else if (name === "unlock") {
                        if (result?.unlocked && typeof options.onUnlock === "function") options.onUnlock(result);
                        else if (result?.keyAdded && typeof options.onKeyAdded === "function") options.onKeyAdded(result);
                    }
                }
                closeDialog(name);
            };

            let props;
            if (entry.props) {
                props = entry.props(api, close, options, settings);
            } else {
                // Dialogs with fully custom props (text, voting, vote_weight)
                props = options._resolvedProps || {};
                props.open = true;
                // Auto-inject onClose so the dialog can close itself
                if (!props.onClose) props.onClose = () => closeDialog(name);
            }

            dispatch({ type: "open", name, Component, props });
        }).catch(() => {
            if (ticket !== ticketRef.current) return;
            pendingRef.current = null;
            lockRef.current = null;
            // The caller hears about it (an overlay drops its suffix, so its
            // button works again); otherwise re-render, so whatever waited
            // on this open takes another look.
            if (typeof options.onFail === "function") options.onFail();
            else dispatch({ type: "settle" });
        });

        if (entry.sfxOpen) actions.trigger_sfx(entry.sfxOpen);
    }, [closeDialog, apiRef, settingsRef]);

    // Drop an open whose chunk is still loading: it lands nowhere.
    const cancelDialog = useCallback((name) => {
        if (!pendingRef.current || (name && pendingRef.current !== name)) return;
        ticketRef.current += 1;
        pendingRef.current = null;
        lockRef.current = dialogNameRef.current; // the dialog actually up keeps its guard
    }, []);

    // New props for the open dialog (see the reducer's "update").
    const updateDialog = useCallback((name, patch) => {
        dispatch({ type: "update", name, patch });
    }, []);

    return { dialog, openDialog, closeDialog, cancelDialog, updateDialog, pendingRef, cancelledAtRef };
}

// ═════════════════════════════════════════════════════════════════════════════
// §4 — useSnackbar
// ═════════════════════════════════════════════════════════════════════════════

function snackbarReducer(state, action) {
    switch (action.type) {
        case "show":
            return { open: true, message: action.message, duration: action.duration };
        case "hide":
            return { ...state, open: false };
        default:
            return state;
    }
}

function useSnackbar() {
    const [snackbar, dispatch] = useReducer(snackbarReducer, {
        open: false,
        message: "",
        duration: 1975,
    });
    const timerRef = useRef(null);
    const openRef = useRef(false);

    // Keep ref in sync — no extra render, just a passive mirror
    openRef.current = snackbar.open;

    const show = useCallback((message, duration = 1975) => {
        if (openRef.current) {
            dispatch({ type: "hide" });
            if (timerRef.current) clearTimeout(timerRef.current);
            timerRef.current = setTimeout(() => {
                dispatch({ type: "show", message, duration });
            }, 500);
        } else {
            dispatch({ type: "show", message, duration });
        }
    }, []); // ← stable identity: reads openRef, never closes over snackbar.open

    const hide = useCallback((_, reason) => {
        if (reason === "clickaway") return;
        // Kill any pending re-show timer from a queued show() call,
        // otherwise the timer outlives the close and resurrects the snackbar.
        if (timerRef.current) { clearTimeout(timerRef.current); timerRef.current = null; }
        dispatch({ type: "hide" });
    }, []);

    useEffect(() => () => {
        if (timerRef.current) clearTimeout(timerRef.current);
    }, []);

    return { snackbar, show, hide };
}

// ═════════════════════════════════════════════════════════════════════════════
// §5 — useMediaQuery (replaces resize polling)
// ═════════════════════════════════════════════════════════════════════════════

function useMediaQuery() {
    // matchMedia instead of a debounced resize listener: the change event
    // fires ONLY when the 960px boundary is actually crossed, so ordinary
    // resizes (mobile URL bar show/hide, window drags, on-screen keyboard)
    // run ZERO JS here — the old handler ran a clearTimeout/setTimeout dance
    // on every resize tick and answered 150 ms late on a real crossing.
    // 959.95px is MUI v4's own down("md") boundary.
    const [compact, setCompact] = useState(() => window.matchMedia("(max-width: 959.95px)").matches);

    useEffect(() => {
        const mql = window.matchMedia("(max-width: 959.95px)");
        const handler = (e) => setCompact(e.matches);
        // Older Safari only implements the deprecated addListener pair.
        if (mql.addEventListener) mql.addEventListener("change", handler);
        else mql.addListener(handler);
        setCompact(mql.matches); // catch a crossing between render and mount
        return () => {
            if (mql.removeEventListener) mql.removeEventListener("change", handler);
            else mql.removeListener(handler);
        };
    }, []);

    return compact;
}

// ═════════════════════════════════════════════════════════════════════════════
// §6 — search: see components/search (useSearch replaces useBlockchainSearch)
// ═════════════════════════════════════════════════════════════════════════════

// ═════════════════════════════════════════════════════════════════════════════
// §7 — useSoundManager
// ═════════════════════════════════════════════════════════════════════════════

function useSoundManager() {
    const play = useCallback((category, pack, name, volume, global) => {
        JSLoader(() => import("../utils/sound-api")).then((sound_api) => {
            sound_api.play_sound(category, pack, name, volume, global);
        });
    }, []);

    const stop = useCallback(() => {
        JSLoader(() => import("../utils/sound-api")).then((sound_api) => {
            sound_api.stop_sound();
        });
    }, []);

    // Stable reference — play & stop have [] deps, so this never recomputes
    return useMemo(() => ({ play, stop }), [play, stop]);
}

// ═════════════════════════════════════════════════════════════════════════════
// §8 — usePageRouter: lazy page loading with proper unload
// ═════════════════════════════════════════════════════════════════════════════

// The old `prefetch` field (and its set_prefetch/clear_prefetch actions) is
// gone: it was the vestige of a retired "mount the next page hidden to warm
// it up" mechanism — nothing dispatched the actions or rendered the field
// anymore. Chunk warming is owned entirely by the two effects in Index
// (Home→Feed warm, idle sibling warm), which fill the module cache without
// mounting anything.
function pageReducer(state, action) {
    switch (action.type) {
        case "set_page":
            return {
                name: action.name,
                element: action.element,
            };
        default:
            return state;
    }
}

// Static import map — one code-split chunk per page. Hoisted to module scope
// so navigation never rebuilds a fresh object of six closures on every call;
// the import() specifiers also stay statically analyzable for the bundler.
const PAGE_IMPORTERS = {
    feed: () => import("./Feed"),
    profile: () => import("./Profile"),
    feedpersonal: () => import("./FeedPersonal"),
    community: () => import("./Community"),
};

// Build the Suspense-wrapped page element. `key` is the resolved page name,
// so React tears down and remounts the entire page subtree (Suspense boundary
// included) on a genuine cross-page navigation, while same-name re-dispatches
// (cold-start re-runs, overlay-host re-renders) reconcile in place instead of
// remounting. settings/pathname are baked in here but ContentComponent re-
// injects both via cloneElement on every render, so the values captured at
// dispatch time only matter for the very first paint of the page.
function makePageElement(Page, settings, pathname, key) {
    return (
        <Suspense key={key} fallback={SUSPENSE_FALLBACK}>
            <Page settings={settings} pathname={pathname} />
        </Suspense>
    );
}

// The part of an address that routes: the page, without its "+meta" overlay.
// One exception: a log-in or sign-up link aimed at the landing page
// ("/+signup") routes to the Browse target, since the landing has no overlays
// — useMetaRoute (§8b) then moves the address there too, so the landing page
// is never mounted on the way.
function routedPath(pathname) {
    const { path, meta } = splitMetaPath(String(pathname || ""));
    return isHomePath(path) && entryMeta(meta) ? BROWSE_PATH : path;
}

function usePageRouter(history, settingsRef, apiRef) {
    const [page, dispatch] = useReducer(pageReducer, { name: null, element: null });
    const pathnameRef = useRef("");
    const pageNameRef = useRef(null);
    const historyTagsRef = useRef([]);
    const [historyTags, setHistoryTags] = useState([]);
    // Live pathname state — distinct from pathnameRef, which is read
    // synchronously inside navigate() for the old-vs-new comparison. This
    // state drives a re-render so ContentComponent can cloneElement a fresh
    // `pathname` prop into the mounted page on every URL change, including
    // the two early-return overlay paths (post-overlay push and overlay-
    // close-back-to-host) where setPageComponent is intentionally skipped
    // to avoid remounting the host. Without this, the page element captures
    // pathname at setPageComponent time and stays frozen for the rest of
    // its mount — any URL→state effect keyed on the `pathname` prop (tab
    // selection, wallet modal, profile username refetch, community sort)
    // misses the close-dialog transition and renders stale.
    const [livePathname, setLivePathname] = useState("");

    // Keep pageNameRef in sync — passive mirror, no render
    pageNameRef.current = page.name;

    const pushHistoryTag = useCallback((value) => {
        // Build a fresh array; never mutate the ref/state in place.
        const prev = historyTagsRef.current;
        const next = [value, ...prev.filter((t) => t !== value)];
        if (next.length > 20) next.length = 20;
        historyTagsRef.current = next;
        setHistoryTags(next);
    }, []);

    const deleteHistoryTag = useCallback((value) => {
        // Delete by value, not index, to avoid stale-closure mis-deletes
        // when multiple clicks land before the re-render commits.
        const next = historyTagsRef.current.filter((t) => t !== value);
        historyTagsRef.current = next;
        setHistoryTags(next);
    }, []);

    const setPageComponent = useCallback((name, pathname) => {
        const settings = settingsRef.current;
        // Note: `api` is intentionally NOT captured here. makePageElement
        // creates a page element without an `api` prop; ContentComponent
        // injects the live `apiRef.current` via cloneElement on every render.
        // Capturing `currentApi = apiRef.current` at dispatch time used to
        // bake a stale (null) api into the element on cold-entry when the
        // post URL was the landing URL — the post loader fired before the
        // PixaProxyAPI dynamic import had resolved, and multiple racing
        // setPageComponent calls (history.listen initial navigate + locale-
        // settings effect + apiReady-rebuild) could land their dispatches in
        // any order. Whichever dispatch was last wrote its captured `null`
        // (or live api) into the page element, locking the page into that
        // state until the next routing-triggered re-dispatch. Letting
        // ContentComponent be the sole source of `api` removes the race.

        // Update search history for feed/profile
        for (const route of PAGE_ROUTES) {
            if (route.page_name !== name) continue;
            const match = route.page_regex.exec(pathname);
            if (!match) continue;
            let value;
            switch (name) {
                case "feed":
                    // Guard the capture: tagless feed URLs (/created/,
                    // /hot/, …) have no match[2], and "#" + undefined used
                    // to coin the truthy string "#undefined" — which then
                    // polluted historyTags and the search placeholder.
                    // The capture carries the slash before the tag
                    // ("/gaming"): kept, it made the entry "#/gaming", which
                    // the History list showed as is and opened as
                    // "/trending//gaming" — an address no route matches.
                    if (match[2]) value = "#" + match[2].replace(/^\//, "");
                    break;
                case "profile":
                    if (match[1]) value = "@" + match[1];
                    break;
            }
            if (value) pushHistoryTag(value);
        }

        // Home is synchronous: HomeEager is imported at module top-level so the
        // dispatch fires in the same tick as setPageComponent. This guarantees
        // `page.name === "home"` is observable on the initial render and avoids
        // the brief shell-then-home flash a lazy import("./Home") would cause on
        // cold-start. Home takes no `pathname` prop (identical to the previous
        // wiring); the keyed Suspense matches the lazy pages below.
        if (name === "home") {
            dispatch({
                type: "set_page",
                name: "home",
                element: (
                    <Suspense key="home" fallback={SUSPENSE_FALLBACK}>
                        <HomeEager settings={settings} />
                    </Suspense>
                ),
            });
            return;
        }

        // Resolve which page actually mounts. A post URL is the *cold-entry*
        // path (deep-link / refresh on a post URL with nothing mounted yet);
        // once a host page is live, `navigate` keeps the overlay there via
        // OVERLAY_HOSTS_BY_POST_KIND and never re-enters here. A community post
        // (`/portal-N/@a/p`) must cold-mount Community (→ BlogPostDialog); every
        // other post URL cold-mounts Feed (→ PostDialog) so closing the dialog
        // returns to a populated browse surface rather than an author profile
        // the visitor never asked for. The URL alone can't distinguish "from
        // feed" vs "from profile" — both produce /<cat>/@<a>/<p> — and Feed is
        // the better default there.
        const resolvedName = name === "post"
            ? (hostPageForPostUrl(pathname) === "community" ? "community" : "feed")
            : name;

        const importPage = PAGE_IMPORTERS[resolvedName];
        if (!importPage) return;

        // Same-type re-dispatches (the cold-start navigate/locale/apiReady trio,
        // or an overlay-host refresh) reuse the keyed Suspense and reconcile in
        // place; only a real page change swaps the key and forces unmount/mount.
        importPage().then(({ default: Page }) => {
            dispatch({
                type: "set_page",
                name: resolvedName,
                element: makePageElement(Page, settings, pathname, resolvedName),
            });
        });
        // apiRef intentionally NOT in deps: it's a stable ref and, per the note
        // above, is never read here — ContentComponent is the sole api source.
    }, [settingsRef, pushHistoryTag]);

    const navigate = useCallback((newPathname) => {
        // Only the page part routes. A "+meta" suffix is an overlay on this
        // page (useMetaRoute, §8b), so opening or closing one returns just
        // below as "same pathname" and never swaps, remounts or re-renders
        // the page — which is also why pages never see the suffix.
        const _pathname = routedPath(newPathname || history.location.pathname);
        const oldPathname = String(pathnameRef.current);

        if (_pathname === "/index.html") {
            history.push("/");
            return;
        }

        if (_pathname === oldPathname) return;

        update_meta_title("Pixagram | " + _pathname.replace("/", "").replace(/\//g, " > "));

        const newIsPost = isPostUrl(_pathname);
        const currentPage = pageNameRef.current;

        // Post overlay push — only skip the page swap if the currently mounted
        // page is a valid host for THIS kind of post URL. A community-post URL
        // arriving while Feed is mounted must still swap to Community so that
        // BlogPostDialog (not PostDialog) renders; a regular-feed-post URL
        // arriving while Community is mounted must swap to Feed.
        if (newIsPost) {
            const hostKind = hostPageForPostUrl(_pathname); // "feed" | "community"
            const allowedHosts = OVERLAY_HOSTS_BY_POST_KIND[hostKind] || [];
            if (allowedHosts.includes(currentPage)) {
                pathnameRef.current = _pathname;
                setLivePathname(_pathname);
                return;
            }
        }

        // Resolve which page owns the new URL (first PAGE_ROUTES match wins,
        // matching the precedence used elsewhere in this file).
        let matchedPageName = null;
        for (const route of PAGE_ROUTES) {
            if (route.page_name !== "unknown" && _pathname.match(route.page_regex)) {
                matchedPageName = route.page_name;
                break;
            }
        }

        // Coming back from post overlay to the SAME page — skip re-creation
        // so the host doesn't unmount/remount around the closing dialog.
        // Guarded by BOTH (a) the new URL belongs to the currently mounted
        // page, AND (b) the old post URL was actually hosted by this page
        // (the post overlay genuinely lived here, not on a different page).
        // Either guard failing means we MUST swap pages — falling through
        // to the explicit setPageComponent below. The previous version only
        // checked (a) implicitly via `matchedPageName === currentPage`,
        // which still skipped the swap when (a) was true but the user had
        // navigated to a URL that nominally belongs to a different page —
        // e.g. closing a /community/@user/post overlay back to /@user when
        // PAGE_ROUTES ordering or regex breadth made `/@user` match the
        // community route first. In that case we'd keep Community mounted
        // with pathname=/@user, render an empty shell, and subsequent
        // in-page nav (tab clicks, etc.) would build URLs from Community's
        // logic instead of Profile's — producing artifacts like `/@/comments`.
        if (isPostUrl(oldPathname) && !newIsPost) {
            const oldHostKind = hostPageForPostUrl(oldPathname);
            const oldAllowedHosts = OVERLAY_HOSTS_BY_POST_KIND[oldHostKind] || [];
            if (matchedPageName === currentPage && oldAllowedHosts.includes(currentPage)) {
                pathnameRef.current = _pathname;
                setLivePathname(_pathname);
                return;
            }
        }

        // Page swap. Use the SINGLE matched page (first-match wins), not a
        // loop over every matching route. The original loop here called
        // setPageComponent for every route the URL touched and didn't break;
        // when multiple routes happened to match (e.g. broad community regex
        // catching profile URLs), it kicked off multiple async imports whose
        // dispatch order was non-deterministic — the wrong page could end up
        // mounted depending on which import resolved last.
        if (matchedPageName) {
            setPageComponent(matchedPageName, _pathname);
        }
        pathnameRef.current = _pathname;
        setLivePathname(_pathname);
    }, [history, setPageComponent]); // ← page.name removed, reads pageNameRef

    // Listen to history changes — registers ONCE (navigate is now stable)
    useEffect(() => {
        const unlisten = history.listen((h) => {
            requestAnimationFrame(() => navigate(h.location.pathname));
        });
        // Initial navigation
        navigate(history.location.pathname);
        return unlisten;
    }, [history, navigate]);

    return {
        page,
        historyTags,
        deleteHistoryTag,
        navigate,
        pathnameRef,
        livePathname,
        setPageComponent,
    };
}

// ═════════════════════════════════════════════════════════════════════════════
// §8b — useMetaRoute: the "+meta" overlay suffix
// ═════════════════════════════════════════════════════════════════════════════
// Settings, Info, Governance, the search, the log-in and the sign-up live in
// the address as a suffix on the page (utils/constants: splitMetaPath /
// parseMeta / formatMeta). The address, not a click handler, is what opens
// them: a button pushes the suffix, the back arrow pops it, a shared link
// lands with it, and useMetaDialogs (§8c) brings the dialog slot in line with
// it.
//
//   openMeta(meta)     push `page+meta` — or swap the suffix in place when an
//                      overlay is already up, so the page stays one step back
//   updateMeta(meta)   the open overlay moved (tab, section, query): replace
//   closeMeta()        step back onto the page when this document pushed the
//                      overlay; otherwise (shared link, reload) drop the
//                      suffix in place
//   closeMetaOf(kind)  closeMeta, only while the address still shows an
//                      overlay of that kind — the close a dialog is handed
//   readMeta()         the overlay in the address right now, between renders
//   visit, visitRef    counts moves onto another entry (push, back/forward)
//
// A non-canonical address (any case, a missing tab, "%2B", a trailing "/", a
// meta on the landing page) is rewritten in place to formatMeta's form. A
// log-in or sign-up link aimed at the landing page ("/+signup") is the one
// meta there that is kept: it becomes the Browse target plus the overlay,
// pushed one step above it.

// A path starting with "//" reads back as a protocol-relative URL — another
// origin, so writing it throws. No route matches one anyway: the suffix is
// neither honoured nor rewritten there.
const isWritablePath = (path) => !path.startsWith("//");

function useMetaRoute(history) {
    const [loc, setLoc] = useState(() => splitMetaPath(history.location.pathname));
    // Keys of the overlay entries THIS document pushed. Only those have the
    // page itself one entry below, in the same document: after a reload the
    // entry below belongs to the previous document, and stepping back onto
    // it would be a full page load. So only those close with history.back().
    const pushedKeysRef = useRef(null);
    if (pushedKeysRef.current === null) pushedKeysRef.current = new Set();
    // Key of the entry a deferred back() is on its way from (see closeMeta).
    const closingKeyRef = useRef(null);
    // Moves onto another history entry — a push, the back/forward arrows —
    // but not in-place replaces, which keep the entry. The search (§8d)
    // writes only onto the entry it was typed on, and reads the address again
    // after every move, even onto an entry that holds the same search.
    const [visit, setVisit] = useState(0);
    const visitRef = useRef(0);

    useEffect(() => {
        const sync = (location) => {
            closingKeyRef.current = null;
            const next = splitMetaPath(location.pathname);
            // Same page, same suffix (a drawer-hash change): no render.
            setLoc((prev) => (prev.path === next.path && prev.meta === next.meta ? prev : next));
        };
        sync(history.location);
        return history.listen(({ action, location }) => {
            if (action !== "REPLACE") {
                visitRef.current += 1;
                setVisit(visitRef.current);
            }
            sync(location);
        });
    }, [history]);

    // The canonical suffix the address asks for — "" for none, for junk and on
    // the landing page — and its parsed form, whose identity changes only when
    // the overlay really does: the dialogs retarget on a new object.
    const metaKey = useMemo(() => {
        if (!loc.meta || isHomePath(loc.path) || !isWritablePath(loc.path)) return "";
        const parsed = parseMeta(loc.meta);
        return parsed ? formatMeta(parsed) : "";
    }, [loc]);
    const meta = useMemo(() => (metaKey ? parseMeta(metaKey) : null), [metaKey]);

    // history.replace, carrying "this document pushed it" over to the new key
    // (every replace mints one). The old key goes: its entry no longer
    // exists, and the set otherwise gained one key per typing pause in the
    // search, for the rest of the session.
    const replaceEntry = useCallback((url, state) => {
        const oldKey = history.location.key;
        const pushed = pushedKeysRef.current.has(oldKey);
        history.replace(url, state);
        if (pushed) {
            pushedKeysRef.current.delete(oldKey);
            pushedKeysRef.current.add(history.location.key);
        }
    }, [history]);

    const openMeta = useCallback((next) => {
        const raw = formatMeta(next);
        if (!raw) return;
        const location = history.location;
        const { path, meta: current } = splitMetaPath(location.pathname);
        if (isHomePath(path) || !isWritablePath(path) || current === raw) return;
        const url = path + "+" + raw + location.search;
        if (current) {
            replaceEntry(url + location.hash, location.state);
            return;
        }
        // FeedPersonal's #focus= is a one-shot order it carries out on every
        // PUSH. It was carried out on the way in, so it stays behind.
        const hash = parseFeedFocusHash(location.hash) ? "" : location.hash;
        history.push(url + hash, location.state);
        pushedKeysRef.current.add(history.location.key);
    }, [history, replaceEntry]);

    const updateMeta = useCallback((next) => {
        const raw = formatMeta(next);
        const location = history.location;
        const { path, meta: current } = splitMetaPath(location.pathname);
        if (!raw || !current || current === raw || !isWritablePath(path)) return;
        // A late report from an overlay the address has already moved past.
        const shown = parseMeta(current);
        if (!shown || shown.kind !== next.kind) return;
        replaceEntry(path + "+" + raw + location.search + location.hash, location.state);
    }, [history, replaceEntry]);

    const closeMeta = useCallback(() => {
        const location = history.location;
        const { path, meta: current } = splitMetaPath(location.pathname);
        if (!current || !isWritablePath(path)) return;
        const key = location.key;
        if (pushedKeysRef.current.has(key)) {
            // Step back onto the page, so the overlay leaves no entry behind
            // (forward reopens it). Deferred by one task: a view that closes
            // and navigates in the same handler (GDDisruptions' portal tiles)
            // has pushed by then, the key no longer matches, and the new page
            // stays — with the overlay one step back. back() before a push
            // would race it.
            if (closingKeyRef.current === key) return; // already on its way
            closingKeyRef.current = key;
            setTimeout(() => {
                if (closingKeyRef.current === key && history.location.key === key) history.back();
            }, 0);
            return;
        }
        history.replace(path + location.search + location.hash, location.state);
    }, [history]);

    // The overlay the address shows right now (canonical, parsed; null for
    // none) — for callers acting between renders, before `meta` catches up.
    const readMeta = useCallback(() => {
        const { path, meta: raw } = splitMetaPath(history.location.pathname);
        if (!raw || isHomePath(path) || !isWritablePath(path)) return null;
        return parseMeta(raw);
    }, [history]);

    // The close an overlay's dialog is handed: a no-op once the address shows
    // another overlay, or none. A dialog's close can come late — LoginDialog
    // closes itself a second after a login it already reported — and must not
    // take down whatever the address has moved on to since.
    const closeMetaOf = useCallback((kind) => {
        const shown = readMeta();
        if (shown && shown.kind === kind) closeMeta();
    }, [readMeta, closeMeta]);

    useEffect(() => {
        const location = history.location;
        const current = splitMetaPath(location.pathname);
        if (current.path !== loc.path || current.meta !== loc.meta) return; // moved on already
        if (!isWritablePath(loc.path)) return;
        // "/+login", "/+signup": a log-in or sign-up link aimed at the landing
        // page, which has no overlays (the router already routed this address
        // to the Browse target). The address becomes what the Browse button
        // leaves: the Browse target, with the overlay pushed above it — so
        // closing it, or the back arrow, lands on the feed.
        const entry = isHomePath(loc.path) ? entryMeta(loc.meta) : null;
        if (entry) {
            replaceEntry(BROWSE_PATH + location.search + location.hash, location.state);
            openMeta(entry);
            return;
        }
        const canonical = metaKey ? loc.path + "+" + metaKey : loc.path;
        if (canonical !== location.pathname) {
            replaceEntry(canonical + location.search + location.hash, location.state);
        }
    }, [history, loc, metaKey, replaceEntry, openMeta]);

    return { meta, visit, visitRef, openMeta, updateMeta, closeMeta, closeMetaOf, readMeta };
}

// ═════════════════════════════════════════════════════════════════════════════
// §8c — useMetaDialogs: the address's overlay drives the dialog slot
// ═════════════════════════════════════════════════════════════════════════════
// Whenever the meta, the slot or readiness moves, the single dialog slot (§3)
// is brought in line with the address: open the overlay's dialog, hand it the
// new `meta` (it retargets its tab), or close it — never at another dialog's
// expense. When a PIN prompt, a wallet… takes the slot while the suffix is
// still in the address, the overlay comes back once that dialog closes; and a
// dialog on its way in is let land first.
//
// A dialog can hold on when the address takes it down (the back arrow, a
// link): it registers a guard through its `registerCloseGuard` prop, and a
// guard that answers true keeps it up — the dialog shows the person why (the
// sign-up asks before throwing away what was typed, and won't go before its
// backup PDF is saved) — while the address gets its overlay back.
//
// `extrasRef.current[dialogName]` is merged into an overlay's open options:
// what the event that asked for it carried (LOGIN's onLogin, defaultUsername…),
// which the address alone can't hold.
//
// "+portals" is deliberately absent from these maps: the portal directory is
// not a dialog of the slot (usePortalsOverlay, §8e). To the slot it reads as
// no overlay at all, so an overlay dialog still up when it arrives is closed.

const META_DIALOG_BY_KIND = Object.freeze({
    settings: "settings", info: "appinfo", governance: "witnesses", login: "login", signup: "account",
});
const META_KIND_BY_DIALOG = Object.freeze({
    settings: "settings", appinfo: "info", witnesses: "governance", login: "login", account: "signup",
});
const META_DIALOG_NAMES = Object.freeze({
    settings: true, appinfo: true, witnesses: true, login: true, account: true,
});
// Read or write the chain from their first render: not opened before the API
// is up (a cold landing on "+signup" waits for it; the page shows meanwhile).
const META_DIALOGS_NEED_API = Object.freeze({ witnesses: true, login: true, account: true });

function useMetaDialogs(meta, route, manager, gate, extrasRef) {
    const { dialog, pendingRef, openDialog, closeDialog, cancelDialog, updateDialog } = manager;
    const { openMeta, updateMeta, closeMetaOf } = route;
    const { pageName, apiReady, settingsKnown } = gate;
    // The open overlay dialog's guard: { name, hold } — see above.
    const guardRef = useRef(null);

    useEffect(() => {
        // "+search-…" is not a dialog: it belongs to the toolbar search.
        const want = meta ? META_DIALOG_BY_KIND[meta.kind] || null : null;
        const current = dialog.name;
        // An overlay's dialog the address no longer names, still loading: drop it.
        if (META_DIALOG_NAMES[pendingRef.current] && pendingRef.current !== want) {
            cancelDialog(pendingRef.current);
        }
        const pending = pendingRef.current;

        if (pending && !META_DIALOG_NAMES[pending]) return;  // someone else's, on its way: let it land
        if (current === want) {
            if (want) updateDialog(want, { meta });
            return;
        }
        if (current && !META_DIALOG_NAMES[current]) return;  // not ours to replace
        if (want && pending === want) return;                // on its way
        // The slot is empty or holds another overlay's dialog — which may
        // hold on (see above): then its overlay goes back into the address.
        const guard = guardRef.current;
        if (current && guard && guard.name === current) {
            let hold = false;
            try { hold = guard.hold() === true; } catch (e) { hold = false; }
            if (hold) {
                openMeta({ kind: META_KIND_BY_DIALOG[current] });
                return;
            }
        }
        const canOpen = !!want
            // a shell to show it in: not at cold start, nor on the landing
            // page still mounted while the router swaps the page in
            && !!pageName && pageName !== "home"
            && (!META_DIALOGS_NEED_API[want] || apiReady)
            && (want !== "settings" || settingsKnown);       // not the pre-hydration bag
        if (canOpen) {
            const kind = meta.kind;
            const close = () => closeMetaOf(kind);
            openDialog(want, {
                ...((extrasRef && extrasRef.current && extrasRef.current[want]) || null),
                meta,
                onMetaChange: updateMeta,
                onClose: close,
                onFail: close,
                registerCloseGuard: (hold) => {
                    if (typeof hold === "function") guardRef.current = { name: want, hold };
                    else if (guardRef.current && guardRef.current.name === want) guardRef.current = null;
                },
            });
        } else if (current) {
            // Never leave one overlay's dialog up under another's address
            // (or none): the wanted one opens when it can.
            closeDialog(current);
        }
    }, [meta, dialog, pendingRef, pageName, apiReady, settingsKnown, extrasRef,
        openDialog, closeDialog, cancelDialog, updateDialog, openMeta, updateMeta, closeMetaOf]);
}

// ═════════════════════════════════════════════════════════════════════════════
// §8d — useSearchMeta: the toolbar search ↔ "+search-<payload>"
// ═════════════════════════════════════════════════════════════════════════════
// The search is an overlay like the dialogs, but its state lives in useSearch
// (query, filters, filter panel, and the results list's subheader in focus),
// not in the slot. Both sides are compared as canonical keys (formatMeta) and
// reconciled whenever either moves:
//
//   the person opens it (types, pulls the filter panel out)   → push
//   types or filters while it is open, or scrolls the
//   results to another section                                → replace, once
//                                                               per pause
//   closes it (✕, click-away, input emptied)                  → step back
//   the address moves (back/forward, a link, a reload)        → restore the
//                                                               search, or reset it
//
// The subheader in focus (components/search/sections.js) is the sticky
// subheader standing at the top of the results — "users", "tags",
// "communities", "history", "posts" or "artworks" — and none while the list is
// at its top (scroll 0). Restored, the list goes back to that subheader once
// its results are in, and the search comes back as the full-screen panel for
// any of them; for none it comes back in the toolbar, its list at the top
// (SearchBar carries both out, on useSearch's order).
//
// A result click pushes its page and resets the search in one go, so the
// search entry stays one step back: the back arrow returns to the results —
// at the section they were left at, since the entry is written (flush) just
// before the click leaves it.
// When both sides moved at once, the address wins — navigating is the explicit
// act — and a write still waiting for its pause lands only on the entry it was
// typed on (route.visit), never on one navigated to since. The address is read
// live (readMeta), not from this render: a delayed write may have landed
// since. Nothing happens until the shell and the API are up, since a restored
// search queries the chain right away.
//
// Returns { flush }: write the search onto the current entry now, for a
// navigation that leaves it behind (a result opened) or takes it along
// (setTagNavigation), so the entry left behind holds it as it is, not as it
// was at the last pause.

const SEARCH_ADDRESS_DELAY_MS = 400; // one address update per typing pause (Safari caps history calls)

// The address key of a search state; "" while it is closed. `focus`: the
// results list's subheader in focus — for none (null) the meta is the one it
// always was, so an address without it is canonical and means none.
function searchKey(open, query, filters, panel, focus) {
    if (!open) return "";
    const meta = { kind: "search", query, filters: compactFilters(filters), panel };
    if (focus) meta.focus = focus;
    return formatMeta(meta);
}

function useSearchMeta(search, meta, route, ready) {
    const { query, results, isOpen, focus, restore, reset } = search;
    const { visit, visitRef, openMeta, updateMeta, closeMeta, readMeta } = route;

    const stateKey = useMemo(
        () => searchKey(isOpen, query, results.filters, results.filtersOpen, focus),
        [isOpen, query, results.filters, results.filtersOpen, focus],
    );
    // Only a dependency (with `visit`): it re-runs the effect when the address moves.
    const urlKey = meta && meta.kind === "search" ? formatMeta(meta) : "";

    const seenRef = useRef({ url: "", state: "", visit: 0 }); // as last reconciled
    const latestRef = useRef(stateKey);
    latestRef.current = stateKey;
    const timerRef = useRef(0);
    const pendingVisitRef = useRef(null); // the entry visit a pending write belongs to

    const addressKey = useCallback(() => {
        const shown = readMeta();
        return shown && shown.kind === "search" ? formatMeta(shown) : "";
    }, [readMeta]);

    const cancel = useCallback(() => {
        clearTimeout(timerRef.current);
        timerRef.current = 0;
        pendingVisitRef.current = null;
    }, []);

    const write = useCallback((key) => {
        updateMeta(parseMeta(key));
        seenRef.current = { url: addressKey(), state: key, visit: visitRef.current };
    }, [updateMeta, addressKey, visitRef]);

    // A pause is over: write onto the entry it was typed on, or not at all
    // (after a navigation the effect has the last word).
    const writePending = useCallback(() => {
        const forVisit = pendingVisitRef.current;
        cancel();
        const key = latestRef.current;
        if (forVisit !== null && key && visitRef.current === forVisit) write(key);
    }, [cancel, write, visitRef]);

    const flush = useCallback(() => {
        cancel();
        const key = latestRef.current;
        if (key && addressKey()) write(key);
    }, [cancel, write, addressKey]);

    useEffect(() => cancel, [cancel]);

    useEffect(() => {
        if (!ready) return;
        const url = addressKey();
        const now = visitRef.current;
        const seen = seenRef.current;
        if (url === stateKey) {
            seenRef.current = { url, state: stateKey, visit: now };
            return;
        }
        if (url !== seen.url || now !== seen.visit) {
            // The address moved — to another search, to none, or onto another
            // entry holding the same search — and it wins.
            cancel();
            if (!url) {
                reset();
                seenRef.current = { url, state: "", visit: now };
                return;
            }
            const r = restore(readMeta());
            const got = searchKey(r.open, r.query, r.filters, r.panel, r.focus);
            // A link can hold what the search can't show as such (junk
            // filters, nothing left open): the address takes the search's word.
            // (So it does later, if the list cannot stand at the subheader the
            // link names — a section with nothing to show: the list tells where
            // it stands instead, and that is written like any other move.)
            if (got !== url) {
                if (got) updateMeta(parseMeta(got));
                else closeMeta();
            }
            seenRef.current = { url: addressKey(), state: got, visit: visitRef.current };
            return;
        }
        if (stateKey === seen.state) return; // our own write is on its way
        cancel();
        if (!stateKey) {
            // `url` is a search key here (any other overlay reads as "" and
            // matched the closed search above), so this never takes down a
            // dialog that replaced the search.
            closeMeta();
        } else if (!url) {
            openMeta(parseMeta(stateKey));
        } else {
            pendingVisitRef.current = now;
            timerRef.current = setTimeout(writePending, SEARCH_ADDRESS_DELAY_MS);
            seenRef.current = { url: seen.url, state: stateKey, visit: now };
            return;
        }
        seenRef.current = { url: addressKey(), state: stateKey, visit: visitRef.current };
    }, [ready, urlKey, visit, stateKey, restore, reset, openMeta, updateMeta, closeMeta, readMeta,
        visitRef, addressKey, cancel, writePending]);

    return useMemo(() => ({ flush }), [flush]);
}

// ═════════════════════════════════════════════════════════════════════════════
// §8e — usePortalsOverlay: "+portals", the portal directory
// ═════════════════════════════════════════════════════════════════════════════
// The one overlay that is not a dialog of the slot. The directory's Create
// button opens CreateCommunityDialog over it, and creating a portal
// broadcasts with the creator's active key: the PIN / add-key prompt asking
// for it opens IN the slot (§9, pin_required / key_required), which would
// swap a slot-hosted directory out — Create dialog, progress and all — at the
// first broadcast. So the directory is mounted at the shell, and the prompt
// stacks above it.
//
// Otherwise the contract of the slot's overlays (§8c): "+portals" in the
// address opens it, once the shell and the API are up; its close goes through
// the address (closeMetaOf); the back arrow closes it — unless it holds on
// through `registerCloseGuard`, useMetaDialogs' mechanism: the directory
// closes an open Create form first, and stays up while a portal is being
// created; the suffix then goes back into the address. A hold is asked for
// only when the address is back on the page the directory was opened on with
// no overlay at all (the back arrow, its own close): a navigation (a portal
// picked, a new portal opened) or another overlay (the log-in a logged-out
// Create asks for) always takes it down.
//
// Mounted on the first open (Suspense on the lazy chunk) and unmounted once
// its closing transition is over, so every visit starts afresh.

function usePortalsOverlay(meta, route, history, ready) {
    const { openMeta, closeMetaOf } = route;
    const wanted = !!meta && meta.kind === "portals";
    const [open, setOpen] = useState(false);
    const [mounted, setMounted] = useState(false);
    const holdRef = useRef(null);
    const pageRef = useRef(null); // page part of the address it was opened on

    useEffect(() => {
        if (wanted && ready) {
            pageRef.current = splitMetaPath(history.location.pathname).path;
            setMounted(true);
            setOpen(true);
            return;
        }
        if (!open) return;
        if (!meta && splitMetaPath(history.location.pathname).path === pageRef.current) {
            const hold = holdRef.current;
            let held = false;
            try { held = typeof hold === "function" && hold() === true; } catch (e) { held = false; }
            if (held) {
                openMeta({ kind: "portals" });
                return;
            }
        }
        setOpen(false);
    }, [wanted, ready, meta, open, history, openMeta]);

    const onClose = useCallback(() => closeMetaOf("portals"), [closeMetaOf]);
    const onExited = useCallback(() => setMounted(false), []);
    const registerCloseGuard = useCallback((hold) => {
        holdRef.current = typeof hold === "function" ? hold : null;
    }, []);

    return { mounted, open, onClose, onExited, registerCloseGuard };
}

// ═════════════════════════════════════════════════════════════════════════════
// §9 — usePixaAPI: API lifecycle
// ═════════════════════════════════════════════════════════════════════════════

// `onNodeUnreachable(url, reason)` is called when the node of this connection
// stops answering — the proxy's `node_unreachable` event (three consecutive
// transport failures).
// Read through a ref so a new callback identity never re-runs the effect.
const REMOUNT_LOOK_EVERY_MS = 1000;
const INIT_ATTEMPTS = 3;
const INIT_RETRY_MS = 3000;

function usePixaAPI(apiRef, settingsRef, openDialog, showSnackbar, nodeUrl, onNodeUnreachable) {
    const [apiReady, setApiReady] = useState(false);
    const onNodeUnreachableRef = useRef(onNodeUnreachable);
    onNodeUnreachableRef.current = onNodeUnreachable;
    // apiGeneration counts successful connections AFTER the first: 0 for the
    // whole boot, +1 for every node switch that came up. The render tree keys
    // the api consumers on it (page content, menu, drawer), so a switch
    // REMOUNTS them onto the new instance once it is ready. Passing a new
    // `api` prop alone was not enough: pages fetch with `this.props.api` on
    // mount and the menu caches the account, so they kept talking to the
    // retired instance until the next navigation. Bumping only after
    // initialize() resolves means the remount never sees a null api, and
    // not bumping on the first connection keeps boot at a single mount.
    // A remount also throws away what is being drawn or typed on the page, so
    // it waits until that is finished (utils/openWork).
    const [apiGeneration, setApiGeneration] = useState(0);
    // What restoreSession() found, once it has answered: { account } — the
    // restored account's name, null for none — and null until then. Read by
    // useSignedOut (§9d): only after this is "no active account" an answer
    // rather than a session still on its way.
    const [restored, setRestored] = useState(null);
    const connectionsRef = useRef(0);
    const handlersRef = useRef([]); // tracks { event, fn } for cleanup

    const remountTimerRef = useRef(0);
    const remountWhenIdle = useCallback(() => {
        clearTimeout(remountTimerRef.current);
        if (has_open_work()) remountTimerRef.current = setTimeout(remountWhenIdle, REMOUNT_LOOK_EVERY_MS);
        else setApiGeneration((g) => g + 1);
    }, []);

    // The app's own nodes serve one chain: between them the instance stays
    // and only its node changes (moveToNode, below), so an open log-in, a
    // session without a stored key or a transaction on its way survive. Only
    // a node the user typed in, which may be of another network, gets an
    // instance of its own.
    const network = api.is_app_node(nodeUrl) ? "app" : nodeUrl;
    const nodeUrlRef = useRef(nodeUrl);
    nodeUrlRef.current = nodeUrl;
    // Counts the attempts to bring an instance up. After the last one, a node
    // picked in Settings starts another.
    const [attempt, setAttempt] = useState(0);
    const gaveUpRef = useRef(false);

    useEffect(() => {
        let cancelled = false;
        let retryTimer = 0;
        gaveUpRef.current = false;

        JSLoader(() => import("../utils/api/pixaproxyapi.js")).then(({ PixaProxyAPI }) => {
            if (cancelled) return;
            const pixaAPI = new PixaProxyAPI();
            apiRef.current = pixaAPI;

            // Helper: register + track for cleanup. Guarded on `cancelled` too,
            // so a superseded invocation (e.g. the node changed again before
            // this one finished) can never push a listener into the next
            // invocation's tracking array.
            const on = (event, fn) => {
                if (cancelled) return;
                pixaAPI.eventEmitter.on(event, fn);
                handlersRef.current.push({ event, fn });
            };

            (async () => {
                try {
                    await pixaAPI.initialize({ nodes: [nodeUrlRef.current] });
                    if (cancelled) return;
                    connectionsRef.current += 1;
                    setApiReady(true);
                    if (connectionsRef.current > 1) remountWhenIdle();

                    pixaAPI.askVote = settingsRef.current?._askvote !== false;
                    pixaAPI.defaultVotingPower = parseInt(settingsRef.current?._voting, 10) || 100;
                    // Key-backup PDFs print in the chosen locale and page size
                    // (read at generation time — see backupPdfOptions in BackUpWallet3).
                    pixaAPI.pdfLocale = settingsRef.current?._selected_locales_code;
                    pixaAPI.pdfPageSize = settingsRef.current?._pdf_page_size;

                    on("pin_required", (data) => {
                        openDialog("unlock", {
                            mode: "pin",
                            username: data.account,
                            requiredKeyType: data.type || "posting",
                            // The API sends the reason as a key (reasonKey) next to its
                            // English text; UnlockKeyDialog renders either form.
                            actionDescription: data.reasonKey
                                ? tk(data.reasonKey, data.reasonVars)
                                : (data.reason || tk("components.index.security_check_required")),
                            allowModeSwitch: true,
                            onCancel: data.cancel,
                            onUnlock: async (result) => {
                                try {
                                    const keyManager = apiRef.current.keyManager;
                                    const keyType = data.type || result.keyType || "posting";
                                    const cacheKey = `${data.account}_${keyType}`;
                                    const cachedEntry = keyManager.sessionKeys.get(cacheKey);
                                    if (cachedEntry && data.keyCallback) {
                                        const decrypted = await keyManager._decryptFromCache(cachedEntry);
                                        if (decrypted) await data.keyCallback(decrypted);
                                    }
                                } catch (e) {
                                    console.error("[pin_required] onUnlock error:", e);
                                    showSnackbar(e.message || t("components.index.unlock_failed"), 3000);
                                }
                            },
                            onKeyAdded: async (result) => {
                                if (data.keyCallback && result.key) {
                                    try { await data.keyCallback(result.key); }
                                    catch (e) { showSnackbar(e.message || t("components.index.failed_to_process_key"), 3000); }
                                }
                            },
                        });
                    });

                    on("key_required", (data) => {
                        openDialog("unlock", {
                            mode: "addKey",
                            username: data.account,
                            requiredKeyType: data.type,
                            actionDescription: t("components.index.permission_required_for_action", {
                                type: data.type
                            }),
                            keyMissing: true,
                            onCancel: data.cancel,
                            onKeyAdded: async (result) => {
                                if (data.callback && result.key) {
                                    try { await data.callback(result.key, result.save || false, false); }
                                    catch (e) { showSnackbar(e.message, 4000); }
                                }
                            },
                        });
                    });

                    // No key given to the prompt is a cancel, not a failure.
                    const voteFailed = (error) => {
                        if (error?.code === "KEY_NOT_FOUND") return;
                        showSnackbar(errorText(error, t("components.paper_card.failed_to_vote")), 5000);
                    };

                    on("vote_weight_required", (eventData) => {
                        const { voter, author, permlink, weight, defaultVotingPower, broadcast, cancel } = eventData;
                        openDialog("vote_weight", {
                            _resolvedProps: {
                                // `api` + `voter` drive the dialog's live value
                                // estimate (reward fund / dgp / feed reads and the
                                // voter's vesting shares + mana — utils/voteValue).
                                api: pixaAPI,
                                voter,
                                author,
                                permlink,
                                weight,
                                defaultVotingPower,
                                onBroadcast: async (finalWeight) => {
                                    // Success toast is shown centrally via the
                                    // 'vote_done' event below (covers the dialog
                                    // AND direct paths, exactly once) — don't show
                                    // a second one here.
                                    return await broadcast(finalWeight);
                                },
                                onCancel: () => {
                                    if (typeof cancel === "function") cancel();
                                },
                                onLateError: voteFailed,
                            },
                        });
                    });

                    // Single source of truth for the post-vote toast. Fires once
                    // per successful broadcast on every path (dialog or direct);
                    // never fires on cancel. Components must NOT show their own.
                    on("vote_done", ({ outcome }) => {
                        const msg = outcome === "positive" ? t("components.index.upvoted_successfully")
                            : outcome === "negative" ? t("components.index.downvoted_successfully")
                                : outcome === "withdrawal" ? t("components.index.vote_removed")
                                    : null;
                        if (msg) showSnackbar(msg, 2000);
                    });

                    // Its counterpart: a vote sent without the weight dialog (which
                    // shows its own error) that did not go through.
                    on("vote_failed", ({ error }) => voteFailed(error));

                    on("session_restored", (data) => {
                        const user = data.account || data.session?.account;
                        if (user) showSnackbar(t("components.index.welcome_back", {
                            user: user
                        }), 3000);
                    });

                    // Multi-account (pixaproxyapi v4.8): one toast per switch,
                    // whatever caused it — the Accounts menu, a logout handing
                    // over to the next logged-in account, an expired session,
                    // a logout in another tab, a PIN wipe.
                    on("account_switched", (data) => {
                        const to = data && data.account;
                        if (!to) return;
                        const from = data.replaces || "";
                        let msg = tr("components.index.switched_to_account", "Switched to @" + to, { account: to });
                        if (from) {
                            switch (data.reason) {
                                case "logout":
                                    msg = tr("components.index.logged_out_switched", "Logged out of @" + from + " — now using @" + to, { from, to }); break;
                                case "expired":
                                    msg = tr("components.index.session_expired_switched", "@" + from + "'s session expired — now using @" + to, { from, to }); break;
                                case "remote":
                                    msg = tr("components.index.logged_out_elsewhere_switched", "@" + from + " was logged out in another tab — now using @" + to, { from, to }); break;
                                case "wiped":
                                    msg = tr("components.index.pin_wipe_switched", "@" + from + " was logged out after too many wrong passwords — now using @" + to, { from, to }); break;
                                default: break;
                            }
                        }
                        showSnackbar(msg, 3500);
                    });
                    // The active session ended on its own and nobody took over.
                    // (`switching`: another account takes over in the same
                    // breath — the account_switched toast above covers it.)
                    on("session_ended", (data) => {
                        const account = data && data.account;
                        if (!account || data.switching) return;
                        if (data.reason === "expired") {
                            showSnackbar(tr("components.index.session_expired", "Your session for @" + account + " expired — log in again", { account }), 5000);
                        } else if (data.reason === "remote") {
                            showSnackbar(tr("components.index.logged_out_elsewhere", "@" + account + " was logged out in another tab", { account }), 4000);
                        }
                    });

                    // The node stopped answering mid-session (pixaproxyapi
                    // _installNodeWatch). The failover decides what to do;
                    // this instance moves with the nodeUrl change.
                    on("node_unreachable", (data) => {
                        const handler = onNodeUnreachableRef.current;
                        if (typeof handler === "function") handler((data && data.url) || nodeUrlRef.current, data && data.reason);
                    });

                    if (cancelled) return;
                    const sessionState = await pixaAPI.restoreSession();
                    if (cancelled) return;
                    // restoreSession() answers the restored account's NAME (a
                    // string) — a vault still locked behind its PIN included —
                    // or null; not an object (pixaproxyapi.js).
                    const restoredAccount = typeof sessionState === "string" ? sessionState : "";
                    setRestored({ account: restoredAccount || null });

                    // Single snackbar policy on login: the `session_restored`
                    // event above already fires "Welcome back, @user". The
                    // resolved sessionState here was producing a second
                    // "Session active" snackbar that the event-driven one
                    // had already covered, so we no longer show it.
                    //
                    // A session restored behind its PIN is unlocked on demand:
                    // the first operation that needs a key raises pin_required
                    // (handled above). The boot-time unlock dialog that used to
                    // sit here tested `sessionState?.needsPIN` on the STRING
                    // restoreSession() answers, so it never opened — and its
                    // onUnlock (initializeVault + restoreSession) would not have
                    // unlocked anything. Removed rather than revived: a dialog on
                    // every load of a PIN session is a behaviour change to decide
                    // on, not a fix (it would call pixaAPI.unlockWithPin(pin)).
                } catch (e) {
                    if (cancelled) return;
                    console.error("API Init failed", e);
                    // initialize() asks no node, so another node wouldn't
                    // help: a module or the database didn't load. Twice more,
                    // then it is reported.
                    const browserOnline = typeof navigator === "undefined" || navigator.onLine !== false;
                    if (attempt < INIT_ATTEMPTS - 1 && browserOnline) {
                        retryTimer = setTimeout(() => setAttempt(attempt + 1), INIT_RETRY_MS);
                    } else {
                        gaveUpRef.current = true;
                        showSnackbar(t("components.index.failed_to_initialize_blockchain_connection"), 5000);
                    }
                }
            })();
        });

        return () => {
            cancelled = true;
            clearTimeout(retryTimer);
            clearTimeout(remountTimerRef.current);
            setApiReady(false);
            setRestored(null);
            // Detach all registered event listeners from the outgoing instance,
            // then retire it. This cleanup runs both on unmount AND right
            // before a re-init when `network` or `attempt` changes below.
            // release() stops the instance's background work
            // (connectivity heartbeat, offline broadcast drain, key cache)
            // WITHOUT ending the user's session — disconnect() would, it is
            // the logout path — and keeps the client object so a consumer
            // that hasn't been remounted onto the replacement yet fails soft.
            const api = apiRef.current;
            if (api?.eventEmitter) {
                for (const { event, fn } of handlersRef.current) {
                    api.eventEmitter.off(event, fn);
                }
            }
            handlersRef.current = [];
            apiRef.current = null;
            if (api && typeof api.release === "function") {
                try { api.release(); } catch (e) { /* retired instance — nothing to recover */ }
            }
        };
    }, [network, attempt]);

    // Another of the app's own nodes: the instance moves there. The page is
    // remounted for what the node before had shown: a chain that stands
    // still, or gaps where a component had stopped waiting for an answer.
    const lastNodeUrlRef = useRef(nodeUrl);
    useEffect(() => {
        const before = lastNodeUrlRef.current;
        lastNodeUrlRef.current = nodeUrl;
        const pixaAPI = apiRef.current;
        if (before === nodeUrl || !pixaAPI || !pixaAPI.moveToNode(nodeUrl)) return;
        if (gaveUpRef.current) setAttempt((a) => a + 1);
        else if (connectionsRef.current > 0) remountWhenIdle();
    }, [nodeUrl, remountWhenIdle]);

    return { apiReady, apiGeneration, restored };
}

// ═════════════════════════════════════════════════════════════════════════════
// §9b — useSessionAvatar: the active account's profile image
// ═════════════════════════════════════════════════════════════════════════════
// Drives the compact toolbar's drawer opener (ToolbarMenuButton): the profile
// image while an account that has one is logged in, the hamburger otherwise.
// Mirrors the session tracking MenuContent does for its own header — events
// first, then the account already active when this subscribed (a session
// restored before the apiReady render committed is only caught that way) —
// but keeps a single string, not the account. One getAccounts per session
// change; the API layer caches it, and MenuContent asks for the same row.
// Re-armed on every api generation: a node switch retires the emitter this
// listens on.
function useSessionAvatar(apiRef, apiReady, apiGeneration) {
    const [avatar, setAvatar] = useState(null);

    useEffect(() => {
        const api = apiRef.current;
        if (!apiReady || !api?.eventEmitter) { setAvatar(null); return undefined; }

        // Before anything can change a profile: a picture kept from an earlier
        // visit is dropped when its owner replaces it.
        bindAvatarCache(api);

        let cancelled = false;
        let token = 0;        // retires a lookup overtaken by a newer session event
        let account = null;   // the account the shown avatar belongs to (set on success)

        const resolve = async (name, force) => {
            if (!name || (name === account && !force)) return;
            const mine = ++token;
            // The picture kept from the last visit first, then the chain's.
            if (!force) {
                cachedAvatars(api, [name]).then(({ accounts }) => {
                    if (!cancelled && mine === token && account !== name && accounts[0]?.image) setAvatar(accounts[0].image);
                });
            }
            let url = null;
            try {
                const rows = await api.accounts.getAccounts([name], true);
                rememberAccounts(rows);
                url = rows?.[0]?._profile?.profile_image || null;
            } catch (e) { url = null; }
            if (cancelled || mine !== token) return;
            account = name;
            setAvatar(typeof url === "string" && url ? url : null);
        };
        const clear = () => { token += 1; account = null; setAvatar(null); };
        const accountOf = (data) => data?.account || data?.session?.account || (typeof data === "string" ? data : null);

        const onSession = (data) => resolve(accountOf(data), false);
        // A logout handing over to another account (session_ended
        // { switching }) keeps the avatar until `account_switched` replaces it.
        const onEnded = (data) => { if (!(data && data.switching)) clear(); };
        // Own profile edited (avatar changed): refetch the same row.
        const onProfile = (data) => { if (data?.account && data.account === account) resolve(data.account, true); };

        api.eventEmitter.on("session_created", onSession);
        api.eventEmitter.on("session_restored", onSession);
        api.eventEmitter.on("account_switched", onSession);
        api.eventEmitter.on("session_ended", onEnded);
        api.eventEmitter.on("profile_updated", onProfile);

        // Already logged in when this ran: the events above never fire for it.
        Promise.resolve()
            .then(() => api.sessionManager?.getActiveAccount?.())
            .then((name) => { if (!cancelled && name) resolve(name, false); })
            .catch(() => {});

        return () => {
            cancelled = true;
            api.eventEmitter.off("session_created", onSession);
            api.eventEmitter.off("session_restored", onSession);
            api.eventEmitter.off("account_switched", onSession);
            api.eventEmitter.off("session_ended", onEnded);
            api.eventEmitter.off("profile_updated", onProfile);
        };
    }, [apiRef, apiReady, apiGeneration]);

    return avatar;
}

// ═════════════════════════════════════════════════════════════════════════════
// §9c — useLandingAutoEnter: a session that STARTS on the landing page skips it
// ═════════════════════════════════════════════════════════════════════════════
// The rule is about the app's own history, not the browser's: when the app
// is instantiated ON the landing page and the visitor turns out to be logged
// in, they are taken into the feed — BROWSE_PATH, where the Browse button
// goes (it used to be their personal feed); when the app is already
// instantiated and the landing page is reached by navigating back to it,
// nothing happens. It is the transition the Browse button plays: this hook
// only decides WHEN, and hands Home a one-way `autoEnterFeed` flag; Home
// then runs its own exit (HISTORY.push), and on the home→app flip
// LandingLayer dissolves it while RootAnimationOverlay plays the rainbow,
// exactly as for a click — nothing here is a special path through the router.
//
// One-shot, per page load — however that load came about (typed URL, link
// from another site, reload, the browser's Back into the site: the app
// starts on home in every one of those). The gate is armed only when the
// page the router resolved FIRST was home (a cold entry into /feed/ or a
// post URL, followed by an in-app hop to "/", is the already-instantiated
// case) and it is consumed the moment it fires OR the moment the visitor
// leaves home by any other means — so coming back to the landing page
// later, logged in or not (wordmark → history.back(), the browser's Back
// from the feed the redirect itself pushed), never redirects again.
//
// The trigger is the session itself: `session_restored` — the very event
// usePixaAPI turns into the "Welcome back, @user" snackbar — read from the
// same payload field that snackbar reads, so the redirect fires in the same
// beat as the greeting (session_created / resumed / switched / unlocked are
// taken the same way). The session is restored asynchronously AFTER
// apiReady (usePixaAPI awaits restoreSession() past setApiReady) and Preact
// runs effects after paint, so the event can fire either side of this
// subscription. Hence: subscribe first (nothing emitted afterwards can be
// missed), then ask api.getActiveAccount() once — the call FeedPersonal
// itself makes to decide whose feed it shows — for a session restored
// before the subscription existed. A null answer consumes nothing; only an
// account fires. A visitor with no session simply keeps the landing page.
//
// The Feed chunk is awaited on the decision itself, before the flag flips:
// the landing page stays fully alive (stars, strip) until the feed can mount
// in the same beat as the exit, instead of fading to black and stalling on a
// download. It is usually in the module cache already — the Home→Feed warm
// below fetches it on idle for the Browse button — so this mostly costs
// nothing; it only matters when the session is known before that warm has
// run. If the import fails the flip goes ahead regardless — the router makes
// its own attempt and shows its fallback, just as a Browse click would.
function useLandingAutoEnter(apiRef, apiReady, apiGeneration, pageName) {
    const [autoEnter, setAutoEnter] = useState(false);
    // First page this page load resolved to — "home" arms the gate.
    const landingPageRef = useRef(null);
    if (landingPageRef.current === null && pageName) landingPageRef.current = pageName;
    // Consumed: fired, or the visitor left home before it could fire.
    const doneRef = useRef(false);

    useEffect(() => {
        if (pageName && pageName !== "home") doneRef.current = true;
    }, [pageName]);

    useEffect(() => {
        if (doneRef.current) return undefined;
        if (landingPageRef.current !== "home" || pageName !== "home") return undefined;
        if (!apiReady) return undefined;
        const api = apiRef.current;
        if (!api?.eventEmitter || typeof api.getActiveAccount !== "function") return undefined;

        let cancelled = false;

        // Same payload shape the Welcome-back handler and useSessionAvatar
        // read; a payload without it (or the initial, event-less check)
        // falls through to the API's own answer.
        const accountOf = (data) => data?.account || data?.session?.account
            || (typeof data === "string" ? data : null);

        const check = async (data) => {
            if (doneRef.current) return;
            let account = accountOf(data);
            if (!account) {
                try { account = await api.getActiveAccount(); } catch (e) { account = null; }
            }
            if (cancelled || doneRef.current || !account) return;
            doneRef.current = true;
            // The flip is not gated on `cancelled`: the only thing that can
            // retire this effect between the decision and the flip is the
            // visitor leaving home on their own, and a flag that lands on an
            // unmounted (or later re-mounted) Home is inert by design — Home
            // acts only on the false→true transition of a mounted instance.
            PAGE_IMPORTERS.feed()
                .catch(() => {})
                .then(() => setAutoEnter(true));
        };

        // Same lifecycle set the pages resync their identity on (Feed.js),
        // minus the ones that can only END a session.
        const events = ["session_created", "session_restored", "session_resumed", "account_switched", "pin_unlocked"];
        events.forEach((ev) => api.eventEmitter.on(ev, check));
        check();

        return () => {
            cancelled = true;
            events.forEach((ev) => api.eventEmitter.off(ev, check));
        };
        // apiGeneration: a node switch retires the emitter subscribed above.
    }, [apiRef, apiReady, apiGeneration, pageName]);

    return autoEnter;
}

// ═════════════════════════════════════════════════════════════════════════════
// §9d — useSignedOut: is the visitor logged out?
// ═════════════════════════════════════════════════════════════════════════════
// Drives the landing page's Browse button (Home's `signedOut`): logged out, on
// a desktop, it reads "Create An Account" under its label and the sign-up
// follows the click (useSignupNudge, §9e). The answer from the API comes
// late — after the connection and the session restore — so the last answer
// is kept on this device as a hint and used until then, and the button
// doesn't change under the visitor on every load. Without a hint (a first
// visit, nearly always) the visitor is taken for logged out; a session found
// later takes the line away.
//
// "No active account" only counts once restoreSession() has answered
// (usePixaAPI's `restored`, which also carries a vault still locked behind its
// PIN); after that the session events keep it current, the way
// useSessionAvatar follows them. `known` says whether `signedOut` is that
// answer yet (true) or still the hint (false).
const SIGNED_IN_HINT_KEY = "pixa_signed_in_hint";

function readSignedOutHint() {
    try { return window.localStorage.getItem(SIGNED_IN_HINT_KEY) !== "1"; } catch (e) { return true; }
}

function writeSignedInHint(signedIn) {
    try { window.localStorage.setItem(SIGNED_IN_HINT_KEY, signedIn ? "1" : "0"); } catch (e) { /* private mode */ }
}

const SIGN_IN_EVENTS = Object.freeze(["session_created", "session_restored", "session_resumed", "account_switched", "pin_unlocked"]);

function useSignedOut(apiRef, apiReady, restored) {
    const [signedOut, setSignedOut] = useState(readSignedOutHint);
    const [known, setKnown] = useState(false);

    useEffect(() => {
        const api = apiRef.current;
        if (!apiReady || !restored || !api?.eventEmitter) {
            setKnown(false); // a new connection answers again
            return undefined;
        }

        let cancelled = false;
        let token = 0; // retires a lookup overtaken by a newer session event

        const settle = (out) => {
            if (cancelled) return;
            writeSignedInHint(!out);
            setSignedOut(out);
            setKnown(true);
        };
        const check = async (known) => {
            const mine = ++token;
            let account = known || null;
            if (!account && typeof api.getActiveAccount === "function") {
                try { account = await api.getActiveAccount(); } catch (e) { account = null; }
            }
            if (cancelled || mine !== token) return;
            settle(!account);
        };
        const onSignedIn = () => { token += 1; settle(false); };
        // Another account may still be active after one session ends.
        // (`switching`: one takes over at once — its account_switched follows.)
        const onEnded = (data) => { if (!(data && data.switching)) check(null); };

        SIGN_IN_EVENTS.forEach((ev) => api.eventEmitter.on(ev, onSignedIn));
        api.eventEmitter.on("session_ended", onEnded);
        check(restored.account);

        return () => {
            cancelled = true;
            SIGN_IN_EVENTS.forEach((ev) => api.eventEmitter.off(ev, onSignedIn));
            api.eventEmitter.off("session_ended", onEnded);
        };
        // `restored` is that of the instance: a new one comes with its own, a
        // move to another node (apiGeneration) keeps both.
    }, [apiRef, apiReady, restored]);

    return { signedOut, known };
}

// ═════════════════════════════════════════════════════════════════════════════
// §9e — useSignupNudge: the sign-up, 30 s after a logged-out Browse (desktop)
// ═════════════════════════════════════════════════════════════════════════════
// The landing page's Browse button, clicked logged out on a desktop, enters
// the feed at once and arms this nudge (Home dispatches SIGNUP_NUDGE; phones
// and tablets never arm it — there the button only browses). Thirty seconds
// later the sign-up opens, through the address like every other way in
// (+signup), as long as the visitor is still logged out and not logging in:
//
//   - logged in meanwhile, or found logged in once the session check
//     answers: dropped;
//   - the log-in or the sign-up opened meanwhile (by the visitor, from the
//     menu or a link): dropped — they have chosen already;
//   - due while something else is up (another overlay or dialog, an open
//     post, the search, the first-visit tour, the drawer, the landing page)
//     or while the session check hasn't answered yet: it waits for the first
//     clear moment rather than covering what the visitor is doing.
//
// Once per page load: fired or dropped, it never comes back — a second
// Browse (back on the landing page, Browse again) doesn't re-arm it.
const SIGNUP_NUDGE_DELAY_MS = 30000;

function useSignupNudge({ signedOut, sessionKnown, meta, busy, openMeta }) {
    const [armed, setArmed] = useState(false);
    const [due, setDue] = useState(false);
    const armedRef = useRef(false);
    const doneRef = useRef(false); // fired or dropped

    const arm = useCallback(() => {
        if (armedRef.current || doneRef.current) return;
        armedRef.current = true;
        setArmed(true);
    }, []);

    useEffect(() => {
        if (!armed) return undefined;
        const timer = setTimeout(() => setDue(true), SIGNUP_NUDGE_DELAY_MS);
        return () => clearTimeout(timer);
    }, [armed]);

    // Dropped: the visitor went for the log-in or the sign-up themselves, or
    // is logged in.
    useEffect(() => {
        if (!armed || doneRef.current) return;
        if (meta && (meta.kind === "login" || meta.kind === "signup")) doneRef.current = true;
        else if (sessionKnown && !signedOut) doneRef.current = true;
    }, [armed, meta, sessionKnown, signedOut]);

    // Due: at the first clear moment, still logged out — the sign-up.
    useEffect(() => {
        if (!due || doneRef.current) return;
        if (!sessionKnown || busy) return; // waits
        doneRef.current = true;
        if (signedOut) openMeta({ kind: "signup" });
    }, [due, sessionKnown, signedOut, busy, openMeta]);

    return arm;
}

// ═════════════════════════════════════════════════════════════════════════════
// §9f — useShareArtwork: "share your creation" after an artwork is published
// ═════════════════════════════════════════════════════════════════════════════
// ARTWORK_PUBLISHED — dispatched by NewPost the moment the post's broadcast
// succeeds — starts the share image at once: the artwork rendered with the
// viewer's renderer and stamped with the watermark band, as PostDialog's
// download makes it (utils/shareArtworkRender, fetched then). The publish
// animation plays meanwhile; SHARE_DIALOG_DELAY_MS after it has ended, the
// dialog opens on the image — or, while it is still being made, on a
// skeleton of its exact shape. The timing is utils/shareArtwork's
// createShareFlow:
//
//   - the render's main-thread half (watermark, encode) waits for the
//     animation to end, so the two never compete for frames — the render
//     pool's part runs in its workers right away;
//   - a publication reported just after an animation ended still pairs
//     with it (the two events come from different places);
//   - one whose animation never ends is let go after a minute, image and
//     all — a later animation doesn't open it;
//   - once due, the dialog waits for a clear moment rather than open on top
//     of something: `busy` (Index's own dialogs and overlays, an open post,
//     the tour…), and any other dialog on screen — the pages own some, the
//     editor among them (otherDialogShown).
//
// The image is held as an object URL until the dialog has closed.
//
// The event's data: { author, permlink, category, tags, title, image,
// width?, height?, created? } — `image` the artwork's ImageData (NewPost
// sends the pixels it has just encoded into the post) or the image put on
// chain (a data URL, or bare base64); `category` the post's parent permlink
// (its first tag).
const SHARE_DIALOG_DELAY_MS = 3000;
// Due but held back by a dialog Index doesn't own: how often to look again.
const SHARE_RECHECK_MS = 400;

// A modal dialog or drawer on screen other than the share dialog. The
// pages' dialogs (the editor, their confirmations…) are known to the DOM
// only: MUI's classes, or — whatever the class names — a dialog inside a
// modal's presentation layer. Closed-but-kept-mounted ones are
// visibility:hidden; inside a hidden page, they have no box.
const OTHER_DIALOGS = '.MuiDialog-root, .MuiDrawer-modal, [role="presentation"] [role="dialog"]';
function otherDialogShown() {
    if (typeof document === "undefined") return false;
    const found = document.querySelectorAll(OTHER_DIALOGS);
    for (let i = 0; i < found.length; i++) {
        const el = found[i];
        if (el.closest("[data-share-artwork]")) continue;
        if (el.getClientRects().length && window.getComputedStyle(el).visibility !== "hidden") return true;
    }
    return false;
}

function useShareArtwork(settingsRef, busy) {
    const [share, setShare] = useState(null);     // { post, image } — image: a shareArtworkRender snapshot
    const [due, setDue] = useState(false);        // the delay has run out: open at the first clear moment
    const [recheck, setRecheck] = useState(0);
    const [open, setOpen] = useState(false);
    const [mounted, setMounted] = useState(false);
    const jobRef = useRef(null);                  // the render in flight: { post, size, cancel }
    const shownRef = useRef(null);                // the job the dialog opened on
    const flowRef = useRef(null);
    if (flowRef.current === null) {
        flowRef.current = createShareFlow({
            delayMs: SHARE_DIALOG_DELAY_MS,
            onDue: () => setDue(true),
            // No animation came to an end for it: let it go, image and all.
            onDrop: () => {
                const job = jobRef.current;
                jobRef.current = null;
                if (job && job.cancel) job.cancel();
                setDue(false);
                setShare(null);
            },
        });
    }

    // Drop the render — and the object URL it holds.
    const stop = useCallback(() => {
        const job = jobRef.current;
        jobRef.current = null;
        if (job && job.cancel) job.cancel();
    }, []);

    // `size`: the artwork's size as far as known, for the skeleton.
    const render = useCallback((post, holdUntil, size) => {
        stop();
        const job = { post, size: size || { width: post.width | 0, height: post.height | 0 }, cancel: null };
        jobRef.current = job;
        const settings = settingsRef.current || {};
        const preparing = { status: "preparing", width: job.size.width, height: job.size.height };
        setShare({ post, image: preparing });
        loadShareArtworkRender().then((mod) => {
            if (jobRef.current !== job) return;
            job.cancel = mod.startShareImage({ ...post, width: job.size.width, height: job.size.height }, {
                renderer: settings._renderer,
                mode: settings._mode,
                format: settings._format,
                holdUntil,
            }, (image) => {
                if (jobRef.current !== job) return;
                if (image.width && image.height) job.size = { width: image.width, height: image.height };
                setShare({ post, image });
            }).cancel;
        }).catch(() => {
            if (jobRef.current === job) setShare({ post, image: { ...preparing, status: "failed" } });
        });
        return job;
    }, [settingsRef, stop]);

    // ARTWORK_PUBLISHED.
    const begin = useCallback((post) => {
        if (!post || !post.author || !post.permlink || !post.image) return;
        setDue(false);
        setOpen(false); // a share dialog still up makes way for the new artwork
        render(post, flowRef.current.published());
        loadShareArtworkDialog().catch(() => {}); // warmed during the animation
    }, [render]);

    // The publish animation has played to its end (PublishLogoLoader's onDone).
    const animationEnded = useCallback(() => flowRef.current.animationEnded(), []);

    useEffect(() => {
        if (!due || busy) return undefined;
        if (otherDialogShown()) {
            const timer = setTimeout(() => setRecheck((n) => n + 1), SHARE_RECHECK_MS);
            return () => clearTimeout(timer);
        }
        setDue(false);
        flowRef.current.settled();
        if (!jobRef.current) return undefined;
        shownRef.current = jobRef.current;
        setMounted(true);
        setOpen(true);
        return undefined;
    }, [due, busy, recheck]);

    const close = useCallback(() => setOpen(false), []);
    // After the closing transition: the image can go — unless a newer
    // publication has taken over meanwhile.
    const exited = useCallback(() => {
        const shown = shownRef.current;
        shownRef.current = null;
        if (shown && jobRef.current === shown) {
            stop();
            setShare(null);
        }
    }, [stop]);
    // "Try again" after a failed render — no animation to wait for any more.
    const retry = useCallback(() => {
        const job = jobRef.current;
        if (!job) return;
        const next = render(job.post, null, job.size);
        if (shownRef.current === job) shownRef.current = next;
    }, [render]);

    useEffect(() => () => {
        flowRef.current.dispose();
        stop();
    }, [stop]);

    return useMemo(() => ({ share, open, mounted, begin, animationEnded, close, exited, retry }),
        [share, open, mounted, begin, animationEnded, close, exited, retry]);
}

// ═════════════════════════════════════════════════════════════════════════════
// §9g — useNodeFailover: an endpoint that stops answering is swapped in memory
// ═════════════════════════════════════════════════════════════════════════════
// The configured endpoint is what settings say (or the boot hint before they
// are known). When it stops answering — usePixaAPI reports it from the
// proxy's `node_unreachable` event, or the look further down finds out —
// every other DEFAULT_NODES entry is probed with a real JSON-RPC call
// (utils/settings pick_fastest_working_node) and the fastest WORKING one
// becomes the fallback: a snackbar says so, and usePixaAPI moves its
// instance there because the URL it is given changes.
//
// The fallback lives here, in React state, and nowhere else. Nothing is
// written to the settings store: a reload tries the configured endpoint
// again, and the Settings dialog shows the configured node as "unreachable,
// temporarily connected to <fallback>" with two ways out — "Keep this node"
// (the dialog persists the fallback as the configured node through its
// normal write path, so configured === fallback and no reconnect happens)
// and "Retry configured node" (`retry` below). A node picked in the dialog
// — any node — changes the configured URL, which clears the fallback.
//
// A node that stopped answering is left alone for a minute, unless no other
// node is left. One failover at a time; a report while one is running is
// dropped (the app is leaving that node anyway).
//
// The connection doesn't notice everything. A node that isn't upgraded for a
// hardfork stops there but keeps answering, and a request to a node that is
// off is repeated by dpixa without an end, so no failure is ever reported.
// So the node is looked at from here too (utils/settings node_state): soon
// after each connection, every two minutes while the page is visible, and
// when the page becomes visible again. One that has stopped following the
// chain is swapped, and so is one that doesn't answer twice in a row. If the
// user never picked a node that has stopped, the saved endpoint moves too.
const FAILED_NODE_REST_MS = 60 * 1000;
const NODE_FIRST_LOOK_MS = 1500;
const NODE_LOOK_EVERY_MS = 2 * 60 * 1000;
const NODE_LOOK_AGAIN_MS = 30 * 1000;
const NODE_SEARCH_NOTICE_MS = 1500;
const NODE_SECOND_LOOK_MS = 3 * 1000; // at a node that didn't answer the first one

function useNodeFailover(configuredNodeUrl, showSnackbar) {
    const [fallbackNode, setFallbackNode] = useState(null); // { url, from, latencyMs, reason }
    const failedNodesRef = useRef(new Map()); // url → when it stopped answering
    const busyRef = useRef(false);
    // Moves when the user decides (another node, "Retry"): a switch that was
    // on its way then is no longer wanted.
    const turnRef = useRef(0);
    const configuredRef = useRef(configuredNodeUrl);
    configuredRef.current = configuredNodeUrl;
    const showSnackbarRef = useRef(showSnackbar);
    showSnackbarRef.current = showSnackbar;

    // The configured endpoint moved (a pick in the dialog, "Keep this node",
    // settings hydrating): the fallback belonged to the previous one.
    useEffect(() => {
        turnRef.current++;
        setFallbackNode(null);
        failedNodesRef.current = new Map();
    }, [configuredNodeUrl]);

    // `answers`: the node still answers, but no longer follows the chain.
    const leaveNode = useCallback(async (url, reason, answers) => {
        if (busyRef.current) return;
        busyRef.current = true;
        try {
            const left = api.normalize_node_url(url) || url;
            const configured = configuredRef.current;
            const turn = turnRef.current;
            const outdated = () => turnRef.current !== turn || configuredRef.current !== configured;
            const now = Date.now();
            let notice = 0;
            if (!answers) {
                failedNodesRef.current.set(left, now);
                // Mostly the answer is there before anybody could read this.
                notice = setTimeout(() => showSnackbarRef.current(
                    t("components.index.endpoint_unreachable_searching", { url: left }),
                    3500
                ), NODE_SEARCH_NOTICE_MS);
            }
            const failed = Array.from(failedNodesRef.current)
                .filter(([, at]) => now - at < FAILED_NODE_REST_MS)
                .map(([failedUrl]) => failedUrl);

            const best = await api.pick_fastest_working_node(left, { failed, answers });
            clearTimeout(notice);
            if (outdated()) return;
            if (!best) {
                if (!answers) showSnackbarRef.current(t("components.index.no_endpoint_reachable"), 6000);
                return;
            }
            // It answers again: the line was down, not the node.
            if (api.same_node_url(best.url, left)) {
                failedNodesRef.current.delete(left);
                return;
            }
            // Same node as configured (the configured one came back while we
            // probed): nothing to fall back to, just reconnect to it.
            if (api.same_node_url(best.url, configured)) {
                setFallbackNode(null);
                return;
            }
            if (answers && api.same_node_url(left, configured)) {
                const replaced = await api.replace_stopped_node(configured, best.url);
                if (replaced || outdated()) return;
            }
            setFallbackNode({
                url: best.url,
                from: configured,
                latencyMs: best.latencyMs,
                reason: reason || null,
                since: Date.now(),
            });
            showSnackbarRef.current(
                t("components.index.switched_to_fallback_endpoint", { url: best.url, ms: best.latencyMs }),
                6000
            );
        } finally {
            busyRef.current = false;
        }
    }, []);
    const onNodeUnreachable = useCallback((url, reason) => leaveNode(url, reason, false), [leaveNode]);

    const connectedUrl = (fallbackNode && fallbackNode.url) || configuredNodeUrl;
    useEffect(() => {
        let live = true;
        let looking = false;
        let cutOff = false; // the page was hidden while the node was asked
        let timer = 0;
        let silent = 0;
        let clearedAt = 0; // when the node was last seen following the chain
        const look = async () => {
            clearTimeout(timer);
            if (looking || document.hidden) return; // onVisibility takes it up again
            looking = true;
            cutOff = false;
            const seen = await api.node_state(connectedUrl).catch(() => "unknown");
            const state = cutOff && seen === "silent" ? "unknown" : seen;
            silent = state === "silent" ? silent + 1 : 0;
            if (live && state === "behind") await leaveNode(connectedUrl, "behind", true);
            if (live && silent === 2) await leaveNode(connectedUrl, "no answer", false);
            looking = false;
            if (!live) return;
            if (state === "follows") clearedAt = Date.now();
            timer = setTimeout(look, silent === 1 ? NODE_SECOND_LOOK_MS
                : state === "follows" || silent > 1 ? NODE_LOOK_EVERY_MS : NODE_LOOK_AGAIN_MS);
            if (silent > 1) silent = 0;
        };
        const onVisibility = () => {
            // A phone that was locked: no answer then says nothing about the node.
            silent = 0;
            cutOff = true;
            if (Date.now() - clearedAt > NODE_LOOK_AGAIN_MS) look();
        };
        timer = setTimeout(look, NODE_FIRST_LOOK_MS);
        document.addEventListener("visibilitychange", onVisibility);
        return () => {
            live = false;
            clearTimeout(timer);
            document.removeEventListener("visibilitychange", onVisibility);
        };
    }, [connectedUrl, leaveNode]);

    // "Retry configured node" (Settings dialog): drop the fallback so
    // usePixaAPI reconnects to the configured endpoint. If it is still down,
    // the watch reports it again and the failover runs again.
    const retry = useCallback(() => {
        turnRef.current++;
        failedNodesRef.current = new Map();
        setFallbackNode(null);
    }, []);

    return { fallbackNode, onNodeUnreachable, retry };
}

// ═════════════════════════════════════════════════════════════════════════════
// §10 — Memoized sub-components with comparison functions
// ═════════════════════════════════════════════════════════════════════════════

// ── Wordmark ──────────────────────────────────────────────────────────────────

const Wordmark = React.memo(
    ({ classes, onGoHome }) => {
        useLanguage();
        return (
            <React.Fragment>
                <Fade in timeout={400}>
                    <img onClick={onGoHome} className={classes.toolbarImage} src={pixaLogoWhite} />
                </Fade>
                <span className={classes.toolbarTitleWrapper} onClick={onGoHome}>
                <Fade in timeout={600}>
                    <span className={classes.toolbarTitle}>PIXAGRAM</span>
                </Fade>
                <Fade in timeout={700}>
                    <span className={classes.toolbarSubtitle}>{t("components.index.omnibus_carpe_diem_aeternum_crea")}</span>
                </Fade>
            </span>
            </React.Fragment>
        );
    },
    (prev, next) => prev.classes === next.classes && prev.onGoHome === next.onGoHome,
);

// ── SearchResults: components/search/SearchResults (rendered by SearchBar) ────

// ── ToolbarMenuButton ────────────────────────────────────────────────────────
// The drawer opener of the compact layout (styles.toolbarMenu hides it on
// desktop). Logged in with a profile image: that image, icon-sized, in the
// hamburger's place — the same button, class, position and tour anchor.
// Logged out, no profile image yet, or the image failing to load: the
// hamburger. The image is chain data and goes through <Avatar src>, the way
// the drawer's own friend and portal tiles show theirs. MUI's own load-error
// fallback renders the children — the hamburger again, on the transparent
// background styles.toolbarMenuAvatar gives that state — and imgProps.onError
// covers the <img> path too, so a dead URL can never leave a broken image.
const ToolbarMenuButton = React.memo(
    ({ classes, avatar, onClick }) => {
        const [failed, setFailed] = useState(null); // the src that failed to load, if any
        const onError = useCallback(() => setFailed(avatar), [avatar]);
        const imgProps = useMemo(() => ({ onError }), [onError]);
        const showImage = !!avatar && failed !== avatar;
        return (
            <Fade in timeout={200}>
                <IconButton
                    className={showImage ? classes.toolbarMenu + " " + classes.toolbarMenuHasAvatar : classes.toolbarMenu}
                    onClick={onClick}
                    data-tour="nav-menu-button"
                >
                    {showImage ? (
                        <Avatar src={avatar} imgProps={imgProps} className={classes.toolbarMenuAvatar}>
                            <MenuIcon />
                        </Avatar>
                    ) : <MenuIcon />}
                </IconButton>
            </Fade>
        );
    },
    (prev, next) =>
        prev.avatar === next.avatar &&
        prev.onClick === next.onClick &&
        prev.classes === next.classes,
);

// (useToolbarLabelsFit is gone, with the icon-only styles it switched. It
// decided whether the toolbar's secondary buttons kept their labels beside
// the Apps button; the last labelled one, Portals, has left the toolbar, and
// the Settings icon that remains has no label to fit.)

// ── ToolbarComponent ─────────────────────────────────────────────────────────

const ToolbarComponent = React.memo(
    ({
         classes, compact, wordmark, menuAvatar,
         searchOpen, searchInputText, searchBarPlaceholder,
         searchResults, history,
         searchControls,
         onOpenMenuDrawer, onResetSearch, onSearchChange,
         onGoHome, onGoToUsername, onGoToTag, onGoToCommunity, onGoToArtwork,
         onSetTagNavigation,
         onApps, onSettings, onToolbarMenu,
     }) => {
        useLanguage();
        return (
            <div className={classes.toolbar}>
                <ToolbarMenuButton classes={classes} avatar={menuAvatar} onClick={onOpenMenuDrawer} />
                {compact ? null : wordmark}
                <SearchBar
                    open={searchOpen}
                    value={searchInputText}
                    placeholder={searchBarPlaceholder}
                    onChange={onSearchChange}
                    onReset={onResetSearch}
                    onGoHome={onGoHome}
                    results={searchResults}
                    history={history}
                    onGoToUsername={onGoToUsername}
                    onGoToTag={onGoToTag}
                    onGoToCommunity={onGoToCommunity}
                    onGoToArtwork={onGoToArtwork}
                    onSetTagNavigation={onSetTagNavigation}
                    controls={searchControls}
                />
                {/* Apps: opens the apps dialog (AppsDialog) — the
                    ecosystem's apps, games and exchanges. Labelled with the
                    dialog's own title, so the two read the same in every
                    locale. It took the Trade button's place and look: the
                    toolbar's one filled pill, with a white shine crossing it
                    every few seconds. */}
                <Button className={classes.toolbarAppsButton} onClick={onApps}>
                    <AppsIcon className={classes.toolbarAppsIcon} />
                    <span>{t("components.apps_dialog.title", {TUC: true})}</span>
                </Button>
                <div className={classes.toolbarMenuButtons}>
                    {/* Settings is all that is left here. Ask Help,
                        Governance and Info are the first three rows of "Help
                        & info", the last section of the left menu (MenuContent
                        — AskHelpTile, GovernanceTile, InfoTile). Portals is
                        gone too: the portal directory (+portals, §8e) opens
                        from that menu's "See all portals" row, and from the
                        ⋮ menu on the compact layout. */}
                    <Fade in timeout={500}>
                        <Tooltip title={t("components.index.open_the_settings_panel")}>
                            <IconButton
                                className={classes.toolbarSettingsButton}
                                onClick={onSettings}
                                data-tour="nav-settings"
                            >
                                <SettingsIcon />
                            </IconButton>
                        </Tooltip>
                    </Fade>
                </div>
                <Fade in timeout={900}>
                    <IconButton className={classes.toolbarMenuVert} onClick={onToolbarMenu} data-tour="nav-more">
                        <MoreVertIcon />
                    </IconButton>
                </Fade>
            </div>
        );
    },
    (prev, next) =>
        prev.compact === next.compact &&
        prev.menuAvatar === next.menuAvatar &&
        prev.searchOpen === next.searchOpen &&
        prev.searchInputText === next.searchInputText &&
        prev.searchBarPlaceholder === next.searchBarPlaceholder &&
        prev.searchResults === next.searchResults &&
        // wordmark and history are rendered here (or passed straight into
        // SearchBar) and CAN change identity: history (the memoized history
        // dropdown) is rebuilt whenever historyTags change. Omitting them let
        // the toolbar bail out of a re-render and feed a stale `history` down
        // to the dropdown — whose own comparator never gets a chance to run.
        // The search-bar anchor now lives inside SearchBar. All the on*
        // callbacks and searchControls (useSearch's memoized filter API) are
        // stable (useCallback with ref-backed deps), so they're deliberately
        // left out: comparing them would only add work, never catch a real
        // change.
        prev.wordmark === next.wordmark &&
        prev.history === next.history &&
        prev.classes === next.classes,
);

// ── MenuLeftComponent ────────────────────────────────────────────────────────

const MenuLeftComponent = React.memo(
    ({ classes, closedMenuAds, pixaAPI }) => (
        <div className={classes.menuLeft} data-tour="nav-menu">
            <Fade in timeout={1200}>
                <MenuContent closed_menu_ads={closedMenuAds} pixaAPI={pixaAPI} />
            </Fade>
        </div>
    ),
    (prev, next) =>
        prev.closedMenuAds === next.closedMenuAds &&
        prev.pixaAPI === next.pixaAPI &&
        prev.classes === next.classes,
);

// ── ContentComponent ─────────────────────────────────────────────────────────
// Settings, pathname, and api are injected via cloneElement into the page
// component (the child inside the Suspense wrapper) on every render, so
// changes propagate through normal React re-rendering — no async import /
// page-rebuild needed.
//
// pathname is injected here (rather than only baked into the page element at
// setPageComponent time) so the two overlay paths in `navigate` that
// intentionally skip remounting the host page still feed a fresh pathname
// down to the page on every URL change.
//
// api is injected from `apiRef.current` (the live ref shared with usePixaAPI)
// rather than only baked at setPageComponent time, because the PixaProxyAPI
// instance is constructed asynchronously: on cold-entry to a deep URL,
// setPageComponent runs in the same effect tick that kicks off the proxy
// API's dynamic import, so apiRef.current is still null when the page
// element is created. Index's apiReady-rebuild then dispatches a fresh
// element with the now-non-null api — but in practice that path can race
// or skip a render under React batching, leaving the mounted page with a
// stale `api=null` prop. Reading `apiRef.current` at every cloneElement
// render bypasses all of that: pages always see the latest api as soon as
// the host re-renders for any reason (apiReady flip, settings load, URL
// change). apiReady is in the dep array so a readiness flip alone forces
// a re-render even when nothing else moves.

// `renderNonce` is accepted but never read. Its only job is to be different on
// every settings/language update so React.memo()'s shallow compare cannot swallow the
// re-render — `settings` keeps a stable identity by design, so without this a
// settings change could leave the page painted with the previous values.
// `apiGeneration` is the key of the content wrapper. It only moves when a
// node switch has connected (see usePixaAPI), and a new key remounts the
// page: Feed/Profile/Community fetch through `this.props.api` when they
// mount, so this is what makes the freshly-chosen endpoint the one every
// request actually goes to — a changed `api` prop on an already-mounted page
// would leave its loaded data and pending pagination on the retired instance.
const ContentComponent = React.memo(
    ({ classes, pageElement, settings, pathname, apiRef, apiReady, apiGeneration, renderNonce }) => {
        useLanguage();
        if (!pageElement) {
            return <div className={classes.content} style={{ background: "#1a1a1a" }} />;
        }
        // pageElement is <Suspense><Feed .../></Suspense> — clone the inner
        // child with fresh settings + pathname + api, then wrap it back in
        // the Suspense.
        const inner = pageElement.props?.children;
        if (inner) {
            const overrides = {};
            if (settings) overrides.settings = settings;
            if (pathname) overrides.pathname = pathname;
            const liveApi = apiRef?.current;
            if (liveApi) overrides.api = liveApi;
            const updated = Object.keys(overrides).length
                ? React.cloneElement(inner, overrides)
                : inner;
            return (
                <div key={apiGeneration} className={classes.content} style={{ background: "#1a1a1a" }}>
                    {React.cloneElement(pageElement, null, updated)}
                </div>
            );
        }
        return (
            <div key={apiGeneration} className={classes.content} style={{ background: "#1a1a1a" }}>
                {pageElement}
            </div>
        );
    },
    (prev, next) =>
        prev.pageElement === next.pageElement &&
        prev.classes === next.classes &&
        prev.settings === next.settings &&
        prev.pathname === next.pathname &&
        prev.apiRef === next.apiRef &&
        prev.apiReady === next.apiReady &&
        prev.apiGeneration === next.apiGeneration,
);

// ── DialogSlot: renders exactly one dialog (or nothing) ──────────────────────

const DialogSlot = React.memo(
    ({ dialog }) => {
        useLanguage();
        if (!dialog.Component) return null;
        const { Component, props } = dialog;
        return (
            <Suspense fallback={DIALOG_FALLBACK}>
                <Component {...props} />
            </Suspense>
        );
    },
    (prev, next) =>
        prev.dialog.name === next.dialog.name &&
        prev.dialog.Component === next.dialog.Component &&
        prev.dialog.props === next.dialog.props,
);

// ── DrawerSlot: compact-only SwipeableDrawer, isolated from the main tree ────
// Renders nothing when not compact, so desktop users pay zero cost for it.
// Memoized so toolbar/search/page churn doesn't re-render the drawer subtree —
// the drawer only updates when its own props (open state, ads flag, api) move.
// CSS `contain: layout style` is applied via styles.drawerPaper to stop
// drawer-internal layout changes from invalidating the host page.
const DRAWER_CLASSES_CACHE = new WeakMap();
function getDrawerClasses(classes) {
    let entry = DRAWER_CLASSES_CACHE.get(classes);
    if (!entry) {
        entry = { root: classes.swipeableDrawer, paper: classes.drawerPaper };
        DRAWER_CLASSES_CACHE.set(classes, entry);
    }
    return entry;
}

const DrawerSlot = React.memo(
    ({ compact, classes, wordmark, drawerOpen, onOpen, onClose, closedMenuAds, pixaAPI }) => {
        useLanguage();
        if (!compact) return null;
        return (
            <SwipeableDrawer
                disablePortal={false}
                keepMounted={true}
                transitionDuration={DRAWER_TRANSITION}
                anchor="left"
                classes={getDrawerClasses(classes)}
                open={drawerOpen}
                onOpen={onOpen}
                onClose={onClose}
            >
                {/* The logo and wordmark are no longer a block of the
                    drawer's own above the menu: the menu is handed them
                    (`wordmark`) and places them at its top, where — logged
                    in — they fold away after its header has, as it scrolls
                    (MenuContent, "Collapsing header"). */}
                {/* inDrawer disables the menu's horizontal panel swiping so
                    it can't fight the SwipeableDrawer's own swipe gesture;
                    the desktop MenuLeft instance keeps swiping enabled. */}
                <MenuContent closed_menu_ads={closedMenuAds} pixaAPI={pixaAPI} inDrawer wordmark={wordmark} />
            </SwipeableDrawer>
        );
    },
    (prev, next) =>
        prev.compact === next.compact &&
        prev.drawerOpen === next.drawerOpen &&
        prev.closedMenuAds === next.closedMenuAds &&
        prev.pixaAPI === next.pixaAPI &&
        prev.wordmark === next.wordmark &&
        prev.classes === next.classes,
);

// ── RootAnimationOverlay: the home→app fade overlay ──────────────────────────
// Mounted only while its one-shot fade is actually playing. It used to be a
// PERMANENT sibling of the tree: a display:none div on home, and — on app
// pages — the 200%×200% fixed gradient div left in the DOM forever after its
// 750ms animation (opacity 0, but still a composited will-change layer). That
// also made the "home→app" fade play on COLD entries straight into feed /
// profile / community, where there is no home to fade from. Now:
//   - home, and cold app entries: nothing is mounted at all;
//   - a real home→app flip mounts the animating div IN THE SAME COMMIT that
//     swaps the shells (transition is detected during render via refs — an
//     effect would mount it a frame late and flash the naked app first);
//   - animationend unmounts it, releasing the compositor layer, with a timer
//     safety net in case the event never fires (hidden-tab throttling edges).
const RootAnimationOverlay = React.memo(
    ({ classes, isHome }) => {
        const wasHomeRef = useRef(isHome);
        const playingRef = useRef(false);
        const [, forceRender] = useReducer((n) => n + 1, 0);
        if (wasHomeRef.current !== isHome) {
            wasHomeRef.current = isHome;
            // home→app starts the fade; app→home kills any in-flight one.
            playingRef.current = !isHome;
        }
        const stop = useCallback(() => {
            if (!playingRef.current) return;
            playingRef.current = false;
            forceRender();
        }, []);
        useEffect(() => {
            if (!playingRef.current) return;
            const t = setTimeout(stop, 1500); // 750ms anim + 5ms delay, doubled
            return () => clearTimeout(t);
        });
        if (!playingRef.current) return null;
        return <div className={classes.rootAnimation} onAnimationEnd={stop} />;
    },
    (prev, next) => prev.isHome === next.isHome && prev.classes === next.classes,
);

// ── LandingLayer: the landing page, and its dissolve into the app ────────────
// On home the layer has no box of its own (display: contents) and simply
// renders the landing. On the home→app flip — the very commit that mounts the
// app shell — it keeps the landing mounted for one more beat, ON TOP of the
// shell, hands it `departing` (Home stops its own loops and passes the strip's
// drift to the compositor) and dissolves it with an opacity/scale animation,
// under RootAnimationOverlay's rainbow. Both run on the compositor, so the
// app's first render can hold the main thread without the exit stuttering.
// Before, Home unmounted in the flip commit itself — a frame or two after the
// click when the page chunk is warm, long before its 200 ms canvas fade could
// play — so the page simply cut to the app.
//
// Unmounted on animationend, with a timer safety net like the rainbow's.
// Every arrival on home is its own visit (the wrapper's key): coming back
// while the previous landing is still dissolving drops it and mounts a fresh
// one, rather than reviving a page that has already stopped its loops.
const LANDING_EXIT_MS = 460;

function withDeparting(element) {
    const inner = element?.props?.children;
    if (!inner) return element;
    return React.cloneElement(element, null, React.cloneElement(inner, { departing: true }));
}

const LandingLayer = React.memo(
    ({ classes, element }) => {
        const lastRef = useRef(null);      // the landing element last shown
        const departingRef = useRef(null); // its `departing` clone, while dissolving
        const visitRef = useRef(0);
        const [, forceRender] = useReducer((n) => n + 1, 0);

        // Detected during render, like RootAnimationOverlay: the dissolving
        // landing must be in the SAME commit as the shell, or the naked app
        // flashes for a frame first.
        if (element) {
            if (!lastRef.current || departingRef.current) visitRef.current++;
            lastRef.current = element;
            departingRef.current = null;
        } else if (lastRef.current && !departingRef.current) {
            departingRef.current = withDeparting(lastRef.current);
        }
        const departing = departingRef.current;

        const finish = useCallback(() => {
            if (!departingRef.current) return;
            departingRef.current = null;
            lastRef.current = null;
            forceRender();
        }, []);

        // animationend bubbles, and the landing is full of animations of its
        // own (tile reveals, ripples) — only the layer's own end counts.
        const onAnimationEnd = useCallback((e) => {
            if (e.target === e.currentTarget) finish();
        }, [finish]);

        useEffect(() => {
            if (!departing) return undefined;
            const t = setTimeout(finish, LANDING_EXIT_MS * 2 + 200);
            return () => clearTimeout(t);
        }, [departing, finish]);

        if (element) {
            return (
                <div key={visitRef.current} className={classes.landingLayer}>
                    {element}
                </div>
            );
        }
        if (!departing) return null;
        return (
            <div
                key={visitRef.current}
                className={classes.landingDeparting}
                onAnimationEnd={onAnimationEnd}
                aria-hidden="true"
            >
                {departing}
            </div>
        );
    },
    (prev, next) => prev.element === next.element && prev.classes === next.classes,
);

// ── SnackbarComponent ────────────────────────────────────────────────────────

const SnackbarComponent = React.memo(
    ({ classes, open, message, duration, onClose }) => { useLanguage(); return (
        <Portal container={document}>
            <Snackbar
                key={message}
                TransitionComponent={Slide}
                TransitionProps={SNACKBAR_TRANSITION_PROPS}
                className={classes.snackbar}
                style={SNACKBAR_STYLE}
                open={open}
                anchorOrigin={SNACKBAR_ANCHOR}
                message={<span style={{ color: "#000" }}>{message}</span>}
                action={
                    <IconButton size="small" aria-label={t("words.close")} color="inherit" onClick={onClose}>
                        <CloseIcon fontSize="small" />
                    </IconButton>
                }
                autoHideDuration={duration}
                onClose={onClose}
            />
        </Portal>
    ); },
    (prev, next) =>
        prev.open === next.open &&
        prev.message === next.message &&
        prev.duration === next.duration,
);

// ═════════════════════════════════════════════════════════════════════════════
// §11 — Styles
// ═════════════════════════════════════════════════════════════════════════════

const styles = (theme) => {
    // Search-bar styles moved to components/search/styles.js (SearchBar owns them).
    const buttonTransition = `225ms ${EASE}`;

    return {
        // The app shell is pinned to the viewport itself. Its layout
        // containment makes it the containing block of every position:fixed
        // descendant (the pages' CREATE buttons included), so wherever this
        // box ends, they end. It used to be height: 100% of #app, which a
        // min-height: 100dvh floor could stretch past the screen — on Brave,
        // whose dvh ignores its bottom toolbar, by the toolbar's height,
        // leaving the CREATE button half under it. A fixed box with all four
        // insets at 0 is exactly the area the browser keeps clear of its own
        // toolbars (the same box every MUI dialog fills), with no viewport
        // unit involved.
        root: {
            contain: "size style layout",
            overflow: "hidden",
            position: "fixed",
            top: 0,
            right: 0,
            bottom: 0,
            left: 0,
            backgroundColor: theme.palette.primary.dark,
            color: theme.palette.primary.contrastText,
        },
        backdrop: { zIndex: 8 },
        // ── LandingLayer ──
        // At rest: no box of its own, so the landing lays out exactly as when
        // it was rendered bare.
        landingLayer: { display: "contents" },
        // Dissolving over the freshly mounted app: pinned to the viewport,
        // above the shell, just below the rainbow (rootAnimation, z 100), and
        // click-through so the app is live from its first frame. The slight
        // zoom-in follows the rainbow's flight toward the viewer.
        landingDeparting: {
            position: "fixed",
            top: 0,
            right: 0,
            bottom: 0,
            left: 0,
            zIndex: 99,
            overflow: "hidden",
            pointerEvents: "none",
            animationName: "$landing-dissolve",
            animationDuration: `${LANDING_EXIT_MS}ms`,
            animationTimingFunction: EASE,
            // Holds opacity 0 after the last frame, until the unmount lands.
            animationFillMode: "both",
            "@media (prefers-reduced-motion: reduce)": {
                animationName: "$landing-fade",
            },
        },
        "@keyframes landing-dissolve": {
            "0%": { opacity: 1, transform: "scale(1)" },
            "100%": { opacity: 0, transform: "scale(1.04)" },
        },
        "@keyframes landing-fade": {
            "0%": { opacity: 1 },
            "100%": { opacity: 0 },
        },
        rootAnimation: {
            overflow: "hidden",
            animationName: "$fast-slide-index",
            animationTimingFunction: EASE,
            animationDuration: "750ms",
            animationFillMode: "both",
            animationDelay: "5ms",
            left: "35%",
            top: "55%",
            willChange: "transform, opacity",
            "@global": {
                "@keyframes fast-slide-index": {
                    "0%": { opacity: 1, transform: "translate(-25%, -50%) scale(1)" },
                    "100%": { opacity: 0, transform: "translate(-100%, -50%) scale(5)" },
                },
            },
            contain: "paint size style layout",
            backgroundPosition: "0% 0%",
            zIndex: 100,
            position: "fixed",
            pointerEvents: "none",
            touchActions: "none",
            userSelect: "none",
            width: "200%",
            height: "200%",
            backgroundOrigin: "border-box",
            backgroundRepeat: "no-repeat",
            backgroundSize: "125% 150% !important",
            backgroundAttachment: "local !important",
            background:
                "radial-gradient(circle at 70% 70% in hsl shorter hue, transparent, transparent 31%, #f000ff6b 36%, #0095ffdb 42%, #0cffe9ba 46%, #d8ff00b5 50%, #f59300c2 53%, #6f0000c7 57%, transparent 61%)",
        },
        toolbar: {
            userSelect: "none",
            width: "100%",
            height: 96,
            // Layout/style containment: the toolbar is a fixed-height band;
            // internal changes (search open/close, fade-ins, menu-vert) must
            // not invalidate the layout of the menu/content below it.
            contain: "style",
            [theme.breakpoints.down("sm")]: { height: 64 },
        },
        menuLeft: {
            position: "relative",
            userSelect: "none",
            width: 284,
            height: "calc(100% - 96px)",
            // Size+layout+style containment: fixed-size left rail; its content
            // (ads, menu items) re-rendering shouldn't reflow siblings.
            contain: "size layout style",
            [theme.breakpoints.down("sm")]: { display: "none" },
        },
        toolbarImage: {
            margin: "16px 8px 16px 16px",
            width: 72,
            height: 72,
            cursor: "pointer",
            [theme.breakpoints.down("sm")]: { margin: "4px 0px 0px 16px" },
        },
        toolbarMenu: {
            display: "none",
            [theme.breakpoints.down("sm")]: {
                left: 6, top: 6, position: "absolute", display: "inherit",
            },
        },
        // The profile image standing in for the hamburger (compact, logged
        // in): icon-sized, so with the tighter padding below the button keeps
        // the hamburger's 48px footprint and position. Rounded square like
        // every other avatar tile of the app.
        toolbarMenuAvatar: {
            width: 40, height: 40, borderRadius: 12,
            // MUI's image-failed fallback (children = the hamburger) would
            // sit in a grey box; make that state read as the plain icon.
            "&.MuiAvatar-colorDefault": { backgroundColor: "transparent", color: "inherit" },
        },
        toolbarMenuHasAvatar: { padding: 8 },
        toolbarMenuVert: {
            display: "none",
            [theme.breakpoints.down("sm")]: {
                display: "inherit !important", position: "absolute", right: 8, top: 8,
            },
        },
        toolbarMenuButtons: {
            position: "absolute",
            display: "relative",
            right: 24,
            top: 24,
            [theme.breakpoints.down("sm")]: { display: "none" },
        },
        // Apps (formerly Trade): a light grey pill, dark bold label, soft halo, white on hover
        // — the one filled button on the dark toolbar. Placed like the Shop
        // button it replaces (absolute, right after the search bar, never
        // pushing the buttons on the right) and just as tall: 8 px padding
        // instead of the old 2 px border. Narrower padding and no icon below
        // 1280 px keep the old footprint where the toolbar is tight; hidden
        // on compact layouts, where the ⋮ menu's first entry stands in for it.
        // Its shine is the wallet Trade button's (tradeShine in
        // PixaWalletDialog, where the geometry and timing are explained): a
        // pure white streak crossing it from the top right corner to the
        // bottom left, bright for about 0.5 s, then 3 s of rest. It runs on
        // the ::after below, under the label, clipped to the pill by
        // overflow (which leaves the button's own halo alone); isolation
        // keeps that rounded clip working in Safari. The toolbar mounts with
        // the app shell, so the -2 s delay puts the first pass 1 s in, once
        // the landing's dissolve and the home→app overlay are over.
        "@keyframes appsShine": {
            "0%, 82.192%": { transform: "translate(22.667%, -22.667%)" },
            "100%": { transform: "translate(-22.667%, 22.667%)" },
        },
        toolbarAppsButton: {
            position: "absolute",
            top: 24,
            marginTop: 8,
            marginLeft: 8,
            padding: "8px 18px",
            borderRadius: 32,
            overflow: "hidden",
            isolation: "isolate",
            color: "#222",
            backgroundColor: "#d0d0d0",
            fontWeight: 700,
            boxShadow: "0px 0px 4px 0px #d0d0d0aa",
            transform: "scale(1)",
            transition: `transform ${buttonTransition}, box-shadow ${buttonTransition}`,
            "& svg": { marginRight: 8, color: "#222" },
            "&::after": {
                content: "''",
                position: "absolute",
                top: "-100%",
                left: "-100%",
                width: "300%",
                height: "300%",
                zIndex: -1,
                pointerEvents: "none",
                background: "linear-gradient(225deg, rgba(255, 255, 255, 0) 44%, rgba(255, 255, 255, 0.85) 48.5%, #ffffff 50%, rgba(255, 255, 255, 0.85) 51.5%, rgba(255, 255, 255, 0) 56%)",
                transform: "translate(22.667%, -22.667%)",
                animationName: "$appsShine",
                animationDuration: "3.65s",
                animationTimingFunction: "linear",
                animationIterationCount: "infinite",
                animationDelay: "-2s",
                "@media (prefers-reduced-motion: reduce)": {
                    animationName: "none",
                },
            },
            "&:hover": {
                backgroundColor: "#ffffff",
                transform: "scale(1.1)",
                boxShadow: "0px 0px 8px 1px #ffffffaa",
            },
            // MUI clears a text button's hover fill on touch screens, which
            // would leave the black label on the dark bar: keep it white.
            "@media (hover: none)": {
                "&:hover": { backgroundColor: "#ffffff" },
            },
            [theme.breakpoints.down("md")]: { padding: "8px 14px" },
            [theme.breakpoints.down("sm")]: { display: "none" },
        },
        toolbarAppsIcon: { [theme.breakpoints.down("md")]: { display: "none" } },
        toolbarSettingsButton: {
            borderRadius: 16,
            color: "#222",
            backgroundColor: "#ddd",
            transition: `all ${buttonTransition}`,
            "&:hover": { color: "#000", backgroundColor: "#fff" },
            "& svg": { transition: `color ${buttonTransition}`, color: "#222" },
            "&:hover svg": { color: "#000" },
        },
        toolbarTitleWrapper: {
            cursor: "pointer",
            fontWeight: "bold",
            display: "inline-block",
            height: 64,
            verticalAlign: "top",
            marginTop: 17,
            [theme.breakpoints.down("sm")]: { margin: "8px 16px 0px 8px" },
        },
        toolbarTitle: { fontSize: "32px !important", fontFamily: '"Industry Book"' },
        toolbarSubtitle: {
            display: "block",
            fontSize: "8.33px !important",
            color: "#a5a5a5",
            textTransform: "uppercase",
            fontFamily: '"Normative Pro"',
        },
        // Top and bottom insets instead of top + height: calc(100% - 96px)
        // (which on phones only came out right through a min-height patch,
        // the toolbar there being 64px). The box now always ends on the
        // shell's bottom edge, i.e. on the visible bottom of the screen.
        content: {
            position: "absolute",
            overflow: "hidden",
            width: "calc(100% - 284px)",
            marginLeft: 284,
            background: "transparent",
            backgroundColor: theme.palette.primary.light,
            contain: "size style layout",
            boxShadow: "inset 0px 3px 2px 0px rgba(0,0,0,0.2), inset 0px 2px 2px 1px rgba(0,0,0,0.14), inset 0px 2px 5px 2px rgba(0,0,0,0.12)",
            top: 96,
            right: 0,
            bottom: 0,
            borderRadius: "28px 0 0 0",
            [theme.breakpoints.down("sm")]: {
                borderRadius: "0px",
                width: "100%",
                top: 64,
                marginLeft: 0,
            },
        },
        snackbar: {
            zIndex: "2147483647 !important",
            "& .MuiSnackbarContent-root ": {
                backgroundColor: theme.palette.primary.contrastText,
                zIndex: "2147483647 !important",
                contain: "style layout",
                color: "#000 !important",
                borderRadius: 24,
            },
        },
        swipeableDrawer: {},
        // Style+layout containment on the drawer paper itself. The drawer is
        // off-canvas while closed (keepMounted), and a swipe gesture animates
        // transform — internal content paints/layouts shouldn't reach back
        // into the main page. Combined with the always-mounted DrawerSlot,
        // this is what makes the menu swipe feel fast on mobile.
        drawerPaper: {
            contain: "layout style",
        },
        listItemText: { cursor: "pointer" },
        subheaderSticky: { color: "white", fontWeight: "bold", fontSize: 16 },
        historyElement: {
            justifyContent: "end",
            color: "#666",
            cursor: "pointer",
            transition: `color ${buttonTransition}`,
            "&:hover": { color: "#999" },
        },
        historyList: { "&.MuiListItem-gutters": { paddingRight: 0 } },
    };
};

// ═════════════════════════════════════════════════════════════════════════════
// §12 — Index (main component — functional)
// ═════════════════════════════════════════════════════════════════════════════

function Index({ classes, history, settings: rawSettings }) {
    // ── Refs for latest values (avoids stale closures) ────────────────────
    const settingsRef = useRef({ _know_the_settings: false });

    // ── Settings processing ───────────────────────────────────────────────
    // settingsVersion is bumped by the SETTINGS_UPDATE dispatcher event
    // to force re-derivation of processedSettings from the freshly-fetched raw.
    const [settingsVersion, setSettingsVersion] = useState(0);
    const dispatcherRawRef = useRef(null); // holds raw from api.get_settings callback

    const processedSettings = useMemo(() => {
        // Prefer dispatcher-fetched raw if newer, else prop-based raw
        const raw = dispatcherRawRef.current || rawSettings;
        const next = normalizeSettings(raw);
        if (!next) return settingsRef.current;
        const changed = settingsChanged(settingsRef.current, next);
        if (changed) settingsRef.current = next;
        // Return the ref (stable identity when unchanged) so downstream
        // memo comparisons don't fire on every settingsVersion bump.
        return settingsRef.current;
        // settingsVersion is only here to trigger recomputation — it's not read
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [rawSettings, settingsVersion]);

    // ── Core hooks ────────────────────────────────────────────────────────
    const { snackbar, show: showSnackbar, hide: hideSnackbar } = useSnackbar();
    const compact = useMediaQuery();
    const sound = useSoundManager();

    // ── API ref (single source of truth, shared across hooks) ──────────
    const apiRef = useRef(null);

    // The leak probe's way to the API emitter (see __pixaLeakProbe above).
    useEffect(() => {
        leakProbeApiRef = apiRef;
        return () => { if (leakProbeApiRef === apiRef) leakProbeApiRef = null; };
    }, []);

    // ── Dialog manager (single slot) ─────────────────────────────────────
    const dialogs = useDialogManager(apiRef, settingsRef);
    const { dialog, openDialog, closeDialog } = dialogs;
    // What the API asks for in the middle of an action (PIN, key, vote weight)
    // has a slot of its own, above the other: the dialog that started the
    // action stays, with what was typed in it, and can show how it ended.
    const prompts = useDialogManager(apiRef, settingsRef);

    // Resolved node URL, reactive to processedSettings. This — rather than a
    // ref read inside usePixaAPI on mount only — is what lets picking a
    // different node or custom URL in Settings actually swap the live API
    // connection, instead of only taking effect on the next full page load.
    // The setting IS the URL (normalized by utils/settings on every write and
    // read), so there is nothing to map here anymore: the boot hint only
    // matters while `_api_node_url` is still undefined (settings not yet
    // hydrated); once normalizeSettings has run it is always set.
    const configuredNodeUrl = processedSettings._api_node_url || BOOT_API_NODE_URL_HINT || api.DEFAULT_API_NODE_URL;

    // ── Node failover (§9g) ───────────────────────────────────────────────
    // When the configured endpoint stops answering, the fastest working node
    // takes over IN MEMORY — the saved setting stays what the user chose —
    // and the Settings dialog shows the switch. The effective endpoint is
    // what usePixaAPI connects to; a change of it is what reconnects.
    const { fallbackNode, onNodeUnreachable, retry: retryConfiguredNode } = useNodeFailover(configuredNodeUrl, showSnackbar);
    const apiNodeUrl = (fallbackNode && fallbackNode.url) || configuredNodeUrl;

    // ── API lifecycle (populates apiRef) ─────────────────────────────────
    const { apiReady, apiGeneration, restored } = usePixaAPI(apiRef, settingsRef, prompts.openDialog, showSnackbar, apiNodeUrl, onNodeUnreachable);

    // ── Active account's profile image → compact drawer opener ───────────
    const menuAvatar = useSessionAvatar(apiRef, apiReady, apiGeneration);

    // ── Logged out? → the landing page's Browse button (§9d) ─────────────
    const { signedOut, known: signedOutKnown } = useSignedOut(apiRef, apiReady, restored);

    // ── Live settings stream ─────────────────────────────────────────────
    // utils/settings emits every resolved bag (init / get / set). Feeding it
    // into the same slot the SETTINGS_UPDATE re-read fills means a change made
    // anywhere — the Settings dialog, a migration, another module — reaches
    // processedSettings (and from there apiNodeUrl → usePixaAPI) without
    // depending on the parent handing us a new `settings` prop, and it fixes
    // the old staleness where, once the dispatcher path had filled
    // dispatcherRawRef, later prop-based bags were ignored for good.
    // processedSettings dedupes by value, so an unchanged bag is a no-op.
    useEffect(() => api.subscribe((bag) => {
        if (!bag) return;
        dispatcherRawRef.current = bag;
        setSettingsVersion((v) => v + 1);
    }), []);

    // ── Sync settings → API when settings change ─────────────────────────
    useEffect(() => {
        const api = apiRef.current;
        if (!api || !processedSettings._know_the_settings) return;
        api.askVote = processedSettings._askvote !== false;
        api.defaultVotingPower = parseInt(processedSettings._voting, 10) || 100;
        // Locale and page size of the key-backup PDFs (AddAccount, CreateAccount,
        // CreateBulkAccount and PixaWalletKeys dialogs all read them off the api).
        api.pdfLocale = processedSettings._selected_locales_code;
        api.pdfPageSize = processedSettings._pdf_page_size;
    }, [processedSettings]);

    // ── Signal app initialization complete ───────────────────────────────
    // Flip data-initiated to "false" once BOTH the blockchain API is ready
    // and the settings have been normalized at least once. External code
    // (splash screens, e2e tests, CSS gates) watches this attribute to know
    // when the app is past its boot phase. Guarded so we don't re-set the
    // same value on every subsequent settings tick.
    const initiatedRef = useRef(false);
    useEffect(() => {
        if (initiatedRef.current) return;
        if (!apiReady) return;
        if (!processedSettings._know_the_settings) return;
        initiatedRef.current = true;
        document.body.setAttribute("datainitiated", "false");
    }, [apiReady, processedSettings]);

    // ── Router ────────────────────────────────────────────────────────────
    const {
        page, historyTags, deleteHistoryTag, navigate, livePathname, setPageComponent,
    } = usePageRouter(history, settingsRef, apiRef);

    // ── Logged-in arrival on the landing page → the feed ──────────────────
    // One-way flag handed to Home (see useLandingAutoEnter): Home plays its
    // Browse-button exit into the feed (BROWSE_PATH) when it flips.
    const autoEnterFeed = useLandingAutoEnter(apiRef, apiReady, apiGeneration, page.name);

    // ── Meta overlays (+settings, +info-…, +governance-…, +search-…,
    //    +login, +signup) ───────────────────────────────────────────────────
    const metaRoute = useMetaRoute(history);
    const { meta, openMeta, closeMeta } = metaRoute;
    // What the LOGIN event that asked for the log-in carried (onLogin,
    // defaultUsername, requiredKeyType…), keyed by dialog name: the address
    // can't hold callbacks, so useMetaDialogs merges it into the open.
    const metaExtrasRef = useRef({});
    // The Settings overlay always carries the node-failover state (§9g):
    // assigned during render so the very first open already has it, and
    // pushed into an OPEN dialog below so a switch while Settings is up is
    // shown at once.
    metaExtrasRef.current.settings = { fallbackNode, onRetryConfiguredNode: retryConfiguredNode };
    const updateDialog = dialogs.updateDialog; // stable (useCallback, [])
    useEffect(() => {
        updateDialog("settings", { fallbackNode, onRetryConfiguredNode: retryConfiguredNode });
    }, [fallbackNode, retryConfiguredNode, updateDialog]);
    useMetaDialogs(meta, metaRoute, dialogs, {
        pageName: page.name,
        apiReady,
        settingsKnown: !!processedSettings._know_the_settings,
    }, metaExtrasRef);
    // …and it is spent once the log-in leaves the address: a "+login" reached
    // later (forward arrow, a link) is a fresh one, not that caller's.
    useEffect(() => {
        if (!meta || meta.kind !== "login") metaExtrasRef.current.login = null;
    }, [meta]);
    // "+portals": the portal directory, at the shell (§8e).
    const portals = usePortalsOverlay(meta, metaRoute, history, apiReady && !!page.name && page.name !== "home");

    // Re-route when locale changes or on initial settings load.
    // Other settings changes (renderer, nsfw, payout…) propagate to pages
    // via ContentComponent's cloneElement — no async page rebuild needed.
    const prevLocaleRef = useRef(null);
    useEffect(() => {
        if (!processedSettings._know_the_settings) return;
        const locale = processedSettings._selected_locales_code;
        const isInitial = prevLocaleRef.current === null;
        const localeChanged = prevLocaleRef.current !== locale;
        prevLocaleRef.current = locale;

        if (isInitial || localeChanged) {
            // Apply the locale, don't just route around it. This effect already
            // fires on both first settings load and every later change, which
            // makes it the one place that can cover boot — SettingsDialog only
            // ever sees a change. Without this call the saved preference was
            // read, used to pick a route, and then never handed to the i18n
            // runtime, so the UI rendered in English no matter what was stored.
            //
            // Fire-and-forget: setLanguage swallows a missing locale file and
            // keeps the previous bundle, and notifies subscribers when the new
            // one is live — the subscription below turns that into a re-render.
            setLanguage(locale);

            const pathname = routedPath(history.location.pathname);
            for (const route of PAGE_ROUTES) {
                if (route.page_name !== "unknown" && pathname.match(route.page_regex)) {
                    setPageComponent(route.page_name, pathname);
                    return;
                }
            }
        }
    }, [processedSettings]);

    // ── Force a re-render of the tree when settings or language move ───────
    // `processedSettings` deliberately returns a STABLE ref identity when the
    // values compare equal, so downstream React.memo() comparisons don't fire on
    // every settingsVersion bump. That optimisation also means a settings
    // update can be swallowed: ContentComponent is React.memo()'d on `settings`, so
    // an unchanged identity blocks the re-render even when something below
    // genuinely needs to repaint.
    //
    // renderNonce is the escape hatch. It changes on every settings update and
    // every language swap, and is threaded into ContentComponent as a prop —
    // memo cannot compare it equal, so the subtree always re-renders. It also
    // covers the class components, which cannot subscribe with a hook.
    const [renderNonce, setRenderNonce] = useState(0);
    const forceUpdate = useCallback(() => setRenderNonce((n) => n + 1), []);

    // setLanguage() is async: it resolves the locale chunk, swaps the bundle
    // and clears the render cache, then notifies. Nothing was listening, so
    // even a correctly-applied locale only appeared after some unrelated
    // re-render happened to occur.
    useEffect(() => subscribe_language(forceUpdate), [forceUpdate]);

    // ── NSFW classifier warmup (idle, gated on the filter being ON) ────────
    // The on-device classifier (utils/nsfw.js, a shared singleton) is needed as
    // soon as image cards mount whenever NSFW filtering is active — which is
    // when the "show NSFW" setting is OFF (_nsfw_enabled === false). Left to
    // PaperCard, the FIRST card to mount pays the whole cold cost on the render
    // path: dynamic import + worker spawn + ORT session init + wasm fetch. We
    // hoist that here and run it at idle, once the first cards are on screen
    // (warm, utils/idle), so the model loads (and the IndexedDB verdict cache
    // primes) without competing with the posts for the connection. PaperCard then reuses the already-warm
    // detector and primed cache. When filtering is OFF nothing is classified, so
    // we don't import the module at all (and release a previously-warmed one).
    // Skipped on the marketing landing ("home"), which renders no classified
    // cards — no reason to ship the model to visitors who bounce there.
    const nsfwModRef = useRef(null);
    useEffect(() => {
        if (!processedSettings._know_the_settings) return;
        const filterEnabled = processedSettings._nsfw_enabled === false;

        if (!filterEnabled) {
            // User chose to see NSFW: tear down any instance warmed earlier this
            // session so its worker/ORT session is released.
            const mod = nsfwModRef.current;
            if (mod) {
                try { mod.configure({ filterEnabled: false }); } catch (e) {}
                try { mod.dispose(); } catch (e) {}
                nsfwModRef.current = null;
            }
            return;
        }

        if (!page.name || page.name === "home") return;

        // Already warmed this session: this effect re-fires on every page
        // navigation and every settings identity bump, and each re-run was
        // scheduling a fresh idle → import (cache hit) → configure → warmup
        // pass for a singleton that is already hot. The disable branch above
        // nulls the ref, so toggling the filter off and on still re-warms.
        if (nsfwModRef.current) return;

        let cancelled = false;
        const stop = warm(() => {
            if (cancelled) return;
            import("../utils/nsfw")
                .then((m) => {
                    const mod = (m && (m.default || m)) || null;
                    if (cancelled || !mod) return;
                    nsfwModRef.current = mod;
                    mod.configure({
                        filterEnabled: true,
                        // If onnxruntime-web's .wasm/.mjs aren't served from the
                        // default path, point the detector at them here, e.g.:
                        // wasmPaths: "/ort/",
                    });
                    mod.warmup(); // loads the model + primes the verdict cache
                })
                .catch(() => {}); // non-critical: cards still render without it
        });

        return () => {
            cancelled = true;
            stop();
        };
    }, [processedSettings, page.name]);

    // ── Toxic Comment Helper (utils/toxicity.js, a shared singleton) ──────
    // Unlike the NSFW classifier above, this one is NOT warmed at idle: by
    // design its model only loads once the user has typed more than 3 chars
    // into a watched field (comments, titles, descriptions…). All Index.js
    // does is push the caught setting into the singleton so every watcher and
    // pre-broadcast gate sees it, and release the WASM session the moment the
    // user disables the helper. Importing utils/toxicity is near-free — the
    // package + onnxruntime-web stay behind dynamic imports inside it.
    const toxicityModRef = useRef(null);
    useEffect(() => {
        if (!processedSettings._know_the_settings) return;
        const enabled = processedSettings._toxicity_enabled !== false;

        if (!enabled) {
            const mod = toxicityModRef.current;
            if (mod) {
                try { mod.configure({ enabled: false }); } catch (e) {}
                try { mod.dispose(); } catch (e) {}
            }
            // Not yet imported ⇒ nothing was ever loaded ⇒ nothing to release.
            return;
        }

        let cancelled = false;
        import("../utils/toxicity")
            .then((m) => {
                const mod = (m && (m.default || m)) || null;
                if (cancelled || !mod) return;
                toxicityModRef.current = mod;
                mod.configure({
                    enabled: true,
                    // If onnxruntime-web's .wasm aren't served from the default
                    // path, point the helper at them here (same-origin), e.g.:
                    // wasmPaths: "/ort/",
                });
            })
            .catch(() => {}); // non-critical: fields work without the helper
        return () => { cancelled = true; };
    }, [processedSettings]);

    // No apiReady page-rebuild effect anymore. It used to re-import and
    // re-dispatch the current page when the API came up so the page element
    // would carry a valid `api` prop — but ContentComponent stopped reading
    // the element's baked api long ago: it injects the live `apiRef.current`
    // via cloneElement on EVERY render, and `apiReady` sits in its memo
    // comparator, so the readiness flip alone re-renders the mounted page
    // with the fresh instance. The rebuild only added a third async import +
    // dispatch + element identity swap to every boot (and to every node
    // switch), forcing a full page reconcile for props already flowing.

    // ── Search ────────────────────────────────────────────────────────────
    // The UI language picks the language of the placeholder's examples and of
    // the questions the box proposes (null until the settings are known).
    const search = useSearch(apiRef, { lang: processedSettings._know_the_settings ? processedSettings._language : null });
    // It lives in the address too (+search-…): §8d.
    const searchAddress = useSearchMeta(search, meta, metaRoute, apiReady && !!page.name && page.name !== "home");

    // ── First-visit tour ──────────────────────────────────────────────────
    const [tourSteps, setTourSteps] = useState(null);
    const tourPageRef = useRef(null);           // page the running tour belongs to
    const tourIncludesIntroRef = useRef(false); // intro steps prepended this run?

    const finishTour = useCallback((reason) => {
        const forPage = tourPageRef.current;
        const hadIntro = tourIncludesIntroRef.current;
        if (forPage) {
            const patch = { [forPage]: true };
            if (hadIntro) patch.intro = true;
            writeTourState(patch);
        }
        tourPageRef.current = null;
        tourIncludesIntroRef.current = false;
        setTourSteps(null);
        // A finished profile tour leaves the user parked on the History tab —
        // walk them back to Posts. (Leaving mid-tour by navigating doesn't.)
        if (forPage === "profile" && reason !== "navigated") {
            clickProfileTab(0);
        }
        // The intro's Governance and Info steps scrolled the left menu down
        // to its last section: back to the top, however the tour ended.
        if (hadIntro) resetMenuScroll();
    }, []);

    // Arm the tour on the first visit to a tourable page, once the app shell
    // and settings are up. The delay lets the lazy page mount and the masonry
    // settle so the anchors measure at their real positions.
    //
    // renderNonce is a dependency because setLanguage() is async: on a cold or
    // slow load the locale chunk can land AFTER this effect first runs, and the
    // steps would then be built from whatever bundle happened to be live —
    // English, for a user who asked for anything else. subscribe_language()
    // bumps the nonce the moment the swap completes, which restarts the timer
    // and rebuilds the steps in the right language. The `tourSteps` guard below
    // means a running tour is never restarted by this, and the nonce only moves
    // on discrete settings/language events, so the timer cannot be starved.
    useEffect(() => {
        if (tourSteps) return;                            // one tour at a time
        if (!apiReady) return;
        if (!processedSettings._know_the_settings) return;
        const name = page.name;
        if (!TOURABLE_PAGES[name]) return;
        if (isPostUrl(history.location.pathname)) return; // post overlay is open
        if (meta) return;                                 // a meta overlay is up
        if (readTourState()[name]) return;

        const timer = setTimeout(() => {
            const state = readTourState();
            if (state[name]) return;
            const withIntro = !state.intro;
            const steps = [
                ...(withIntro ? buildIntroSteps(compact) : []),
                ...buildPageSteps(name),
            ];
            if (!steps.length) return;
            tourPageRef.current = name;
            tourIncludesIntroRef.current = withIntro;
            setTourSteps(steps);
        }, 900);
        return () => clearTimeout(timer);
    }, [apiReady, processedSettings, page.name, compact, tourSteps, history, renderNonce, meta]);

    // Navigating away mid-tour closes it and marks that page as seen, so the
    // tour doesn't ambush the user again on the way back.
    useEffect(() => {
        if (tourPageRef.current && tourPageRef.current !== page.name) {
            finishTour("navigated");
        }
    }, [page.name, finishTour]);

    // ── Drawer ────────────────────────────────────────────────────────────
    const [drawerOpen, setDrawerOpen] = useState(false);
    const openDrawer = useCallback(() => setDrawerOpen(true), []);
    const closeDrawer = useCallback(() => setDrawerOpen(false), []);
    // Settings is drawn under the drawer. Opened from inside it (the gear of
    // the notification list leads to Settings → Notifications), it would
    // open unseen: the drawer makes room.
    const settingsOpen = !!meta && meta.kind === "settings";
    useEffect(() => { if (settingsOpen) setDrawerOpen(false); }, [settingsOpen]);

    // ── Sign-up 30 s after a logged-out Browse on a desktop (§9e) ────────
    // Armed by the SIGNUP_NUDGE event. "Busy": whatever the sign-up must not
    // cover when it comes due — it then waits for the first clear moment.
    const nudgeBusy = !!meta || !!dialog.name || !!prompts.dialog.name || !page.name || page.name === "home"
        || isPostUrl(livePathname) || !!tourSteps || search.isOpen || drawerOpen;
    const armSignupNudge = useSignupNudge({
        signedOut,
        sessionKnown: signedOutKnown,
        meta,
        busy: nudgeBusy,
        openMeta,
    });

    // ── Toolbar menu (vert) ───────────────────────────────────────────────
    const [menuVertXY, setMenuVertXY] = useState(EMPTY_I32);
    const openToolbarMenu = useCallback((event) => {
        const x = (event.clientX ?? event.x) || 0;
        const y = (event.clientY ?? event.y) || 0;
        setMenuVertXY(Int32Array.of(x - 24, y - 24));
    }, []);
    const closeToolbarMenu = useCallback(() => setMenuVertXY(EMPTY_I32), []);

    // ── Post-publish loader overlay ───────────────────────────────────────
    // Full-screen WebGL logo animation shown after a successful broadcast,
    // once NewPost has closed. It outlives that dialog (mounted here on the
    // app shell) and unmounts when its timeline completes (onDone — no page
    // reload); the share dialog follows from there (§9f).
    const [publishLoaderOpen, setPublishLoaderOpen] = useState(false);

    // ── Logout ────────────────────────────────────────────────────────────
    const [logoutOpen, setLogoutOpen] = useState(false);
    // The account active when the user asked to log out is the one logged
    // out — not whichever account took over while the dialog was open (an
    // expired session handing over, say). The ref drives the logout, the
    // state the dialog's title ("Log out @alice?").
    const logoutAccountRef = useRef(null);
    const [logoutAccount, setLogoutAccount] = useState(null);
    const openLogout = useCallback(() => {
        let account = null;
        try { account = apiRef.current?.sessionManager?.currentAccount || null; }
        catch (e) { account = null; }
        logoutAccountRef.current = account;
        setLogoutAccount(account);
        setLogoutOpen(true);
    }, []);
    const closeLogout = useCallback(() => { setLogoutOpen(false); actions.trigger_sfx("labactive"); }, []);
    // LogoutModal's onConfirm: the whole logout (pixaproxyapi logout(): every
    // tab, KeyManager, queued operations, hand-over). Returns the promise —
    // the modal waits for it; a failure stays in the modal with "Retry".
    const doLogout = useCallback(() => {
        const api = apiRef.current;
        if (!api) { closeLogout(); return Promise.resolve(); }
        const account = logoutAccountRef.current;
        return api.logout(account ? { account } : {}).then((res) => {
            logoutAccountRef.current = null;
            closeLogout();
            // Handed over to another logged-in account: the account_switched
            // toast already says "Logged out of @a — now using @b".
            if (!(res && res.switchedTo)) showSnackbar(t("components.index.logged_out_successfully"), 2000);
        });
    }, [closeLogout, showSnackbar]);

    // ── "Share your creation" after an artwork is published (§9f) ─────────
    // Once due, it waits out what the sign-up nudge waits out, plus the
    // publish animation itself and the logout prompt.
    const shareArtwork = useShareArtwork(settingsRef, nudgeBusy || publishLoaderOpen || logoutOpen);
    const { begin: beginShare, animationEnded: shareAnimationEnded } = shareArtwork;
    // The publish animation has played: the share dialog follows.
    const onPublishLoaderDone = useCallback(() => {
        setPublishLoaderOpen(false);
        shareAnimationEnded();
    }, [shareAnimationEnded]);

    // ── Navigation helpers ────────────────────────────────────────────────
    // These depend ONLY on `search.reset` and the address flush (both stable)
    // — NOT the whole `search` object, whose identity changes on every
    // keystroke because of `query`/`results`. Without this, every character
    // typed in the search bar minted fresh goToUsername/goToTag/goToCommunity
    // callbacks, which propagated through ToolbarComponent → SearchResults →
    // every list row and re-rendered each row's onClick — far more work than
    // the search itself.
    const searchReset = search.reset;
    // A result opened leaves the search's entry one step back, for the back
    // arrow to return to: written first (flush), so it holds the search as it
    // is at the click — the section its list stands at included — not as at
    // the last pause. `flush` is stable, like `search.reset`, and does nothing
    // while the address shows no search.
    const flushSearchAddress = searchAddress.flush;
    const goHome = useCallback(() => history.back(), [history]);
    const goToUsername = useCallback((n) => {
        const cleaned = String(n || "").replaceAll("@", "");
        if (!cleaned) return;  // refuse to push the broken `/@` URL
        flushSearchAddress();
        history.push("/@" + cleaned);
        searchReset();
    }, [history, searchReset, flushSearchAddress]);
    // A tag (a search row, a History entry) opens in the sort the reader is
    // browsing: trending until they pick another on the feed (utils/feedSort).
    const goToTag = useCallback((n) => {
        flushSearchAddress();
        history.push(feedTagPath(n));
        searchReset();
    }, [history, searchReset, flushSearchAddress]);
    const goToCommunity = useCallback((name) => {
        flushSearchAddress();
        history.push("/" + name);
        searchReset();
    }, [history, searchReset, flushSearchAddress]);
    const goToArtwork = useCallback((item) => {
        const path = artworkPath(item);
        if (!path) return;
        flushSearchAddress();
        history.push(path);
        searchReset();
    }, [history, searchReset, flushSearchAddress]);
    // The one way out of the search that keeps it open (there is no reset
    // here), so its suffix rides along to the tag page and the search stays
    // in the address. The entry it came from stays one step back — flushed
    // first, so it holds the search as it is now, not as at the last pause.
    const readMeta = metaRoute.readMeta;
    const setTagNavigation = useCallback((tagname) => {
        flushSearchAddress();
        const shown = readMeta();
        const suffix = shown && shown.kind === "search" ? "+" + formatMeta(shown) : "";
        history.push(feedTagPath(tagname) + suffix);
    }, [history, readMeta, flushSearchAddress]);

    // ── Apps ──────────────────────────────────────────────────────────────
    // The toolbar's Apps button and its compact ⋮-menu entry: the apps
    // dialog (apps, games, exchanges), in the dialog slot. Takes no
    // arguments, so the click event never lands in openDialog's options.
    const openApps = useCallback(() => openDialog("apps"), [openDialog]);

    // ── ICO link ──────────────────────────────────────────────────────────
    // Reached only through the ICO dispatcher event now: the toolbar's
    // former Shop button became the Trade button, now the Apps button above.
    const openIco = useCallback(() => {
        window.open("https://pixagram.shop", "_blank", "noopener,noreferrer");
    }, []);

    // ── Dialog convenience openers ────────────────────────────────────────
    // Governance, Info and Settings open through the address (§8b): these
    // push the overlay's suffix and useMetaDialogs opens the dialog. A click
    // passes its event, which carries no tab/section, so only a dispatcher
    // payload like { tab: "disruptions" } picks a tab.
    // Governance: the ⋮ menu's entry and the WITNESSES event call this now.
    // Its toolbar button moved to the left menu, whose Governance row
    // (MenuContent's Help & info section) sends the META event instead.
    const openWitnesses = useCallback((data) => openMeta({
        kind: "governance",
        tab: data?.tab,
        section: data?.section,
    }), [openMeta]);
    // Info: only the ⋮ menu's entry calls this now. Its toolbar button moved
    // to the left menu too, whose Info row sends the META event instead.
    const openAppinfo = useCallback((data) => openMeta({ kind: "info", tab: data?.tab }), [openMeta]);
    const openSettings = useCallback(() => openMeta({ kind: "settings" }), [openMeta]);
    // The portal directory: only the ⋮ menu's entry calls this now — the
    // toolbar's Portals button is gone. The left menu's "See all portals"
    // row sends the META event instead.
    const openPortals = useCallback(() => openMeta({ kind: "portals" }), [openMeta]);
    const openTextDialog = useCallback((options = {}) => {
        const gradient = options?.gradient || (typeof options !== 'object' ? options : undefined);
        openDialog("text", {
            _resolvedProps: {
                gradient,
                initialCommunity: options?.community || '',
                setGradient: (g) => openTextDialog({ gradient: g }),
                api: apiRef.current,
                onClose: () => closeDialog("text"),
            },
        });
    }, [openDialog, closeDialog]);
    const openVotingList = useCallback((eventData) => {
        const sign = typeof eventData === "object" ? eventData.sign || "+" : eventData;
        const votes = typeof eventData === "object" ? eventData.votes || [] : [];
        const voterProfiles = typeof eventData === "object" ? eventData.voter_profiles || {} : {};
        openDialog("voting", {
            _resolvedProps: {
                locales: settingsRef.current._selected_locales_code,
                positive: sign === "+",
                votes,
                voterProfiles,
                api: apiRef.current,
                onClose: () => closeDialog("voting"),
            },
        });
    }, [openDialog, closeDialog]);

    // ── Dispatcher ────────────────────────────────────────────────────────
    // All callbacks are stable now, but we use a ref as a firewall:
    // the dispatcher registers ONCE and always calls the latest handler.
    const handlerRef = useRef(null);

    handlerRef.current = (event) => {
        const { _sfx_enabled, _voice_enabled } = settingsRef.current;

        switch (event.type) {
            case "TRIGGER_SFX":
                if (_sfx_enabled) sound.play("sfx", event.data.pack, event.data.name, event.data.volume / 1.25, false);
                break;
            case "WITNESSES":    openWitnesses(event.data); break;
            // Any overlay by its meta, e.g. { kind: "info", tab: "terms" } —
            // the way for a component to link one without building the URL.
            case "META":         openMeta(event.data); break;
            case "ICO":          openIco(); break;
            case "OPEN_QR":      openDialog("qr"); break;
            case "WALLET":       openDialog("wallet"); break;
            // The sign-up and the log-in are overlays (+signup, +login):
            // through the address, like Settings, so they deep-link and the
            // back arrow closes them.
            case "ACCOUNT":      openMeta({ kind: "signup" }); break;
            // The landing page's Browse, clicked logged out on a desktop: the
            // sign-up follows 30 s later, if still wanted (§9e).
            case "SIGNUP_NUDGE": armSignupNudge(); break;
            case "ADD_ACCOUNT":  openDialog("add_account"); break;
            case "LOGIN":
                metaExtrasRef.current.login = event.data || null;
                openMeta({ kind: "login" });
                // Nowhere to open it (the landing page): nothing to carry.
                if (metaRoute.readMeta()?.kind !== "login") metaExtrasRef.current.login = null;
                break;
            case "UNLOCK":       openDialog("unlock", event.data || {}); break;
            case "VOTES":        openVotingList(event.data); break;
            case "LOGOUT":       openLogout(); break;
            case "TEXT":         openTextDialog(event.data || {}); break;
            case "EDIT_PROFILE": openDialog("edit_profile"); break;
            case "FAVORITES":    openDialog("favorites"); break;
            case "PUBLISH_LOADER": setPublishLoaderOpen(true); break;
            // NewPost, the moment an artwork's broadcast succeeds: its share
            // image starts now, its dialog follows the animation (§9f).
            case "ARTWORK_PUBLISHED": beginShare(event.data); break;
            case "DATA_VIEWER":  openDialog("data_viewer", event.data || {}); break;
            case "POST_HISTORY": openDialog("post_history", event.data || {}); break;
            case "TRIGGER_VOICE":
                if (_voice_enabled) sound.play("voice", event.data.pack, event.data.name, event.data.volume / 2, false);
                break;
            case "STOP_SOUND":      sound.stop(); break;
            case "SNACKBAR": {
                const ms = event.data.auto_hide_duration;
                showSnackbar(event.data.message, ms === "error" ? 7000 : Number.isFinite(ms) ? ms : undefined);
                break;
            }
            case "SETTINGS_UPDATE": api.get_settings((raw) => {
                const next = normalizeSettings(raw);
                if (next) {
                    settingsRef.current = next;
                    dispatcherRawRef.current = raw;
                    setSettingsVersion((v) => v + 1); // re-derive processedSettings
                    forceUpdate();                    // and repaint the subtree
                }
            }); break;
            case "CLOSE_MODAL":
                // An overlay closes through the address, or the address
                // would open it again.
                if (META_DIALOG_NAMES[dialog.name]) closeMeta();
                else closeDialog(null);
                break;
            case "SHARE_CONTENT":
                // shareContent(options, modal_cb, toast_cb) — it was called with
                // three strings, so it bailed out on a missing URL every time.
                shareContent(
                    { title: event.data.title, text: event.data.text, url: event.data.url },
                    null,
                    (message, duration) => showSnackbar(message, duration)
                );
                break;
        }
    };

    // Register once, never re-runs
    useEffect(() => {
        const id = dispatcher.register((event) => handlerRef.current(event));
        return () => dispatcher.unregister(id);
    }, []);

    // Boot-up (once)
    useEffect(() => {
        document.body.setAttribute("class", "loaded");
    }, []);

    // ── Pre-load inner Feed page from Home ────────────────────────────────
    // When sitting on the landing page, warm the ./Feed chunk so the
    // transition into the app feels instant. The dynamic import resolves
    // from the browser module cache on the real navigation.
    //
    // Gated on apiReady, then scheduled on idle: the old version fired on a
    // blind 720ms timer, which raced the boot-critical downloads kicked off
    // at mount (pixaproxyapi → dpixa chunks → sanitizer wasm) — exactly the
    // network contention the sibling warm below is sequenced to avoid. The
    // gate costs nothing user-visible: Feed cannot render data before
    // apiReady anyway, so an early CTA click just loads the chunk on demand
    // alongside the still-booting API, same as before. Home is strictly
    // first, the Feed warm strictly after boot has settled. Re-arms only on
    // entering home (or when a node switch re-inits the API — the re-import
    // is then a free cache hit); leaving home cancels the pending warm.
    useEffect(() => {
        if (page.name !== "home" || !apiReady) return;
        const id = idle(() => {
            // Fire-and-forget; we just want the chunk in cache. Swallow
            // errors so a transient load failure doesn't surface as noise.
            import("./Feed").catch(() => {});
        });
        return () => cancelIdle(id);
    }, [page.name, apiReady]);

    // ── Warm sibling route chunks on idle ─────────────────────────────────
    // The Home→Feed prefetch above only covers the landing→app jump. Once the
    // user is INSIDE the app (and the API is ready, so we're past first paint),
    // warm the OTHER code-split page chunks during idle time. Cross-page
    // navigation (Feed ↔ Profile ↔ Community ↔ FeedPersonal) then resolves from
    // the module cache instead of showing the Suspense fallback while a chunk
    // downloads. Importing a page module only defines its components/styles —
    // there are no import-time side effects — so this is purely a cache warm.
    //
    // Sequential (one chunk finishes before the next starts) so the prefetch
    // never floods the network with parallel chunk requests competing with the
    // current page's data fetches. The current page's own importer resolves
    // instantly from cache. Skipped on the marketing landing, whose visitors
    // may bounce before ever entering the app.
    useEffect(() => {
        if (!apiReady || !page.name || page.name === "home") return;
        let cancelled = false;
        const importers = [
            ...Object.values(PAGE_IMPORTERS),
            // The apps dialog behind the toolbar's Apps button, so a
            // click opens it without the dim cold-load backdrop first.
            DIALOG_REGISTRY.apps.load,
            // Same for the portal directory, behind the left menu's "See
            // all portals" row and the ⋮ menu's Portals entry.
            loadPortalsDialog,
            // Not a page, but same reasoning: warm the (now code-split)
            // post-publish overlay so a successful broadcast never waits
            // on its chunk download.
            () => import("../components/PublishLogoLoader"),
        ];
        // Each in an idle period of its own: an import also runs the module
        // (styles, module-level constants), 20 to 60 ms a page on a desktop.
        // Back to back, they held the thread for as long as a slow frame
        // takes just when the first cards had come in.
        let i = 0;
        let id = null;
        const next = () => {
            if (cancelled || i >= importers.length) return;
            importers[i++]().catch(() => {}).then(() => { if (!cancelled) id = idle(next); });
        };
        const stop = warm(next);
        return () => {
            cancelled = true;
            stop();
            cancelIdle(id);
        };
    }, [apiReady, page.name]);

    // (The former online/offline effect is gone: it registered two EMPTY
    // handlers on every mount and nothing ever consumed them.)

    // ── Derived values ────────────────────────────────────────────────────
    // Always the translated "Search" hint. The placeholder used to echo
    // historyTags[0] ("#tag" / "@username" captured from the last feed or
    // profile visit), which read as a leftover query sitting in the box.
    // History entries still surface where they belong — the History section
    // of the search dropdown, with their delete buttons. Index re-renders
    // via subscribe_language, so a locale swap re-resolves the string live.
    const searchBarPlaceholder = t("words.search");

    // A History entry is a link (utils/link) to the tag's feed or the profile
    // it names — the address goToTag / goToUsername push — so it opens in
    // another tab on a Ctrl/Cmd+click, the middle button or the browser's
    // menu. display: block: the link fills the row's text box, which is what
    // answered the click before. `feedSort` keeps a tag entry's href on the
    // sort a click would open it in.
    const feedSort = useFeedSort();
    const historyList = useMemo(() => {
        if (!search.isOpen || !historyTags.length) return null;
        return (
            <React.Fragment>
                <ListSubheader className={classes.subheaderSticky} {...sectionMark("history")}>{t("words.history")}</ListSubheader>
                {historyTags.slice(0, 7).map((o, i) => (
                    <ListItem key={"$-" + i} className={classes.historyList}>
                        <ListItemText
                            className={classes.listItemText}
                            primary={
                                <a
                                    style={{ color: "#bbb", display: "block" }}
                                    {...link(
                                        o.startsWith("#") ? feedTagPath(o) : profilePath(o.replaceAll("@", "")),
                                        () => o.startsWith("#") ? goToTag(o) : goToUsername(o),
                                    )}
                                >
                                    {o}
                                </a>
                            }
                        />
                        <ListItemIcon className={classes.historyElement}>
                            <CloseIcon onClick={() => deleteHistoryTag(o)} />
                        </ListItemIcon>
                    </ListItem>
                ))}
            </React.Fragment>
        );
    }, [search.isOpen, historyTags, classes, goToTag, goToUsername, deleteHistoryTag, feedSort]);

    const wordmark = useMemo(
        () => <Wordmark classes={classes} onGoHome={goHome} />,
        [classes, goHome],
    );

    // The landing element is baked in setPageComponent without `autoEnterFeed`
    // and `signedOut` (state that only exists here), so they are injected at
    // render the way ContentComponent injects settings/pathname/api into the
    // app pages: clone the inner <Home> with them, re-wrap it in its keyed
    // Suspense. Memoized so an Index re-render for anything else hands Home
    // (a PureComponent) the same element rather than a fresh clone.
    const landingElement = useMemo(() => {
        const element = page.element;
        if (page.name !== "home" || !element) return element;
        const inner = element.props?.children;
        if (!inner) return element;
        return React.cloneElement(element, null, React.cloneElement(inner, { autoEnterFeed, signedOut }));
    }, [page.name, page.element, autoEnterFeed, signedOut]);

    // ═════════════════════════════════════════════════════════════════════
    // Render
    // ═════════════════════════════════════════════════════════════════════

    // Cold start: usePageRouter's initial navigate() runs in an effect, so
    // the very first render commits with page.name === null. Falling through
    // to the app-shell branch here would paint the toolbar/menu/feed scaffold
    // for one frame on landings that are actually destined for Home. Render
    // nothing until the router has picked a page — Home (eager-imported)
    // resolves synchronously in the same effect tick, so this is a single
    // empty frame, not a perceptible blank.
    if (page.name === null) {
        return null;
    }

    // The Snackbar (and the transition overlay's mount point) sit here,
    // outside the page-name branch, so they don't unmount/remount when
    // navigating home ↔ other pages. Unmounting the Snackbar mid-transition
    // would kill its slide animation and any in-flight autoHide timer. The
    // overlay itself only puts a node in the DOM while its home→app fade is
    // actually playing — see RootAnimationOverlay.
    //
    // The landing renders through LandingLayer, in a slot of its own AFTER
    // the shell: on the home→app flip it stays mounted above the newly
    // mounted shell for its dissolve (see LandingLayer), which is why it is
    // no longer the other arm of the page-name branch.
    const isHome = page.name === "home";

    return (
        <React.Fragment>
            {isHome ? null : (
                <React.Fragment>
                    <main className={classes.root}>
                        <ToolbarComponent
                            classes={classes}
                            compact={compact}
                            wordmark={wordmark}
                            menuAvatar={menuAvatar}
                            searchOpen={search.isOpen}
                            searchInputText={search.query}
                            searchBarPlaceholder={searchBarPlaceholder}
                            searchResults={search.results}
                            history={historyList}
                            onOpenMenuDrawer={openDrawer}
                            onResetSearch={search.reset}
                            onSearchChange={search.handleChange}
                            searchControls={search.controls}
                            onGoHome={goHome}
                            onGoToUsername={goToUsername}
                            onGoToTag={goToTag}
                            onGoToCommunity={goToCommunity}
                            onGoToArtwork={goToArtwork}
                            onSetTagNavigation={setTagNavigation}
                            onApps={openApps}
                            onSettings={openSettings}
                            onToolbarMenu={openToolbarMenu}
                        />
                        <MenuLeftComponent
                            key={apiGeneration}
                            classes={classes}
                            closedMenuAds={processedSettings._closed_menu_ads}
                            pixaAPI={apiRef.current}
                        />
                        <ContentComponent
                            classes={classes}
                            pageElement={page.element}
                            settings={processedSettings}
                            pathname={livePathname}
                            apiRef={apiRef}
                            apiReady={apiReady}
                            apiGeneration={apiGeneration}
                            renderNonce={renderNonce}
                        />
                        <Backdrop className={classes.backdrop} open={search.isOpen} />
                    </main>

                    <ToolbarMenuOption
                        xy={menuVertXY}
                        onClose={closeToolbarMenu}
                        onInfoClick={openAppinfo}
                        onSettingsClick={openSettings}
                        onWitnessesClick={openWitnesses}
                        onPortalsClick={openPortals}
                        onAppsClick={openApps}
                    />

                    <DrawerSlot
                        key={apiGeneration}
                        compact={compact}
                        classes={classes}
                        wordmark={wordmark}
                        drawerOpen={drawerOpen}
                        onOpen={openDrawer}
                        onClose={closeDrawer}
                        closedMenuAds={processedSettings._closed_menu_ads}
                        pixaAPI={apiRef.current}
                    />

                    {/* The portal directory, outside the slot (§8e). */}
                    {portals.mounted && (
                        <Suspense fallback={portals.open ? DIALOG_FALLBACK : null}>
                            <LazyPortalsDialog
                                open={portals.open}
                                api={apiRef.current}
                                locales={processedSettings._selected_locales_code}
                                onClose={portals.onClose}
                                onExited={portals.onExited}
                                registerCloseGuard={portals.registerCloseGuard}
                            />
                        </Suspense>
                    )}

                    <DialogSlot dialog={dialog} />
                    <DialogSlot dialog={prompts.dialog} />

                    <LogoutModal
                        open={logoutOpen}
                        account={logoutAccount}
                        onConfirm={doLogout}
                        onClose={closeLogout}
                        api={apiRef.current}
                        onLogoutComplete={goHome}
                    />

                    {tourSteps && (
                        <Suspense fallback={null}>
                            <LazyTour steps={tourSteps} onFinish={finishTour} />
                        </Suspense>
                    )}
                </React.Fragment>
            )}

            <LandingLayer classes={classes} element={isHome ? landingElement : null} />

            <SnackbarComponent
                classes={classes}
                open={snackbar.open}
                message={snackbar.message}
                duration={snackbar.duration}
                onClose={hideSnackbar}
            />

            <RootAnimationOverlay classes={classes} isHome={isHome} />

            {publishLoaderOpen && (
                <Suspense fallback={null}>
                    <LazyPublishLogoLoader
                        open
                        onDone={onPublishLoaderDone}
                    />
                </Suspense>
            )}

            {shareArtwork.mounted && (
                <Suspense fallback={DIALOG_FALLBACK}>
                    <LazyShareArtworkDialog
                        open={shareArtwork.open}
                        post={shareArtwork.share ? shareArtwork.share.post : null}
                        image={shareArtwork.share ? shareArtwork.share.image : null}
                        fullScreen={compact}
                        onClose={shareArtwork.close}
                        onExited={shareArtwork.exited}
                        onRetry={shareArtwork.retry}
                    />
                </Suspense>
            )}
        </React.Fragment>
    );
}

// memo with a custom comparator: classes and history are effectively stable
// singletons in this app's wiring; rawSettings is the only prop that should
// drive a re-render of the Index root. This stops parent re-renders from
// cascading into the (large) Index tree when only an unrelated prop reference
// changed upstream.
export default withStyles(styles)(
    React.memo(Index, (prev, next) =>
        prev.classes === next.classes &&
        prev.history === next.history &&
        prev.settings === next.settings,
    ),
);