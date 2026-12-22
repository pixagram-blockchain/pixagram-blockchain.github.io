// Cross-origin isolation.
//
// A browser only gives a page SharedArrayBuffer, which WebAssembly threads
// are built on, when the page is "cross-origin isolated": its document
// arrived with the two response headers below. Without them
// `crossOriginIsolated` is false and the app's WebAssembly stays on one
// thread.
//
// They have to be real response headers: browsers ignore the
// <meta http-equiv> form of these two.
//
// What needs them:
//
//   the document        both, or the page is not isolated
//   a worker's script   the embedder policy, or an isolated page may not
//                       start that worker
//
// Static files get them from public/_headers. That file is not applied to
// what this script answers itself, so the pages it writes and the build files
// it serves from R2 get them from here. test/isolation.test.js fails when the
// two places disagree.
//
// The embedder policy is the strict one, "require-corp": every browser that
// knows cross-origin isolation honours it, Safari included. Its price is a
// rule for everything the page loads from another host:
//
//   <img>, CSS url(), <script>, <video>, fetch(…, { mode: "no-cors" })
//       blocked, unless the other host answers with
//       `Cross-Origin-Resource-Policy: cross-origin`
//   an <iframe>
//       blocked, unless its document comes with that header and an embedder
//       policy of its own
//   fetch() and XHR with CORS, WebSocket
//       not concerned
//
// The app keeps to it: post images go through the image proxy, and the
// proxy, Turnstile (script and frame) and the Cloudflare analytics beacon
// send the header; the chain API, the other services and the node latency
// probe are CORS requests. Anything new from another host has to follow the
// same rule (docs/CLOUDFLARE.md, "Cross-origin isolation").

export const ISOLATION_HEADERS = Object.freeze({
    "cross-origin-opener-policy": "same-origin",
    "cross-origin-embedder-policy": "require-corp",
});

/**
 * Sets the two headers.
 * @param {Headers} headers
 * @returns {Headers} the same object
 */
export function isolate(headers) {
    for (const [name, value] of Object.entries(ISOLATION_HEADERS)) headers.set(name, value);
    return headers;
}
