import test from "node:test";
import assert from "node:assert/strict";
import { buildPage } from "../src/render.js";
import { headHtml } from "../src/shell.js";
import { matchRoute } from "../src/routes.js";

const site = { origin: "https://pixagram.com", host: "pixagram.com", imageProxy: "https://img.example/?url=", indexNsfw: false };
const env = { API_NODES: "https://node.test" };
const WEBP = "data:image/webp;base64,UklGRiwAAABXRUJQVlA4TB8AAAAvAUAAAB8gEEjeHzqN+RcQFPwf3fxHZA/gBgwR/Q8BAA==";

/** Runs `fn` with fetch answered from `answers` (method → result | Error | function). */
async function withChain(answers, fn) {
    const real = globalThis.fetch;
    globalThis.fetch = async (url, init) => {
        const { method, params } = JSON.parse(init.body);
        let answer = answers[method];
        if (typeof answer === "function") answer = answer(params);
        if (answer === "DOWN") return new Response("bad gateway", { status: 502 });
        if (answer instanceof Error) {
            return Response.json({ jsonrpc: "2.0", id: 1, error: { code: -32602, message: answer.message } });
        }
        return Response.json({ jsonrpc: "2.0", id: 1, result: answer === undefined ? null : answer });
    };
    try { return await fn(); } finally { globalThis.fetch = real; }
}

const artPost = (overrides = {}) => ({
    author: "alice", permlink: "my-cat-1a2b", category: "pixelart", title: "My cat", depth: 0,
    created: "2026-12-18T20:14:00", updated: "2026-12-18T21:00:00", children: 3,
    body: WEBP,
    json_metadata: { tags: ["pixelart", "cats"], description: "A **sleepy** cat.\n\nSecond line.", place: { name: "Moutier", region: "Jura" } },
    stats: { gray: false, hide: false, total_votes: 12 },
    ...overrides,
});

const page = (path, answers) => withChain(answers, () => buildPage(env, site, matchRoute(path)));

test("an artwork page", async () => {
    const p = await page("/pixelart/@alice/my-cat-1a2b", { "bridge.get_post": artPost() });
    assert.equal(p.status, 200);
    assert.equal(p.title, "My cat — pixel art by @alice | Pixagram");
    assert.equal(p.description, "A sleepy cat. Second line.");
    assert.equal(p.canonical, "https://pixagram.com/pixelart/@alice/my-cat-1a2b");
    assert.equal(p.robots, "index, follow, max-image-preview:large");
    assert.equal(p.image.url, "https://pixagram.com/_art/@alice/my-cat-1a2b.large.png");
    assert.deepEqual([p.image.width, p.image.height], [16, 16]);
    assert.ok(p.body.includes(`<h1>My cat</h1>`));
    assert.ok(p.body.includes(`<img src="/_art/@alice/my-cat-1a2b.large.png" width="16" height="16"`));
    assert.ok(p.body.includes("<strong>sleepy</strong>"));
    assert.ok(p.body.includes("Place: Moutier, Jura"));
    assert.ok(p.body.includes(`<a href="/trending/cats" rel="tag">#cats</a>`));
    const graph = p.jsonLd[0]["@graph"];
    assert.equal(graph[0]["@type"], "SocialMediaPosting");
    assert.equal(graph[0].datePublished, "2026-12-18T20:14:00Z");
    assert.equal(graph[0].interactionStatistic[0].userInteractionCount, 12);
    assert.equal(graph[1]["@type"], "ImageObject");
    assert.equal(graph[1].contentUrl, p.image.url);
});

test("the canonical address uses the post's own category, whatever the address said", async () => {
    const p = await page("/whatever/@alice/my-cat-1a2b", { "bridge.get_post": artPost() });
    assert.equal(p.canonical, "https://pixagram.com/pixelart/@alice/my-cat-1a2b");
});

test("a written post in a portal", async () => {
    const post = artPost({
        category: "portal-130922", community: "portal-130922", community_title: "Discussions", title: "Hello",
        body: "## Intro\n\n![chart](https://turbo-gateway.com/abc)\n\nSome *text* here.",
        json_metadata: { tags: ["portal-130922"], format: "markdown" },
    });
    const p = await page("/portal-130922/@alice/my-cat-1a2b", { "bridge.get_post": post });
    assert.equal(p.title, "Hello — @alice | Pixagram");
    assert.equal(p.description, "Intro Some text here.");
    assert.equal(p.jsonLd[0]["@type"], "BlogPosting");
    assert.equal(p.jsonLd[0].articleSection, "Discussions");
    assert.equal(p.image.url, "https://img.example/?url=https%3A%2F%2Fturbo-gateway.com%2Fabc");
    assert.ok(p.body.includes(`in <a href="/portal-130922">Discussions</a>`));
    assert.ok(p.body.includes("<h2>Intro</h2>"));
});

test("hostile titles and descriptions stay text", async () => {
    const post = artPost({
        title: `</title><script>alert(1)</script>"onload="x`,
        json_metadata: { tags: ["pixelart"], description: `</script><script>alert(2)</script> <img src=x onerror=alert(3)>` },
    });
    const p = await page("/pixelart/@alice/my-cat-1a2b", { "bridge.get_post": post });
    assert.ok(!/<script/i.test(p.body), p.body);
    assert.ok(!/<img[^>]+onerror/i.test(p.body), p.body);
    const head = headHtml(p);
    // the only <script> elements in the head are the JSON-LD blocks, and none can be closed early
    const scripts = head.split("<script").slice(1);
    assert.equal(scripts.length, 1);
    assert.ok(scripts[0].startsWith(` type="application/ld+json">`));
    assert.equal(head.split("</script>").length - 1, 1);
    assert.ok(!head.includes(`"onload="`));
    assert.doesNotThrow(() => JSON.parse(scripts[0].slice(` type="application/ld+json">`.length, scripts[0].indexOf("</script>"))));
});

test("what must not be indexed", async () => {
    const missing = await page("/pixelart/@alice/nope", { "bridge.get_post": new Error("Assert Exception:Post alice/nope does not exist") });
    assert.equal(missing.status, 404);
    assert.equal(missing.body, null);
    assert.ok(missing.robots.startsWith("noindex"));

    const deleted = await page("/pixelart/@alice/my-cat-1a2b", { "bridge.get_post": artPost({ json_metadata: { tags: ["deleted"] } }) });
    assert.equal(deleted.status, 410);

    const nsfw = await page("/pixelart/@alice/my-cat-1a2b", { "bridge.get_post": artPost({ json_metadata: { nsfw: true, tags: ["pixelart"] } }) });
    assert.equal(nsfw.status, 200);
    assert.equal(nsfw.body, null);
    assert.equal(nsfw.robots, "noindex, nofollow");
    assert.equal(nsfw.image.url, "https://pixagram.com/og-image.jpg");

    const hidden = await page("/pixelart/@alice/my-cat-1a2b", { "bridge.get_post": artPost({ stats: { gray: true, hide: false, total_votes: 0 } }) });
    assert.equal(hidden.body, null);
    assert.equal(hidden.robots, "noindex, nofollow");

    const reply = await page("/pixelart/@alice/re-my-cat", { "bridge.get_post": artPost({ depth: 1, body: "nice" }) });
    assert.equal(reply.body, null);
    assert.ok(reply.robots.startsWith("noindex"));

    const personal = await page("/feed/@alice", {});
    assert.equal(personal.robots, "noindex, nofollow");
});

test("NSFW posts are rendered and rated when INDEX_NSFW is on", async () => {
    const p = await withChain({ "bridge.get_post": artPost({ json_metadata: { nsfw: true, tags: ["pixelart"] } }) },
        () => buildPage(env, { ...site, indexNsfw: true }, matchRoute("/pixelart/@alice/my-cat-1a2b")));
    assert.ok(p.body);
    assert.ok(p.extraMeta.some(([, name, content]) => name === "rating" && content === "adult"));
});

test("a node that is down is not a missing post", async () => {
    await assert.rejects(page("/pixelart/@alice/my-cat-1a2b", { "bridge.get_post": "DOWN" }), /HTTP 502/);
});

const listed = (n, overrides = {}) => ({
    author: "bob", permlink: "post-" + n, category: "pixelart", title: "Post " + n, depth: 0, created: "2026-12-18T10:00:00",
    body: "data:image/webp;base64,UklGR", json_metadata: JSON.stringify({ tags: ["pixelart"], description: "Snippet " + n }), ...overrides,
});

test("feeds: trending is indexed, the other sorts are not", async () => {
    const posts = [listed(1), listed(2, { json_metadata: JSON.stringify({ nsfw: true }) }), listed(3, { json_metadata: JSON.stringify({ tags: ["deleted"] }) })];
    const trending = await page("/trending/cats", { "condenser_api.get_discussions_by_trending": posts });
    assert.equal(trending.robots, "index, follow, max-image-preview:large");
    assert.equal(trending.canonical, "https://pixagram.com/trending/cats");
    assert.equal(trending.body.split("<li>").length - 1, 1); // NSFW and deleted posts are not listed
    assert.ok(trending.body.includes(`<a href="/pixelart/@bob/post-1">Post 1</a> by <a href="/@bob">@bob</a> — Snippet 1`));

    const created = await page("/created/", { "condenser_api.get_discussions_by_created": posts });
    assert.equal(created.robots, "noindex, follow");

    const empty = await page("/trending/nothing", { "condenser_api.get_discussions_by_trending": [] });
    assert.equal(empty.robots, "noindex, follow");
});

test("profiles", async () => {
    const answers = {
        "bridge.get_profile": { name: "bob", created: "2026-10-06T17:54:54", post_count: 403, stats: { followers: 160, following: 80 },
            metadata: { profile: { name: "Bob <b>", about: "Maker of things", website: "javascript:alert(1)", location: "Mexico" } } },
        "condenser_api.get_discussions_by_blog": [listed(1)],
    };
    const p = await page("/@bob", answers);
    assert.equal(p.title, "Bob <b> (@bob) | Pixagram");   // escaped when written, see shell.js
    assert.ok(p.body.includes("<h1>Bob &lt;b&gt; (@bob)</h1>"));
    assert.ok(!p.body.includes("javascript:"));
    assert.ok(p.body.includes("160 followers · 80 following · 403 posts"));
    assert.equal(p.jsonLd[0]["@type"], "ProfilePage");
    assert.equal(p.robots, "index, follow, max-image-preview:large");

    const wallet = await page("/@bob/wallet", answers);
    assert.equal(wallet.robots, "noindex, follow");
    assert.equal(wallet.canonical, "https://pixagram.com/@bob");

    const none = await page("/@nobody", { "bridge.get_profile": new Error('Assert Exception:[{"nobody": "account does not exist"}]') });
    assert.equal(none.status, 404);
});

test("portals list their newest posts by default", async () => {
    let asked = null;
    const p = await page("/portal-130922", {
        "bridge.get_community": { name: "portal-130922", title: "Discussions", about: "Discussion about the ecosystem", subscribers: 9 },
        "condenser_api.get_discussions_by_created": (params) => { asked = params[0]; return [listed(1, { category: "portal-130922" })]; },
    });
    assert.equal(asked.tag, "portal-130922");
    assert.equal(p.title, "Discussions — portal | Pixagram");
    assert.ok(p.body.includes(`<a href="/portal-130922/@bob/post-1">Post 1</a>`));
    assert.equal(p.jsonLd[0].mainEntity.itemListElement.length, 1);
});
