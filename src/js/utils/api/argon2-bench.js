/**
 * argon2-bench.js
 * ---------------------------------------------------------------------------
 * Runs autoTuneParams()'s benchmark in a worker (argon2-bench.worker.js), so
 * that measuring the device does not freeze the page.
 *
 *   const bench = await openArgon2Bench();   // null: no worker here
 *   const ms = await bench.measure({ memoryKib, iterations, parallelism });
 *   bench.close();
 *
 * measure() rejects when the profile cannot run (usually its memory cannot be
 * allocated) or when the worker is lost. The caller steps down to a lighter
 * profile, as it does for a derivation that throws.
 */
const START_MS = 15000;   // the script, its chunk and its WASM
const MEASURE_MS = 60000; // one derivation; a phone needs a few seconds

export function openArgon2Bench() {
    return new Promise((resolve) => {
        let worker;
        try {
            // Keep this exact form: webpack recognises it and emits the
            // worker file by itself.
            worker = new Worker(new URL("./argon2-bench.worker.js", import.meta.url), { type: "module" });
        } catch (e) {
            resolve(null);
            return;
        }

        let seq = 0;
        let pending = null; // { id, resolve, reject, timer }
        let dead = false;

        const settle = (fn, value) => {
            const p = pending;
            pending = null;
            clearTimeout(p.timer);
            p[fn](value);
        };
        // Ends the worker, which gives its memory (up to 128 MiB) back at once.
        const close = (error) => {
            if (dead) return;
            dead = true;
            clearTimeout(startTimer);
            try { worker.terminate(); } catch (e) {}
            if (pending) settle("reject", error || new Error("benchmark closed"));
            resolve(null); // no effect once "ready" has resolved it
        };
        const measure = (profile) => new Promise((res, rej) => {
            if (dead) { rej(new Error("benchmark worker ended")); return; }
            const id = ++seq;
            pending = {
                id, resolve: res, reject: rej,
                timer: setTimeout(() => close(new Error("no answer from the benchmark worker")), MEASURE_MS),
            };
            worker.postMessage({
                id,
                memoryKib: profile.memoryKib,
                iterations: profile.iterations,
                parallelism: profile.parallelism,
            });
        });

        const startTimer = setTimeout(close, START_MS);
        worker.onmessage = (ev) => {
            const m = ev.data || {};
            if (m.type === "ready") {
                clearTimeout(startTimer);
                resolve({ measure, close: () => close() });
            } else if (pending && m.id === pending.id) {
                if (m.ok) settle("resolve", m.ms);
                else settle("reject", new Error(m.error));
            }
        };
        worker.onerror = (ev) => {
            if (ev && ev.preventDefault) ev.preventDefault();
            close(new Error((ev && ev.message) || "benchmark worker failed"));
        };
    });
}
