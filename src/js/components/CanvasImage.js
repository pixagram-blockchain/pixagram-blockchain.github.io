import * as React from 'preact/compat';
import { memo } from 'preact/compat';
import { useCallback, useEffect, useMemo, useRef, useState } from 'preact/hooks';

import { releaseId, getCachedRender, acquireCachedBitmap, playAnimation } from '../utils/render-pool';
import { pngdby } from '../utils/png-db';
import { isStoreBuild } from '../utils/store';

// ── CanvasImage ──────────────────────────────────────────────────────
// The artwork of a card: a canvas that draws the source pixels through the
// render pool with the renderer chosen in Settings, plays an animated GIF /
// WebP, and shows, blurs or hides a mature one. It is what PaperCard draws
// its artwork with, in a file of its own so that a card which is not a feed
// card (the wallet's NFTs, WalletNfts) draws exactly the same way without
// bringing PaperCard along.

// ── Store builds (Google Play / App Store, utils/store.js) ──────────────
// There a mature artwork is HIDDEN instead of blurred — see PaperCard.
const STORE_HIDE = isStoreBuild();

/** The canvas' own style (JSS): goes in a rule whose class is `className`. */
export const CANVAS_IMAGE_STYLE = {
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
};

export function shallowEqual(a, b) {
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

export default CanvasImage;
