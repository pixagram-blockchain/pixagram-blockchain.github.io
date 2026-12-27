// The share images, drawn with the renderer, the encoder and the fonts the
// Worker uses. Only the network is a stand-in.
import test from "node:test";
import assert from "node:assert/strict";
import { register } from "node:module";
import { readFileSync } from "node:fs";
import { postCardPath, profileCardPath, profileWorks, profileStats, parseCardPath, nftWorks, nftsCardPath } from "../src/og/address.js";
import { buildPage } from "../src/render.js";
import { matchRoute } from "../src/routes.js";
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
const { artworkCard, postCard, profileCard, nftsCard, gallery, WIDTH, HEIGHT } = await import("../src/og/card.js");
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

const listed = (permlink, extra = {}) => ({ author: "alice", permlink, title: "Title " + permlink, depth: 0, category: "pixelart", body: WEBP, json_metadata: "{}", last_update: "2026-12-18T20:14:00", ...extra });
const names = (count, prefix = "art") => Array.from({ length: count }, (_, i) => prefix + (i + 1));

test("what a profile shows: its own latest artworks, or its texts when it has none", () => {
    const mixed = [listed("one"), listed("reblog", { author: "bob" }), listed("words", { body: "text" }), listed("adult", { json_metadata: '{"nsfw":true}' }), listed("gone", { json_metadata: '{"tags":["deleted"]}' }), listed("reply", { depth: 1 }), listed("two")];
    const works = profileWorks(mixed, "alice", null);
    assert.deepEqual([works.artworks, works.written, works.total], [["one", "two"], [], { artworks: 2, texts: 1 }]);
    const texts = profileWorks(names(5, "text").map((permlink) => listed(permlink, { body: "words" })), "alice", null);
    assert.deepEqual([texts.artworks, texts.written.map((post) => post.permlink)], [[], ["text1", "text2", "text3"]]);
    assert.deepEqual(texts.written[0], { permlink: "text1", title: "Title text1", updated: "2026-12-18T20:14:00" });
    assert.deepEqual(profileWorks(null, "alice", null), { artworks: [], written: [], total: null });

    // reblogs fill the list: the index still knows the account's own
    const reblogs = [listed("new"), ...names(19).map((permlink) => listed(permlink, { author: "bob" }))];
    assert.deepEqual(profileWorks(reblogs, "alice", { artworks: 9, texts: 1, latest: ["new", "old", "older"] }).artworks, ["new", "old", "older"]);
});

test("a number is shown only when it is known", () => {
    const full = names(20).map((permlink) => listed(permlink));
    const total = (posts, index) => profileWorks(posts, "alice", index).total;
    assert.deepEqual(total(full, { artworks: 87, texts: 3, latest: [] }), { artworks: 87, texts: 3 });
    assert.equal(total(full, { artworks: 4, texts: 0, latest: [] }), null, "an index that is still being filled");
    assert.equal(total(full, null), null);
    assert.deepEqual(total(full.slice(0, 19), null), { artworks: 19, texts: 0 }, "a list that is not full holds all there is");

    const stats = (artworks, texts, followers, created = "2026-11-14T19:00:51") => profileStats({ total: { artworks, texts } }, { followers, created });
    assert.deepEqual(stats(87, 3, 15), ["87 artworks", "15 followers", "since Nov 2026"]);
    assert.deepEqual(stats(1, 0, 9), ["1 artwork", "since Nov 2026"]);
    assert.deepEqual(stats(0, 1, 1234), ["1 post", "1.2K followers", "since Nov 2026"]);
    assert.deepEqual(stats(0, 0, 0), ["On Pixagram since November 2026"]);
    assert.deepEqual(stats(0, 0, 0, "nonsense"), []);
    assert.deepEqual(profileStats({ total: null }, { followers: 0, created: undefined }), []);
});

test("everything a profile's image shows is in its address", () => {
    const profile = { name: "Alice A.", about: "Maker", profile_image: WEBP, cover_image: WEBP };
    const works = { artworks: ["one", "two"], written: [] }, stats = ["2 artworks"];
    const path = profileCardPath("alice", profile, works, stats);
    assert.equal(profileCardPath("alice", { ...profile, website: "https://example.org" }, works, stats), path, "what is not on it changes nothing");
    for (const [what, other] of [
        ["name", profileCardPath("alice", { ...profile, name: "Alice B." }, works, stats)], ["about", profileCardPath("alice", { ...profile, about: "" }, works, stats)],
        ["avatar", profileCardPath("alice", { ...profile, profile_image: "" }, works, stats)], ["cover", profileCardPath("alice", { ...profile, cover_image: "" }, works, stats)],
        ["artworks", profileCardPath("alice", profile, { ...works, artworks: ["three", "one"] }, stats)], ["numbers", profileCardPath("alice", profile, works, ["3 artworks"])],
        ["a text's title", profileCardPath("alice", profile, { artworks: [], written: [{ permlink: "a", title: "b", updated: "" }] }, stats)],
    ]) assert.notEqual(other, path, what);
});

/** A chain with one account; `posts` its blog, `followers` null for an account the social index does not know. */
const accountChain = (profile, posts, { followers = 0, whole = (permlink) => art({ permlink }) } = {}) => {
    const asked = [];
    return {
        asked,
        "condenser_api.get_accounts": [{ ...account(profile), created: "2026-11-14T19:00:51", post_count: posts.length }],
        "condenser_api.get_discussions_by_blog": followers === null ? new Error("tag/blog: account does not exist") : posts,
        "bridge.get_profile": followers === null ? new Error('Assert Exception:[{"alice": "account does not exist"}]') : { name: "alice", created: "2026-11-14T19:00:51", post_count: posts.length, stats: { followers, following: 0 } },
        "bridge.get_post": ({ permlink }) => { asked.push(permlink); return whole(permlink); },
    };
};

/** The address the profile page names, and what is answered there. */
async function profileImage(chain, web) {
    const { result: page } = await online(chain, () => 404, () => buildPage(env, site, matchRoute("/@alice")));
    const path = page.image.url.replace(site.origin, "");
    const { result: res, asked } = await request(path, chain, web);
    return { page, path, res, asked };
}

test("the page and the image agree, whatever the account has", async () => {
    const texts = names(2, "text").map((permlink) => listed(permlink, { body: "Some words" }));
    for (const [what, chain, posts] of [
        ["six artworks", accountChain({ profile_image: WEBP, cover_image: WEBP }, names(8).map((permlink) => listed(permlink)), { followers: 12 }), names(6)],
        ["two artworks", accountChain({}, names(2).map((permlink) => listed(permlink))), names(2)],
        ["only texts", accountChain({ profile_image: WEBP }, texts, { whole: (permlink) => written({ permlink }) }), ["text1", "text2"]],
        ["nothing at all", accountChain({ name: "", about: "" }, []), []],
        ["an account as old as the chain", accountChain({}, [], { followers: null }), []],
    ]) {
        const { page, res } = await profileImage(chain, () => 404);
        assert.equal(page.status, 200, what);
        assert.equal(res.status, 200, `${what}: ${res.headers.get("location")}`);
        assert.deepEqual(chain.asked.sort(), posts, what);
        const bytes = new Uint8Array(await res.arrayBuffer());
        assert.deepEqual(sizeOfJpeg(bytes), { width: 1200, height: 630 }, what);
        assert.match(res.headers.get("cache-control"), what === "only texts" ? /max-age=3600/ : /immutable/, what); // its cover's host does not answer
    }
});

test("an image made while part of the chain does not answer is kept briefly, and leads nowhere else", async () => {
    const chain = { ...accountChain({}, [listed("one")]), "bridge.get_profile": "DOWN" };
    const { result: res } = await request("/_og/00000000/@alice.jpg", chain);
    assert.deepEqual([res.status, res.headers.get("cache-control")], [200, "public, max-age=3600"]);
    // a node that is starting up says that it knows no such API: the account is not missing for that
    const { result: starting } = await request("/_og/00000000/@alice.jpg", { ...chain, "condenser_api.get_accounts": new Error("Assert Exception:Could not find API condenser_api") });
    assert.deepEqual([starting.status, starting.headers.get("location"), starting.headers.get("cache-control")], [302, "/og-image.jpg", "no-store"]);
    // without the account itself there is nothing to draw
    const { result: none } = await request("/_og/00000000/@alice.jpg", { ...chain, "condenser_api.get_accounts": "DOWN" });
    assert.deepEqual([none.status, none.headers.get("location")], [302, "/og-image.jpg"]);
});

test("what was hidden since it was listed is not in the image", async () => {
    const seen = [];
    for (const stats of [{ gray: true }, { hide: true }, {}]) {
        const chain = accountChain({}, [listed("one")], { whole: (permlink) => art({ permlink, stats }) });
        const { res } = await profileImage(chain);
        seen.push(Buffer.from(await res.arrayBuffer()).toString("base64"));
    }
    assert.equal(seen[0], seen[1]);
    assert.notEqual(seen[0], seen[2]);
});

/** accountChain with NFTs: `editions` by permlink, newest first. */
const nftChain = (editions, more = {}) => {
    const permlinks = Object.keys(editions);
    return {
        ...accountChain({ profile_image: WEBP }, []),
        "pixamind_nft.list_created": { nfts: permlinks.map((permlink) => ({ author: "alice", permlink, editions: editions[permlink] })), total: permlinks.length, has_more: false },
        "pixamind_content.get_content_metadata": ({ posts }) => posts.map(([author, permlink]) => ({ author, permlink, title: permlink, category: "pixelart", content: { nsfw: permlink === "adult" } })),
        ...more,
    };
};

test("the NFTs tab has an image of its own, and its page names it", async () => {
    for (const [what, chain, posts] of [
        ["seven NFTs", nftChain(Object.fromEntries(names(7).map((permlink) => [permlink, 10]))), names(6)],
        ["two, one of them adult", nftChain({ art1: 1, adult: 5 }), ["art1"]],
        ["none", nftChain({}), []],
    ]) {
        const read = [];
        chain["bridge.get_post"] = ({ permlink }) => { read.push(permlink); return art({ permlink }); };
        const { result: page } = await online(chain, () => 404, () => buildPage(env, site, matchRoute("/@alice/nfts")));
        const { result: res } = await request(page.image.url.replace(site.origin, ""), chain);
        assert.equal(res.status, 200, `${what}: ${res.headers.get("location")}`);
        assert.match(res.headers.get("cache-control"), /immutable/, what);
        assert.deepEqual(sizeOfJpeg(new Uint8Array(await res.arrayBuffer())), { width: 1200, height: 630 }, what);
        assert.deepEqual(read.sort(), posts, what);
    }
    const chain = nftChain({ art1: 1 });
    const { result: old } = await request("/_og/00000000/nfts/@alice.jpg", chain);
    assert.equal(old.status, 302);
    assert.match(old.headers.get("location"), /^\/_og\/[0-9a-f]{8}\/nfts\/@alice\.jpg$/);
    // the indexer is down: drawn without them, kept briefly, and leading nowhere else
    const { result: down } = await request("/_og/00000000/nfts/@alice.jpg", { ...chain, "pixamind_nft.list_created": "DOWN" });
    assert.deepEqual([down.status, down.headers.get("cache-control")], [200, "public, max-age=3600"]);
    assert.equal((await request("/_og/00000000/nfts/@alice.jpg", { ...chain, "condenser_api.get_accounts": [] })).result.status, 404);
});

test("what the image of an NFTs tab counts, and when its address changes", () => {
    const item = (permlink, editions, nsfw = false) => ({ permlink, editions, nsfw });
    const since = "2026-11-14T19:00:51";
    const works = nftWorks({ items: [item("a", 10), item("b", 1), item("c", 5, true)], total: 3, all: true }, since);
    assert.deepEqual(works, { nfts: [{ permlink: "a", editions: 10 }, { permlink: "b", editions: 1 }], stats: ["2 NFTs", "11 editions"] });
    assert.deepEqual(nftWorks({ items: [item("a", 10)], total: 1234, all: false }, since).stats, ["1.2K NFTs"], "no editions counted in part");
    assert.deepEqual(nftWorks({ items: [item("a", 1)], total: 1, all: true }, since).stats, ["1 NFT", "1 edition"]);
    assert.deepEqual(nftWorks({ items: [], total: 0, all: true }, since), { nfts: [], stats: ["On Pixagram since November 2026"] });
    assert.deepEqual(nftWorks(null, since), { nfts: [], stats: [] });

    const path = nftsCardPath("alice", { name: "Alice" }, works);
    assert.deepEqual(parseCardPath(path), { version: path.slice(5, 13), account: "alice", permlink: "", tab: "nfts" });
    assert.equal(nftsCardPath("alice", { name: "Alice", about: "not on it" }, works), path);
    for (const other of [nftsCardPath("alice", { name: "Alicia" }, works), nftsCardPath("alice", { name: "Alice", cover_image: WEBP }, works), nftsCardPath("alice", { name: "Alice" }, { ...works, nfts: works.nfts.slice(1) })]) {
        assert.notEqual(other, path);
    }
    assert.equal(parseCardPath("/_og/0a1b2c3d/@alice/nfts.jpg").permlink, "nfts", "a post may be called that");
});

test("every NFT says how many editions it has, never half off the card", async () => {
    const kit = await engine.kit();
    const card = (editions) => nftsCard(kit, {
        author: { account: "alice", name: "Alice", avatar: null }, cover: null, stats: [],
        nfts: names(4).map((_, i) => ({ picture: flatPicture(96, 96, [40, 90, 200]), editions: i === 3 ? editions : 0 })),
    });
    // four squares of 286 from x = 56: the last one begins at 968 and runs off
    const long = card(10000), none = card(0);
    assert.notDeepEqual(card(1).data, none.data);
    assert.deepEqual([...long.data.slice(-400)], [...none.data.slice(-400)]);
    for (let y = 226; y < 512; y += 3) assert.deepEqual(pixelOf(long, WIDTH - 1, y), pixelOf(none, WIDTH - 1, y));
});

const flatPicture = (width, height, colour) => ({ width, height, data: new Uint8ClampedArray(width * height * 4).map((_, i) => (i % 4 === 3 ? 255 : colour[i % 4])) });
const pixelOf = (card, x, y) => [...card.data.slice((y * WIDTH + x) * 4, (y * WIDTH + x) * 4 + 3)];

test("one to three artworks hang whole, side by side or stacked, none of them tiny", () => {
    const shapes = [[288, 288], [288, 150], [180, 288], [288, 216], [64, 200], [400, 90]];
    const sets = shapes.flatMap((a) => [[a], ...shapes.flatMap((b) => [[a, b], ...shapes.map((c) => [a, b, c])])]);
    for (const set of sets) {
        const boxes = gallery(set.map(([width, height]) => ({ width, height })), 560, 446, 18);
        assert.equal(boxes.length, set.length);
        boxes.forEach(([x, y, w, h], i) => {
            assert.ok(x >= 0 && y >= 0 && x + w <= 561 && y + h <= 447, `${set} ${boxes}`);
            const shape = set[i][0] / set[i][1], shown = set.length === 1 ? shape : Math.min(2, Math.max(0.6, shape));
            assert.ok(Math.abs(w / h - shown) < 0.03 * shown, `whole, but for the very long and the very tall: ${set[i]} at ${w} × ${h}`);
            assert.ok(Math.min(w, h) >= (set.length === 1 ? 100 : 80), `${set}: ${boxes}`);
            boxes.slice(0, i).forEach(([a, b, c, d]) => assert.ok(x >= a + c || a >= x + w || y >= b + d || b >= y + h, `apart: ${boxes}`));
        });
    }
});

test("an account without a picture has a tile with its initial, in a colour of its own", async () => {
    const kit = await engine.kit();
    const card = (name) => profileCard(kit, { author: { account: name, name: "", avatar: null }, about: "", cover: null, artworks: [], written: [], stats: [] });
    const alice = card("alice"), bob = card("bob");
    // the tile is 224 wide at x = 56, in the middle of the column; the letter is white
    const row = [...Array(HEIGHT).keys()].filter((y) => pixelOf(alice, 168, y).every((v) => v === 255));
    assert.ok(row.length > 5, "white in the middle of the tile");
    const [r, g, b] = pixelOf(alice, 76, 260);
    assert.ok(Math.max(r, g, b) - Math.min(r, g, b) > 60, `a colour, not a grey: ${[r, g, b]}`);
    assert.notDeepEqual(pixelOf(alice, 76, 260), pixelOf(bob, 76, 260));
    assert.deepEqual(card("alice").data, alice.data, "always the same one");
});

test("the cover a person chose is the ground of the profile's image", async () => {
    const kit = await engine.kit();
    const facts = { author: { account: "alice", name: "Alice", avatar: null }, about: "", artworks: [], written: [], stats: ["On Pixagram since November 2026"] };
    const plain = profileCard(kit, { ...facts, cover: null }), covered = profileCard(kit, { ...facts, cover: flatPicture(240, 80, [200, 40, 160]) });
    const [r, g, b] = pixelOf(covered, 640, 20);
    assert.ok(r > 150 && g < 60 && b > 110, `the cover's colour across the top: ${[r, g, b]}`);
    assert.ok(pixelOf(covered, 640, 590)[0] < 60, "dark at the foot, where the watermark is");
    assert.notDeepEqual(pixelOf(plain, 640, 20), pixelOf(covered, 640, 20));
});

test("an avatar one can see through stands on a dark tile", async () => {
    const kit = await engine.kit();
    const ghost = { width: 8, height: 8, data: new Uint8ClampedArray(256) };
    const card = profileCard(kit, { author: { account: "alice", name: "", avatar: ghost }, about: "", cover: null, artworks: names(4).map(() => flatPicture(32, 32, [9, 9, 9])), written: [], stats: [] });
    assert.deepEqual(pixelOf(card, 160, 148), [27, 27, 27]);
});

test("the numbers never reach the watermark: the last ones are left out", async () => {
    const kit = await engine.kit();
    const facts = { author: { account: "alice", name: "", avatar: null }, about: "", cover: null, artworks: [], written: [] };
    const ink = (card, from, to) => { let n = 0; for (let y = 560; y < 600; y++) for (let x = from; x < to; x++) if (Math.min(...pixelOf(card, x, y)) > 150) n++; return n; };
    const card = profileCard(kit, { ...facts, stats: ["123.4K artworks", "987.6K followers", "since September 2026 and long before that"] });
    assert.ok(ink(card, 56, 500) > 200);
    assert.equal(ink(card, 698, 712), 0);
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
        profileCard(kit, { author, about: "", cover: null, artworks: [], written: [], stats: ["On Pixagram since November 2026"] }),
        profileCard(kit, { author, about: "", cover: flat, artworks: [flat, flat], written: [], stats: [] }),
        profileCard(kit, { author, about: "", cover: flat, artworks: [flat, flat, flat, flat], written: [], stats: [] }),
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
    const profile = profileCard(kit, { author, about: "", cover: null, artworks: [red, red, red, red, red], written: [], stats: [] });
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
