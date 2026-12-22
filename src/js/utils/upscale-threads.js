/**
 * upscale-threads.js
 * ---------------------------------------------------------------------------
 * CPU upscales on several threads: the page's side of
 * ./upscale-threads.worker.js, for render-pool.js.
 *
 *   threadedUpscale(algo, imgd, scale, args) -> Promise<ImageData | null>
 *       algo "xbrz" | "crt" | "hex"; args is what the kernel takes after
 *       `scale`. null means "not done here": render-pool.js then takes the
 *       path it had before, so a caller never has to know why.
 *   threadedUpscaleStats() -> { supported, state, threads, renders, failures, lastError }
 *
 * When it runs. Only on a cross-origin isolated page (`crossOriginIsolated`,
 * which the two headers of worker/src/isolation.js switch on): the threads
 * share one WebAssembly memory, and a browser only allows that there. On any
 * other page, and in a browser without it, every call answers null at once.
 *
 * What it changes. The output is byte for byte the one of the single-threaded
 * build. What differs is where and how fast it is made:
 *   - CRT and hex ran on the main thread, which stood still for the length
 *     of the render (a 512 x 512 picture at 6x: a third of a second). They
 *     now run in the worker, on all its threads.
 *   - xBRZ already ran off the main thread, in WasmXbrzPool, where every
 *     worker has a heap of its own and the bands are copied between them.
 *     Here the threads write into one memory.
 *
 * It never holds a picture up for long. A render waits for a worker that is
 * still starting, but only until READY_WAIT_MS after that start began; past
 * that, renders answer null at once and the start goes on behind them.
 *
 * When it gives up. A worker that cannot start, that dies, or that stops
 * answering is ended, and the renders it held answer null. A start that
 * failed is not tried again on the same page. A start that failed with an
 * answer (a script that did not load, no room for the shared heap) cost
 * little, and is tried again on the next page. A start that got no answer at
 * all (thread workers that never come up) made the first pictures wait
 * READY_WAIT_MS: that one is remembered on the device for OFF_MS, so the next
 * visits do not wait for it again. A worker that ran and then died is
 * replaced on the next render; after MAX_FAILURES deaths on a page it is not.
 *
 * Memory. A WebAssembly heap only grows, so the worker keeps the largest
 * render it ever made. It is ended IDLE_MS after the last render, which gives
 * the heap and the threads back; the next CPU render starts a new one (about
 * a tenth of a second).
 */

// Past two cores, one is left to the page: scrolling goes on while a render
// runs. The cap is WasmXbrzPool's (render-pool.js); what more threads would
// gain was not measured.
const MAX_THREADS = 4;
// How long a render waits for a starting worker, counted from the start.
const READY_WAIT_MS = 2500;
// The worker's script, the WebAssembly module and the threads, on a slow
// network. Past this the start has failed.
const START_MS = 20000;
// Longest silence while renders are waiting. The largest render the pool
// asks for (16 MP) takes under a second on a desktop core, which leaves a
// slow phone a wide margin.
const SILENCE_MS = 30000;
const IDLE_MS = 30000;
const MAX_FAILURES = 2;
// A start that got no answer, remembered in localStorage.
const OFF_KEY = "pixa_upscale_threads_off";
const OFF_MS = 24 * 60 * 60 * 1000;

let clientPromise = null; // Promise<client | null>
let liveClient = null;
let startedAt = 0;        // when the current start began (performance.now())
let failures = 0;
let renders = 0;
let busy = 0;             // renders in flight, or about to use the worker
let idleTimer = 0;
let lastError = "";       // for the stats panel: the build drops console calls

const now = () => (typeof performance !== "undefined" ? performance.now() : Date.now());

const logged = new Set();
function logOnce(text, err) {
    lastError = text + " " + ((err && err.message) || String(err));
    const key = text + "|" + ((err && err.message) || String(err));
    if (logged.has(key)) return;
    logged.add(key);
    console.warn("[upscale-threads] " + text, err);
}

// Read once: a start that fails later in this page counts in `failures`.
let rememberedOff = false;
try {
    const at = Number(localStorage.getItem(OFF_KEY));
    rememberedOff = at > 0 && Date.now() - at < OFF_MS;
    if (at > 0 && !rememberedOff) localStorage.removeItem(OFF_KEY);
} catch (e) {}

function rememberSilentStart() {
    try { localStorage.setItem(OFF_KEY, String(Date.now())); } catch (e) {}
}

function supported() {
    return typeof self !== "undefined" && self.crossOriginIsolated === true &&
        typeof SharedArrayBuffer !== "undefined" && typeof Worker !== "undefined";
}

// Only the pixels cross to the worker: a view on a larger buffer would be
// copied whole.
function ownPixels(px) {
    return px.byteOffset === 0 && px.byteLength === px.buffer.byteLength ? px : px.slice();
}

function threadCount() {
    const cores = (typeof navigator !== "undefined" && navigator.hardwareConcurrency) || 2;
    return Math.max(2, Math.min(MAX_THREADS, cores - 1));
}

// `onDead` is called if the worker ends after it started (a crash, or a
// silence): the renders in flight are rejected and the next call starts over.
function createClient(onDead) {
    return new Promise((resolve, reject) => {
        let worker;
        try {
            // Keep this exact form: webpack recognises it and emits the
            // worker file, and the threaded build with it, by itself.
            worker = new Worker(new URL("./upscale-threads.worker.js", import.meta.url), { type: "module" });
        } catch (e) {
            reject(e);
            return;
        }

        const pending = new Map(); // id -> { resolve, reject }
        let seq = 0;
        let started = false;
        let dead = false;
        let watchdog = 0;

        const end = (err) => {
            if (dead) return;
            dead = true;
            clearTimeout(watchdog);
            try { worker.terminate(); } catch (e) {}
            for (const p of pending.values()) p.reject(err);
            pending.clear();
            if (started) onDead(err); else reject(err);
        };
        // One timer for the whole queue, restarted by every answer: renders
        // run one after the other in the worker, so a long queue is not a
        // silence.
        const watch = (ms) => {
            clearTimeout(watchdog);
            if (pending.size) {
                watchdog = setTimeout(() => end(Object.assign(new Error("no answer for " + ms + " ms"), { silent: true })), ms);
            }
        };
        const call = (msg, ms) => new Promise((res, rej) => {
            if (dead) { rej(new Error("worker ended")); return; }
            const id = ++seq;
            pending.set(id, { resolve: res, reject: rej });
            try {
                worker.postMessage(Object.assign({ id }, msg));
            } catch (e) {
                pending.delete(id);
                rej(e);
                return;
            }
            if (pending.size === 1) watch(ms);
        });

        worker.onmessage = (ev) => {
            const m = ev.data || {};
            const p = pending.get(m.id);
            if (!p) return;
            pending.delete(m.id);
            watch(SILENCE_MS);
            if (m.ok) p.resolve(m); else p.reject(new Error(m.error || "worker error"));
        };
        worker.onerror = (ev) => {
            if (ev && ev.preventDefault) ev.preventDefault();
            end(new Error((ev && ev.message) || "worker failed"));
        };
        worker.onmessageerror = () => end(new Error("worker message could not be read"));

        call({ type: "start", threads: threadCount() }, START_MS).then((m) => {
            started = true;
            resolve({
                threads: m.threads,
                // The source pixels are copied to the worker, not moved: they
                // are png-db's, and stay there.
                render: (algo, imgd, scale, args) => call({
                    type: "render", algo, data: ownPixels(imgd.data), width: imgd.width, height: imgd.height, scale, args,
                }, SILENCE_MS),
                dispose: () => {
                    // An end that was asked for is not a failure.
                    started = false;
                    end(new Error("upscale threads ended"));
                },
            });
        }, end);
    });
}

function getClient() {
    if (!clientPromise) {
        let mine = null;
        const forget = () => {
            if (clientPromise === mine) { clientPromise = null; liveClient = null; }
        };
        startedAt = now();
        mine = clientPromise = createClient((err) => {
            failures++;
            forget();
            logOnce("the worker ended; CPU renders are made without it:", err);
        }).then(
            (client) => {
                if (clientPromise === mine) liveClient = client;
                return client;
            },
            (err) => {
                // It did not start: no second attempt on this page, and
                // none on this device for OFF_MS if it kept pictures waiting.
                failures = MAX_FAILURES;
                if (err && err.silent) rememberSilentStart();
                forget();
                logOnce("could not start; CPU renders are made without it:", err);
                return null;
            },
        );
    }
    return clientPromise;
}

function endWhenIdle() {
    clearTimeout(idleTimer);
    idleTimer = setTimeout(async () => {
        if (busy > 0) return;
        const pending = clientPromise;
        clientPromise = null;
        liveClient = null;
        const client = pending && (await pending);
        if (client) client.dispose();
    }, IDLE_MS);
}

function isOff() {
    return rememberedOff || failures >= MAX_FAILURES || !supported();
}

/**
 * Upscale `imgd` in the threaded worker.
 * @param {"xbrz"|"crt"|"hex"} algo
 * @param {ImageData} imgd  left untouched
 * @param {number} scale
 * @param {Array} args      the kernel's arguments after `scale`
 * @returns {Promise<ImageData|null>} null when it was not done here
 */
export async function threadedUpscale(algo, imgd, scale, args) {
    if (isOff()) return null;
    // Counted before the worker is awaited, so that a pending idle end can
    // never take away a worker this render is about to use.
    busy++;
    clearTimeout(idleTimer);
    try {
        const starting = getClient();
        let client = liveClient;
        if (!client) {
            const left = startedAt + READY_WAIT_MS - now();
            if (left <= 0) return null; // still starting: not this picture
            client = await Promise.race([starting, new Promise((res) => setTimeout(res, left))]);
            if (!client) return null;   // not ready in time, or it could not start
        }
        const m = await client.render(algo, imgd, scale, args);
        renders++;
        return new ImageData(new Uint8ClampedArray(m.data), m.width, m.height);
    } catch (err) {
        logOnce(algo + " render failed here and is made without it:", err);
        return null;
    } finally {
        if (--busy === 0) endWhenIdle();
    }
}

/** For the stats panel (window.__PIXA_RENDER_POOL_STATS__). */
export function threadedUpscaleStats() {
    const on = supported();
    return {
        supported: on,
        state: !on ? "unsupported" : (rememberedOff || failures >= MAX_FAILURES) ? "off"
            : liveClient ? "running" : clientPromise ? "starting" : "idle",
        threads: liveClient ? liveClient.threads : 0,
        renders,
        failures,
        lastError,
    };
}
