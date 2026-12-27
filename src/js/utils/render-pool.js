/**
 * render-pool.js — unified upscaling pool.
 *
 * Merges the former hexagonrenderwasm.js / crtWebgl.js / xbrzwasm.js /
 * render-pool.js into a single module. Paths per algorithm:
 *   - xBRZ: GPU (XbrzGpuRenderer) or CPU
 *   - CRT / HEX: GPU (WebGL2) or CPU
 *   - SQR: nearest-neighbour on a 2D canvas
 *   - TRI: not available in @pixagram/upscaler 0.4.x (no tri_upscale_config,
 *          no TriGpuRenderer); triF / cutF report an error instead of rendering
 * A CPU render of xBRZ, CRT or HEX goes to the first of these that can take
 * it, and all of them give the same bytes:
 *   1. the threaded build in a worker (upscale-threads.js): several threads
 *      on one shared memory, off the main thread. Only on a cross-origin
 *      isolated page;
 *   2. xBRZ only: WasmXbrzPool, bands of rows in up to 4 workers, off the
 *      main thread, on any page;
 *   3. the single-threaded WASM call, on the main thread.
 * Every GPU render falls back to WASM if the GPU throws (context loss,
 * device limits).
 *
 * Package entry points (@pixagram/upscaler 0.4.1+):
 *   '@pixagram/upscaler'       GPU renderers, presets, WasmXbrzPool
 *   '@pixagram/upscaler/wasm'  the WASM module (init, *_upscale_config, get_memory)
 *   '@pixagram/upscaler/wasm-threads'  the same module built for threads;
 *                              only upscale-threads.worker.js imports it
 *
 * Public API:
 *   xbrzF(image_data, scale, callback, terminate, id, mode)
 *   hexF (image_data, scale, callback, terminate, id, mode)
 *   crtF (image_data, scale, callback, terminate, id, mode)
 *   sqrF (image_data, scale, callback, terminate, id, mode)
 *   triF (image_data, scale, callback, terminate, id, mode)
 *   cutF — compatibility alias for triF
 *     callback(info, bitmap)            // see "One format" below
 *   releaseId(id)                       // drops callbacks, KEEPS cached renders
 *   getCachedRender(id, algo, scale)    // is it cached? { width, height } | undefined
 *   acquireCachedBitmap(id, algo, scale)  // consumer-owned bitmap for a cached render
 *   acquireBestCachedBitmap(id, algo)     // …at the largest cached scale for this id
 *   clearRenderCache()
 *   dropRendersAbove(id, bytes)         // evicts one id's renders larger than `bytes`
 *   cappedScale(algo, width, height, scale)  // the scale a render will really use
 *   playAnimation({data, width, height, algorithm, scale, onFrame, onEnd, onError})
 *                                       // animated GIF / WebP, one frame at a time
 *   animationSpec(algo, width, height, scale)  // effect + scale an animation frame gets
 *   configureRenderCache({maxEntries, maxBytes})
 *   configureGpuGuard({maxOutputPixels})
 *   window.__PIXA_RENDER_POOL_STATS__()
 *
 * One format: a finished render is kept as an ImageBitmap and as nothing
 * else. The upscalers produce ImageData (WASM memory, GPU read-back), so
 * each result is turned into a bitmap once, on arrival, and the ImageData
 * is let go: the pool retains no ImageData. Source pixels are the other
 * half of the rule — they stay ImageData, in png-db, which keeps no
 * bitmap. Consumers get callback(info, bitmap):
 *   bitmap  theirs to transferFromImageBitmap() or close()
 *   info    the render's { width, height }, not its pixels
 * Only when the browser cannot make a bitmap at all is a callback given
 * (imageData, undefined) instead, so a consumer that can draw pixels
 * still paints.
 *
 * Render cache: the last MAX_CACHED_RENDERS (default 40) finished
 * upscales are retained, as pool-owned ImageBitmaps, in a global LRU and
 * survive card unmount, so scrolling back repaints without re-decoding or
 * re-upscaling. A cached bitmap never leaves the pool (bitmaps are
 * single-consumer: transferFromImageBitmap detaches whatever the consumer
 * gets): every serve is a clone, createImageBitmap(bitmap), which costs
 * no raster. This is also what makes the dialog's hero animation reactive
 * on reopens and revisits: the flight starts from a ~1 ms clone instead of
 * a decode + upscale. The byte budget scales with navigator.deviceMemory,
 * a render larger than half the budget is handed out but not cached, and
 * the cache is emptied on pagehide.
 *
 * Cold tier: a render evicted from the LRU (up to 4 MiB of pixels, CRT
 * excluded) is PNG-encoded at idle time into a Blob (ColdStore, 64 MiB)
 * and its bitmap closed. Blob bytes live outside the renderer heap, so a
 * scroll-back decodes the PNG, straight into a bitmap, instead of
 * re-running the decode + upscale.
 *
 * Release: the xBRZ worker pool (at most 4 workers) is disposed after
 * 30 s without jobs, the shared WebGL render target and backbuffer are
 * freed (trimMemory) after 30 s without a GPU render or when the page is
 * hidden, and every scratch canvas is shrunk to 1×1 once its pixels have
 * been read. Outputs are capped at 16 MP: the scale is lowered to fit
 * (cappedScale), and an image already too large to double is returned
 * as is.
 *
 * Animations (animated GIF / WebP): never upscaled as a whole and never
 * cached. playAnimation() streams the frames through a WasmAnimationPool
 * worker one at a time (decode, composite, upscale, transfer as a bitmap);
 * the consumer paints each bitmap into its canvas and the next one is only
 * requested when it is about to be due. See the "Animated GIF / WebP"
 * section below.
 *
 * GPU size guard: what crashes the GPU is never the scale factor itself
 * but the output surface it implies (imgd.width*scale × imgd.height*scale
 * RGBA). Before any GPU render the pool checks those output dimensions
 * against the device's probed texture/renderbuffer/viewport limit and a
 * configurable pixel budget; oversized jobs silently take the WASM path
 * instead of resetting the driver.
 */

// vtracer is imported on demand (only the xBRZ > 8x path uses it): a static
// import instantiated its WebAssembly module, whose heap can never shrink,
// on every feed visit.
import {
    CrtGpuRenderer,
    HexGpuRenderer,
    XbrzGpuRenderer,
    XBRZ_PRESETS,
    WasmXbrzPool,
    WasmAnimationPool,
    trimMemory,
} from '@pixagram/upscaler';
import { idle } from "./idle";
import { createSlicer, yieldToMain } from "./time-slice";
import { ColdStore } from "./memory-kit";
import { threadedUpscale, threadedUpscaleStats } from "./upscale-threads";
// The WASM module is its own entry point: the package root exports only the
// GPU renderers, presets and helpers, so importing init / *_upscale_config
// from '@pixagram/upscaler' resolves to undefined.
import init, {
    get_memory,
    crt_upscale_config,
    hex_upscale_config,
    xbrz_upscale_config,
} from '@pixagram/upscaler/wasm';

// ── Logging ──────────────────────────────────────────────────────────
// A failure usually repeats for every card on screen (context loss, a
// missing algorithm), so each distinct message is logged once.
const loggedMessages = new Set();

function logOnce(level, text, err) {
    const key = text + "|" + ((err && err.message) || String(err));
    if (loggedMessages.has(key)) return;
    loggedMessages.add(key);
    console[level]("[render-pool] " + text, err);
}

function isGpuMode(mode) {
    return ("" + mode).toUpperCase() === "GPU";
}

// ── WASM bootstrap ────────────────────────────────────────────────────
/**
 * Initialise the main-thread WASM module once per JS context (the promise
 * is memoised on globalThis). It starts as soon as this module loads, but
 * nothing waits on it up front: GPU renders never need it and CPU renders
 * await it just before calling into WASM, so importing this module never
 * blocks on a WASM download. A failed init is forgotten, so the next CPU
 * render retries.
 *
 * There is no thread pool to start here: @pixagram/upscaler/wasm is
 * single-threaded. Threads are upscale-threads.js's (the threaded build,
 * in a worker, on a cross-origin isolated page), and multi-core xBRZ
 * without them comes from WasmXbrzPool below, which needs neither
 * SharedArrayBuffer nor cross-origin isolation.
 */
function ensureUpscalerReady() {
    return (globalThis.__upscalerReady ??= init().then(
        () => undefined,
        (err) => {
            globalThis.__upscalerReady = undefined;
            throw err;
        },
    ));
}

if (typeof window !== "undefined") {
    ensureUpscalerReady().catch((err) => {
        logOnce("warn", "WASM init failed; CPU renders will retry:", err);
    });
}

/**
 * Copy a WASM upscale result out of linear memory into a fresh ImageData,
 * then free the result handle. The copy is required: the view aliases WASM
 * memory, which is reused by the next call and detached whenever the heap
 * grows.
 */
function wasmResultToImageData(r) {
    try {
        const view = new Uint8ClampedArray(get_memory().buffer, r.ptr, r.len);
        return new ImageData(new Uint8ClampedArray(view), r.width, r.height);
    } finally {
        r.free();
    }
}

// ── Multi-core CPU xBRZ ──────────────────────────────────────────────
// Where the threaded build cannot run (upscale-threads.js: a page that is
// not cross-origin isolated, or a start that failed), CPU-mode xBRZ runs in
// a WasmXbrzPool: the image is split into bands of
// rows rendered on all cores in module workers, so the main thread stays
// free for scrolling, and the result is byte-identical to
// xbrz_upscale_config. Created on first use; if the workers can't start
// (CSP, unsupported browser) CPU xBRZ stays on the main thread.
//
// Memory: every worker is its own JS isolate with its own WebAssembly heap,
// and a heap only grows, so each worker keeps the largest band it ever
// rendered. The pool is therefore capped at 4 workers and terminated after
// XBRZ_POOL_IDLE_MS without a job; the next CPU render starts a new one.
let xbrzPoolPromise = null;
let xbrzPoolInstance = null; // for the stats panel
let xbrzPoolBusy = 0;        // jobs in flight (or about to use the pool)
let xbrzPoolIdleTimer = 0;
const XBRZ_POOL_MAX_WORKERS = 4;
const XBRZ_POOL_IDLE_MS = 30000;

function getXbrzPool() {
    if (!xbrzPoolPromise) {
        const cores = (typeof navigator !== "undefined" && navigator.hardwareConcurrency) || 2;
        const workers = Math.max(1, Math.min(XBRZ_POOL_MAX_WORKERS, cores - 1));
        xbrzPoolPromise = WasmXbrzPool.create({ workers }).then(
            (pool) => (xbrzPoolInstance = pool),
            (err) => {
                logOnce("warn", "xBRZ worker pool unavailable; CPU xBRZ runs on the main thread:", err);
                return null;
            },
        );
    }
    return xbrzPoolPromise;
}

function disposeXbrzPoolWhenIdle() {
    clearTimeout(xbrzPoolIdleTimer);
    xbrzPoolIdleTimer = setTimeout(async () => {
        if (xbrzPoolBusy > 0) return;
        const pending = xbrzPoolPromise;
        xbrzPoolPromise = null;
        xbrzPoolInstance = null;
        const pool = pending && (await pending);
        if (pool) {
            try { pool.dispose(); } catch (e) {}
        }
    }, XBRZ_POOL_IDLE_MS);
}

const XBRZ_CPU = XBRZ_PRESETS.smooth; // same preset as the GPU path

// What each kernel takes after `scale`. One list per algorithm, given to the
// threaded build (upscale-threads.js) and to the single-threaded call alike,
// so the two can never be handed different settings.
const XBRZ_ARGS = [
    XBRZ_CPU.equalColorTolerance, XBRZ_CPU.centerDirectionBias,
    XBRZ_CPU.dominantDirectionThreshold, XBRZ_CPU.steepDirectionThreshold,
];
// warpX, warpY, scanHardness, scanOpacity, maskOpacity, then enableWarp,
// enableScanlines, enableMask: the values of the GPU path in crtUpscale().
const CRT_ARGS = [0.015, 0.02, -4.0, 0.5, 0.3, true, true, true];
// The raw wasm export takes numbers, not the strings the GPU options
// accept: orientation 0 = flat-top (1 = pointy-top), colors are
// 0xRRGGBBAA u32 values. The old per-file version passed strings here
// and only worked through implicit >>>0 coercion to 0.
const HEX_ARGS = [
    /* orientation  */ 0,
    /* draw_borders */ false,
    /* border_color */ 0x00000000,
    /* thickness    */ 0,
    /* background   */ 0x00000000,
];

async function xbrzCpu(imgd, scale) {
    // On a cross-origin isolated page: the threaded build, in its worker.
    // null when it is not available or did not manage: carry on as before.
    const threaded = await threadedUpscale("xbrz", imgd, scale, XBRZ_ARGS);
    if (threaded) return threaded;
    // The pool clamps scales to 2..8; the WASM call clamps to 1..8. Above 1x
    // both give identical output, so only scale < 2 stays on the main thread.
    if (scale >= 2) {
        // Count the job BEFORE awaiting the pool, so a pending idle dispose
        // can never terminate a pool that this job is about to use.
        xbrzPoolBusy++;
        clearTimeout(xbrzPoolIdleTimer);
        try {
            const pool = await getXbrzPool();
            if (pool) {
                // The pool returns fresh, caller-owned pixels: wrap without a copy.
                const o = await pool.upscale(imgd, { ...XBRZ_CPU, scale });
                return new ImageData(o.data, o.width, o.height);
            }
        } finally {
            if (--xbrzPoolBusy === 0) disposeXbrzPoolWhenIdle();
        }
    }
    await ensureUpscalerReady();
    const r = xbrz_upscale_config(imgd.data, imgd.width, imgd.height, scale, ...XBRZ_ARGS);
    return wasmResultToImageData(r);
}

// ── Animated GIF / WebP ──────────────────────────────────────────────
// An animation is never upscaled as a whole. Its frames go through a
// WasmAnimationPool worker one at a time: the worker keeps the compressed
// file and one canvas per animation and renders one frame per request into
// its single output buffer; the page keeps the frame on screen (inside the
// consumer's canvas) and, for the moment it takes to paint it, the next one.
// The next frame is requested just before it is due, so nothing waits in a
// queue. Frames never enter the render cache: a cached frame would be one of
// many, and holding many is exactly what this avoids.
//
// Players pause while their canvas is off screen (the consumer reports it via
// setInView) and while the page is hidden - after their first frame, which
// is always fetched, so a card mounted in the masonry's overscan band is
// painted like a still one before it scrolls in. The decoders live in the
// animation build of the WASM module, which only the workers ever load; the
// pool is ended ANIM_POOL_IDLE_MS after the last player stops.
const ANIM_POOL_IDLE_MS = 30000;
// One rendered frame is at most 4 MP (16 MiB): the scale is lowered to fit.
const ANIM_MAX_OUTPUT_PIXELS = 4 * 1024 * 1024;
// Canvases above 4 MP are not animated: they show their first frame (png-db
// decodes it like any still image).
export const ANIM_MAX_SOURCE_PIXELS = 4 * 1024 * 1024;

let animPoolPromise = null;
let animPoolInstance = null; // for the stats panel
let animPoolIdleTimer = 0;
let animPoolFailed = false;
const animPlayers = new Set();
let pageHidden = typeof document !== "undefined" && document.visibilityState === "hidden";

const nowMs = () => (typeof performance !== "undefined" ? performance.now() : Date.now());

function closeBitmap(bmp) {
    if (bmp) { try { bmp.close(); } catch (e) {} }
}

function getAnimPool() {
    if (animPoolFailed) return Promise.resolve(null);
    if (!animPoolPromise) {
        const cores = (typeof navigator !== "undefined" && navigator.hardwareConcurrency) || 2;
        animPoolPromise = WasmAnimationPool.create({ workers: cores >= 6 ? 2 : 1 }).then(
            (pool) => (animPoolInstance = pool),
            (err) => {
                // CSP, no module workers...: animated artworks stay on their
                // first frame for the rest of the session.
                animPoolFailed = true;
                animPoolPromise = null;
                logOnce("warn", "animation workers unavailable; animated artworks show their first frame:", err);
                return null;
            },
        );
    }
    return animPoolPromise;
}

function disposeAnimPoolWhenIdle() {
    clearTimeout(animPoolIdleTimer);
    animPoolIdleTimer = setTimeout(async () => {
        if (animPlayers.size > 0) return;
        const pending = animPoolPromise;
        animPoolPromise = null;
        animPoolInstance = null;
        const pool = pending && (await pending);
        if (pool) { try { pool.dispose(); } catch (e) {} }
    }, ANIM_POOL_IDLE_MS);
}

if (typeof document !== "undefined" && typeof document.addEventListener === "function") {
    document.addEventListener("visibilitychange", () => {
        pageHidden = document.visibilityState === "hidden";
        if (!pageHidden) for (const p of animPlayers) p.poke();
    });
}

/**
 * The effect and scale an animation frame is rendered with: the still
 * path's algorithm (same presets), xBRZ at most 8x (above 8x the still path
 * refines through a vtracer composite, far too slow per frame; the canvas
 * stretches the rest), at most ANIM_MAX_OUTPUT_PIXELS per frame. 'sqr', 'tri'
 * (not in @pixagram/upscaler 0.5) and anything that cannot be doubled play
 * the composited source frames as they are: the consumer's canvas scales
 * them (`pixelated` for square).
 */
export function animationSpec(algorithm, width, height, scale) {
    const fit = Math.floor(Math.sqrt(ANIM_MAX_OUTPUT_PIXELS / Math.max(1, width * height)));
    let s = Math.min(Math.floor(scale) || 1, fit);
    if (algorithm === "xbrz") s = Math.min(s, 8);
    if (s < 2) return { effect: "none" };
    if (algorithm === "xbrz") return { effect: "xbrz", options: { ...XBRZ_CPU, scale: s } };
    // Same parameters as crtUpscale / hexUpscale (the defaults of the WASM calls).
    if (algorithm === "crt") return { effect: "crt", options: { scale: s } };
    if (algorithm === "hex") {
        return { effect: "hex", options: { scale: s, orientation: "flat-top", drawBorders: false, borderColor: 0, borderThickness: 0, backgroundColor: 0 } };
    }
    return { effect: "none" };
}

class AnimationPlayer {
    constructor(opts) {
        this.opts = opts;
        this.spec = animationSpec(opts.algorithm, opts.width, opts.height, opts.scale);
        this.stopped = false;
        this.inView = true;
        this.stream = null;
        this.wake = null; // ends the current sleep / pause wait
        this.frames = 0;
        animPlayers.add(this);
        clearTimeout(animPoolIdleTimer);
        this.done = this.run()
            .catch((err) => {
                if (this.stopped) return;
                logOnce("warn", "animation playback failed; the last frame stays on screen:", err);
                if (this.opts.onError) { try { this.opts.onError(err, this.frames); } catch (e) {} }
            })
            .finally(() => this.cleanup());
    }

    get paused() {
        return !this.inView || pageHidden;
    }

    /** Off-screen players stop requesting frames until they come back. */
    setInView(inView) {
        inView = !!inView;
        if (this.inView === inView) return;
        this.inView = inView;
        this.poke();
    }

    poke() {
        const w = this.wake;
        this.wake = null;
        if (w) w();
    }

    stop() {
        if (this.stopped) return;
        this.stopped = true;
        // A frame still in flight resolves to null and is freed by the pool.
        if (this.stream) this.stream.close();
        this.poke();
    }

    sleep(ms) {
        return new Promise((resolve) => {
            const t = setTimeout(() => { this.wake = null; resolve(); }, ms);
            this.wake = () => { clearTimeout(t); resolve(); };
        });
    }

    async waitWhilePaused() {
        while (!this.stopped && this.paused) {
            await new Promise((resolve) => { this.wake = resolve; });
        }
    }

    async run() {
        const pool = await getAnimPool();
        if (this.stopped) return;
        if (!pool) throw new Error("animation workers unavailable");
        const stream = await pool.open(this.opts.data, this.spec, { maxPixels: ANIM_MAX_SOURCE_PIXELS });
        if (this.stopped) { stream.close(); return; }
        this.stream = stream;
        const plays = stream.loopCount; // 0 = forever
        const avgDelay = Math.max(20, stream.durationMs / Math.max(1, stream.frameCount));
        let play = 1;
        let cost = 0; // request -> arrival, smoothed
        let due = 0;  // when the next frame should show (0: as soon as it arrives)
        let skip = 0;
        for (;;) {
            // Frame 0 is fetched even off screen: the canvas shows it like a still.
            if (this.frames > 0) await this.waitWhilePaused();
            if (this.stopped) return;
            if (due) {
                // Ask for the frame so that it arrives just as it is due: the
                // page never holds a decoded frame it is not showing.
                const lead = due - cost - nowMs();
                if (lead > 4) {
                    await this.sleep(lead);
                    if (this.stopped) return;
                    if (this.paused) { due = 0; continue; }
                }
            }
            const t0 = nowMs();
            const frame = await stream.next({ wrap: plays === 0 || play < plays, skip });
            skip = 0;
            if (this.stopped) { closeBitmap(frame && frame.bitmap); return; }
            if (!frame) {
                // Finite loop count done: the last frame stays on screen.
                if (this.opts.onEnd) this.opts.onEnd();
                return;
            }
            if (frame.looped) play++;
            const arrived = nowMs();
            cost = cost ? cost * 0.75 + (arrived - t0) * 0.25 : arrived - t0;
            let bitmap = frame.bitmap;
            if (!bitmap && frame.data) {
                // A worker without createImageBitmap sent pixels instead.
                bitmap = await createImageBitmap(new ImageData(frame.data, frame.width, frame.height));
                if (this.stopped) { closeBitmap(bitmap); return; }
            }
            if (due > arrived + 1) {
                await this.sleep(due - arrived);
                if (this.stopped) { closeBitmap(bitmap); return; }
            }
            this.frames++;
            // The bitmap is the consumer's: it transfers or closes it.
            this.opts.onFrame(bitmap, frame);
            if (!stream.animated) return; // a single frame: nothing to play
            const shown = nowMs();
            const late = due ? shown - due : 0;
            if (late > 2 * Math.max(frame.delay, avgDelay)) {
                // Far behind (slow device, busy worker): drop frames - the
                // worker still composites them, it only skips rendering and
                // the transfer - and re-anchor the clock to now.
                skip = Math.min(30, Math.floor(late / avgDelay));
                due = shown + frame.delay;
            } else {
                due = (due || shown) + frame.delay;
            }
        }
    }

    cleanup() {
        animPlayers.delete(this);
        if (this.stream) this.stream.close();
        this.stream = null;
        if (animPlayers.size === 0) disposeAnimPoolWhenIdle();
    }
}

/**
 * Plays an animated GIF / WebP, one frame at a time, off the main thread.
 *
 *   opts.data       the encoded file (png-db's get_animation().data)
 *   opts.width/height  its canvas size
 *   opts.algorithm  'xbrz' | 'hex' | 'crt' | 'sqr' | 'tri'
 *   opts.scale      the scale the still path would use (see animationSpec)
 *   opts.onFrame(bitmap, frame)  every frame; the ImageBitmap is the
 *                   consumer's to transfer or close. `frame` has index,
 *                   delay, width, height.
 *   opts.onEnd()    a finite loop count has played out (last frame stays)
 *   opts.onError(err, framesShown)  playback could not start or broke off
 *
 * Returns { stop(), setInView(bool), done }. Call stop() on unmount; report
 * the canvas leaving / entering the viewport with setInView.
 */
export function playAnimation(opts) {
    return new AnimationPlayer(opts);
}

// ── GPU renderer lifecycle (one lazy singleton per algorithm) ────────
const gpuFactories = {
    crt:  () => CrtGpuRenderer.create(),
    hex:  () => HexGpuRenderer.create(),
    xbrz: () => XbrzGpuRenderer.create(),
};

const gpuRenderers = {};

/**
 * Lazily create (or re-create after a lost WebGL context / dispose) the GPU
 * renderer for an algorithm. The stale instance is disposed first so the
 * shared-context reference count doesn't leak across re-creations.
 */
function getGpuRenderer(algo) {
    let r = gpuRenderers[algo];
    if (!r || !r.isReady()) {
        if (r && typeof r.dispose === "function") {
            try { r.dispose(); } catch (e) {}
        }
        r = gpuRenderers[algo] = gpuFactories[algo]();
    }
    return r;
}

function disposeGpu(algo) {
    const r = gpuRenderers[algo];
    if (r && typeof r.dispose === "function") {
        try { r.dispose(); } catch (e) {}
    }
    gpuRenderers[algo] = undefined;
}

/** Dispose every GPU renderer except `keep` (pass null to dispose all). */
function disposeGpuExcept(keep) {
    for (const algo of Object.keys(gpuFactories)) {
        if (algo !== keep) disposeGpu(algo);
    }
}

function disposeAll() {
    disposeGpuExcept(null);
}

/**
 * Run a GPU render; on any GPU error (lost context, limits, no WebGL2)
 * dispose that renderer and return null so the caller takes the WASM path.
 */
function tryGpu(algo, imgd, options) {
    try {
        const o = getGpuRenderer(algo).render(imgd, options);
        return new ImageData(o.data, o.width, o.height);
    } catch (err) {
        logOnce("warn", `${algo} GPU render failed; using WASM:`, err);
        disposeGpu(algo);
        return null;
    }
}

// ── GPU size guard ───────────────────────────────────────────────────
// The scale factor isn't what crashes the GPU — the output surface is:
// outW = imgd.width * scale, outH = imgd.height * scale. Past
// MAX_TEXTURE_SIZE the allocation fails or resets the driver; even
// inside the limit a huge RGBA target (outW*outH*4 bytes) can exhaust
// VRAM or run the draw long enough to trip the OS watchdog (TDR).
// Probe the device limits once, then gate every GPU path on the OUTPUT
// dimensions; oversized jobs take the WASM path instead.
let gpuLimitsCache = null;

function getGpuLimits() {
    if (gpuLimitsCache) return gpuLimitsCache;
    let maxDim = 4096; // conservative floor if probing fails
    try {
        const gl = new OffscreenCanvas(1, 1).getContext("webgl2");
        if (gl) {
            maxDim = Math.min(
                gl.getParameter(gl.MAX_TEXTURE_SIZE),
                gl.getParameter(gl.MAX_RENDERBUFFER_SIZE),
            );
            const vp = gl.getParameter(gl.MAX_VIEWPORT_DIMS);
            if (vp && vp.length >= 2) maxDim = Math.min(maxDim, vp[0], vp[1]);
            const lose = gl.getExtension("WEBGL_lose_context");
            if (lose) lose.loseContext(); // release the probe context now
        }
    } catch (e) {}
    gpuLimitsCache = { maxDim };
    return gpuLimitsCache;
}

// Budget BELOW the hard limit: 16k×16k is legal on most desktops yet
// still ~1 GiB RGBA — enough to reset a weak driver on its own.
// 16 MP output ≈ 64 MB. Tune per device tier via configureGpuGuard.
let MAX_GPU_OUTPUT_PIXELS = 16 * 1024 * 1024;

/** Tune the GPU output budget at runtime (e.g. lower on weak devices). */
export function configureGpuGuard({ maxOutputPixels } = {}) {
    if (Number.isFinite(maxOutputPixels) && maxOutputPixels > 0) {
        MAX_GPU_OUTPUT_PIXELS = maxOutputPixels;
    }
}

/** True when imgd × scale fits the GPU (dimension limit + pixel budget). */
function gpuCanHandle(imgd, scale) {
    const outW = imgd.width * scale;
    const outH = imgd.height * scale;
    if (!(outW > 0) || !(outH > 0)) return false;
    const { maxDim } = getGpuLimits();
    if (outW > maxDim || outH > maxDim) return false;
    if (outW * outH > MAX_GPU_OUTPUT_PIXELS) return false;
    return true;
}

// ── Per-algorithm upscalers (GPU / WASM) ─────────────────────────────

async function crtUpscale(imgd, scale, mode = "CPU") {
    if (isGpuMode(mode) && scale < 6 && gpuCanHandle(imgd, scale)) {
        const out = tryGpu("crt", imgd, {
            scale: scale,          // 2-32 (default: 3)
            warpX: 0.015,          // Horizontal curvature (default: 0.015)
            warpY: 0.02,           // Vertical curvature (default: 0.02)
            scanHardness: -4.0,    // Scanline sharpness (default: -4.0)
            scanOpacity: 0.5,      // Scanline intensity (default: 0.5)
            maskOpacity: 0.3,      // Shadow mask intensity (default: 0.3)
            enableWarp: true,      // Enable barrel distortion
            enableScanlines: true, // Enable scanlines
            enableMask: true,      // Enable shadow mask
        });
        if (out) return out;
    }
    // WASM/CPU path: the threaded build in its worker where the page allows
    // it (upscale-threads.js), the main thread otherwise.
    disposeGpu("crt");
    const threaded = await threadedUpscale("crt", imgd, scale, CRT_ARGS);
    if (threaded) return threaded;
    await ensureUpscalerReady();
    const r = crt_upscale_config(imgd.data, imgd.width, imgd.height, scale, ...CRT_ARGS);
    return wasmResultToImageData(r);
}

async function hexUpscale(imgd, scale, mode = "CPU") {
    if (isGpuMode(mode) && scale < 8 && gpuCanHandle(imgd, scale)) {
        const out = tryGpu("hex", imgd, {
            scale,
            orientation: 'flat-top',
            drawBorders: false,
            borderColor: "#00000000",
            borderThickness: 0,
            backgroundColor: "#00000000",
        });
        if (out) return out;
    }
    disposeGpu("hex");
    const threaded = await threadedUpscale("hex", imgd, scale, HEX_ARGS);
    if (threaded) return threaded;
    await ensureUpscalerReady();
    const r = hex_upscale_config(imgd.data, imgd.width, imgd.height, scale, ...HEX_ARGS);
    return wasmResultToImageData(r);
}

// TRI is not part of @pixagram/upscaler 0.4.x (no tri_upscale_config, no
// TriGpuRenderer). Fail with a clear message rather than a ReferenceError;
// wire the real calls in here once the package provides them.
async function triUpscale() {
    throw new Error("TRI is not available in @pixagram/upscaler 0.4.x (no tri_upscale_config / TriGpuRenderer)");
}

// xBRZ keeps its hybrid pipeline: native xBRZ up to 8x, then a vtracer SVG
// composite for larger factors.
//
// The composite is 2048² for a 128² artwork, and drawing the SVG at that size
// (thousands of paths) then reading it back used to be one task, in the middle
// of the post's opening transition: 90 ms on a desktop, 360 ms on a phone. Now
// createImageBitmap rasterizes the SVG at its final size, which browsers do
// off the main thread, and what is left, two plain copies, is done a band at a
// time (see time-slice). Bands and copies are pixel-aligned: same picture.
const COMPOSITE_BAND_PX = 256;

function loadImage(url) {
    return new Promise((resolve, reject) => {
        const img = document.createElement("img");
        img.onload = () => resolve(img);
        img.onerror = () => reject(new Error("the SVG could not be decoded"));
        img.src = url;
    });
}

/** `base` enlarged to `width` × `height` with the SVG at `url` drawn over it. */
async function compositeSvg(base, url, width, height) {
    const img = await loadImage(url);
    let layer = null;
    try {
        layer = await createImageBitmap(img, { resizeWidth: width, resizeHeight: height });
    } catch (e) {} // no SVG source or no resize here: the element is drawn as before
    const over = layer || img;
    const overW = layer ? layer.width : (img.naturalWidth || img.width);
    const overH = layer ? layer.height : (img.naturalHeight || img.height);
    // An <img> is rasterized again for every draw: one band then.
    const bandHeight = layer ? Math.min(COMPOSITE_BAND_PX, height) : height;

    // Software-backed (willReadFrequently): the pixels are read right back.
    const under = new OffscreenCanvas(base.width, base.height);
    const band = new OffscreenCanvas(width, bandHeight);
    try {
        under.getContext("2d", { willReadFrequently: true }).putImageData(base, 0, 0);
        const ctx = band.getContext("2d", { willReadFrequently: true });
        const out = new ImageData(width, height);
        const pause = createSlicer();
        for (let y = 0; y < height; y += bandHeight) {
            const waiting = pause();
            if (waiting) await waiting;
            const rows = Math.min(bandHeight, height - y);
            ctx.setTransform(1, 0, 0, 1, 0, -y);
            ctx.clearRect(0, y, width, bandHeight);
            ctx.drawImage(under, 0, 0, base.width, base.height, 0, 0, width, height);
            ctx.drawImage(over, 0, 0, overW, overH, 0, 0, width, height);
            out.data.set(ctx.getImageData(0, 0, width, rows).data, y * width * 4);
        }
        return out;
    } finally {
        // These pixels live outside the JS heap: let go of them now, not at
        // the next garbage collection.
        if (layer) layer.close();
        under.width = under.height = band.width = band.height = 1;
        img.removeAttribute("src");
    }
}

async function xbrzUpscale(imgd, scale, tempCallback, processN = 1, mode = "GPU") {
    let imgd2 = null;
    // 8x is included in the GPU gate: the size guard, not the scale
    // ceiling, is what keeps the driver alive — a small sprite at 8x is a
    // trivial target, a large input reroutes to WASM before allocation.
    if (isGpuMode(mode) && scale <= 8 && gpuCanHandle(imgd, scale)) {
        imgd2 = tryGpu("xbrz", imgd, { ...XBRZ_PRESETS.smooth, scale });
    }
    if (!imgd2) {
        disposeGpu("xbrz");
        imgd2 = await xbrzCpu(imgd, scale);
    }

    if (scale <= 8) {
        return imgd2;
    }

    // scale > 8: hand the 8x result over immediately, then refine through
    // the vtracer SVG path and resolve with the composited final image.
    // The preview is cached under the final key until the composite
    // replaces it; it must never be kept in the cold tier under that key
    // (the caller delivers it flagged as a preview).
    tempCallback(imgd2);
    let svg_url;
    try {
        const { default: createSVG } = await import("./vtracer");
        // vtracer's prepareCanvas rewrites its input's pixels in place, and
        // imgd2 is still needed: it is the base layer of the composite
        // below, and the final result if the SVG path fails. Give vtracer
        // a copy, which only lives while the SVG is traced.
        const tracerInput = new ImageData(new Uint8ClampedArray(imgd2.data), imgd2.width, imgd2.height);
        svg_url = await createSVG(tracerInput, "blob", processN);
    } catch (e) {
        // vtracer failed — keep the 8x result instead of hanging the pipeline.
        console.warn("[render-pool] createSVG failed; keeping 8x xbrz result:", e);
        return imgd2;
    }
    // If the SVG fails to decode, don't hang the pipeline: settle with the 8x
    // result the consumer already received.
    const scaleUp = Math.ceil(scale / Math.round(Math.min(scale, 8)));
    try {
        return await compositeSvg(imgd2, svg_url, Math.round(imgd2.width * scaleUp), Math.round(imgd2.height * scaleUp));
    } catch (e) {
        console.warn("[render-pool] SVG composite failed; keeping 8x xbrz result:", e);
        return imgd2;
    } finally {
        URL.revokeObjectURL(svg_url);
    }
}

// ── Square (nearest-neighbor) upscaler ────────────────────────────────
// Same output as before; runs on main thread. The two canvases are now
// reused scratch surfaces instead of
// fresh DOM canvases per call, and willReadFrequently keeps them
// software-backed so getImageData doesn't stall on a GPU sync each time.
let sqrCanvas = null;
let sqrCanvas2 = null;
let sqrContext = null;
let sqrContext2 = null;

function ensureSqrScratch() {
    if (sqrCanvas) return;
    sqrCanvas = new OffscreenCanvas(1, 1);
    sqrCanvas2 = new OffscreenCanvas(1, 1);
    sqrContext = sqrCanvas.getContext("2d", { willReadFrequently: true });
    sqrContext2 = sqrCanvas2.getContext("2d", { willReadFrequently: true });
}

function upscale_square(imgd, scale) {
    ensureSqrScratch();
    sqrCanvas.width = imgd.width * scale;
    sqrCanvas.height = imgd.height * scale;
    sqrCanvas2.width = imgd.width;
    sqrCanvas2.height = imgd.height;
    // Resizing a canvas resets its context state — re-apply after sizing.
    sqrContext.imageSmoothingEnabled = false;
    sqrContext2.imageSmoothingEnabled = false;
    sqrContext2.putImageData(imgd, 0, 0);
    sqrContext.drawImage(sqrCanvas2, 0, 0, sqrCanvas2.width, sqrCanvas2.height, 0, 0, sqrCanvas.width, sqrCanvas.height);
    const out = sqrContext.getImageData(0, 0, sqrCanvas.width, sqrCanvas.height);
    // Shrink right after the read: these pixels live outside the JS heap, for
    // as long as the canvas has its size. A 512² source at 6x otherwise pins
    // a 3072² (36 MiB) software canvas for the session.
    sqrCanvas.width = 1; sqrCanvas.height = 1;
    sqrCanvas2.width = 1; sqrCanvas2.height = 1;
    return out;
}

// ── Worker manager ────────────────────────────────────────────────────
// Workers are created once and reused. `onmessage` is wired at creation
// time and routes every reply through the module-level `received()`
// function — we never overwrite `onmessage` per request, so closures from
// past requests don't pin state across postMessage round-trips.
class WorkerManager {
    constructor(scripts) {
        this.workers = new Map(); // workerName -> { worker, type }
        this.workerScripts = scripts;
    }

    createWorker(workerName, workerScript, isShared = false) {
        if (this.workers.has(workerName)) {
            return this.workers.get(workerName).worker;
        }

        const blob = new Blob([workerScript], { type: 'application/javascript' });
        const workerURL = URL.createObjectURL(blob);
        let worker;

        if (isShared) {
            worker = new SharedWorker(workerURL);
            worker.port.onmessage = (event) => {
                // event.data is [imgd, id, algorithm]
                received(event.data[0], event.data[1], event.data[2]);
            };
            worker.port.start();
        } else {
            worker = new Worker(workerURL);
            worker.onmessage = (event) => {
                received(event.data[0], event.data[1], event.data[2]);
            };
        }

        // The Blob URL is no longer needed once the worker has been
        // instantiated; release it so it doesn't leak in document state.
        try { URL.revokeObjectURL(workerURL); } catch (e) {}

        this.workers.set(workerName, { worker, type: isShared ? 'shared' : 'dedicated' });
        return worker;
    }

    sendDataToWorker(workerName, data, options = {}, id) {
        let workerObj = this.workers.get(workerName);
        if (!workerObj) {
            if (typeof this.workerScripts[workerName] !== "undefined") {
                this.createWorker(workerName, this.workerScripts[workerName], false);
                workerObj = this.workers.get(workerName);
            } else {
                throw new Error(`Worker ${workerName} not found`);
            }
        }

        const { worker, type } = workerObj;
        const message = { type: options.type || 'default', data, id, algorithm: workerName };
        const transferables = [];

        if (options.type === 'canvas') {
            const offscreen = options.canvas.transferControlToOffscreen();
            message.canvas = offscreen;
            transferables.push(offscreen);
        } else if (options.type === 'sharedBuffer') {
            message.sharedArrayBuffer = options.sharedArrayBuffer;
            transferables.push(options.sharedArrayBuffer);
        } else if (options.type === 'imageData') {
            message.imageData = data.data;
        }

        if (type === 'dedicated') {
            worker.postMessage(message, transferables);
        } else if (type === 'shared') {
            worker.port.postMessage(message, transferables);
        }
    }

    terminateWorker(workerName) {
        const workerObj = this.workers.get(workerName);
        if (workerObj) {
            if (workerObj.type === 'dedicated') {
                workerObj.worker.onmessage = null;
                workerObj.worker.terminate();
            } else if (workerObj.type === 'shared') {
                workerObj.worker.port.onmessage = null;
                workerObj.worker.port.close();
            }
            this.workers.delete(workerName);
        }
    }
}

const manager = new WorkerManager({});

// ── Per-algorithm state ──────────────────────────────────────────────
// callbacks[key] → consumer callback (closes over a DOM canvas — must be
//                  cleared aggressively on consumer unmount via releaseId)
// bitmaps[key]   → { bmp, bytes, info, preview }: the cached render, a
//                  pool-owned ImageBitmap (the render cache)
// timestamp[key] → LRU recency tick for the render cache
// latest[key]    → ticket of the newest delivery in flight for the key
//
// The cached bitmap is the ONLY copy of a render the pool keeps: there is
// no ImageData behind it. It is NEVER handed to a consumer (a consumer's
// bitmaprenderer context would detach it via transferFromImageBitmap
// and close() it — the failure mode the old bitmap cache died of).
// Consumers always receive a clone; the cached bitmap stays home, is
// validated for detachment on every access, and is closed when it leaves
// the cache.
const ALGORITHMS = ['xbrz', 'hex', 'crt', 'tri', 'sqr'];

let workerState = {
    xbrz: { worker: false, callbacks: {}, bitmaps: {}, timestamp: {}, latest: {} },
    hex:  { worker: false, callbacks: {}, bitmaps: {}, timestamp: {}, latest: {} },
    sqr:  { worker: false, callbacks: {}, bitmaps: {}, timestamp: {}, latest: {} },
    crt:  { worker: false, callbacks: {}, bitmaps: {}, timestamp: {}, latest: {} },
    tri:  { worker: false, callbacks: {}, bitmaps: {}, timestamp: {}, latest: {} },
};

// ── Render cache policy ──────────────────────────────────────────────
// The cache answers one question: "did we already upscale this exact
// content at this exact scale with this exact algorithm?" Keys are
// `${contentHash}-${algorithm}-${scale}`, so column-width changes and
// renderer switches miss cleanly and coexist.
//
// Retention is bounded two ways:
//   MAX_CACHED_RENDERS — keep the N most recently used finished renders,
//                        global across algorithms. This is the "scroll
//                        back through the last screens instantly" budget.
//   MAX_CACHED_BYTES   — safety ceiling so a burst of unusually large
//                        outputs can't pile up N × multi-MB surfaces.
// Recency uses a monotonic tick rather than Date.now()|0 — the old int32
// truncation of an epoch timestamp overflows and can misorder the LRU.
let workerStateSize = 0;   // bytes of cached bitmaps across the pool (w*h*4)
let workerStateCount = 0;  // number of cached renders across the pool
let lruTick = 0;

let MAX_CACHED_RENDERS = 40;
let MAX_CACHED_BYTES = 128 * 1024 * 1024;

// Size the budget to the device instead of 128 MiB everywhere.
// navigator.deviceMemory is a rounded GB value that only Chromium reports;
// elsewhere 4 GB is assumed.
{
    const gb = (typeof navigator !== "undefined" && navigator.deviceMemory) || 4;
    MAX_CACHED_BYTES = (gb <= 2 ? 24 : gb <= 4 ? 48 : 96) * 1024 * 1024;
}
// Leaving the page: nothing in the render cache is worth keeping.
if (typeof addEventListener === "function") {
    addEventListener("pagehide", () => clearRenderCache());
}

// A single render bigger than half the byte budget is served but not
// cached: inserting it would evict every card render, then itself.
function cacheableBytes(bytes) {
    return bytes <= MAX_CACHED_BYTES / 2;
}

// ── Cold tier ────────────────────────────────────────────────────────
// Card-size renders evicted from the cache above are PNG-encoded in idle
// time and kept as Blobs, whose bytes live in the browser process (paged
// to disk when its Blob pool fills), not in this page. A re-show decodes
// the PNG, straight into a bitmap, instead of decoding the source and
// upscaling again. Pixel art compresses well (about 15x for xBRZ, 58x
// hex, 116x nearest-neighbour at 8x); CRT scanlines barely compress
// (about 3x), so CRT is skipped.
const COLD_MAX_ENTRY_BYTES = 4 * 1024 * 1024; // card-size renders only
const COLD_MAX_QUEUED = 4;                     // evicted bitmaps waiting to encode
const coldRenders = new ColdStore({ maxBytes: 64 * 1024 * 1024 });
let coldEncodeChain = Promise.resolve();
let coldEncodesQueued = 0;

/** PNG-encode a bitmap. The scratch canvas is software-backed and is
 *  shrunk as soon as the encoder is done with it (like the scratch canvases above). */
async function bitmapToBlob(bmp) {
    const width = bmp.width;
    const height = bmp.height;
    if (!(width > 0) || !(height > 0)) throw new Error("bitmap is detached");
    let canvas;
    if (typeof OffscreenCanvas !== "undefined") {
        canvas = new OffscreenCanvas(width, height);
    } else {
        canvas = document.createElement("canvas");
        canvas.width = width;
        canvas.height = height;
    }
    try {
        const ctx = canvas.getContext("2d", { willReadFrequently: true });
        if (!ctx) throw new Error("no 2D context");
        ctx.drawImage(bmp, 0, 0);
        if (typeof canvas.convertToBlob === "function") {
            return await canvas.convertToBlob({ type: "image/png" });
        }
        return await new Promise((resolve, reject) => {
            canvas.toBlob((blob) => (blob ? resolve(blob) : reject(new Error("PNG encode failed"))), "image/png");
        });
    } finally {
        canvas.width = 1;
        canvas.height = 1;
    }
}

/**
 * Offer an evicted render to the cold tier. Returns true when the tier took
 * the bitmap — it then closes it once the PNG exists (or the encode failed)
 * — and false when the bitmap stays with the caller.
 */
function keepCold(algorithm, key, rec) {
    // `preview`: the 8x pass of an xBRZ render above 8x (see xbrzUpscale).
    // Evicted while vtracer still runs, it would otherwise be kept under
    // the final render's key, and every later scroll-back would show it.
    if (algorithm === "crt" || rec.preview) return false;
    if (rec.bytes > COLD_MAX_ENTRY_BYTES || !(rec.bmp.width > 0)) return false;
    if (coldEncodesQueued >= COLD_MAX_QUEUED || coldRenders.has(key)) return false;
    if (typeof OffscreenCanvas === "undefined" && typeof document === "undefined") return false;
    const bmp = rec.bmp;
    coldEncodesQueued++;
    idle(() => {
        // One encode at a time; each holds one full-size canvas while it runs.
        coldEncodeChain = coldEncodeChain
            .then(() => bitmapToBlob(bmp))
            .then((blob) => coldRenders.put(key, blob))
            .catch(() => {})
            .finally(() => { closeBitmap(bmp); coldEncodesQueued--; });
    });
    return true;
}

/** A render kept in the cold tier, decoded straight into a bitmap that
 *  belongs to the caller; null on a miss, or when the Blob no longer
 *  decodes (the entry is then dropped). */
async function loadCold(fullId) {
    let blob = null;
    try { blob = await coldRenders.getBlob(fullId); } catch (e) { return null; }
    if (!blob) return null;
    try {
        const bmp = await createImageBitmap(blob);
        if (bmp.width > 0 && bmp.height > 0) return bmp;
        closeBitmap(bmp);
    } catch (e) {}
    coldRenders.delete(fullId).catch(() => {});
    return null;
}

// ── GPU memory ───────────────────────────────────────────────────────
// In GPU mode the shared WebGL context keeps its framebuffer texture at the
// last output size (up to 64 MiB). Give it back when the page is hidden and
// after GPU_TRIM_IDLE_MS without a render; it is re-created on the next one.
const GPU_TRIM_IDLE_MS = 30000;
let gpuTrimTimer = 0;

function trimGpuMemory() {
    try { trimMemory(); } catch (e) {}
}

function trimGpuWhenIdle() {
    clearTimeout(gpuTrimTimer);
    gpuTrimTimer = setTimeout(trimGpuMemory, GPU_TRIM_IDLE_MS);
}

if (typeof document !== "undefined" && typeof document.addEventListener === "function") {
    document.addEventListener("visibilitychange", () => {
        if (document.visibilityState === "hidden") trimGpuMemory();
    });
}

/** Tune render-cache bounds at runtime (e.g. lower on constrained devices).
 *  `maxBitmaps` / `maxBitmapBytes` used to bound a second, bitmap copy of
 *  the cached renders. The cache is that one set of bitmaps now, so they
 *  are accepted and ignored: `maxEntries` / `maxBytes` are the bounds. */
export function configureRenderCache({ maxEntries, maxBytes } = {}) {
    if (Number.isFinite(maxEntries) && maxEntries >= 0) MAX_CACHED_RENDERS = maxEntries | 0;
    if (Number.isFinite(maxBytes) && maxBytes >= 0) MAX_CACHED_BYTES = maxBytes;
    trimRenderCache();
}

// Switching algorithms: terminate the workers for inactive algorithms
// and drop their callbacks. Cached renders are kept — the LRU evicts
// them, and they're what makes switching back cheap.
function terminateOtherWorkers(currentWorker) {
    for (const worker in workerState) {
        if (worker !== currentWorker) {
            manager.terminateWorker(worker);
            workerState[worker].callbacks = {};
        }
    }
}

/** Remove one cached render and fix the global accounting. Its bitmap is
 *  the only copy of those pixels: with `keep`, the cold tier may take it
 *  (see keepCold); otherwise it is closed right here. */
function dropEntry(algorithm, key, keep = true) {
    const state = workerState[algorithm];
    const rec = state.bitmaps[key];
    if (rec === undefined) return;
    delete state.bitmaps[key];
    delete state.timestamp[key];
    workerStateSize -= rec.bytes;
    workerStateCount -= 1;
    if (workerStateSize < 0) workerStateSize = 0;
    if (workerStateCount < 0) workerStateCount = 0;
    if (!keep || !keepCold(algorithm, key, rec)) closeBitmap(rec.bmp);
}

/** The cached render for a key, or null. Self-heals: a bitmap that reads
 *  as detached (width 0 — someone transferred or closed a borrowed
 *  reference) is dropped instead of served. */
function liveEntry(algorithm, key) {
    const rec = workerState[algorithm].bitmaps[key];
    if (rec === undefined) return null;
    if (!(rec.bmp.width > 0)) { dropEntry(algorithm, key, false); return null; }
    return rec;
}

/** File `bmp` as the render for a key; the pool owns it from here on. It
 *  replaces whatever the key held (the xbrz>8x path overwrites the 8x
 *  preview with the SVG composite), then the cache is trimmed to budget
 *  without evicting the key just filed: its first clone is about to be
 *  made. */
function storeRender(algorithm, key, bmp, bytes, info, preview) {
    const state = workerState[algorithm];
    dropEntry(algorithm, key, false); // replaced pixels are closed, never kept cold
    state.bitmaps[key] = { bmp, bytes, info, preview: !!preview };
    state.timestamp[key] = ++lruTick;
    workerStateSize += bytes;
    workerStateCount += 1;
    trimRenderCache(algorithm, key);
}

/**
 * A consumer-owned clone of a cached render: bitmap → bitmap, so no
 * raster and no ImageData (Chromium does not even copy the pixels: the
 * clone, and the canvas it is transferred into, share the cached bitmap's
 * store). Whatever this resolves to belongs to the caller (safe to
 * transferFromImageBitmap / close) — never the cached bitmap itself.
 *
 * Resolves to null when the key is not cached, or when its bitmap can no
 * longer be cloned (closed or lost under us). That entry is forgotten, and
 * the caller renders again as on a miss.
 */
async function cloneRender(algorithm, key) {
    const rec = liveEntry(algorithm, key);
    if (!rec) return null;
    try {
        const clone = await createImageBitmap(rec.bmp);
        if (clone.width > 0) return clone;
        closeBitmap(clone);
    } catch (e) {}
    // (Unless a newer render has taken the key while we waited.)
    if (workerState[algorithm].bitmaps[key] === rec) dropEntry(algorithm, key, false);
    return null;
}

// Evict the least recently used render across ALL algorithms, never the
// protected key. Callbacks are untouched: cache eviction must never cancel
// a live consumer (the old implementation deleted callbacks here, which
// under memory pressure could drop the final xbrz>8x composite for a
// still-mounted card).
function evictOldestGlobal(protectAlgo, protectKey) {
    let bestAlgo = null;
    let bestKey = null;
    let bestVal = Infinity;
    for (let i = 0; i < ALGORITHMS.length; i++) {
        const a = ALGORITHMS[i];
        const ts = workerState[a].timestamp;
        for (const k in ts) {
            if (a === protectAlgo && k === protectKey) continue;
            if (ts[k] < bestVal) { bestVal = ts[k]; bestAlgo = a; bestKey = k; }
        }
    }
    if (bestKey === null) return false;
    dropEntry(bestAlgo, bestKey);
    return true;
}

function trimRenderCache(protectAlgo, protectKey) {
    while (workerStateCount > MAX_CACHED_RENDERS || workerStateSize > MAX_CACHED_BYTES) {
        if (!evictOldestGlobal(protectAlgo, protectKey)) break;
    }
}

/** Drop every cached render (does not touch live callbacks). */
export function clearRenderCache() {
    for (const algo of ALGORITHMS) {
        const bitmaps = workerState[algo].bitmaps;
        for (const k in bitmaps) closeBitmap(bitmaps[k].bmp);
        workerState[algo].bitmaps = {};
        workerState[algo].timestamp = {};
    }
    workerStateSize = 0;
    workerStateCount = 0;
}

/**
 * Drop this id's cached renders larger than `bytes`, at any scale and for
 * every algorithm. Dialogs call it when they close: a dialog-size render
 * (16-36 MiB) is rarely shown again, while card-size ones are.
 */
export function dropRendersAbove(id, bytes) {
    if (id == null) return;
    for (const algo of ALGORITHMS) {
        const bitmaps = workerState[algo].bitmaps;
        const prefix = id + "-" + algo + "-";
        for (const k in bitmaps) {
            if (k.startsWith(prefix) && bitmaps[k].bytes > bytes) dropEntry(algo, k);
        }
    }
}

/**
 * Cache-first lookup. Tells whether the finished render for
 * id+algorithm+scale is cached, and bumps its recency: returns its
 * { width, height }, or undefined on a miss. There are no pixels to
 * return: the pool keeps bitmaps, not ImageData. A consumer that hits here
 * can skip the ENTIRE source pipeline for this draw — no base64 decode, no
 * PNG/WEBP decode, no upscale — and paint a clone from
 * acquireCachedBitmap().
 */
export function getCachedRender(id, algorithm, scale) {
    const state = workerState[algorithm];
    if (!state) return undefined;
    const key = id + "-" + algorithm + "-" + scale;
    const rec = liveEntry(algorithm, key);
    if (!rec) return undefined;
    state.timestamp[key] = ++lruTick;
    return rec.info;
}

/** Clone the cached render under `key` for a consumer; null synchronously
 *  on a miss. Shared by the two acquire* lookups below. */
function serveCached(algorithm, key, scale) {
    const rec = liveEntry(algorithm, key);
    if (!rec) return null;
    workerState[algorithm].timestamp[key] = ++lruTick;
    const info = rec.info;
    return cloneRender(algorithm, key).then((bitmap) => {
        if (!bitmap) throw new Error("cached render is no longer servable");
        // `imgd` used to be the cached ImageData. It is kept, as the
        // render's { width, height }, for callers that read its size.
        return { bitmap, scale, width: info.width, height: info.height, imgd: info };
    });
}

/**
 * Consumer-owned bitmap for a cached render. Returns null SYNCHRONOUSLY
 * on a miss (so callers can branch without awaiting), else a Promise of
 * { bitmap, scale, width, height } where `bitmap` is the caller's to
 * consume (transferFromImageBitmap / close): a clone of the cached one.
 * The promise rejects if the entry stopped being servable while the clone
 * was made; render again then, as on a miss.
 */
export function acquireCachedBitmap(id, algorithm, scale) {
    const state = workerState[algorithm];
    if (!state) return null;
    return serveCached(algorithm, id + "-" + algorithm + "-" + scale, scale);
}

/**
 * Like acquireCachedBitmap, but at the LARGEST scale the pool still
 * holds for id+algorithm. This is the hero's fallback source: when the
 * clicked card's canvas is gone (virtualized away, reopen after close,
 * deep link back), the freshest pixels available are usually the card-
 * or dialog-scale render already sitting in the LRU — fly those and let
 * the sharper pass run after landing. Null synchronously on a total miss.
 */
export function acquireBestCachedBitmap(id, algorithm) {
    const state = workerState[algorithm];
    if (!state) return null;
    const prefix = id + "-" + algorithm + "-";
    let bestKey = null;
    let bestScale = -Infinity;
    for (const k in state.bitmaps) {
        if (!k.startsWith(prefix)) continue;
        const s = parseFloat(k.slice(prefix.length));
        if (Number.isFinite(s) && s > bestScale) { bestScale = s; bestKey = k; }
    }
    if (bestKey === null) return null;
    return serveCached(algorithm, bestKey, bestScale);
}

// ── Delivery ─────────────────────────────────────────────────────────
// A finished render arrives as the upscaler's ImageData (received) or,
// from the cold tier, already as a bitmap. Either way ONE bitmap is filed
// for it and the live consumer, if any, gets a clone. The ImageData is
// not kept: once its bitmap exists, nothing in the pool references it.
//
// A key can have two deliveries in flight (xbrz>8x: the 8x preview, then
// the SVG composite), and each one waits on createImageBitmap. Tickets
// keep them in order: a delivery that is no longer the newest for its key
// closes what it made and stays silent.
let deliverySeq = 0;

function openDelivery(state, key) {
    return (state.latest[key] = ++deliverySeq);
}

function closeDelivery(state, key, ticket) {
    if (state.latest[key] === ticket) delete state.latest[key];
}

/**
 * File `bmp` as the render for `key` and hand the registered consumer (if
 * one is still mounted) a clone of its own. Resolves to false only when a
 * consumer is waiting and no bitmap could be made for it.
 */
async function deliver(algorithm, key, bmp, preview, ticket) {
    const state = workerState[algorithm];
    if (state.latest[key] !== ticket) { closeBitmap(bmp); return true; }

    const info = Object.freeze({ width: bmp.width, height: bmp.height });
    const bytes = bmp.width * bmp.height * 4;

    if (!cacheableBytes(bytes)) {
        // Too big to share the cache with card renders: the consumer gets
        // the only copy. Whatever the key held shows older pixels.
        dropEntry(algorithm, key, false);
        const cb = state.callbacks[key];
        if (typeof cb !== "function") { closeBitmap(bmp); return true; }
        cb(info, bmp);
        return true;
    }

    // Filed even when the consumer has already unmounted. Virtualized
    // feeds release cards freely while renders are in flight; retaining
    // the result is the point of the render cache (scrolling back repaints
    // from here with zero recompute), and it is bounded by the LRU.
    storeRender(algorithm, key, bmp, bytes, info, preview);
    if (typeof state.callbacks[key] !== "function") { trimRenderCache(); return true; }

    const clone = await cloneRender(algorithm, key);
    trimRenderCache(); // only a budget of zero entries evicts the new key here
    // Re-check after the await: a newer delivery may have taken over, or
    // the consumer may have unmounted while the clone was made.
    if (state.latest[key] !== ticket) { closeBitmap(clone); return true; }
    const cb = state.callbacks[key];
    if (typeof cb !== "function") { closeBitmap(clone); return true; }
    if (!clone) return false;
    cb(info, clone);
    return true;
}

// ── Worker reply handler ─────────────────────────────────────────────
const LARGE_RENDER_BYTES = 4 * 1024 * 1024;

// A finished render, as the upscaler's ImageData `r`. Turns it into the
// pool's bitmap, files that and serves the consumer; `r` itself is not
// retained. `preview` marks the 8x pass of an xbrz>8x render, which calls
// this twice per key — the 8x preview, then the SVG composite.
async function received(r, id2, algorithm2, preview = false) {
    const state = workerState[algorithm2];
    if (!state || !r) return;
    const ticket = openDelivery(state, id2);
    try {
        if (!cacheableBytes(r.width * r.height * 4) && typeof state.callbacks[id2] !== "function") {
            // Too big to cache and nobody is waiting for it: there is no
            // bitmap to make. The key's previous pixels are stale all the same.
            dropEntry(algorithm2, id2, false);
            return;
        }

        // The copy into the bitmap, and what the consumer does with it, are
        // each worth a task of their own once the render is dialog-sized.
        const large = r.width * r.height * 4 > LARGE_RENDER_BYTES;
        let bmp = null;
        try {
            if (large) await yieldToMain();
            bmp = await createImageBitmap(r, 0, 0, r.width, r.height);
            if (large) await yieldToMain();
        } catch (err) {
            logOnce("warn", "no bitmap for a finished render; it is handed over as pixels and not cached:", err);
        }
        if (bmp && (await deliver(algorithm2, id2, bmp, preview, ticket))) return;

        // The browser could not make the bitmap (or the consumer's clone of
        // it), so nothing is cached. Hand the pixels themselves to the
        // consumer — its fallback path can still draw from ImageData.
        if (state.latest[id2] !== ticket) return;
        dropEntry(algorithm2, id2, false);
        const cb = state.callbacks[id2];
        if (typeof cb === "function") cb(r, undefined);
    } finally {
        closeDelivery(state, id2, ticket);
    }
}

// ── Main entry ────────────────────────────────────────────────────────
// Every render is capped at MAX_OUTPUT_PIXELS (64 MiB of RGBA), on the CPU
// path too: dialogs ask for at least 6x, so a 2000×2000 photo used to
// become a 12000² render (549 MiB), and a 40 MP artwork far more. A source
// too large to upscale at least 2x within the cap is shown as is.
const MAX_OUTPUT_PIXELS = 16 * 1024 * 1024;

/** Largest integer scale whose output fits MAX_OUTPUT_PIXELS. */
function fitScale(width, height) {
    return Math.floor(Math.sqrt(MAX_OUTPUT_PIXELS / Math.max(1, width * height)));
}

/**
 * The scale a render will actually use for a `width` × `height` source:
 * the requested one, lowered so the output fits MAX_OUTPUT_PIXELS. xBRZ
 * above 8x renders 8x and composites an SVG at 8 × ceil(scale / 8), so that
 * composite is what must fit. 1 means the source is served as is (too large
 * to double within the cap). Callers that wait for the final pass of a
 * progressive xBRZ render size their target with this, not with the scale
 * they asked for, or the pass they wait for never comes.
 */
export function cappedScale(algorithm, width, height, scale) {
    const fit = fitScale(width, height);
    if (fit < 2) return 1;
    let s = Math.min(scale, fit);
    if (algorithm === "xbrz" && s > 8 && 8 * Math.ceil(s / 8) > fit) {
        s = fit >= 16 ? Math.floor(fit / 8) * 8 : 8;
    }
    return s;
}

async function processWorker(algorithm, image_data, scale, callback, terminate = false, id, mode = "GPU") {
    if (fitScale(image_data.width, image_data.height) < 2) {
        // Too large to upscale within the cap: serve the source as is,
        // uncached (it is the decoder's own ImageData), with a bitmap of its
        // own, since consumers transfer the bitmap they get (PostDialog).
        // Registered like a render so releaseId() still cancels it.
        const asIsId = id + "-" + algorithm + "-1";
        workerState[algorithm].callbacks[asIsId] = callback;
        let bmp;
        try { bmp = await createImageBitmap(image_data); } catch (e) { bmp = undefined; }
        const cb = workerState[algorithm].callbacks[asIsId];
        if (typeof cb !== "function") {
            if (bmp) { try { bmp.close(); } catch (e) {} }
            return;
        }
        try { cb(image_data, bmp); } catch (err) { logOnce("error", `${algorithm} consumer failed:`, err); }
        return;
    }
    scale = cappedScale(algorithm, image_data.width, image_data.height, scale); // before fullId, so cache keys match the real scale

    const fullId = id + "-" + algorithm + "-" + scale;
    terminateOtherWorkers(algorithm);
    const state = workerState[algorithm];
    state.callbacks[fullId] = callback;

    // Cache hit: serve a clone of the cached bitmap. (The old path handed
    // out the cached bitmap object itself, which the consumer then
    // detached via transferFromImageBitmap and close()d — poisoning the
    // cache for every later hit on that key.)
    const cached = liveEntry(algorithm, fullId);
    if (cached) {
        state.timestamp[fullId] = ++lruTick;
        const bmp = await cloneRender(algorithm, fullId);
        if (bmp) {
            const cb = state.callbacks[fullId];
            if (typeof cb !== "function") {
                closeBitmap(bmp);
                return;
            }
            try { cb(cached.info, bmp); } catch (e) {}
            return;
        }
        // No longer servable (closed or lost under us): render it again.
    }

    // Cold tier: a card render evicted earlier, kept as a PNG Blob. Only a
    // miss falls through to a fresh render; an error thrown by the consumer
    // must not, or it would be called a second time.
    const fromCold = await loadCold(fullId);
    if (fromCold) {
        const ticket = openDelivery(state, fullId);
        let served = true;
        try { served = await deliver(algorithm, fullId, fromCold, false, ticket); }
        catch (err) { logOnce("error", `${algorithm} consumer failed:`, err); }
        finally { closeDelivery(state, fullId, ticket); }
        if (served) return;
        // Decoded, but no bitmap could be handed over: render it again.
    }

    if (workerState[algorithm].worker) {
        manager.sendDataToWorker(algorithm, {
            data: image_data,
            scale: scale,
        }, {
            type: 'imageData',
        }, fullId);
        return;
    }

    // Main-thread WASM/WebGL path. In CPU mode no GPU renderer should stay
    // alive; in GPU mode the just-used renderer is kept and the others are
    // released (they all share one WebGL context, so this trims textures,
    // not contexts). Whether a GPU-eligible call actually renders on the
    // GPU is decided inside each upscaler: mode + scale gate + gpuCanHandle
    // (the output-size guard) — an oversized job, or a GPU error, falls
    // through to WASM.
    if (!isGpuMode(mode)) {
        disposeAll();
    }

    try {
        if (algorithm === "hex") {
            const imgd = await hexUpscale(image_data, scale, mode);
            await received(imgd, fullId, algorithm);
            disposeGpuExcept("hex");
        } else if (algorithm === "xbrz") {
            // Only the xbrz/vtracer path consumes the live-callback count.
            const n = Object.keys(workerState[algorithm].callbacks).length;
            const imgd = await xbrzUpscale(image_data, scale, (tempImgd) => {
                // The 8x preview of a render above 8x; the composite follows.
                received(tempImgd, fullId, algorithm, true)
                    .catch((err) => logOnce("error", `${algorithm} consumer failed:`, err));
            }, n, mode);
            await received(imgd, fullId, algorithm);
            disposeGpuExcept("xbrz");
        } else if (algorithm === "crt") {
            const imgd = await crtUpscale(image_data, scale, mode);
            await received(imgd, fullId, algorithm);
            disposeGpuExcept("crt");
        } else if (algorithm === "tri") {
            const imgd = await triUpscale(image_data, scale, mode);
            await received(imgd, fullId, algorithm);
            disposeGpuExcept("tri");
        } else if (algorithm === "sqr") {
            disposeAll();
            const imgd = await upscale_square(image_data, scale);
            await received(imgd, fullId, algorithm);
        }
    } catch (err) {
        // The consumer gets no frame for this request (as before), but the
        // error is reported instead of escaping as an unhandled rejection.
        logOnce("error", `${algorithm} render failed:`, err);
    }
    if (isGpuMode(mode)) trimGpuWhenIdle();
}

// ── Public API: per-algorithm shortcuts ──────────────────────────────
function run(algorithm, image_data, scale, callback, terminate, id, mode) {
    processWorker(algorithm, image_data, scale, callback, terminate, id, mode)
        .catch((err) => logOnce("error", `${algorithm} request failed:`, err));
}

export function xbrzF(image_data, scale, callback, terminate, id, mode) {
    run('xbrz', image_data, scale, callback, terminate, id, mode);
}

export function hexF(image_data, scale, callback, terminate, id, mode) {
    run('hex', image_data, scale, callback, terminate, id, mode);
}

export function crtF(image_data, scale, callback, terminate, id, mode) {
    run('crt', image_data, scale, callback, terminate, id, mode);
}

export function triF(image_data, scale, callback, terminate, id, mode) {
    run('tri', image_data, scale, callback, terminate, id, mode);
}

// Compatibility alias for earlier integrations; routes to TRI.
export function cutF(image_data, scale, callback, terminate, id, mode) {
    run('tri', image_data, scale, callback, terminate, id, mode);
}

export function sqrF(image_data, scale, callback, terminate, id, mode) {
    run('sqr', image_data, scale, callback, terminate, id, mode);
}

// ── Public API: consumer lifecycle ───────────────────────────────────
// Call this from a component's unmount cleanup. It releases the pool's
// reference to the consumer CALLBACK — the closure that pins a DOM
// canvas, which is the actual leak vector — but deliberately KEEPS the
// cached renders: they are bitmaps the pool owns, they're bounded by the
// LRU, and they're exactly what makes remounting the same card (scroll
// away, scroll back) paint instantly instead of re-running the whole
// decode + upscale pipeline.
export function releaseId(id) {
    if (id == null) return;
    for (const algorithm of ALGORITHMS) {
        const state = workerState[algorithm];
        const prefix = id + "-" + algorithm + "-";

        // Drop callbacks for every scale of this id. Most cards only
        // use one scale, but a renderer switch (xbrz→hex) or a column
        // width change can register multiple.
        const cbKeys = Object.keys(state.callbacks);
        for (let i = 0; i < cbKeys.length; i++) {
            if (cbKeys[i].startsWith(prefix)) {
                delete state.callbacks[cbKeys[i]];
            }
        }
    }
}

// Optional: expose pool stats for debugging in DevTools.
// Inspect via: window.__PIXA_RENDER_POOL_STATS__()
if (typeof window !== 'undefined') {
    window.__PIXA_RENDER_POOL_STATS__ = function () {
        const out = {
            // The render cache: ImageBitmaps only (w*h*4 bytes each).
            totalBytes: workerStateSize,
            totalCached: workerStateCount,
            // The same bitmaps again, under the names of the former
            // two-tier cache: there is no second set, and no ImageData.
            bitmapBytes: workerStateSize,
            bitmapCached: workerStateCount,
            imageDataBytes: 0,
            limits: {
                maxEntries: MAX_CACHED_RENDERS, maxBytes: MAX_CACHED_BYTES,
                maxBitmaps: MAX_CACHED_RENDERS, maxBitmapBytes: MAX_CACHED_BYTES,
            },
            // probedMaxDim is null until the first GPU-eligible render
            // runs the probe (getGpuLimits is lazy).
            gpuGuard: {
                probedMaxDim: gpuLimitsCache ? gpuLimitsCache.maxDim : null,
                maxOutputPixels: MAX_GPU_OUTPUT_PIXELS,
            },
            // 0 until the first CPU xBRZ render starts the pool (or if it
            // could not start and CPU xBRZ runs on the main thread), and
            // again after the pool is ended for being idle.
            cpuXbrzWorkers: xbrzPoolInstance ? xbrzPoolInstance.size : 0,
            // The threaded build (upscale-threads.js): whether this page can
            // run it, whether its worker is up, with how many threads, and
            // how many CPU renders it has made.
            cpuThreads: threadedUpscaleStats(),
            // Animated GIF / WebP: workers, decoders open in them, players.
            animations: {
                workers: animPoolInstance ? animPoolInstance.size : 0,
                streams: animPoolInstance ? animPoolInstance.streamCount : 0,
                players: animPlayers.size,
            },
            coldBytes: coldRenders.bytesInMemory,
            algorithms: {},
        };
        for (const a of ALGORITHMS) {
            out.algorithms[a] = {
                callbacks: Object.keys(workerState[a].callbacks).length,
                cached: Object.keys(workerState[a].bitmaps).length,
                masters: Object.keys(workerState[a].bitmaps).length, // = cached
            };
        }
        return out;
    };
}