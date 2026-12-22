// The page's side of the threaded upscaler: src/js/utils/upscale-threads.js.
//
// It is the app's code, not the Worker's. It is tested here because this is
// the test run the deployment has, and because what it guards is tied to the
// Worker: the threads only run on the cross-origin isolated page that
// src/isolation.js switches on, and everywhere else, and whenever they fail,
// a render has to get its answer from the path it had before. A `null` from
// threadedUpscale() is that hand-over, so most cases below check when it is
// given, and how soon.
//
// The browser is stood in for: a Worker that answers as the test says, and
// node:test's clock, so that the real waiting times are used without waiting.
import test from "node:test";
import assert from "node:assert/strict";
import { copyFileSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";

// The app's package.json names no module type, so Node would have to guess
// what a .js file of it is. A copy with the .mjs extension says it.
const dir = mkdtempSync(join(tmpdir(), "upscale-threads-"));
copyFileSync(new URL("../../src/js/utils/upscale-threads.js", import.meta.url), join(dir, "upscale-threads.mjs"));
const MODULE = pathToFileURL(join(dir, "upscale-threads.mjs")).href;
test.after(() => rmSync(dir, { recursive: true, force: true }));
const OFF_KEY = "pixa_upscale_threads_off";
const READY_WAIT_MS = 2500;
const START_MS = 20000;
const SILENCE_MS = 30000;
const IDLE_MS = 30000;
const DAY_MS = 24 * 60 * 60 * 1000;

// ── The stand-in browser ─────────────────────────────────────────────────────

let behaviour = {};   // how the next workers behave
const workers = [];   // every worker created since the last fresh()
const store = new Map();

class FakeWorker {
    constructor() {
        this.b = { ...behaviour };
        this.terminated = false;
        this.renders = 0;
        this.posted = [];
        workers.push(this);
        // A script that does not load: an error event, and no answer.
        if (this.b.loadError) setTimeout(() => this.fail(""), 5);
    }
    fail(message) {
        if (!this.terminated && this.onerror) this.onerror({ message, preventDefault() {} });
    }
    answer(data, ms) {
        setTimeout(() => { if (!this.terminated) this.onmessage({ data }); }, ms);
    }
    postMessage(m) {
        if (this.terminated) return;
        this.posted.push(m);
        if (m.type === "start") {
            if (this.b.neverStarts || this.b.loadError) return;
            this.answer(this.b.startError
                ? { id: m.id, ok: false, error: this.b.startError }
                : { id: m.id, ok: true, threads: m.threads }, this.b.startMs ?? 100);
        } else if (m.type === "render") {
            this.renders++;
            if (this.b.crashOnRender === this.renders) { setTimeout(() => this.fail("boom"), 5); return; }
            if (this.b.silentOnRender === this.renders) return;
            const width = m.width * m.scale, height = m.height * m.scale;
            this.answer(this.b.renderError
                ? { id: m.id, ok: false, error: this.b.renderError }
                : { id: m.id, ok: true, data: new ArrayBuffer(width * height * 4), width, height }, this.b.renderMs ?? 20);
        }
    }
    terminate() { this.terminated = true; }
}

class FakeImageData {
    constructor(data, width, height) { this.data = data; this.width = width; this.height = height; }
}

function define(name, value) {
    Object.defineProperty(globalThis, name, { value, configurable: true, writable: true });
}
define("Worker", FakeWorker);
define("ImageData", FakeImageData);
define("self", globalThis);
define("localStorage", {
    getItem: (k) => (store.has(k) ? store.get(k) : null),
    setItem: (k, v) => { store.set(k, String(v)); },
    removeItem: (k) => { store.delete(k); },
});
// The module measures a start with performance.now(): put it on the test's clock.
define("performance", { now: () => Date.now() });

let copies = 0;
const clocked = new WeakSet();
// A page: a new copy of the module (its state is the page's), on the test's
// clock. `keepStorage` is the same device on a later visit.
async function page(t, { isolated = true, cores = 8, workerBehaviour = {}, keepStorage = false } = {}) {
    if (!clocked.has(t)) {
        clocked.add(t);
        t.mock.timers.enable({ apis: ["setTimeout", "Date"], now: Date.UTC(2026, 11, 22) });
        t.mock.method(console, "warn", () => {});   // the module says why it gave up
    }
    behaviour = workerBehaviour;
    workers.length = 0;
    if (!keepStorage) store.clear();
    define("crossOriginIsolated", isolated);
    define("navigator", { hardwareConcurrency: cores });
    return import(`${MODULE}?page=${++copies}`);
}

// Let what is ready happen, with the clock standing still.
const settle = () => new Promise((resolve) => setImmediate(resolve));

// Let `ms` pass, in steps, so that what a timer starts gets its own timers run.
async function pass(t, ms) {
    await settle();
    for (let done = 0; done < ms; done += 10) {
        t.mock.timers.tick(Math.min(10, ms - done));
        await settle();
    }
}

// A render, with the time at which it answered.
function render(m, algo = "xbrz", source = picture()) {
    const call = { done: false, value: undefined, at: 0 };
    const began = Date.now();
    m.threadedUpscale(algo, source, 3, [1, 2]).then((value) => {
        call.done = true; call.value = value; call.at = Date.now() - began;
    });
    return call;
}

function picture(width = 2, height = 2) {
    return { data: new Uint8ClampedArray(width * height * 4).fill(7), width, height };
}

// ── On a page that can run it ────────────────────────────────────────────────

test("a render is made in the worker and comes back as an ImageData", async (t) => {
    const m = await page(t);
    const call = render(m, "crt");
    await pass(t, 200);
    assert.ok(call.value instanceof FakeImageData);
    assert.deepEqual([call.value.width, call.value.height, call.value.data.length], [6, 6, 6 * 6 * 4]);
    assert.equal(workers.length, 1);
    const sent = workers[0].posted[1];
    assert.deepEqual([sent.type, sent.algo, sent.width, sent.height, sent.scale, sent.args], ["render", "crt", 2, 2, 3, [1, 2]]);
    assert.deepEqual(m.threadedUpscaleStats(), { supported: true, state: "running", threads: 4, renders: 1, failures: 0, lastError: "" });
});

test("threads: one core is left to the page, between two and four", async (t) => {
    for (const [cores, threads] of [[1, 2], [2, 2], [3, 2], [4, 3], [5, 4], [16, 4]]) {
        const m = await page(t, { cores });
        render(m);
        await pass(t, 200);
        assert.equal(workers[0].posted[0].threads, threads, `${cores} cores`);
        assert.equal(m.threadedUpscaleStats().threads, threads);
    }
});

test("renders share one worker", async (t) => {
    const m = await page(t);
    const calls = [1, 2, 3, 4, 5].map(() => render(m));
    await pass(t, 500);
    assert.ok(calls.every((c) => c.value instanceof FakeImageData));
    assert.equal(workers.length, 1);
    assert.equal(m.threadedUpscaleStats().renders, 5);
});

test("the source pixels are copied to the worker, and only the pixels", async (t) => {
    const m = await page(t);
    const own = picture();
    render(m, "xbrz", own);
    // A picture that is a view on a larger buffer (a frame inside a decoded file).
    const large = new Uint8ClampedArray(1024).fill(9);
    render(m, "xbrz", { data: large.subarray(64, 80), width: 2, height: 2 });
    await pass(t, 300);
    assert.deepEqual([own.data.length, own.data[0]], [16, 7], "the caller keeps its pixels");
    const [first, second] = workers[0].posted.filter((p) => p.type === "render").map((p) => p.data);
    assert.equal(first, own.data, "a whole buffer goes as it is");
    assert.deepEqual([second.length, second.buffer.byteLength, second[0]], [16, 16, 9], "a view goes without the rest of its buffer");
});

// ── Where it cannot run ──────────────────────────────────────────────────────

test("a page that is not cross-origin isolated: null at once, no worker", async (t) => {
    const m = await page(t, { isolated: false });
    const call = render(m);
    await settle();
    assert.deepEqual([call.done, call.value, call.at], [true, null, 0]);
    assert.equal(workers.length, 0);
    assert.deepEqual(m.threadedUpscaleStats(), { supported: false, state: "unsupported", threads: 0, renders: 0, failures: 0, lastError: "" });
});

// ── A start that is slow, or fails ───────────────────────────────────────────

test("a slow start holds a render READY_WAIT_MS at most; later renders are not held; then the worker is used", async (t) => {
    const m = await page(t, { workerBehaviour: { startMs: 6000 } });
    const first = render(m);
    await pass(t, 1000);
    const second = render(m);                       // 1 s into the start: waits for what is left
    await pass(t, READY_WAIT_MS - 1000 + 20);
    assert.deepEqual([first.value, second.value], [null, null]);
    assert.ok(first.at >= READY_WAIT_MS && first.at <= READY_WAIT_MS + 20, `first answered after ${first.at} ms`);
    assert.ok(second.at >= READY_WAIT_MS - 1000 && second.at <= READY_WAIT_MS - 1000 + 20, `second answered after ${second.at} ms`);
    const third = render(m);                        // past the wait: at once
    await settle();
    assert.deepEqual([third.done, third.value, third.at], [true, null, 0]);
    assert.equal(m.threadedUpscaleStats().state, "starting");
    await pass(t, 6000 - READY_WAIT_MS);            // the start completes
    assert.equal(m.threadedUpscaleStats().state, "running");
    const fourth = render(m);
    await pass(t, 100);
    assert.ok(fourth.value instanceof FakeImageData);
    assert.equal(workers.length, 1, "it was one start all along");
    assert.equal(store.has(OFF_KEY), false);
});

test("a start that answers with an error: off for this page, tried again on the next", async (t) => {
    const m = await page(t, { workerBehaviour: { startError: "could not allocate memory" } });
    const call = render(m);
    await pass(t, 200);
    assert.deepEqual([call.value, call.at <= 120], [null, true]);
    assert.ok(workers[0].terminated);
    const stats = m.threadedUpscaleStats();
    assert.deepEqual([stats.state, stats.failures], ["off", 2]);
    assert.match(stats.lastError, /could not allocate memory/);
    const again = render(m);
    await settle();
    assert.deepEqual([again.done, again.value, workers.length], [true, null, 1], "no second worker on this page");
    assert.equal(store.has(OFF_KEY), false, "it answered at once: nothing to remember");

    const next = await page(t, { keepStorage: true });
    const call2 = render(next);
    await pass(t, 200);
    assert.ok(call2.value instanceof FakeImageData);
});

test("a script that does not load: off for this page, tried again on the next", async (t) => {
    const m = await page(t, { workerBehaviour: { loadError: true } });
    const call = render(m);
    await pass(t, 50);
    assert.deepEqual([call.value, m.threadedUpscaleStats().state], [null, "off"]);
    assert.equal(store.has(OFF_KEY), false);
});

test("a start that never answers: pictures wait READY_WAIT_MS once, and the device remembers it for a day", async (t) => {
    const m = await page(t, { workerBehaviour: { neverStarts: true } });
    const call = render(m);
    await pass(t, READY_WAIT_MS + 20);
    assert.equal(call.value, null);
    assert.equal(m.threadedUpscaleStats().state, "starting");
    assert.equal(workers[0].terminated, false);
    await pass(t, START_MS - READY_WAIT_MS);
    assert.ok(workers[0].terminated, "the attempt is ended at START_MS");
    assert.equal(m.threadedUpscaleStats().state, "off");
    assert.ok(Number(store.get(OFF_KEY)) > 0);

    // The next visits, with a worker that would start: none is created.
    await pass(t, 60 * 1000);
    const soon = await page(t, { keepStorage: true });
    const held = render(soon);
    await settle();
    assert.deepEqual([held.done, held.value, held.at, workers.length], [true, null, 0, 0]);
    assert.equal(soon.threadedUpscaleStats().state, "off");

    // A day later the mark is dropped and it is tried again.
    t.mock.timers.tick(DAY_MS);
    await settle();
    const later = await page(t, { keepStorage: true });
    assert.equal(store.has(OFF_KEY), false);
    const call2 = render(later);
    await pass(t, 200);
    assert.ok(call2.value instanceof FakeImageData);
});

// ── After it started ─────────────────────────────────────────────────────────

test("a render the kernel refuses: null for that one, the worker stays", async (t) => {
    const m = await page(t, { workerBehaviour: { renderError: "output too large" } });
    const call = render(m);
    await pass(t, 200);
    assert.equal(call.value, null);
    const stats = m.threadedUpscaleStats();
    assert.deepEqual([stats.state, stats.failures, stats.renders], ["running", 0, 0]);
    assert.equal(workers[0].terminated, false);
});

test("a worker that dies: the renders it held answer null, the next one starts another; twice and it stays off", async (t) => {
    const m = await page(t, { workerBehaviour: { crashOnRender: 1 } });
    const a = render(m), b = render(m, "hex");
    await pass(t, 200);
    assert.deepEqual([a.value, b.value], [null, null]);
    assert.deepEqual([m.threadedUpscaleStats().state, m.threadedUpscaleStats().failures], ["idle", 1]);
    const c = render(m);                            // a new worker, which dies as well
    await pass(t, 200);
    assert.deepEqual([c.value, workers.length], [null, 2]);
    assert.equal(m.threadedUpscaleStats().state, "off");
    const d = render(m);
    await settle();
    assert.deepEqual([d.done, d.value, d.at, workers.length], [true, null, 0, 2]);
    assert.equal(store.has(OFF_KEY), false, "it ran here: the next page tries again");
});

test("a render that is never answered: ended after SILENCE_MS", async (t) => {
    const m = await page(t, { workerBehaviour: { silentOnRender: 1 } });
    const call = render(m, "crt");
    await pass(t, SILENCE_MS + 100 - 20);
    assert.equal(call.done, false);
    await pass(t, 40);
    assert.equal(call.value, null);
    assert.ok(workers[0].terminated);
    assert.equal(m.threadedUpscaleStats().failures, 1);
});

test("a long queue is not a silence", async (t) => {
    // 40 renders of 2 s each: 80 s in all, every answer within SILENCE_MS of the one before.
    const m = await page(t, { workerBehaviour: { renderMs: 2000 } });
    const calls = [];
    for (let i = 0; i < 40; i++) { calls.push(render(m)); await pass(t, 2000); }
    await pass(t, 2500);
    assert.ok(calls.every((c) => c.value instanceof FakeImageData));
    assert.deepEqual([workers.length, m.threadedUpscaleStats().failures], [1, 0]);
});

test("idle: the worker is ended IDLE_MS after the last render, and the next render starts another", async (t) => {
    const m = await page(t);
    render(m);
    await pass(t, 200);
    await pass(t, IDLE_MS - 200);
    assert.equal(workers[0].terminated, false, "not before IDLE_MS");
    await pass(t, 400);
    assert.ok(workers[0].terminated);
    assert.deepEqual([m.threadedUpscaleStats().state, m.threadedUpscaleStats().failures], ["idle", 0]);
    const call = render(m);
    await pass(t, 200);
    assert.ok(call.value instanceof FakeImageData);
    assert.equal(workers.length, 2);
});

test("idle: renders that keep coming keep the worker", async (t) => {
    const m = await page(t);
    for (let i = 0; i < 8; i++) { render(m); await pass(t, 10000); }   // 80 s, one render every 10 s
    assert.deepEqual([workers.length, workers[0].terminated, m.threadedUpscaleStats().renders], [1, false, 8]);
});
