"use strict";

// ── Time slicing ───────────────────────────────────────────────────────
// Long loops on the page's thread, cut into short tasks.
//
// A page of 20 posts takes 60 to 90 ms to sanitize on a desktop and four to
// six times that on a phone. Run in one go, no frame is drawn and no tap is
// answered until the last post is done. A slicer watches the clock and hands
// the thread back between two items once the slice is spent:
//
//   const pause = createSlicer();
//   for (const row of rows) {
//       out.push(work(row));
//       const rest = pause();
//       if (rest) await rest;
//   }
//
// pause() returns null while the slice lasts, so short loops never yield and
// cost one clock reading per item.

// Leaves about half of a 60 Hz frame to the browser.
export const SLICE_MS = 8;

// Ends the current task and carries on in a new one, after the browser had
// its chance to draw and to deliver input. scheduler.yield() continues ahead
// of other queued tasks. A MessageChannel is the next best thing: unlike a
// nested setTimeout it is not clamped to 4 ms, or to 1 s in a hidden tab.
export const yieldToMain = (() => {
    if (typeof scheduler !== "undefined" && typeof scheduler.yield === "function") {
        return () => scheduler.yield();
    }
    if (typeof MessageChannel === "undefined") {
        return () => new Promise((resolve) => setTimeout(resolve, 0));
    }
    const waiting = [];
    const { port1, port2 } = new MessageChannel();
    port1.onmessage = () => { const resolve = waiting.shift(); if (resolve) resolve(); };
    return () => new Promise((resolve) => { waiting.push(resolve); port2.postMessage(0); });
})();

export const createSlicer = (sliceMs = SLICE_MS) => {
    let start = performance.now();
    return () => {
        if (performance.now() - start < sliceMs) return null;
        return yieldToMain().then(() => { start = performance.now(); });
    };
};
