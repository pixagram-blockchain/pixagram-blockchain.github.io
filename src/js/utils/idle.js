"use strict";

// ── idle / cancelIdle ──────────────────────────────────────────────────
// Safe wrapper around requestIdleCallback. Safari / iOS WebKit (and some
// embedded WebViews) do NOT implement requestIdleCallback, so a bare call
// throws a TypeError in the mount effect and can take the whole page down
// with it. Every idle-prefetch site (Feed, FeedPersonal, Community,
// Profile, Index) must go through this module instead of calling the
// global directly.
//
// The fallback is a 200 ms setTimeout: long enough to clear first paint
// and let above-the-fold work settle (the same intent as "idle"), short
// enough that warmed chunks are still ready well before the user can
// reach the UI that needs them.

const HAS_RIC =
    typeof window !== "undefined" &&
    typeof window.requestIdleCallback === "function" &&
    typeof window.cancelIdleCallback === "function";

const FALLBACK_DELAY_MS = 200;

/**
 * Schedule `fn` for browser idle time (or a short timeout fallback).
 * @param {Function} fn
 * @param {{timeout?: number}} [opts] forwarded to requestIdleCallback
 * @returns {number} handle for cancelIdle()
 */
export const idle = (fn, opts) => {
    if (HAS_RIC) return window.requestIdleCallback(fn, opts);
    return setTimeout(fn, FALLBACK_DELAY_MS);
};

/**
 * Cancel a handle previously returned by idle().
 * @param {number} id
 */
export const cancelIdle = (id) => {
    if (id == null) return;
    if (HAS_RIC) window.cancelIdleCallback(id);
    else clearTimeout(id);
};

// ── warm / markContentShown ────────────────────────────────────────────
// Downloads for later (the dialogs of a page, its sibling pages, the NSFW
// model) wait until the first list of the visit is on screen. "Idle" alone was
// too early for them: while the posts and their authors are on the way the
// main thread IS idle, and close to a megabyte of code nobody had asked for
// yet shared the connection with the data the reader was waiting for.
//
// MasonryExtended reports the first list. A page without one (an empty feed,
// a failed read) opens the gate on the timer, which starts with the first
// download that has to wait.

const CONTENT_WAIT_MS = 6000;
// After the cards come their artworks, which are drawn in the second that
// follows and need the connection for their decoder.
const ARTWORK_MS = 1000;

let contentShown = false;
let settling = 0;
let waiting = [];

const release = () => {
    if (contentShown) return;
    contentShown = true;
    const list = waiting;
    waiting = [];
    for (const start of list) start();
};

export const markContentShown = () => {
    if (!contentShown && !settling) settling = setTimeout(release, ARTWORK_MS);
};

/**
 * Run `fn` in an idle period once the first list is on screen.
 * @param {Function} fn
 * @returns {Function} cancels it
 */
export const warm = (fn) => {
    let id = null;
    let cancelled = false;
    const start = () => { if (!cancelled) id = idle(fn); };
    if (contentShown) start();
    else if (waiting.push(start) === 1) setTimeout(release, CONTENT_WAIT_MS);
    return () => {
        cancelled = true;
        cancelIdle(id);
    };
};

export default idle;
