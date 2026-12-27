/**
 * argon2-bench.worker.js
 * ---------------------------------------------------------------------------
 * Times one Argon2id derivation, for argon2-bench.js, its only client.
 *
 * autoTuneParams() (pq-secure-vault.js) derives keys of up to 128 MiB to find
 * the heaviest profile this device can afford. On the page's thread that is
 * one uninterruptible WASM call: half a second on a desktop, several seconds
 * on a phone, right after the first paint. Here it costs the page nothing.
 *
 * Nothing secret comes near this file: the password and the salt are random
 * bytes made here, and only the time taken goes back. PINs are still derived
 * by pq-secure-vault.js, on the page's thread, with buffers it can zero.
 *
 * Protocol. Every request carries an `id` and its answer repeats it:
 *   <- { type: "ready" }                         the script and its WASM are in
 *   -> { id, memoryKib, iterations, parallelism }
 *   <- { id, ok: true, ms }
 *   <- { id, ok: false, error }                  e.g. no memory for the profile
 */
import { argon2id } from "hash-wasm/dist/argon2.umd.min";

const derive = (memorySize, iterations, parallelism) => argon2id({
    password: crypto.getRandomValues(new Uint8Array(8)),
    salt: crypto.getRandomValues(new Uint8Array(16)),
    parallelism,
    iterations,
    memorySize,
    hashLength: 32,
    outputType: "binary",
});

self.onmessage = async (ev) => {
    const { id, memoryKib, iterations, parallelism } = ev.data || {};
    try {
        const start = performance.now();
        await derive(memoryKib, iterations, parallelism);
        self.postMessage({ id, ok: true, ms: performance.now() - start });
    } catch (e) {
        self.postMessage({ id, ok: false, error: String((e && e.message) || e) });
    }
};

// Compile the WASM before the first measurement, as initSecureVault() does.
derive(256, 1, 1).then(
    () => self.postMessage({ type: "ready" }),
    (e) => { throw e; },
);
