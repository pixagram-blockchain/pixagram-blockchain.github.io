// The share images, drawn with the renderer, the encoder and the fonts the
// Worker uses. Only the network is a stand-in.
import test from "node:test";
import assert from "node:assert/strict";
import { register } from "node:module";
import { readFileSync } from "node:fs";
import { postCardPath, profileCardPath, profileArtworks, parseCardPath } from "../src/og/address.js";
import { encodeScaledPng, base64ToBytes } from "../src/image.js";

// Lets Node import what only the Workers bundler understands: a .wasm file is
// a compiled module there, a .ttf file its bytes (wrangler.jsonc, "rules").
// Hence import() below, which runs after this and not before.
register("data:text/javascript," + encodeURIComponent(`
export async function load(url, context, next) {
    const source = {
        ".wasm": "export default new WebAssembly.Module(readFileSync(new URL(url)));",
        ".ttf": "const b = readFileSync(new URL(url)); export default b.buffer.slice(b.byteOffset, b.byteOffset + b.byteLength);",
    }[(/\\.(?:wasm|ttf)$/.exec(url) || [""])[0]];
    if (!source) return next(url, context);
    return { format: "module", shortCircuit: true, source: 'import { readFileSync } from "node:fs"; const url = ' + JSON.stringify(url) + "; " + source };
}`));

const { handleCard } = await import("../src/og/index.js");
const engine = await import("../src/og/engine.js");
const { artworkCard, postCard, profileCard, WIDTH, HEIGHT } = await import("../src/og/card.js");
const { printable, setIn, extraFont, measure, fit, clip, heightOf } = await import("../src/og/type.js");
const { resample, covering, calm } = await import("../src/og/raster.js");

const site = { origin: "https://pixagram.com", imageProxy: "https://img.example/?url=", indexNsfw: false };
const env = { API_NODES: "https://node.test" };
const WEBP = "data:image/webp;base64,UklGRiwAAABXRUJQVlA4TB8AAAAvAUAAAB8gEEjeHzqN+RcQFPwf3fxHZA/gBgwR/Q8BAA==";

const art = (overrides = {}) => ({
    author: "alice", permlink: "my-cat", category: "pixelart", title: "My cat", depth: 0, children: 0,
    created: "2026-12-18T20:14:00", updated: "2026-12-18T21:00:00", body: WEBP,
    json_metadata: { tags: ["pixelart", "cats"] }, stats: { gray: false, hide: false, total_votes: 1 }, ...overrides,
});
const written = (overrides = {}) => art({
    category: "portal-1", community_title: "Discussions", title: "Hello", body: "Some text.\n\n![](https://pics.example/a.png)", json_metadata: { tags: ["portal-1"] }, ...overrides,
});
const account = (profile = {}) => ({ name: "alice", posting_json_metadata: JSON.stringify({ profile: { name: "Alice A.", about: "Maker", ...profile } }) });

/** Runs `fn` with the chain answering from `answers`, and every other address from `web` (address → bytes | text | status). */
async function online(answers, web, fn) {
    const real = globalThis.fetch;
    const asked = [];
    globalThis.fetch = async (address, init = {}) => {
        const url = String(address);
        if (url.startsWith("https://node.test")) {
            const { method, params } = JSON.parse(init.body);
            let answer = answers[method];
            if (typeof answer === "function") answer = answer(params);
            if (answer === "DOWN") return new Response("bad gateway", { status: 502 });
            if (answer instanceof Error) return Response.json({ jsonrpc: "2.0", id: 1, error: { code: -32602, message: answer.message } });
            return Response.json({ jsonrpc: "2.0", id: 1, result: answer === undefined ? null : answer });
        }
        asked.push(url);
        const found = web(url);
        return typeof found === "number" || found === undefined ? new Response("no", { status: found || 404 }) : new Response(found);
    };
    const warn = console.warn;
    console.warn = () => {};
    try { return { result: await fn(), asked }; } finally { globalThis.fetch = real; console.warn = warn; }
}

const request = (path, answers, web = () => 404, at = site) => online(answers, web, () => handleCard(env, at, new URL(site.origin + path)));

const isJpeg = (bytes) => bytes[0] === 0xff && bytes[1] === 0xd8;
function sizeOfJpeg(b) {
    for (let o = 2; o < b.length;) {
        if (b[o + 1] >= 0xc0 && b[o + 1] <= 0xc2) return { height: (b[o + 5] << 8) | b[o + 6], width: (b[o + 7] << 8) | b[o + 8] };
        o += 2 + ((b[o + 2] << 8) | b[o + 3]);
    }
    return null;
}

test("an artwork's card is a 1200 × 630 JPEG, kept for long and not for image search", async () => {
    const { result: res } = await request(postCardPath(art()), { "bridge.get_post": art(), "condenser_api.get_accounts": [account({ profile_image: WEBP })] });
    assert.equal(res.status, 200);
    assert.equal(res.headers.get("content-type"), "image/jpeg");
    assert.match(res.headers.get("cache-control"), /immutable/);
    assert.equal(res.headers.get("x-robots-tag"), "noindex"); // the page has the plain artwork for that
    assert.equal(res.headers.get("cross-origin-resource-policy"), "cross-origin");
    const bytes = new Uint8Array(await res.arrayBuffer());
    assert.ok(isJpeg(bytes));
    assert.deepEqual(sizeOfJpeg(bytes), { width: 1200, height: 630 });
});

test("an address with another version leads to the present one", async () => {
    const old = postCardPath(art());
    const edited = art({ title: "My cat, edited", updated: "2026-12-19T08:00:00" });
    const { result: res } = await request(old, { "bridge.get_post": edited, "condenser_api.get_accounts": [account()] });
    assert.equal(res.status, 302);
    assert.equal(res.headers.get("location"), postCardPath(edited));
    assert.notEqual(postCardPath(edited), old);
});

test("what a page does not show, its card does not either", async () => {
    const go = (post, at) => request(postCardPath(post), { "bridge.get_post": post, "condenser_api.get_accounts": [account()] }, () => 404, at);
    for (const post of [art({ json_metadata: { nsfw: true } }), art({ stats: { gray: true } }), art({ body: "data:image/webp;base64,AAAA" })]) {
        const { result: res } = await go(post);
        assert.deepEqual([res.status, res.headers.get("location")], [302, "/og-image.jpg"]);
    }
    assert.equal((await go(art({ json_metadata: { tags: ["deleted"] } }))).result.status, 404);
    assert.equal((await go(art({ depth: 1 }))).result.status, 404);
    assert.equal((await go(art({ json_metadata: { nsfw: true } }), { ...site, indexNsfw: true })).result.status, 200);
});

test("missing posts, odd addresses, and a chain API that is down", async () => {
    const missing = { "bridge.get_post": new Error("Post alice/nope does not exist"), "condenser_api.get_accounts": [] };
    assert.equal((await request("/_og/00000000/@alice/nope.jpg", missing)).result.status, 404);
    assert.equal((await request("/_og/00000000/@nobody.jpg", missing)).result.status, 404);
    for (const path of ["/_og/", "/_og/xyz/@a/b.jpg", "/_og/00000000/@a/b.png", "/_og/00000000/@a/../b.jpg"]) {
        assert.equal((await request(path, missing)).result.status, 404, path);
    }
    const { result: down } = await request("/_og/00000000/@alice/my-cat.jpg", { "bridge.get_post": "DOWN", "condenser_api.get_accounts": "DOWN" });
    assert.deepEqual([down.status, down.headers.get("location"), down.headers.get("cache-control")], [302, "/og-image.jpg", "no-store"]);
});

test("a cover comes from its own host or through the proxy, and a card does without one", async () => {
    const { bytes: png } = await encodeScaledPng(new Uint8Array([255, 0, 0, 255, 0, 0, 255, 255]), 2, 1, 40);
    const chain = (post) => ({ "bridge.get_post": post, "condenser_api.get_accounts": [account()] });
    const post = written();
    const direct = await request(postCardPath(post), chain(post), (url) => (url === "https://pics.example/a.png" ? png : 403));
    assert.equal(direct.result.status, 200);
    assert.equal(direct.result.headers.get("x-robots-tag"), "noindex");
    const proxied = await request(postCardPath(post), chain(post), (url) => (url === "https://img.example/?url=" + encodeURIComponent("https://pics.example/a.png") ? png : 403));
    assert.equal(proxied.result.status, 200);
    assert.match(direct.result.headers.get("cache-control"), /immutable/);
    // without it the card is kept for an hour only: the host may come back
    const none = await request(postCardPath(post), chain(post), () => "<!doctype html>");
    assert.deepEqual([none.result.status, none.result.headers.get("cache-control")], [200, "public, max-age=3600"]);

    // nothing but the card to show: search engines may keep it
    const plain = written({ body: "Only words." });
    const { result: res, asked } = await request(postCardPath(plain), chain(plain));
    assert.deepEqual([res.status, res.headers.get("x-robots-tag"), asked.length], [200, null, 0]);

    // never asks for itself, another scheme, a port, or a bare name
    for (const image of ["https://pixagram.com/_og/00000000/@alice/my-cat.jpg", "https://img.example/?url=https%3A%2F%2Fpixagram.com%2F_og%2F0%2F@a.jpg", "https://localhost/a.png", "https://10.0.0.1/a.png", "https://pics.example:8443/a.png"]) {
        const odd = written({ body: "Only words.", json_metadata: { image: [image] } });
        const answer = await request(postCardPath(odd), chain(odd), () => png);
        assert.deepEqual([answer.result.status, answer.asked], [200, []], image);
    }
});

test("the gradient the app's editor makes is drawn, whatever its filters", async () => {
    const svg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 1280 720" width="100%" height="100%"><defs><filter id="meshFilter" filterUnits="userSpaceOnUse" x="-50%" y="-50%" width="200%" height="200%"><feGaussianBlur stdDeviation="70"/></filter></defs><rect width="100%" height="100%" fill="#0528a2"/><g filter="url(#meshFilter)"><circle cx="60%" cy="40%" r="40%" fill="#c833e5"/></g><rect width="100%" height="100%" fill="#808080" style="mix-blend-mode:soft-light;filter:url(#n)"/></svg>`;
    const picture = await engine.decodeGradient(svg);
    assert.deepEqual([picture.width, picture.height], [160, 90]);
    const at = (x, y) => [...picture.data.slice((y * 160 + x) * 4, (y * 160 + x) * 4 + 4)];
    assert.deepEqual(at(2, 88), [0x05, 0x28, 0xa2, 255]);
    assert.deepEqual(at(96, 36), [0xc8, 0x33, 0xe5, 255]);
    const post = written({ json_metadata: { image: "data:image/svg+xml;base64," + btoa(svg) } });
    const { result: res, asked } = await request(postCardPath(post), { "bridge.get_post": post, "condenser_api.get_accounts": [account()] });
    assert.equal(res.status, 200);
    assert.deepEqual(asked, []);
});

test("a title Industry cannot print is set in a font made of its characters", async () => {
    const thai = art({ title: "ไปทำบุญ My cat" });
    const answers = { "bridge.get_post": thai, "condenser_api.get_accounts": [account()] };
    // Any TrueType file will do for the stand-in; the card falls back when it lacks the letters.
    const font = readFileSync(new URL("../../src/fonts/industry/IndustryBold.ttf", import.meta.url));
    const { result: res, asked } = await request(postCardPath(thai), answers, (url) =>
        (url.startsWith("https://fonts.googleapis.com/") ? "src: url(https://fonts.gstatic.com/l/font?kit=1) format('truetype');" : url.startsWith("https://fonts.gstatic.com/") ? font : 404));
    assert.equal(res.status, 200);
    assert.ok(asked[0].includes("family=Noto+Sans+Thai:wght@700&text="));
    assert.equal(asked[1], "https://fonts.gstatic.com/l/font?kit=1");
    const { result: offline } = await request(postCardPath(thai), answers, () => 500);
    assert.deepEqual([offline.status, offline.headers.get("cache-control")], [200, "public, max-age=3600"]);
});

test("a profile's card: its avatar and its own latest artworks", async () => {
    const listed = (permlink, extra = {}) => ({ author: "alice", permlink, depth: 0, category: "pixelart", body: WEBP, json_metadata: "{}", ...extra });
    const posts = [listed("one"), listed("reblog", { author: "bob" }), listed("words", { body: "text" }), listed("adult", { json_metadata: '{"nsfw":true}' }), listed("two")];
    assert.deepEqual(profileArtworks(posts, "alice"), ["one", "two"]);

    const profile = { name: "Alice A.", about: "Maker", profile_image: WEBP };
    const path = profileCardPath("alice", profile, ["one", "two"]);
    const asked = [];
    const { result: res } = await request(path, {
        "condenser_api.get_accounts": [account({ profile_image: WEBP })], "condenser_api.get_discussions_by_blog": posts,
        "bridge.get_post": ({ permlink }) => { asked.push(permlink); return art({ permlink }); },
    });
    assert.equal(res.status, 200);
    assert.deepEqual(asked.sort(), ["one", "two"]);
    // a new artwork or another avatar is another address
    assert.notEqual(profileCardPath("alice", profile, ["three", "one"]), path);
    assert.notEqual(profileCardPath("alice", { ...profile, profile_image: "" }, ["one", "two"]), path);
});

test("addresses", () => {
    assert.deepEqual(parseCardPath("/_og/0a1b2c3d/@top.witness.jpg"), { version: "0a1b2c3d", account: "top.witness", permlink: "" });
    assert.deepEqual(parseCardPath("/_og/0a1b2c3d/@a.b/c-1.jpg"), { version: "0a1b2c3d", account: "a.b", permlink: "c-1" });
    assert.equal(postCardPath(art()), postCardPath(art({ children: 9, stats: { total_votes: 80 } })), "votes and comments change nothing");
});

test("an artwork is drawn whole, pixel for pixel", async () => {
    // 288 × 288, every pixel its own colour: shown at exactly two pixels each.
    const width = 288, height = 288, data = new Uint8ClampedArray(width * height * 4);
    for (let i = 0; i < width * height; i++) data.set([i % 251, (i >> 3) % 241, (i * 7) % 239, 255], i * 4);
    const card = artworkCard(await engine.kit(), { picture: { data, width, height }, title: "Grid", author: { account: "alice", name: "", avatar: null }, tags: ["cats"] });
    assert.deepEqual([card.width, card.height], [WIDTH, HEIGHT]);
    const left = 27, top = 27;
    for (const [x, y] of [[40, 40], [150, 9], [9, 150], [250, 271], [143, 144]]) {
        for (const [dx, dy] of [[0, 0], [1, 1]]) {
            const o = ((top + y * 2 + dy) * WIDTH + left + x * 2 + dx) * 4;
            const s = (y * width + x) * 4;
            assert.deepEqual([...card.data.slice(o, o + 3)], [...data.slice(s, s + 3)], `${x},${y}`);
        }
    }
});

test("the watermark is on every card, in the same place", async () => {
    const kit = await engine.kit();
    const author = { account: "alice", name: "Alice", avatar: null };
    const flat = { data: new Uint8ClampedArray(64 * 64 * 4).fill(255), width: 64, height: 64 }; // white: the worst ground for it
    for (const card of [
        artworkCard(kit, { picture: flat, title: "White", author, tags: [] }),
        postCard(kit, { cover: flat, detail: true, title: "White", section: "Portal", author, note: "1 min read" }),
        postCard(kit, { cover: null, detail: true, title: "None", section: "", author, note: "1 min read" }),
        profileCard(kit, { author, about: "", artworks: [] }),
    ]) {
        const pixel = (x, y) => [...card.data.slice((y * WIDTH + x) * 4, (y * WIDTH + x) * 4 + 3)];
        // the rainbow line, from red to violet
        const [r1, g1, b1] = pixel(804, 592), [r2, g2, b2] = pixel(1154, 592);
        assert.ok(r1 > 200 && g1 < 90 && b1 < 60, `red end ${pixel(804, 592)}`);
        assert.ok(r2 > 180 && g2 < 60 && b2 > 200, `violet end ${pixel(1154, 592)}`);
        // the logo's white, and the dark ground just above the wordmark
        assert.deepEqual(pixel(724, 566), [255, 255, 255]);
        assert.ok(Math.max(...pixel(1100, 526)) < 140, `ground ${pixel(1100, 526)}`);
    }
});

test("pictures: a still WebP, a PNG, and what is refused", async () => {
    const webp = await engine.decodePicture(base64ToBytes(WEBP.split(",")[1]));
    assert.deepEqual([webp.width, webp.height, ...webp.data.slice(0, 4)], [2, 2, 255, 0, 0, 255]);
    const { bytes: png } = await encodeScaledPng(new Uint8Array([10, 20, 30, 255, 200, 100, 50, 255]), 2, 1, 1);
    const read = await engine.decodePicture(png);
    assert.deepEqual([read.width, read.height, ...read.data], [2, 1, 10, 20, 30, 255, 200, 100, 50, 255]);
    await assert.rejects(engine.decodePicture(new TextEncoder().encode("<!doctype html><html><body>not a picture</body></html>")));
    const huge = png.slice();
    new DataView(huge.buffer).setUint32(16, 9000); new DataView(huge.buffer).setUint32(20, 9000);
    await assert.rejects(engine.decodePicture(huge), /not decoded/);
});

test("what can be printed of a title, and in which font", async () => {
    const { bold } = (await engine.kit()).faces;
    assert.equal(printable("  A\n cat 🐈‍⬛ \u202e \u200b!  "), "A cat !");
    assert.equal(printable("ทำ"), "ท\u0e4d\u0e32");
    assert.deepEqual(setIn("Café Ñandú — “été”", [bold]), { text: "Café Ñandú — “été”", face: bold });
    assert.equal(setIn("🔥🔥🔥", [bold]), null);
    assert.equal(setIn("ไปทำบุญ", [bold]), null);
    assert.equal(setIn("Pixel cat 猫", [bold]).text, "Pixel cat"); // one letter lost in nine
    assert.equal(extraFont(["Pixel cat", "🔥"], bold), null);
    assert.equal(extraFont(["Кот"], bold)?.family ?? "Industry", bold.has(0x041a) ? "Industry" : "Noto Sans");
    const japanese = extraFont(["猫のドット絵", "Cat"], bold);
    assert.equal(japanese.family, "Noto Sans JP");
    assert.ok([..."猫のドット絵…"].every((ch) => japanese.characters.includes(ch)) && !japanese.characters.includes("C"));
});

test("titles are set as large as they fit, and cut when they do not", async () => {
    const { bold } = (await engine.kit()).faces;
    const room = { width: 500, maxLines: 3, sizes: [70, 50, 40, 30], maxHeight: 180 };
    const text = (title) => ({ text: title, face: bold });
    assert.equal(fit(text("Cat"), room).size, 70);
    for (const title of ["Cat", "A rather long title for a small picture of a cat", "word ".repeat(80).trim(), "x".repeat(400), "猫".repeat(90)]) {
        const block = fit(text(title), room);
        assert.ok(block.lines.length <= 3 && heightOf(block) <= 180, title);
        for (const line of block.lines) assert.ok(measure(line, bold, block.size) <= 500, `${line} (${measure(line, bold, block.size)})`);
    }
    assert.ok(fit(text("word ".repeat(80).trim()), room).lines.at(-1).endsWith("…"));
    assert.equal(clip("short", bold, 20, 500), "short");
});

test("a card stays small enough for the messengers", async () => {
    // The worst there is: 288 × 288 pixels of noise.
    let seed = 7;
    const noise = { width: 288, height: 288, data: new Uint8ClampedArray(288 * 288 * 4) };
    for (let i = 0; i < noise.data.length; i++) noise.data[i] = i % 4 === 3 ? 255 : (seed = (Math.imul(seed, 1103515245) + 12345) >>> 0) >>> 24;
    const card = artworkCard(await engine.kit(), { picture: noise, title: "Noise", author: { account: "alice", name: "", avatar: null }, tags: [] });
    const jpeg = await engine.encodeCard(card);
    assert.ok(isJpeg(jpeg) && jpeg.length < 600_000, `${jpeg.length} bytes`);
});

test("pictures change size without changing colour", () => {
    const checker = { width: 2, height: 2, data: new Uint8ClampedArray([255, 0, 0, 255, 0, 255, 0, 255, 0, 0, 255, 255, 0, 0, 0, 0]) };
    const large = resample(checker, 6, 6);
    const at = (picture, x, y) => [...picture.data.slice((y * picture.width + x) * 4, (y * picture.width + x) * 4 + 4)];
    for (const [x, y] of [[0, 0], [1, 2], [2, 0]]) assert.deepEqual(at(large, x, y), [255, 0, 0, 255]);
    assert.deepEqual(at(large, 3, 2), [0, 255, 0, 255]);
    assert.deepEqual(at(large, 5, 5), [0, 0, 0, 0]);
    // the average of the four, where what is transparent has no colour to give
    assert.deepEqual(at(resample(checker, 1, 1), 0, 0), [85, 85, 85, 191]);
    // the middle of a wide picture fills a square
    assert.deepEqual(covering({ width: 400, height: 100 }, 50, 50), { x: 150, y: 0, width: 100, height: 100 });
});

test("the filigree is engraved in the ground, not in the pictures", async () => {
    const red = { width: 40, height: 40, data: new Uint8ClampedArray(6400).map((_, i) => (i % 4 === 0 || i % 4 === 3 ? 255 : 0)) };
    const colours = (card, x0, y0, x1, y1) => {
        const seen = new Set();
        for (let y = y0; y < y1; y++) for (let x = x0; x < x1; x++) seen.add(card.data.slice((y * WIDTH + x) * 4, (y * WIDTH + x) * 4 + 3).join());
        return seen;
    };
    const author = { account: "alice", name: "", avatar: red };
    const kit = await engine.kit();
    const profile = profileCard(kit, { author, about: "", artworks: [red, red, red, red, red] });
    // the fourth and the fifth of the row lie where the logo is
    assert.deepEqual([...colours(profile, 800, 320, 980, 490)], ["255,0,0"]);
    assert.deepEqual([...colours(profile, 1050, 320, 1190, 490)], ["255,0,0"]);
    assert.ok(colours(profile, 1000, 60, 1190, 200).size > 200, "engraved beside them");
    // the avatar on an artwork's card, 76 pixels a side, right of the artwork
    const card = artworkCard(kit, { picture: { width: 288, height: 224, data: new Uint8ClampedArray(288 * 224 * 4).map((_, i) => (i % 4 === 3 ? 255 : 0)) }, title: "Cat", author, tags: [] });
    const avatar = [...Array(HEIGHT).keys()].filter((y) => colours(card, 785, y, 825, y + 1).has("255,0,0"));
    assert.equal(avatar.length, 76);
    assert.deepEqual([...colours(card, 785, avatar[0] + 18, 825, avatar[0] + 58)], ["255,0,0"]);
});

test("a text never disappears in a light picture", async () => {
    const white = (width, height) => ({ width, height, data: new Uint8ClampedArray(width * height * 4).fill(255) });
    const light = (picture, x, y) => picture.data[(y * picture.width + x) * 4];
    // only the squares under the text, and only as much as they need
    const ground = white(90, 60);
    calm(ground, 30, 0, [[35, 5, 55, 25]]);
    assert.deepEqual([light(ground, 31, 1), light(ground, 59, 29)], [96, 96]);
    assert.deepEqual([light(ground, 29, 1), light(ground, 60, 1), light(ground, 31, 30)], [255, 255, 255]);
    calm(ground, 30, 0, [[35, 5, 55, 25]]);
    assert.equal(light(ground, 31, 1), 96, "a dark square stays as it is");
    // a grid that does not start at the edge
    const shifted = calm(white(90, 60), 30, 70, [[12, 0, 20, 10]]);
    assert.deepEqual([light(shifted, 9, 0), light(shifted, 10, 0), light(shifted, 39, 0), light(shifted, 40, 0)], [255, 96, 96, 255]);

    // in the card: beside the last letters of a title that runs over a white cover
    const kit = await engine.kit();
    const card = postCard(kit, { cover: white(300, 200), detail: true, title: "MMMMMMMMMMMMMM MMMMMMMMMMMMMM MMMMMMMMMMMMMM", section: "", author: { account: "alice", name: "", avatar: null }, note: "1 min read" });
    assert.ok(light(card, 690, 55) < 150, `${light(card, 690, 55)}`);
    assert.ok(light(card, 1150, 20) > 240, `${light(card, 1150, 20)}`);
});
