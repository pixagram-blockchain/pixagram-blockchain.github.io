#!/usr/bin/env node
// Uploads dist-big/ — the build files that are too large for static assets —
// to R2, under the same relative paths.
//
//   node scripts/cf-big-assets.mjs            (after scripts/cf-assets.mjs)
//
// Needs CLOUDFLARE_API_TOKEN and CLOUDFLARE_ACCOUNT_ID in the environment, or
// a `wrangler login` session. Run it BEFORE `wrangler deploy`, so a new build
// never asks for a file that is not there yet. Uploading a file again is
// harmless: the names are content hashes.

import { execFileSync } from "node:child_process";
import { existsSync, readdirSync } from "node:fs";
import { dirname, join, relative, sep } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const WORKER = join(ROOT, "worker");
const DIST_BIG = join(ROOT, "dist-big");
const BUCKET = process.env.BIG_ASSETS_BUCKET || "pixagram-big-assets";
const TYPES = { wasm: "application/wasm", onnx: "application/octet-stream", js: "text/javascript", mjs: "text/javascript" };

function* walk(dir) {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
        const full = join(dir, entry.name);
        if (entry.isDirectory()) yield* walk(full);
        else if (entry.isFile()) yield full;
    }
}

const big = existsSync(DIST_BIG) ? [...walk(DIST_BIG)] : [];
if (!big.length) {
    console.log("dist-big/ is empty: no file over 25 MiB, nothing to upload.");
    process.exit(0);
}

const wrangler = (args, options = {}) =>
    execFileSync("npx", ["wrangler", ...args], { cwd: WORKER, stdio: "inherit", ...options });

// The bucket is created on the first run. `info` fails when it does not exist.
let exists = true;
try {
    wrangler(["r2", "bucket", "info", BUCKET], { stdio: "pipe" });
} catch {
    exists = false;
}
if (!exists) {
    console.log(`creating R2 bucket ${BUCKET}`);
    wrangler(["r2", "bucket", "create", BUCKET]);
}

for (const file of big) {
    const key = relative(DIST_BIG, file).split(sep).join("/");
    const ext = key.slice(key.lastIndexOf(".") + 1).toLowerCase();
    console.log(`uploading ${key} → r2://${BUCKET}/${key}`);
    wrangler([
        "r2", "object", "put", `${BUCKET}/${key}`,
        "--file", file,
        "--content-type", TYPES[ext] || "application/octet-stream",
        "--remote",
    ]);
}
