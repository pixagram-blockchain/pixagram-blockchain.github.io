#!/usr/bin/env node
// Assembles what Cloudflare serves, from the repository and the webpack build
// in client/:
//
//   dist/       the static assets (served without running the Worker)
//   dist-big/   build files over the 25 MiB static-asset limit, at the same
//               relative paths; scripts/cf-big-assets.mjs uploads them to R2
//               and the Worker serves them from there, at the same address
//
//   node scripts/cf-assets.mjs                     after `npm run build`
//   node scripts/cf-assets.mjs --keep-sw-version   leave service-worker.js as it is
//
// GitHub Pages published the whole repository, sources included. Here the
// list is explicit: only what a browser asks for at run time is copied, so
// nothing else can be published by accident.
//
// Two things are produced rather than copied:
//
//   index.html          is template.html. The template is the source; the
//                       index.html and 404.html at the repository root are
//                       hand-made copies of it that GitHub Pages needed.
//
//   service-worker.js   gets its version (`var V = "…"`) from the content of
//                       the files being published. The worker serves chunks
//                       cache-first and webpack reuses chunk_<id>.min.js names
//                       from one build to the next, so a deploy that changes
//                       a file MUST change V (the "V bumps on every deploy"
//                       rule in the worker). Derived from the content, V
//                       changes exactly when something a visitor loads has
//                       changed, and not on a deploy that changed nothing.

import { copyFileSync, existsSync, mkdirSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { createHash } from "node:crypto";
import { dirname, join, relative, sep } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const DIST = join(ROOT, "dist");
const DIST_BIG = join(ROOT, "dist-big");
const MAX_ASSET_BYTES = 25 * 1024 * 1024;
const KEEP_SW_VERSION = process.argv.includes("--keep-sw-version");

// Files and folders of the repository root that the running app requests.
// [source, published as] when the two differ.
const PUBLISHED = [
    ["template.html", "index.html"],
    "signin-callback.html",
    "manifest.json",
    "pwa.js",
    "service-worker.js",
    "robots.txt",
    "og-image.jpg",
    "logo.png",
    "apple-touch-icon.png",
    ".well-known",
    "widgets",
    "client",
    "src/fonts",
    "src/images",
];

// webpack also writes its own copies of the HTML shell into client/. The
// shell has one address, "/".
const SKIPPED = new Set(["client/index.html", "client/404.html"]);

// The Worker serves a file from R2 with a one-year cache lifetime, so only a
// content-hashed name will do (same test as BIG_ASSET_PATH in
// worker/src/index.js).
const HASHED_NAME = /^client\/[0-9a-f]{16,64}(?:\.[a-z0-9]{1,8}){1,2}$/;

// Not part of what a visitor's browser caches: changing them must not make
// every visitor download the app again.
const NOT_VERSIONED = new Set(["robots.txt", "_headers", "service-worker.js", "signin-callback.html"]);

const posix = (p) => p.split(sep).join("/");
const fail = (message) => { console.error(message); process.exit(1); };

function* walk(dir) {
    for (const entry of readdirSync(dir, { withFileTypes: true }).sort((a, b) => (a.name < b.name ? -1 : 1))) {
        const full = join(dir, entry.name);
        if (entry.isDirectory()) yield* walk(full);
        else if (entry.isFile()) yield full;
    }
}

rmSync(DIST, { recursive: true, force: true });
rmSync(DIST_BIG, { recursive: true, force: true });
mkdirSync(DIST, { recursive: true });
mkdirSync(DIST_BIG, { recursive: true }); // always there, even when empty

let files = 0;
let bytes = 0;
const big = [];
const missing = [];
const unservable = [];
const digests = []; // "path\0sha256" of every versioned file

function publish(file, as) {
    const rel = as || posix(relative(ROOT, file));
    if (SKIPPED.has(rel) || rel.endsWith(".DS_Store")) return;
    const content = readFileSync(file);
    if (!NOT_VERSIONED.has(rel)) digests.push(rel + "\0" + createHash("sha256").update(content).digest("hex"));

    const oversized = content.length > MAX_ASSET_BYTES;
    if (oversized && !HASHED_NAME.test(rel)) unservable.push(rel);
    const target = join(oversized ? DIST_BIG : DIST, rel);
    mkdirSync(dirname(target), { recursive: true });
    copyFileSync(file, target);
    if (oversized) big.push({ rel, size: content.length });
    else { files++; bytes += content.length; }
}

for (const entry of PUBLISHED) {
    const [from, as] = Array.isArray(entry) ? entry : [entry, undefined];
    const source = join(ROOT, from);
    if (!existsSync(source)) { missing.push(from); continue; }
    if (statSync(source).isDirectory()) for (const file of walk(source)) publish(file);
    else publish(source, as);
}

if (missing.length) fail(`missing from the repository: ${missing.join(", ")}`);
if (unservable.length) fail(`over 25 MiB without a content-hashed name under client/, cannot be published: ${unservable.join(", ")}`);
if (!existsSync(join(DIST, "client", "chunk_norris.min.js"))) {
    fail("client/chunk_norris.min.js is missing: run the webpack build first (npm run build).");
}

// Header rules for the static files (see the file itself).
const headers = join(ROOT, "worker", "public", "_headers");
if (existsSync(headers)) copyFileSync(headers, join(DIST, "_headers"));

// ── The service worker's version ─────────────────────────────────────────
let version = "(kept)";
if (!KEEP_SW_VERSION) {
    const swPath = join(DIST, "service-worker.js");
    const sw = readFileSync(swPath, "utf8");
    const line = /^var V = "[^"\n]*";$/gm;
    const found = sw.match(line) || [];
    if (found.length !== 1) {
        fail(`service-worker.js: expected exactly one line of the form  var V = "…";  and found ${found.length}.\n` +
            "The version cannot be stamped. Restore that line, or pass --keep-sw-version and bump V by hand on every deploy.");
    }
    // The worker's own code counts too (with its version line blanked, so the
    // result does not depend on what was there before).
    digests.push("service-worker.js\0" + createHash("sha256").update(sw.replace(line, 'var V = "";')).digest("hex"));
    version = createHash("sha256").update(digests.sort().join("\n")).digest("hex").slice(0, 12);
    writeFileSync(swPath, sw.replace(line, `var V = "${version}";`));
}

const mb = (n) => (n / 1024 / 1024).toFixed(1) + " MiB";
console.log(`dist/: ${files} files, ${mb(bytes)}`);
for (const b of big) console.log(`dist-big/: ${b.rel} (${mb(b.size)}, over the 25 MiB asset limit: served from R2)`);
console.log(`service worker version: ${version}`);

const rootIndex = join(ROOT, "index.html");
if (existsSync(rootIndex) && !readFileSync(rootIndex).equals(readFileSync(join(ROOT, "template.html")))) {
    console.log("note: index.html at the repository root differs from template.html. template.html is what was published.");
}
