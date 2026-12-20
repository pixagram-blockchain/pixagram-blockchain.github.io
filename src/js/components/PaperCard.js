import * as React from 'preact/compat';
import { h } from 'preact';
import { memo } from 'preact/compat';
import { useCallback, useEffect, useMemo, useRef, useState } from 'preact/hooks';
import withStyles from '@material-ui/core/styles/withStyles';
import Card from '@material-ui/core/Card';
import CardHeader from '@material-ui/core/CardHeader';
import IconButton from '@material-ui/core/IconButton';
import MoreVertIcon from '@material-ui/icons/MoreVert';
import { xbrzF, hexF, crtF, triF, releaseId, getCachedRender, acquireCachedBitmap, playAnimation } from '../utils/render-pool';
import DateLabel from './DateLabel';
import { HISTORY, buildPostUrl, profilePath, POST_DRAWER_TAB_HASHES } from '../utils/constants';
import { link } from '../utils/link';
import ButtonBase from '@material-ui/core/ButtonBase';
import * as actions from '../actions/utils';
import { voteSign } from '../utils/voteValue';
import { votesWithLocalVote } from '../utils/voteSync';
import { pngdby } from '../utils/png-db';
import PaperCardActions from './PaperCardActions';
import PaperCardMentions, { hasMentions, mentionsLayoutKey } from './PaperCardMentions';
import ProfileHoverAnchor from './ProfileHoverCard';
import FadeAvatar from './FadeAvatar';
import { ErrorBoundary } from './ErrorBoundary';
import { t, tnode, useLanguage } from '../utils/text';
import { isStoreBuild } from '../utils/store';
import { isPromoted } from '../utils/promotion';
import { isNftPost } from '../utils/nft';
import NftPill from './NftPill';

// ── Store builds (Google Play / App Store, utils/store.js) ──────────────
// The store policies count a blurred nude as a nude, so there a mature
// artwork is HIDDEN (the canvas is not painted visible at all) instead of
// blurred, and an artwork nobody has classified yet stays hidden until its
// on-device verdict lands — no flash of it while the model runs. A verdict
// that can't be computed answers "safe" (ensureNsfw fails open), so a broken
// model never blanks the feed.
const STORE_HIDE = isStoreBuild();

// Version stamp — check in console: window.__PIXA_VERSIONS__
if (typeof window !== 'undefined') {
    if (!window.__PIXA_VERSIONS__) window.__PIXA_VERSIONS__ = {};
    window.__PIXA_VERSIONS__.PaperCard = '4.16.0-mentions';
}

// ── Async, non-critical NSFW detector loading ───────────────────────
// The nsfw adapter module (utils/nsfw.js) bridges to @pixagram/nsfw and
// pulls in a model + classifier that are heavy and NOT critical to
// rendering a card: a card must paint with or without it. We therefore
// pull it in lazily via dynamic import() instead of a top-level static
// import, so it never blocks the card bundle/first paint. Two
// module-level caches keep the cost paid exactly once:
//   • _nsfwModPromise — dedupes concurrent in-flight imports
//   • _nsfwMod        — the resolved module, readable synchronously
// Once _nsfwMod is populated, a freshly-mounted card can seed its
// initial verdict synchronously from the classifier's own cache, so
// the common case (module already loaded) costs no extra re-render.
let _nsfwMod = null;
let _nsfwModPromise = null;

// Synchronous accessor — returns the module if it's already loaded, else
// null. Never triggers a load. Used to seed initial state without forcing
// the heavy import on the render path.
function getLoadedNsfwDetect() {
    return _nsfwMod;
}

// Idempotent loader. Returns a promise resolving to the module (default
// export) or null if loading failed. Safe to call from many cards at once.
function loadNsfwDetect() {
    if (_nsfwMod) return Promise.resolve(_nsfwMod);
    if (_nsfwModPromise) return _nsfwModPromise;
    _nsfwModPromise = import('../utils/nsfw')
        .then((m) => {
            _nsfwMod = (m && (m.default || m)) || null;
            return _nsfwMod;
        })
        .catch(() => {
            // Loading failed — clear the promise so a later mount may retry,
            // and resolve to null so callers treat detection as unavailable.
            _nsfwModPromise = null;
            return null;
        });
    return _nsfwModPromise;
}

// ── Shared blur predicate ───────────────────────────────────────────
// The single source of truth for "is this artwork blurred on its card",
// exported for the pages' prev/next navigation (Feed / FeedPersonal /
// Profile skip blurred artworks and hide an arrow when no clean sibling
// remains in that direction). It is the exact condition CanvasImage uses
// for the `nsfw-blur` class: (author/server label OR on-device verdict)
// AND the user's "show NSFW" toggle off. The verdict is read from the
// classifier's synchronous cache — an unclassified artwork (module not
// loaded, or no verdict for this id yet) is NOT blurred, which matches
// what the card shows at that instant.
//
// In a store build an artwork with no verdict yet counts as blurred too: its
// card shows nothing until classified (STORE_HIDE), and the post dialog's
// arrows must not land on it either.
export function isArtworkBlurred(data, id, nsfwEnabled) {
    if (nsfwEnabled) return false;                  // "show NSFW" on → nothing blurs
    if (data && data.nsfw === true) return true;    // author/server label
    const mod = getLoadedNsfwDetect();
    if (STORE_HIDE) return !mod || mod.getCached(id) !== false;
    return !!mod && mod.getCached(id) === true;     // on-device verdict
}

// ── Layout key ──────────────────────────────────────────────────────
// What a card's height depends on: the artwork's aspect (the canvas is
// column-wide, `image_height` follows the measured size) and the title,
// the one header line that can wrap. The pages hand it to MasonryExtended
// as `cellLayoutKey`: when it changes for a card already on the grid (an
// edit), the card is re-measured in place and the cards past it re-flow.
// Votes, payout, avatar and date repaint inside the same box and are left
// out on purpose. `entry` is the masonry entry `{ item, size }`; one string
// per entry object, so a render costs a WeakMap lookup per cell.
//
// The line above the header (PaperCardMentions) adds to the height too. Its
// "Reblogged by …" part is the card's own data and is cached with the rest.
// Its "Promoted · …" part only shows in a Promoted listing: the page says so
// with `showPromoted` — the value it hands the card — and that part is added
// per call, since the same entry can be asked about under either.
const LAYOUT_KEYS = new WeakMap();
export function paperCardLayoutKey(entry, showPromoted) {
    if (!entry) return undefined;
    let key = LAYOUT_KEYS.get(entry);
    if (key === undefined) {
        const size = entry.size || {};
        const item = entry.item || {};
        key = (size.width || 0) + 'x' + (size.height || 0) + '|' + (item.title || '')
            + '|' + mentionsLayoutKey(item, false);
        LAYOUT_KEYS.set(entry, key);
    }
    return showPromoted && isPromoted(entry.item) ? key + 'p' : key;
}

const styles = theme => ({
    card: {
        '&.MuiCard-root': {
            width: '100%',
            borderRadius: '21px',
            userSelect: 'none',
            contentVisibility: 'visible',
            backgroundColor: '#101010',
            transition:
                'background-color 225ms cubic-bezier(0.4, 0, 0.2, 1) 75ms, box-shadow 225ms cubic-bezier(0.4, 0, 0.2, 1) 75ms, opacity 320ms cubic-bezier(0.4, 0, 0.2, 1) 30ms',
        },
        '&.MuiCard-root:hover': {
            backgroundColor: '#000000',
            contain: 'inherit',
            boxShadow:
                '0px 2px 4px -1px rgb(0 0 0 / 20%), 0px 4px 5px 0px rgb(0 0 0 / 14%), 0px 1px 10px 0px rgb(0 0 0 / 12%)',
            transition:
                'background-color 325ms cubic-bezier(0.4, 0, 0.2, 1) 10ms, box-shadow 150ms cubic-bezier(0.4, 0, 0.2, 1) 10ms, opacity 320ms cubic-bezier(0.4, 0, 0.2, 1) 30ms',
        },
        // The whole-card reveal animates `opacity`, not `filter: opacity()`:
        // same picture, but `opacity` is the property every engine keeps on
        // the compositor, whereas a filter goes through the filter-effects
        // path (not accelerated everywhere, and never cheaper). The NSFW
        // blur on the canvas keeps `filter` — that one has no alternative.
        '&.shown': { opacity: 1 },
        '&.hidden': { opacity: 0 },
        '& .MuiCardActions-root': {
            fontFamily: 'Geist Mono',
            fontSize: '1.125rem',
            fontWeight: '300',
        },
    },
    subheaderName: { color: '#fff', cursor: 'pointer', userSelect: 'none' },
    subheaderBy: { color: '#aaa', userSelect: 'none' },
    subheaderDate: { color: '#ddd', userSelect: 'none' },
    image: {
        width: '100%',
        cursor: 'pointer',
        userSelect: 'none',
        contain: 'style size layout',
        contentVisibility: "auto",
        opacity: 0,
        transition: "opacity 160ms cubic-bezier(0.4, 0, 0.2, 1) 8ms",
        '&.revealed': { opacity: 1 },
        // NSFW blur is applied via `filter` and is independent of the
        // opacity reveal, so toggling `nsfw` at runtime doesn't fight
        // the reveal animation. Both can be active simultaneously.
        '&.nsfw-blur': { filter: 'blur(24px)' },
        // Store builds: a mature artwork is not painted visible at all.
        '&.nsfw-hidden': { visibility: 'hidden' },
    },
    cardHeader: {
        '& .MuiCardHeader-title': {
            fontWeight: 'bold',
            fontFamily: '"Industry Book", "Normative Pro"',
            color: '#fff',
            cursor: 'pointer',
            userSelect: 'none'
        },
        '& .MuiCardHeader-subheader': {
            display: 'inline-block',
            textOverflow: 'ellipsis',
            overflow: 'hidden',
            whiteSpace: 'nowrap',
            width: 'calc(100% - 16px)',
            userSelect: 'none'
        },
        '& .MuiAvatar-root': {
            cursor: 'pointer',
            borderRadius: '14px',
            width: 48,
            height: 48,
            userSelect: 'none'
        },
        '& .MuiCardHeader-avatar': { marginRight: '8px', userSelect: 'none' },
    },
    // Under the mentions line ("Reblogged by …", "Promoted · …") the header
    // gives up half of its top padding: the line already opens the card.
    // `&&` outranks MuiCardHeader's own padding whatever the sheets' order.
    cardHeaderUnderMentions: { '&&': { paddingTop: 8 } },
});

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

// ── requestIdleCallback / cancelIdleCallback shims ───────────────────
// Some browsers (Safari) lack requestIdleCallback; fall back to RAF.
// We always return a { type, handle } pair so the cleanup path can
// cancel the right kind of callback.
//
// `timeoutMs` is the idle callback's `timeout`: during a continuous
// scroll the browser can go many frames without an idle period, and an
// idle callback with no timeout simply never fires — which is how a
// cache-hit repaint on scroll-back (a ~1 ms bitmap clone) could sit
// unpainted for as long as the finger was moving. With a timeout the
// callback is still deferred behind input and paint while there is
// slack, and runs at the deadline otherwise. (Ignored on the RAF path.)
function scheduleIdle(fn, timeoutMs) {
    if (typeof window !== 'undefined' && 'requestIdleCallback' in window) {
        const opts = timeoutMs > 0 ? { timeout: timeoutMs } : undefined;
        return { type: 'idle', handle: window.requestIdleCallback(fn, opts) };
    }
    return { type: 'raf', handle: requestAnimationFrame(fn) };
}
function cancelScheduled(token) {
    if (!token) return;
    try {
        if (token.type === 'idle' && typeof window !== 'undefined' && 'cancelIdleCallback' in window) {
            window.cancelIdleCallback(token.handle);
        } else if (token.type === 'raf') {
            cancelAnimationFrame(token.handle);
        }
    } catch (e) {}
}
// Deadlines for the two draw paths. A cache hit is cheap and is what the
// user is looking at right now (scroll-back); a miss hands the pool a job
// whose main-thread part is small too, but it is a batch, so it may wait
// a little longer for a real idle slot.
const IDLE_TIMEOUT_CACHE_HIT_MS = 100;
const IDLE_TIMEOUT_MISS_MS = 400;

// The live "<time ago>" label and its full-date tooltip are the shared
// <DateLabel> leaf (components/DateLabel.js) — see its header for why the
// hook lives there and not in the card.

// Map the card-level renderer name to the pool's algorithm key for
// cache-first lookups. 'square' is absent on purpose: it paints the raw
// source ImageData (CSS `pixelated` does the upscale), so it never goes
// through the pool.
const POOL_ALGO = { hexagon: 'hex', xbrz: 'xbrz', crt: 'crt', tri: 'tri' };

function closeBitmap(bmp) {
    if (bmp) { try { bmp.close && bmp.close(); } catch (e) {} }
}

// ── Viewport tracking for animated artworks ─────────────────────────
// One IntersectionObserver for every playing card. A card whose canvas is
// out of the viewport (beyond a small margin) - in the masonry's overscan
// band, say - stops requesting frames until it comes back; render-pool's
// player also pauses on its own while the page is hidden.
const inViewCallbacks = new WeakMap();
let inViewObserver = null;

function observeInView(el, onChange) {
    if (typeof IntersectionObserver === 'undefined') return () => {};
    if (!inViewObserver) {
        inViewObserver = new IntersectionObserver((entries) => {
            for (let i = 0; i < entries.length; i++) {
                const cb = inViewCallbacks.get(entries[i].target);
                if (cb) cb(entries[i].isIntersecting);
            }
        }, { rootMargin: '96px 0px' });
    }
    inViewCallbacks.set(el, onChange);
    inViewObserver.observe(el);
    return () => {
        inViewCallbacks.delete(el);
        try { inViewObserver.unobserve(el); } catch (e) {}
    };
}

// === Canvas leaf: memoized + race-proof + bitmaprenderer fast path, no resize on draw ===
const CanvasImage = memo(function CanvasImage({
                                                  renderer,
                                                  mode,
                                                  id,
                                                  size,
                                                  style,
                                                  column_width,
                                                  image_width,
                                                  image_height,
                                                  getImgData, // async (size) => ImageData
                                                  renderHex,  // (imgd, scale, cb, cache, id)
                                                  renderXbrz,
                                                  renderCrt,
                                                  renderTri,
                                                  className,
                                                  onOpen,
                                                  nsfwEnabled,
                                                  nsfwFlag,
                                                  verdictPending = false, // store build: no NSFW verdict yet → keep unrevealed
                                                  canvasRef, // NEW: Accept external ref
                                                  active = true, // draw only once the card has been in (or near) view
                                              }) {
    const internalCanRef = useRef(null);
    const canRef = canvasRef || internalCanRef; // Use external ref if provided
    const ctxRef = useRef(null);              // 2D or bitmaprenderer
    const drawTokenRef = useRef(0);           // cancellation token
    const pendingScheduleRef = useRef(null);  // pending idle/RAF token
    const pendingRevealRef = useRef(0);       // pending opacity-reveal RAF id
    const pendingBitmapRef = useRef(null);    // bitmap parked until its reveal frame close()s it
    const unmountedRef = useRef(false);       // hard-stop after unmount
    const playerRef = useRef(null);           // render-pool animation player (animated GIF / WebP)
    const unobserveRef = useRef(null);        // its viewport observer
    const [revealed, setRevealed] = useState(false); // controls opacity-reveal class

    // Ends playback of an animated artwork (frames in flight are freed by
    // the pool) and its viewport tracking. Safe to call when nothing plays.
    const stopAnimation = useCallback(() => {
        if (unobserveRef.current) { unobserveRef.current(); unobserveRef.current = null; }
        if (playerRef.current) { playerRef.current.stop(); playerRef.current = null; }
    }, []);

    const renderKey = useMemo(
        () => `${renderer}:${mode}:${id}:${image_width}x${image_height}:${size?.width}x${size?.height}:${column_width || 0}`,
        [renderer, mode, id, image_width, image_height, size?.width, size?.height, column_width]
    );

    // Init context once; prefer ImageBitmapRenderingContext when supported
    useEffect(() => {
        const can = canRef.current;
        if (!can) return;
        const bm = can.getContext('bitmaprenderer');
        if (bm) {
            ctxRef.current = bm;
        } else {
            const ctx2d = can.getContext('2d', { alpha: false, desynchronized: true, willReadFrequently: false, powerPreference: "low-power" });
            if (ctx2d) ctx2d.imageSmoothingEnabled = false;
            ctxRef.current = ctx2d;
        }
    }, []);

    // ── Unmount cleanup ─────────────────────────────────────────────
    // Critical for memory: bumps the cancellation token so any pending
    // worker reply / WASM callback drops on the floor, releases this
    // id from the render pool (so the pool no longer retains our
    // callback closure → our canvas DOM node), cancels any scheduled
    // idle/RAF work, and nulls the context ref so the canvas is no
    // longer reachable through it.
    useEffect(() => {
        return () => {
            unmountedRef.current = true;
            drawTokenRef.current++;
            stopAnimation();
            cancelScheduled(pendingScheduleRef.current);
            pendingScheduleRef.current = null;
            if (pendingRevealRef.current) {
                cancelAnimationFrame(pendingRevealRef.current);
                pendingRevealRef.current = 0;
            }
            // Cancelling the reveal RAF above also cancels the closure
            // that would have close()d the bitmap it was holding — close
            // it here instead so its (GPU) memory is freed now rather
            // than whenever GC gets around to it. (A bitmap consumed by
            // transferFromImageBitmap is already detached; close() on it
            // is a no-op, so this is safe on both draw paths.)
            if (pendingBitmapRef.current) {
                try { pendingBitmapRef.current.close && pendingBitmapRef.current.close(); } catch (e) {}
                pendingBitmapRef.current = null;
            }
            try { releaseId(id); } catch (e) {}
            ctxRef.current = null;
            // Note: we intentionally do NOT null canRef.current — Preact
            // owns the ref and will clear it itself. Touching it here
            // would race with Preact's own cleanup.
        };
    }, [id]);

    // ── Backing-store release (true unmount only) ───────────────────
    // After the last transferFromImageBitmap()/drawImage(), the pixels
    // live on INSIDE the canvas until GC collects the detached node —
    // for a feed of column-width bitmaps that can be a long while.
    // Zeroing the backing store releases that bitmap deterministically
    // on both the bitmaprenderer path (spec: resizing swaps the internal
    // bitmap for a transparent black one) and the 2D path. [] deps on
    // purpose: this must only run when the element is actually going
    // away, never on a prop retarget where the canvas would still be
    // needed for the next draw. (In practice the Card is keyed by id,
    // so CanvasImage never survives a retarget anyway.)
    useEffect(() => {
        return () => {
            const can = canRef.current;
            if (!can) return;
            try { can.width = 0; can.height = 0; } catch (e) {}
        };
    }, []);

    // Paints `bmp`, which is ours to consume. Every pool render arrives that
    // way: the pool keeps renders as bitmaps only, and its first argument is
    // the render's { width, height }, not pixels. `imgd` is painted only
    // when there is no bitmap and it really is ImageData: the 'square'
    // renderer's source pixels, or the pool's last resort when the browser
    // could not make a bitmap.
    const applyImage = useCallback((imgd, bmp) => {
        if (unmountedRef.current) {
            // Late arrival — drop. Close the bitmap so GPU memory is freed.
            if (bmp) { try { bmp.close && bmp.close(); } catch (e) {} }
            return;
        }
        const ctx = ctxRef.current;
        const can = canRef.current;
        if (!ctx || !can || !can.isConnected) {
            if (bmp) { try { bmp.close && bmp.close(); } catch (e) {} }
            return;
        }

        const drawBitmap = (bm) => {
            if (!bm) return;
            if (unmountedRef.current) {
                try { bm.close && bm.close(); } catch (e) {}
                return;
            }
            if (ctx.transferFromImageBitmap) {
                ctx.transferFromImageBitmap(bm);
            } else {
                // Scale to current backing store, no width/height changes (avoids reflow)
                ctx.drawImage(bm, 0, 0, can.width, can.height);
            }
            // Reveal on next frame via React state — never touch inline
            // style imperatively, since that would clobber NSFW blur and
            // any other style props the parent flows down. The bitmap is
            // parked in pendingBitmapRef until this frame close()s it, so
            // the unmount cleanup can free it if the RAF never fires.
            pendingBitmapRef.current = bm;
            pendingRevealRef.current = requestAnimationFrame(() => {
                pendingRevealRef.current = 0;
                pendingBitmapRef.current = null;
                if (unmountedRef.current) {
                    try { bm.close && bm.close(); } catch (e) {}
                    return;
                }
                setRevealed(true);
                try { bm.close && bm.close(); } catch (e) {}
            });
        };

        if (bmp) {
            drawBitmap(bmp);
        } else if (imgd && imgd.data) {
            createImageBitmap(imgd, { colorSpaceConversion: 'none', premultiplyAlpha: 'none' })
                .then((bm) => {
                    if (unmountedRef.current) {
                        try { bm.close && bm.close(); } catch (e) {}
                        return;
                    }
                    drawBitmap(bm);
                })
                .catch(() => {});
        }
    }, []);

    // Paints one frame of a playing animation: a straight transfer into the
    // canvas (the reveal already happened on frame 0 through applyImage).
    const paintFrame = useCallback((bmp) => {
        const ctx = ctxRef.current;
        const can = canRef.current;
        if (unmountedRef.current || !ctx || !can || !can.isConnected) { closeBitmap(bmp); return; }
        try {
            if (ctx.transferFromImageBitmap) ctx.transferFromImageBitmap(bmp);
            else ctx.drawImage(bmp, 0, 0, can.width, can.height);
        } catch (e) {}
        closeBitmap(bmp); // detached by the transfer: a no-op there
    }, []);

    const draw = useCallback(async () => {
        if (unmountedRef.current) return;
        if (!ctxRef?.current?.canvas || !size) return;
        // Reset reveal so the new draw fades in. Done via state, not
        // setAttribute, so blur and other style props are preserved.
        setRevealed(false);
        const myToken = ++drawTokenRef.current;
        stopAnimation();

        // Scales depend only on the probe-measured `size` prop — compute
        // them BEFORE touching pixel data so the cache-first path below
        // can run without any source decode.
        const width = column_width || image_width || 600;
        const scaleHex  = Math.max(Math.min(16, width / size.width / 2), 2);
        const scaleXbrz = Math.max(Math.min(16, (width / size.width) | 0), 2);
        const scaleCrt  = Math.max(Math.min(16, (width / size.width) | 0), 2);
        const scaleTri  = Math.max(Math.min(16, (width / size.width) | 0), 2);

        const guardedApply = (imgOrImgd, bm) => {
            if (myToken !== drawTokenRef.current || unmountedRef.current) {
                // Stale or unmounted — close any bitmap we were handed
                // so its GPU memory is freed instead of leaking.
                if (bm) { try { bm.close && bm.close(); } catch (e) {} }
                return;
            }
            applyImage(imgOrImgd, bm);
        };
        const stale = () => myToken !== drawTokenRef.current || unmountedRef.current;
        const poolAlgo = POOL_ALGO[renderer];
        const poolScale =
            renderer === 'hexagon' ? scaleHex :
                renderer === 'xbrz'    ? scaleXbrz :
                    renderer === 'crt'     ? scaleCrt : scaleTri;

        // The full pipeline: source pixels (png-db's ImageData) → upscale →
        // a bitmap of the render, which the pool hands to guardedApply.
        const drawFromSource = async () => {
            // get_new_img_data usually just joins the background decode that
            // png-db kicked off at measure time, so this await rarely pays
            // for the decode itself.
            const imgd = await getImgData();
            if (unmountedRef.current) return;
            if (!imgd || myToken !== drawTokenRef.current) return; // null or canceled

            const run = () => {
                pendingScheduleRef.current = null;
                if (myToken !== drawTokenRef.current || unmountedRef.current) return;
                if (renderer === 'hexagon')       renderHex(imgd,  scaleHex,  guardedApply, false, id, mode);
                else if (renderer === 'xbrz')     renderXbrz(imgd, scaleXbrz, guardedApply, false, id, mode);
                else if (renderer === 'crt')      renderCrt(imgd,  scaleCrt,  guardedApply, false, id, mode);
                else if (renderer === 'tri')      renderTri(imgd,  scaleTri,  guardedApply, false, id, mode);
                else if (renderer === 'square')   guardedApply(imgd); // explicit square handling
                else                              guardedApply(imgd); // fallback
            };

            // Cancel any previous scheduled draw before queueing a new one.
            cancelScheduled(pendingScheduleRef.current);
            pendingScheduleRef.current = scheduleIdle(run, IDLE_TIMEOUT_MISS_MS);
        };

        // The still pipeline: cache-first, then decode + upscale.
        const drawStill = () => {
            // ── Cache-first fast path ────────────────────────────────────
            // If the pool already holds THIS content at THIS scale for THIS
            // algorithm (the 40-most-recent render cache), paint straight
            // from it: no base64 decode, no PNG/WEBP decode, no upscale.
            // This is the scroll-back path.
            if (poolAlgo && getCachedRender(id, poolAlgo, poolScale)) {
                cancelScheduled(pendingScheduleRef.current);
                pendingScheduleRef.current = scheduleIdle(() => {
                    pendingScheduleRef.current = null;
                    if (stale()) return;
                    // The pool keeps each render as ONE bitmap and serves
                    // clones of it (bitmap → bitmap, ~1 ms, no raster): the
                    // clone is ours to consume, the pool's own is never
                    // detached. There is no ImageData behind it to fall
                    // back on, so if the entry went away while this waited
                    // for its idle slot (null), or can no longer be cloned
                    // (rejection), the card takes the full pipeline instead.
                    const acq = acquireCachedBitmap(id, poolAlgo, poolScale);
                    if (!acq) { drawFromSource(); return; }
                    acq.then(({ bitmap }) => guardedApply(null, bitmap))
                        .catch(() => { if (!stale()) drawFromSource(); });
                }, IDLE_TIMEOUT_CACHE_HIT_MS);
                return;
            }

            // ── Miss: full pipeline ──────────────────────────────────────
            drawFromSource();
        };

        // ── Animated GIF / WebP ──────────────────────────────────────
        // Decided before the cache-first path: a still render cached for
        // this id (the dialog's first paint, say) must not freeze an
        // animated card. png-db usually answers synchronously (the masonry
        // measured this image moments ago). When it no longer holds the
        // entry, a card-scale render in the pool's cache settles it - the
        // card painted a still here before - and only a total miss pays
        // the header re-probe (still no pixel decode) before deciding.
        let anim = pngdby.peek_animation(size);
        if (anim === undefined) {
            if (poolAlgo && getCachedRender(id, poolAlgo, poolScale)) {
                anim = null;
            } else {
                anim = await pngdby.get_animation(size).catch(() => null);
                if (stale()) return;
            }
        }
        if (!anim) {
            drawStill();
            return;
        }

        // Same scale the still path would use; render-pool caps xBRZ at 8x
        // and every frame at 4 MP. 'square' plays the source frames and lets
        // CSS `pixelated` scale them, as it does for stills.
        let shown = 0;
        const player = playAnimation({
            data: anim.data,
            width: anim.width,
            height: anim.height,
            algorithm: poolAlgo || 'sqr',
            scale: poolAlgo ? poolScale : 1,
            // One frame at a time: frame 0 reveals the canvas like a still;
            // later frames are a plain transfer.
            onFrame: (bmp) => {
                if (stale()) { closeBitmap(bmp); return; }
                if (shown++ === 0) applyImage(null, bmp);
                else paintFrame(bmp);
            },
            // No playback (workers unavailable, file too large or
            // undecodable): show the first frame as a still instead. If
            // frames were shown already, the last one simply stays.
            onError: (err, framesShown) => {
                if (stale() || framesShown > 0) return;
                if (playerRef.current === player) stopAnimation();
                drawStill();
            },
        });
        playerRef.current = player;
        const can = canRef.current;
        if (can) unobserveRef.current = observeInView(can, (inView) => player.setInView(inView));
    }, [renderer, mode, id, column_width, image_width, size, getImgData, renderHex, renderXbrz, renderCrt, renderTri, applyImage, paintFrame, stopAnimation]);

    // ── When to draw ────────────────────────────────────────────────
    // Every cell the Masonry renders — the whole overscan band included —
    // used to enter the pipeline the moment it mounted, in mount order, so
    // the tiles the user was actually looking at queued behind decode and
    // upscale work for tiles a screen away. `active` is the card's
    // visibility latch (Feed's cellRenderer marks a cell visible once it
    // is within its threshold band of the viewport; the card latches it):
    // an inactive card mounts, lays out and reserves its height, but does
    // not decode, upscale or paint until it approaches the viewport. The
    // latch never goes back, so a renderer/mode change on an active card
    // redraws exactly as before; on a card that is still inactive the
    // change is picked up by its first draw.
    useEffect(() => { if (active) draw(); }, [draw, renderKey, active]);

    // Compose className: base + 'revealed' for opacity reveal + 'nsfw-blur'
    // when the post is NSFW and the user has not enabled NSFW display. A
    // store build hides instead of blurring, and holds the reveal while the
    // verdict is pending (STORE_HIDE).
    const composedClassName = useMemo(() => {
        let c = className || '';
        if (revealed && !verdictPending) c += ' revealed';
        if (nsfwFlag && !nsfwEnabled) c += STORE_HIDE ? ' nsfw-hidden' : ' nsfw-blur';
        return c;
    }, [className, revealed, verdictPending, nsfwFlag, nsfwEnabled]);

    return (
        <canvas
            style={style}
            ref={canRef}
            className={composedClassName}
            // Lets the pages resolve THIS canvas's live rect at dialog-close
            // time (PostDialog's reverse hero flies the artwork back onto it).
            data-artwork-id={id}
            // Keep intrinsic size stable; CSS scales to fit. No resizing on paint.
            width={image_width}
            height={image_height}
            onContextMenu={e => e.preventDefault()}
        />
    );
}, (a, b) => (
    a.renderer === b.renderer &&
    a.mode === b.mode &&
    a.id === b.id &&
    a.active === b.active &&
    a.nsfwEnabled === b.nsfwEnabled &&
    a.nsfwFlag === b.nsfwFlag &&
    a.verdictPending === b.verdictPending &&
    a.image_width === b.image_width &&
    a.image_height === b.image_height &&
    a.column_width === b.column_width &&
    a.size?.width === b.size?.width &&
    a.size?.height === b.size?.height &&
    a.className === b.className &&
    shallowEqual(a.style, b.style)
));

// === Main Card ===
function PaperCardInner({
                            classes, data = {}, id, locales, renderer, mode, nsfw, selected,
                            image_width, image_height, column_width, size, onOpen, visible, onMenuClick,
                            api, voter, onVoteChange, onCommentsClick,
                            // In a Promoted listing: the card says what was burned
                            // for its post (PaperCardMentions).
                            showPromoted = false
                        }) {
    // Re-render when the UI language changes. This is load-bearing here, not
    // just tidy: PaperCard is wrapped in two memo() layers below whose
    // comparators check id/data/locales/voter and nothing language-related,
    // so a language switch would otherwise never reach the subheader.
    useLanguage();

    // Determine initial vote state from active_votes
    // After sanitization, votes have { voter, weight, rshares, time }.
    // The sanitizer maps weight (not percent), so presence + weight >= 0 = upvote.
    const initialVoted = useMemo(() => {
        if (!voter || !Array.isArray(data.active_votes)) return 0;
        const myVote = data.active_votes.find(v => v && v.voter === voter);
        // voteSign reads rshares before weight: bridge rows omit `weight`,
        // condenser rows may carry the (never negative) curation weight, and a
        // zeroed row — what hivemind keeps after an unvote — means NOT voted.
        return myVote ? voteSign(myVote) : 0;
    }, [voter, data.active_votes]);

    // Identity of the post this instance is currently pointed at. A sort change
    // or a virtualized-row recycle re-points a live instance at a different post
    // instead of remounting it, so every piece of local vote state is scoped to
    // this rather than to the component's lifetime.
    const postKey = ((data.author || {}).username || '') + '/' + (data.permlink || data.id || '');

    // Optimistic vote, tagged with the post it was cast on and with the chain
    // value it was cast against. Read, not synced: when the instance is
    // re-pointed — or when the chain catches up, or the same post is voted from
    // PostDialog — the tag stops matching and initialVoted is used directly, in
    // the same render as the new data. The useEffect this replaces corrected
    // `voted` one commit *after* the new post had already rendered, and that late
    // 0 -> 1 flip was what the vote buttons read as a freshly cast vote.
    const [localVote, setLocalVote] = useState(null); // { key, base, voted } | null

    // Bumped only by a vote that succeeded in this session. This is the only
    // thing that can make a vote button animate — see VoteButton in
    // PaperCardActions. Monotonic on purpose: it is never reset, because the
    // buttons remount (and re-baseline) when postKey changes.
    const [voteNonce, setVoteNonce] = useState(0);

    const local = (localVote && localVote.key === postKey && localVote.base === initialVoted)
        ? localVote
        : null;
    const voted = local ? local.voted : initialVoted; // -1, 0, +1

    const applyVote = useCallback((w) => {
        setLocalVote({ key: postKey, base: initialVoted, voted: w > 0 ? 1 : w < 0 ? -1 : 0 });
        setVoteNonce((n) => n + 1);
    }, [postKey, initialVoted]);

    // Visibility is managed by the parent; the card latches it. A ref set
    // during render, not state synced by an effect: the effect version
    // rendered every card twice on activation — once with the flag still
    // off (changing nothing), then again after paint to flip it — so each
    // band refresh paid two full card renders per card it activated, and
    // the artwork's draw was queued a frame late. The latch never goes
    // back, exactly as before.
    const latchRef = useRef(!!visible);
    if (visible) latchRef.current = true;
    const hasBeenVisible = latchRef.current;
    const [upvoteLoading, setUpvoteLoading] = useState(false);
    const [downvoteLoading, setDownvoteLoading] = useState(false);
    // Synchronous guard: refs are mutable and shared across all closures,
    // so rapid clicks always see the latest value (no stale closure problem).
    const votingRef = useRef(false);

    // NEW: Create canvas ref to access getBoundingClientRect
    const canvasRef = useRef(null);

    const rootRef = useRef(null);

    // The live relative date (and its full-date tooltip) is the DateLabel
    // leaf in the subheader below, so its ticks re-render that span only.

    const openAuthor = useCallback((username) => {
        // HISTORY is a module-level singleton — no need to hold a ref.
        HISTORY.push('/@' + username);
    }, []);

    // The addresses this card leads to, printed in its links' href (utils/link):
    // the title, the artwork and the comments button lead to the post, the
    // avatar and the name to the author. buildPostUrl is what every page
    // hosting this card pushes for an artwork, so the address a Ctrl+click
    // opens in a new tab is the one a click opens here. A plain click still
    // goes through onOpen / openAuthor, untouched.
    const postHref = useMemo(() => buildPostUrl(data), [data]);
    const authorHref = profilePath(data.author);

    // active_votes reflecting the current local vote state. Once the page has
    // applied the vote to `data` (applyOptimisticVote → placeholder row with
    // the real weight, `_optimistic` and `_prev_rshares`), the rows are passed
    // through untouched so VotingListModal can price the pending vote. Only
    // the brief window where `local` is ahead of `data` synthesizes a row.
    const currentActiveVotes = useMemo(
        () => votesWithLocalVote(data.active_votes, voter, voted),
        [data.active_votes, voted, voter],
    );

    const triggerPositiveVotes = useCallback(() => actions.trigger_votes({sign: '+', votes: currentActiveVotes, voter_profiles: data._voter_profiles || {}}), [currentActiveVotes, data._voter_profiles]);
    const triggerNegativeVotes = useCallback(() => actions.trigger_votes({sign: '-', votes: currentActiveVotes, voter_profiles: data._voter_profiles || {}}), [currentActiveVotes, data._voter_profiles]);

    // Resolve full img_obj (with type + data) before requesting decoded pixels,
    // so the fallback decode path in png-db works even after cache eviction.
    const getImgData = useCallback(async () => {
        if (!size) return null;
        return pngdby.get_new_img_data(size);
    }, [size]);

    // ── Runtime NSFW detection ──────────────────────────────────────────
    // Verdict for THIS post id. Seed from any synchronous cache hit so we
    // don't flash unblurred content for an id we've already classified.
    // `data.nsfw` is the author/server label; `detectedNsfw` is what the
    // on-device classifier found. The effective flag is the OR of the two.
    // Seed from a synchronous cache hit ONLY if the detector module is
    // already loaded — otherwise start undefined (unknown). Because loading
    // is async and non-critical, the card renders immediately either way;
    // once the module is present, later-mounted cards can seed here with no
    // re-render at all.
    const [detectedNsfw, setDetectedNsfw] = useState(() => {
        const mod = getLoadedNsfwDetect();
        return mod ? mod.getCached(id) : undefined;
    });

    useEffect(() => {
        // Only classify when the user has filtering ON. When `nsfw` (the
        // "show NSFW" toggle) is true, filtering is OFF → don't spend compute.
        const filterEnabled = !nsfw;

        if (!filterEnabled) {
            // Filtering off — there's nothing to detect. Only configure the
            // module if it already happens to be loaded; never force the
            // heavy import just to switch filtering off.
            const loaded = getLoadedNsfwDetect();
            if (loaded) loaded.configure({ filterEnabled });
            return;
        }
        if (data.nsfw === true) return;      // already labelled → already blurred
        if (detectedNsfw !== undefined) return; // already have a verdict for this id

        let cancelled = false;
        // Kick off the (deduped) lazy load. The card is already on screen;
        // this only refines the NSFW verdict when the module arrives.
        loadNsfwDetect().then((mod) => {
            if (cancelled) return;           // unmounted
            if (!mod) {
                // Module unavailable. A store build holds the artwork until a
                // verdict exists — fail open here, as ensureNsfw does on errors.
                if (STORE_HIDE) setDetectedNsfw(false);
                return;
            }
            mod.configure({ filterEnabled });

            // While we were loading, another card may have classified this id.
            // Prefer that synchronous cache hit over re-running the classifier.
            const cached = mod.getCached(id);
            if (cached !== undefined) {
                if (!cancelled && cached !== detectedNsfw) setDetectedNsfw(cached);
                return;
            }

            mod
                .ensureNsfw({ id, getImgData, alreadyFlagged: data.nsfw === true })
                .then((verdict) => { if (!cancelled) setDetectedNsfw(verdict); })
                .catch(() => { if (!cancelled && STORE_HIDE) setDetectedNsfw(false); });
        });

        return () => { cancelled = true; };
    }, [id, nsfw, data.nsfw, getImgData, detectedNsfw]);

    // Effective NSFW flag: server label OR on-device detection.
    const effectiveNsfwFlag = (data.nsfw === true) || (detectedNsfw === true);
    // Store build: no verdict yet for an unlabelled artwork → it stays
    // unrevealed and can't be opened until the classifier has answered.
    const verdictPending = STORE_HIDE && !nsfw && data.nsfw !== true && detectedNsfw === undefined;

    // NEW: Helper function to get canvas bounding rect safely
    const getCanvasBoundingRect = useCallback(() => {
        if (canvasRef.current) {
            return canvasRef.current.getBoundingClientRect();
        }
        // Fallback to root element if canvas ref is not available
        return rootRef.current?.getBoundingClientRect() || {};
    }, []);

    const handleUpvote = useCallback(() => {
        if (!voter) return;
        if (votingRef.current) {
            console.warn('[PaperCard] Upvote BLOCKED — already in flight (votingRef guard)');
            return;
        }
        const authorUsername = (data.author || {}).username;
        const permlink = data.permlink;
        if (!authorUsername || !permlink) return;

        votingRef.current = true;
        setUpvoteLoading(true);
        // Intent weight — when the weight dialog is enabled the user may change
        // the percentage, flip the sign, or cancel, so the optimistic state below
        // is driven by what vote() reports it *actually* did, not this guess.
        const newVoted = voted !== 1 ? 1 : 0;
        const weight = newVoted === 1 ? 10000 : 0;

        if (api) {
            api.broadcast.vote(voter, authorUsername, permlink, weight)
                .then((res) => {
                    // res.outcome: 'nothing' | 'positive' | 'negative' | 'withdrawal'
                    if (!res || res.outcome === 'nothing') return; // cancelled — leave UI as-is
                    const w = res.weight || 0;
                    applyVote(w);
                    if (onVoteChange) onVoteChange(permlink, voter, w);
                })
                .catch((e) => { console.warn('[PaperCard] vote failed:', e.message); })
                .finally(() => { votingRef.current = false; setUpvoteLoading(false); });
        } else {
            votingRef.current = false;
            setUpvoteLoading(false);
        }
    }, [voted, api, voter, data, applyVote, onVoteChange]);

    const handleDownvote = useCallback(() => {
        if (!voter) return;
        if (votingRef.current) return; // synchronous — never stale
        const authorUsername = (data.author || {}).username;
        const permlink = data.permlink;
        if (!authorUsername || !permlink) return;

        votingRef.current = true;
        setDownvoteLoading(true);
        // Intent weight — see handleUpvote: real outcome comes from vote()'s result.
        const newVoted = voted !== -1 ? -1 : 0;
        const weight = newVoted === -1 ? -10000 : 0;

        if (api) {
            api.broadcast.vote(voter, authorUsername, permlink, weight)
                .then((res) => {
                    // res.outcome: 'nothing' | 'positive' | 'negative' | 'withdrawal'
                    if (!res || res.outcome === 'nothing') return; // cancelled — leave UI as-is
                    const w = res.weight || 0;
                    applyVote(w);
                    if (onVoteChange) onVoteChange(permlink, voter, w);
                })
                .catch((e) => { console.warn('[PaperCard] vote failed:', e.message); })
                .finally(() => { votingRef.current = false; setDownvoteLoading(false); });
        } else {
            votingRef.current = false;
            setDownvoteLoading(false);
        }
    }, [voted, api, voter, data, applyVote, onVoteChange]);

    const author = data.author || {};
    const payout = parseFloat((data.payout || '').replace('$', '')) || 0;
    // Delta from initial state — avoids double-counting votes already in data.upVotesNumber
    const upVotesNumber = (data.upVotesNumber || 0) + (voted === 1 ? 1 : 0) - (initialVoted === 1 ? 1 : 0);
    const downVotesNumber = (data.downVotesNumber || 0) + (voted === -1 ? 1 : 0) - (initialVoted === -1 ? 1 : 0);
    // Prefer explicit commentsNumber if upstream provided it; fall back to `children`
    // (the canonical field on the post object from pixaproxyapi).
    const commentsNumber = data.commentsNumber ?? data.children ?? 0;

    // Only forward a handler if the parent actually provided one. When no
    // handler is passed, leave this undefined so PaperCardActions renders the
    // comments button in its disabled / dimmed state. The canvas rect rides
    // along exactly as it does for a title/image click, so the page's
    // openPostComments can seat the dialog with the same hero animation.
    const handleCommentsClick = useCallback(
        onCommentsClick ? (() => onCommentsClick(data, getCanvasBoundingRect())) : undefined,
        [onCommentsClick, data, getCanvasBoundingRect]
    );

    const imageClass = classes.image + (renderer === 'square' ? ' pixelated ' : '');
    // Blur for NSFW is applied via the `nsfw-blur` class inside CanvasImage,
    // not via inline `filter`. That way the opacity-reveal animation and
    // the blur don't fight for the same CSS property.
    const imageStyle = useMemo(() => ({
        minWidth: '100%',
        aspectRatio: `${image_width} / ${image_height}`,
        borderRadius: (renderer === 'xbrz' || renderer === 'tri') ? '21px' : '0px',
    }), [renderer, image_width, image_height]);

    return (
        <Card
            ref={rootRef}
            key={id}
            className={classes.card + (selected ? ' Mui-selected' : '') + (hasBeenVisible ? ' shown' : ' hidden')}
        >
            {/* Why the card is here when its author and date do not say:
                "Reblogged by …" on a profile or in a feed, "Promoted · …"
                in a Promoted listing. Nothing at all for any other card. */}
            <PaperCardMentions data={data} showPromoted={showPromoted} />
            <CardHeader
                className={classes.cardHeader + (hasMentions(data, showPromoted) ? ' ' + classes.cardHeaderUnderMentions : '')}
                avatar={
                    <FadeAvatar
                        component="a"
                        {...link(authorHref, () => openAuthor(author.username))}
                        src={author.image}
                    />
                }
                action={
                    // No Suspense boundary here any more: nothing inside it
                    // was lazy, so it was one extra component per card that
                    // did nothing.
                    <IconButton aria-label={t('words.settings')} onClick={(e) => onMenuClick(e, data)}>
                        <MoreVertIcon />
                    </IconButton>
                }
                title={
                    <a {...link(postHref, () => onOpen?.(data, getCanvasBoundingRect()))}>
                        {data.title}
                    </a>
                }
                subheader={
                    // One sentence, "{{date}} by {{author}}", so a translation
                    // can reorder it; the words take subheaderBy's colour, the
                    // date and the name keep their own classes.
                    <span className={classes.subheaderBy}>
                        {tnode('components.paper_card.date_by_author', {
                            date: <DateLabel date={data.date} locales={locales} className={classes.subheaderDate} narrow />,
                            // Rich author hover card instead of the old raw-@username
                            // Tooltip. The anchor adds no element: it attaches its
                            // pointer listeners to this very span, and the card itself
                            // is the page's single <ProfileHoverCardLayer/>. Click
                            // behavior is unchanged.
                            author: (
                                <ProfileHoverAnchor api={api} author={author} onOpenProfile={openAuthor}>
                                    <a className={classes.subheaderName} {...link(authorHref, () => openAuthor(author.username))}>
                                        {(typeof author.name === 'string' && author.name.trim()) || author.username || ''}
                                    </a>
                                </ProfileHoverAnchor>
                            ),
                        })}
                    </span>
                }
            />

            {/* The artwork is a link to its post like the title: Ctrl/Cmd+click
                and the middle button open it in a new tab. Two things stay as
                they were. The browser's menu is still blocked here (it would
                offer to save the artwork): the card's ⋮ menu has "Open in new
                tab" and "Copy link" instead. And a blurred or unclassified
                artwork is still no way in — no href, no click. */}
            <ButtonBase
                {...(((effectiveNsfwFlag && !nsfw) || verdictPending)
                    ? null
                    : link(postHref, () => onOpen?.(data, getCanvasBoundingRect())))}
                onContextMenu={e => e.preventDefault()}
                style={{ width: '100%', borderRadius: (renderer === 'xbrz' || renderer === 'tri') ? '21px' : '0px' }}
            >
                <CanvasImage
                    renderer={renderer}
                    mode={mode}
                    id={id}
                    size={size}
                    column_width={column_width}
                    image_width={image_width}
                    image_height={image_height}
                    getImgData={getImgData}
                    renderHex={hexF}
                    renderXbrz={xbrzF}
                    style={imageStyle}
                    renderCrt={crtF}
                    renderTri={triF}
                    className={imageClass}
                    onOpen={() => onOpen?.(data, getCanvasBoundingRect())}
                    nsfwEnabled={nsfw}
                    nsfwFlag={effectiveNsfwFlag}
                    verdictPending={verdictPending}
                    canvasRef={canvasRef} // NEW: Pass the ref down
                    active={hasBeenVisible}
                />
                {/* "Is a NFT", top right of the artwork, for a post minted as
                    an NFT. Floats over the canvas inside the link (ButtonBase
                    is the positioned parent): no room taken, so the card's
                    height — what the masonry measured — is unchanged. */}
                {isNftPost(data) && <NftPill />}
            </ButtonBase>

            <PaperCardActions
                api={api}
                upvoteLoading={upvoteLoading}
                downvoteLoading={downvoteLoading}
                voted={voted}
                voteNonce={voteNonce}
                handleUpvote={handleUpvote}
                handleDownvote={handleDownvote}
                upVotesNumber={upVotesNumber}
                downVotesNumber={downVotesNumber}
                triggerPositiveVotes={triggerPositiveVotes}
                triggerNegativeVotes={triggerNegativeVotes}
                payout={payout}
                data={data}
                voter={voter}
                commentsNumber={commentsNumber}
                showComments={true}
                onCommentsClick={handleCommentsClick}
                commentsHref={postHref ? postHref + POST_DRAWER_TAB_HASHES[1] : null}
            />
        </Card>
    );
}

const PaperCardInnerStyled = withStyles(styles)(PaperCardInner);

const StyledPaperCard = memo(
    ({ ...rest }) => <PaperCardInnerStyled {...rest} />,
    (prev, next) => (
        prev.id === next.id &&
        prev.data === next.data &&
        prev.visible === next.visible &&
        prev.renderer === next.renderer &&
        prev.mode === next.mode &&
        prev.nsfw === next.nsfw &&
        prev.selected === next.selected &&
        prev.locales === next.locales &&
        prev.image_height === next.image_height &&
        prev.image_width === next.image_width &&
        prev.voter === next.voter &&
        prev.showPromoted === next.showPromoted
    )
);

const PaperCard = memo(
    ({ style, key, ...rest }) => (
        <div style={style} key={key}>
            <StyledPaperCard {...rest} />
        </div>
    ),
    (prev, next) => (
        prev.id === next.id &&
        prev.data === next.data &&
        prev.visible === next.visible &&
        prev.renderer === next.renderer &&
        prev.mode === next.mode &&
        prev.nsfw === next.nsfw &&
        prev.selected === next.selected &&
        prev.locales === next.locales &&
        prev.image_height === next.image_height &&
        prev.image_width === next.image_width &&
        prev.voter === next.voter &&
        prev.showPromoted === next.showPromoted &&
        shallowEqual(prev.style, next.style)
    )
);

// Contain render crashes to the single card: a malformed post payload
// now drops one cell with a Retry box instead of white-screening the
// whole feed. resetKey is tied to the post id so a recycled virtualized
// cell that receives a NEW post clears any previous error automatically.
//
// Same shape as withErrorBoundary(PaperCard, {...}), written out so the
// label — shown in the fallback, "Couldn't render this {{label}}." — is
// translated at render: withErrorBoundary() reads its options once, at
// module scope, which would freeze it (blank before the locale loads).
const PaperCardWithBoundary = React.forwardRef(function PaperCardBoundary(props, ref) {
    return (
        <ErrorBoundary
            label={t('components.paper_card.post_card')}
            resetKey={props && props.data && props.data.id}
        >
            <PaperCard {...props} ref={ref} />
        </ErrorBoundary>
    );
});
PaperCardWithBoundary.displayName = 'withErrorBoundary(PaperCard)';

export default PaperCardWithBoundary;