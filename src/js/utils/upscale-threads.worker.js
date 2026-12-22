/**
 * upscale-threads.worker.js
 * ---------------------------------------------------------------------------
 * The CPU upscalers of @pixagram/upscaler on several threads, for
 * upscale-threads.js, which starts this worker and is its only client.
 *
 * It loads the package's threaded build, '@pixagram/upscaler/wasm-threads':
 * the same xBRZ, CRT and hex kernels as '@pixagram/upscaler/wasm', split into
 * bands of rows that a pool of threads renders into one shared memory. The
 * output is byte for byte the single-threaded one. Two things it needs are why
 * it lives here:
 *
 *   - a cross-origin isolated page, for the shared memory (the Worker sends
 *     the two headers, worker/src/isolation.js);
 *   - a worker to call it from: the page's main thread may not wait on the
 *     pool, it would spin instead and gain nothing.
 *
 * The threads are workers of this worker (wasm-bindgen-rayon starts them),
 * so ending this worker ends them and gives the whole heap back.
 *
 * Protocol. Every request carries an `id` and its answer repeats it:
 *   -> { id, type: "start", threads }
 *   <- { id, ok: true, threads }
 *   -> { id, type: "render", algo, data, width, height, scale, args }
 *          algo: "xbrz" | "crt" | "hex"; data: the RGBA source pixels;
 *          args: what the kernel takes after `scale`, as render-pool.js
 *          passes to the single-threaded build
 *   <- { id, ok: true, data, width, height }   data: an ArrayBuffer, transferred
 *   <- { id, ok: false, error }                for a request that failed
 */
import init, {
    initThreadPool,
    get_memory,
    crt_upscale_config,
    hex_upscale_config,
    xbrz_upscale_config,
} from "@pixagram/upscaler/wasm-threads";

const KERNELS = {
    xbrz: xbrz_upscale_config,
    crt: crt_upscale_config,
    hex: hex_upscale_config,
};

let started = null; // Promise<number>: the size of the thread pool

function start(threads) {
    if (!started) {
        started = (async () => {
            await init();
            await initThreadPool(threads);
            return threads;
        })();
    }
    return started;
}

function render(m) {
    const kernel = KERNELS[m.algo];
    if (!kernel) throw new Error("unknown algorithm: " + m.algo);
    const r = kernel(m.data, m.width, m.height, m.scale, ...(m.args || []));
    try {
        // The result is in the module's memory, which is shared between the
        // threads, and pixels on shared memory can be neither an ImageData
        // nor transferred. This copy is the one the page would otherwise
        // make itself; the buffer then moves to the page without another.
        const pixels = new Uint8ClampedArray(r.len);
        pixels.set(new Uint8ClampedArray(get_memory().buffer, r.ptr, r.len));
        return { data: pixels.buffer, width: r.width, height: r.height };
    } finally {
        r.free();
    }
}

self.onmessage = async (ev) => {
    const m = ev.data || {};
    try {
        if (m.type === "start") {
            self.postMessage({ id: m.id, ok: true, threads: await start(m.threads) });
        } else if (m.type === "render") {
            if (!started) throw new Error("not started");
            await started;
            const out = render(m);
            self.postMessage({ id: m.id, ok: true, data: out.data, width: out.width, height: out.height }, [out.data]);
        } else {
            throw new Error("unknown request: " + m.type);
        }
    } catch (e) {
        self.postMessage({ id: m.id, ok: false, error: String((e && e.message) || e) });
    }
};
