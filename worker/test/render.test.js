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

/** A chain that holds one post, the replies to it, and what its author wrote before. */
const chainOf = (post, { replies = [], older = [], profile = null } = {}) => ({
    "bridge.get_discussion": Object.fromEntries([post, ...replies].map((p) => [`${p.author}/${p.permlink}`, p])),
    "condenser_api.get_discussions_by_author_before_date": older,
    "bridge.get_profile": profile && { name: post.author, metadata: { profile } },
});
const reply = (author, permlink, body, overrides = {}) => ({
    author, permlink, body, category: "pixelart", depth: 1, parent_author: "alice", parent_permlink: "my-cat-1a2b", title: "", author_reputation: 25,
    created: "2026-12-19T08:00:00", updated: "2026-12-19T08:00:00", json_metadata: {}, stats: { gray: false, hide: false, total_votes: 0 }, ...overrides,
});
const nodes = (p) => p.jsonLd[0]["@graph"];
const node = (p, type) => nodes(p).find((n) => n["@type"] === type);
const AT = "/pixelart/@alice/my-cat-1a2b";

test("an artwork page", async () => {
    const p = await page(AT, chainOf(artPost(), { profile: { name: "Alice Doe" } }));
    assert.equal(p.status, 200);
    assert.equal(p.title, "My cat — pixel art by @alice | Pixagram");
    assert.equal(p.socialTitle, "My cat — pixel art by @alice");
    assert.equal(p.description, "A sleepy cat. Second line. Pixel art by Alice Doe (@alice), Dec 18, 2026, on Pixagram: #cats");
    assert.equal(p.canonical, "https://pixagram.com/pixelart/@alice/my-cat-1a2b");
    assert.equal(p.robots, "index, follow, max-image-preview:large");
    assert.ok(p.body.includes(`<h1>My cat</h1>`));
    assert.ok(p.body.includes(`By <a href="/@alice" rel="author">Alice Doe (@alice)</a>`));
    assert.ok(p.body.includes(`<img src="/_art/@alice/my-cat-1a2b.large.png" width="20" height="20"`));
    assert.ok(p.body.includes("<strong>sleepy</strong>"));
    assert.ok(p.body.includes("<li>Size: 2 × 2 pixels</li>"));
    assert.ok(p.body.includes("<li>Place: Moutier, Jura</li>"));
    assert.ok(p.body.includes(`<a href="/trending/cats" rel="tag">#cats</a>`));
    const post = node(p, "SocialMediaPosting");
    assert.equal(post.headline, "My cat");
    assert.equal(post.datePublished, "2026-12-18T20:14:00Z");
    assert.deepEqual([post.author.name, post.author.alternateName, post.author["@id"]], ["Alice Doe", "@alice", "https://pixagram.com/@alice#person"]);
    assert.equal(post.interactionStatistic[0].userInteractionCount, 12);
});

test("the share image is the branded card, search engines are given the plain artwork", async () => {
    const p = await page(AT, chainOf(artPost()));
    assert.match(p.image.url, /^https:\/\/pixagram\.com\/_og\/[0-9a-f]{8}\/@alice\/my-cat-1a2b\.jpg$/);
    assert.deepEqual([p.image.width, p.image.height, p.image.type], [1200, 630, "image/jpeg"]);
    const [web] = nodes(p);
    const picture = nodes(p).find((n) => n["@id"] === web.primaryImageOfPage["@id"]);
    assert.equal(picture.contentUrl, "https://pixagram.com/_art/@alice/my-cat-1a2b.large.png");
    assert.equal(node(p, "SocialMediaPosting").image["@id"], picture["@id"]);
    assert.ok(headHtml(p).includes(`<meta property="og:image:type" content="image/jpeg">`));

    // switched off (OG_CARDS): the plain artwork is the preview, as before
    const plain = await withChain(chainOf(artPost()), () => buildPage(env, { ...site, cards: false }, matchRoute(AT)));
    assert.equal(plain.image.url, "https://pixagram.com/_art/@alice/my-cat-1a2b.large.png");
    assert.deepEqual([plain.image.width, plain.image.height], [20, 20]);
});

test("the nodes of the structured data name each other", async () => {
    const p = await page(AT, chainOf(artPost()));
    const ids = new Set(nodes(p).map((n) => n["@id"]));
    const [web] = nodes(p);
    assert.equal(web["@id"], p.canonical);
    for (const ref of [web.mainEntity, web.breadcrumb, web.isPartOf, web.primaryImageOfPage, node(p, "SocialMediaPosting").mainEntityOfPage]) {
        assert.ok(ids.has(ref["@id"]), ref["@id"]);
    }
    assert.deepEqual(node(p, "BreadcrumbList").itemListElement.map((step) => [step.position, step.name, step.item]), [
        [1, "Pixagram", "https://pixagram.com/"], [2, "#pixelart", "https://pixagram.com/trending/pixelart"], [3, "My cat", p.canonical],
    ]);
});

test("license, origin and AI are said as the author declared them", async () => {
    const license = { type: "PIXA_LICENSE", version: "1.0", rightsConfiguration: { visitorRights: { "share-with-attribution": true, "share-without-attribution": false, "modify-and-share": false, "ai-training": true } } };
    const made = (extra) => page(AT, chainOf(artPost({ json_metadata: { tags: ["pixelart"], ...extra } })));

    const own = await made({ license, oc: true, ai: "SDXL + RetroArt LoRA" });
    assert.ok(own.body.includes(`<li id="license">License: PIXA NFT License 1.0. Visitors may share the artwork with credit to the artist and use it to train AI. They may not modify it.</li>`), own.body);
    assert.ok(own.body.includes("<li>AI used: SDXL + RetroArt LoRA</li>"));
    assert.ok(own.body.includes("<li>Original content</li>"));
    const picture = node(own, "ImageObject");
    assert.equal(picture.license, own.canonical + "#license");
    assert.equal(picture.copyrightNotice, "© 2026 @alice");
    assert.equal(picture.digitalSourceType, "https://schema.org/CompositeWithTrainedAlgorithmicMediaDigitalSource");

    // generated, and somebody else's terms: no claim of copyright, no license to offer
    const generated = node(await made({ license: { type: "ALL_RIGHTS_RESERVED" }, oc: false, ai: "ChatGPT" }), "ImageObject");
    assert.equal(generated.digitalSourceType, "https://schema.org/TrainedAlgorithmicMediaDigitalSource");
    assert.deepEqual([generated.license, generated.copyrightNotice], [undefined, undefined]);

    // nothing declared: nothing said
    const silent = await made({});
    assert.ok(!/License:|AI used|riginal content/.test(silent.body));
    assert.equal(node(silent, "ImageObject").digitalSourceType, undefined);
});

test("comments are on the page and in the structured data, as a thread", async () => {
    const replies = [
        reply("carl", "late", "Second", { created: "2026-12-19T09:00:00" }),
        reply("bob", "nice", "**Lovely** cat! [buy](https://spam.example) ![x](https://pics.example/a.png)", { stats: { gray: false, hide: false, total_votes: 3 } }),
        reply("alice", "thanks", "Thank you", { depth: 2, parent_author: "bob", parent_permlink: "nice", created: "2026-12-19T10:00:00" }),
        reply("troll", "bad", "Hidden words", { stats: { gray: true, hide: false } }),
        reply("dave", "answer-to-bad", "Answer to hidden words", { depth: 2, parent_author: "troll", parent_permlink: "bad" }),
        reply("eve", "gone", "deleted"), reply("fay", "picture", WEBP),
    ];
    const p = await page(AT, chainOf(artPost(), { replies }));
    const comments = node(p, "SocialMediaPosting").comment;
    assert.deepEqual(comments.map((c) => c.author.name), ["bob", "carl"]);
    assert.deepEqual(comments[0].comment.map((c) => c.text), ["Thank you"]);
    assert.equal(comments[0].text, "Lovely cat! buy");
    assert.equal(comments[0].url, "https://pixagram.com/pixelart/@bob/nice");
    assert.equal(comments[0].interactionStatistic.userInteractionCount, 3);
    assert.ok(p.body.includes("<h2>Comments</h2>"));
    assert.ok(p.body.includes(`<a href="https://spam.example" rel="nofollow ugc noopener">`));
    assert.ok(!/idden words|pics\.example|data:image/.test(p.body), p.body);
});

test("every post leads to the ones its author published before", async () => {
    const older = [listed(1, { author: "alice" }), listed(2, { author: "alice", json_metadata: JSON.stringify({ nsfw: true }) })];
    const p = await page(AT, chainOf(artPost(), { older, profile: { name: "Alice Doe" } }));
    assert.ok(p.body.includes(`<h2>More pixel art by Alice Doe</h2><ol><li><a href="/pixelart/@alice/post-1">Post 1</a> — Snippet 1</li></ol>`), p.body);

    // the page does without them when the node does not answer that call
    const alone = await page(AT, { ...chainOf(artPost()), "condenser_api.get_discussions_by_author_before_date": "DOWN", "bridge.get_profile": "DOWN" });
    assert.equal(alone.status, 200);
    assert.ok(!alone.body.includes("More pixel art by"));
});

test("the language of a post is declared when it is clear", async () => {
    const words = "Hoy fue un día muy bonito con mi familia y los amigos de siempre en la playa";
    const p = await page(AT, chainOf(artPost({ title: "Un día en la playa", json_metadata: { tags: ["pixelart"], description: words } })));
    assert.equal(p.language, "es");
    assert.ok(p.body.startsWith(`<main id="pxg-ssr" data-kind="artwork" lang="es">`));
    assert.equal(node(p, "SocialMediaPosting").inLanguage, "es");
    assert.ok(headHtml(p).includes(`<meta property="og:locale" content="es_ES">`));
    const unclear = await page(AT, chainOf(artPost({ title: "Gato", json_metadata: { tags: ["pixelart"] } })));
    assert.equal(unclear.language, null);
    assert.ok(unclear.body.startsWith(`<main id="pxg-ssr" data-kind="artwork">`));
});

test("the canonical address uses the post's own category, whatever the address said", async () => {
    const p = await page("/whatever/@alice/my-cat-1a2b", chainOf(artPost()));
    assert.equal(p.canonical, "https://pixagram.com/pixelart/@alice/my-cat-1a2b");
});

const written = (overrides = {}) => artPost({
    category: "portal-130922", community: "portal-130922", community_title: "Discussions", title: "Hello",
    body: "## Intro\n\n![chart](https://turbo-gateway.com/abc)\n\nSome *text* here.",
    json_metadata: { tags: ["portal-130922"], format: "markdown" }, ...overrides,
});
const proxied = (url) => "https://img.example/?url=" + encodeURIComponent(url);

test("a written post in a portal", async () => {
    const p = await page("/portal-130922/@alice/my-cat-1a2b", chainOf(written()));
    assert.equal(p.title, "Hello — @alice | Pixagram");
    assert.equal(p.socialTitle, "Hello");
    // the first paragraph, not the heading, completed because it is short
    assert.equal(p.description, "Some text here. By @alice in Discussions, Dec 18, 2026, on Pixagram.");
    const post = node(p, "BlogPosting");
    assert.equal(post.articleSection, "Discussions");
    assert.deepEqual(post.image, [proxied("https://turbo-gateway.com/abc")]);
    assert.match(p.image.url, /\/_og\/[0-9a-f]{8}\/@alice\/my-cat-1a2b\.jpg$/);
    assert.ok(p.body.includes(`in <a href="/portal-130922">Discussions</a>`));
    assert.ok(p.body.includes("<h2>Intro</h2>"));
    assert.ok(p.body.includes(`<nav aria-label="Breadcrumb"><a href="/">Pixagram</a> › <a href="/portal-130922">Discussions</a> › Hello</nav>`));
});

test("the cover a post declares comes before the pictures in its text", async () => {
    const go = (image, extra = {}) => page("/portal-130922/@alice/my-cat-1a2b", chainOf(written({ json_metadata: { tags: ["portal-130922"], image, ...extra } })));
    const cover = await go(["https://pics.example/cover.webp", "https://pics.example/2.webp"]);
    assert.deepEqual(node(cover, "BlogPosting").image, [proxied("https://pics.example/cover.webp")]);
    // structured data names it, so the page shows it
    assert.ok(cover.body.includes(`<figure><img src="${proxied("https://pics.example/cover.webp")}" alt="Hello"`));
    // a gradient shows nothing: search engines get the picture in the text
    const gradient = await go("data:image/svg+xml;base64," + btoa("<svg/>"));
    assert.deepEqual(node(gradient, "BlogPosting").image, [proxied("https://turbo-gateway.com/abc")]);
    assert.ok(!gradient.body.includes("<figure>"));
    // no picture at all: the card
    const words = await page("/portal-130922/@alice/my-cat-1a2b", chainOf(written({ body: "Only words." })));
    assert.deepEqual(node(words, "BlogPosting").image, [words.image.url]);
    assert.equal(nodes(words)[0].primaryImageOfPage, words.image.url);
});

test("hostile titles, descriptions, comments and names stay text", async () => {
    const evil = `</title></script><script>alert(1)</script>"onload="x`;
    const post = artPost({ title: evil, json_metadata: { tags: ["pixelart"], description: `</script><script>alert(2)</script> <img src=x onerror=alert(3)>`, ai: evil, place: { name: evil }, license: { type: evil } } });
    const p = await page(AT, chainOf(post, {
        profile: { name: evil }, replies: [reply("bob", "x", `<script>alert(4)</script> [a](javascript:alert(5)) </script>`)],
        older: [listed(1, { author: "alice", title: evil })],
    }));
    assert.ok(!/<script/i.test(p.body), p.body);
    assert.ok(!/<img[^>]+onerror/i.test(p.body), p.body);
    assert.ok(!/href="javascript/i.test(p.body), p.body);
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
    const missing = await page("/pixelart/@alice/nope", { "bridge.get_discussion": new Error("Assert Exception:Post alice/nope does not exist") });
    assert.equal(missing.status, 404);
    assert.equal(missing.body, null);
    assert.ok(missing.robots.startsWith("noindex"));

    const deleted = await page(AT, chainOf(artPost({ json_metadata: { tags: ["deleted"] } })));
    assert.equal(deleted.status, 410);

    const nsfw = await page(AT, chainOf(artPost({ json_metadata: { nsfw: true, tags: ["pixelart"] } })));
    assert.equal(nsfw.status, 200);
    assert.equal(nsfw.body, null);
    assert.equal(nsfw.robots, "noindex, nofollow");
    assert.equal(nsfw.image.url, "https://pixagram.com/og-image.jpg");

    const hidden = await page(AT, chainOf(artPost({ stats: { gray: true, hide: false, total_votes: 0 } })));
    assert.equal(hidden.body, null);
    assert.equal(hidden.robots, "noindex, nofollow");
    assert.equal(hidden.image.url, "https://pixagram.com/og-image.jpg");

    const comment = await page("/pixelart/@alice/re-my-cat", chainOf(artPost({ permlink: "re-my-cat", depth: 1, body: "nice" })));
    assert.equal(comment.body, null);
    assert.ok(comment.robots.startsWith("noindex"));

    const personal = await page("/feed/@alice", {});
    assert.equal(personal.robots, "noindex, nofollow");
});

test("NSFW posts are rendered and rated when INDEX_NSFW is on", async () => {
    const p = await withChain(chainOf(artPost({ json_metadata: { nsfw: true, tags: ["pixelart"] } })),
        () => buildPage(env, { ...site, indexNsfw: true }, matchRoute(AT)));
    assert.ok(p.body);
    assert.ok(p.extraMeta.some(([, name, content]) => name === "rating" && content === "adult"));
});

test("a node that is down is not a missing post", async () => {
    await assert.rejects(page(AT, { "bridge.get_discussion": "DOWN" }), /HTTP 502/);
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

const profile = (fields = {}) => ({
    "bridge.get_profile": { name: "bob", created: "2026-10-06T17:54:54", post_count: 403, stats: { followers: 160, following: 80 }, metadata: { profile: { name: "Bobby", profile_image: "" } } },
    "condenser_api.get_accounts": [{ name: "bob", posting_json_metadata: JSON.stringify({ profile: { name: "Bob <b>", about: "Maker of things", website: "javascript:alert(1)", location: "Mexico", ...fields } }) }],
    "condenser_api.get_discussions_by_blog": [listed(1, { body: WEBP }), listed(2, { author: "ann" })],
});

test("profiles", async () => {
    const p = await page("/@bob", profile({ profile_image: WEBP, links: [{ name: "GitHub", value: "https://github.com/bob" }, { name: "Bad", value: "javascript:alert(1)" }] }));
    assert.equal(p.title, "Bob <b> (@bob) — pixel art and posts | Pixagram");   // escaped when written, see shell.js
    assert.equal(p.description, "Bob <b> (@bob) on Pixagram: Maker of things. Latest: “Post 1”.");
    assert.ok(p.body.includes("<h1>Bob &lt;b&gt; (@bob)</h1>"));
    assert.ok(p.body.includes(`<img src="/_avatar/@bob.large.png" width="2" height="2" alt="Avatar of Bob &lt;b&gt; (@bob)"`));
    assert.ok(p.body.includes(`<a href="https://github.com/bob" rel="nofollow ugc noopener">GitHub</a>`));
    assert.ok(!p.body.includes("javascript:"));
    assert.ok(p.body.includes("160 followers · 80 following · 403 posts and comments"));
    assert.equal(p.robots, "index, follow, max-image-preview:large");
    assert.equal(p.twitterCard, "summary_large_image");
    assert.match(p.image.url, /^https:\/\/pixagram\.com\/_og\/[0-9a-f]{8}\/@bob\.jpg$/);

    const web = node(p, "ProfilePage");
    assert.deepEqual([web.mainEntity.name, web.mainEntity.alternateName, web.mainEntity.sameAs], ["Bob <b>", "@bob", ["https://github.com/bob"]]);
    assert.equal(nodes(p).find((n) => n["@id"] === web.mainEntity.image["@id"]).contentUrl, "https://pixagram.com/_avatar/@bob.large.png");
    // its own posts, not the reblogs
    assert.deepEqual(web.hasPart.map((part) => [part["@type"], part.headline, part.image]), [["SocialMediaPosting", "Post 1", "https://pixagram.com/_art/@bob/post-1.large.png"]]);

    const wallet = await page("/@bob/wallet", profile());
    assert.equal(wallet.robots, "noindex, follow");
    assert.equal(wallet.canonical, "https://pixagram.com/@bob");

    const none = await page("/@nobody", { "bridge.get_profile": new Error('Assert Exception:[{"nobody": "account does not exist"}]') });
    assert.equal(none.status, 404);
});

test("a profile without an avatar, or whose account cannot be read, is still a page", async () => {
    const bare = await page("/@bob", profile());
    assert.ok(!bare.body.includes("<img"));
    assert.equal(node(bare, "ProfilePage").primaryImageOfPage, bare.image.url);
    const partial = await page("/@bob", { ...profile(), "condenser_api.get_accounts": "DOWN" });
    assert.equal(partial.title, "Bobby (@bob) — pixel art and posts | Pixagram");
});

const minted = (permlink, editions, extra = {}) => ({ author: "bob", permlink, editions, minted: "2026-12-20T10:00:00", post_exists: true, ...extra });
const described = (permlink, extra = {}) => ({ author: "bob", permlink, category: "pixelart", title: "Title <" + permlink + ">", content: { tags: ["pixelart"], image: { width: 64, height: 48 } }, ...extra });

test("the NFTs a person created have a page of their own", async () => {
    let asked = null;
    const chain = {
        ...profile({ profile_image: WEBP }),
        "pixamind_nft.list_created": (params) => { asked = params; return { nfts: [minted("one", 10), minted("adult", 5), minted("words", 1), minted("unknown", 3)], total: 4, has_more: false }; },
        "pixamind_content.get_content_metadata": ({ posts }) => posts.map(([, permlink]) => ({
            one: described("one"), adult: described("adult", { content: { nsfw: true } }), words: described("words", { category: "portal-1", content: {} }),
        }[permlink] || null)),
    };
    const p = await page("/@bob/nfts", chain);
    assert.deepEqual(asked, { account: "bob", limit: 100 });
    assert.deepEqual([p.status, p.canonical, p.robots], [200, "https://pixagram.com/@bob/nfts", "index, follow, max-image-preview:large"]);
    assert.equal(p.title, "NFTs by Bob <b> (@bob) | Pixagram");
    assert.equal(p.description, "2 NFTs created by Bob <b> (@bob) on Pixagram, stored 100% on-chain. Latest: “Title <one>”, “Title <words>”.");
    assert.match(p.image.url, /^https:\/\/pixagram\.com\/_og\/[0-9a-f]{8}\/nfts\/@bob\.jpg$/);
    assert.equal(p.image.alt, "NFTs by Bob <b> (@bob) · 2 NFTs · 11 editions");
    assert.ok(p.body.includes(`<h1>NFTs by Bob &lt;b&gt; (@bob)</h1>`));
    assert.ok(p.body.includes(`<img src="/_art/@bob/one.large.png" width="64" height="48"`));
    assert.ok(p.body.includes(`<a href="/pixelart/@bob/one">Title &lt;one&gt;</a> — 10 editions, minted <time datetime="2026-12-20T10:00:00Z">Dec 20, 2026</time>`));
    assert.ok(p.body.includes(`<a href="/portal-1/@bob/words">`));
    assert.ok(!p.body.includes("adult") && !p.body.includes("<one>"));
    const web = node(p, "CollectionPage");
    assert.deepEqual([web.about["@id"], web.mainEntity.numberOfItems, web.mainEntity.itemListElement.length], ["https://pixagram.com/@bob#person", 2, 2]);
    assert.ok(nodes(p).some((n) => n["@id"] === web.primaryImageOfPage["@id"]));

    // the profile leads there
    assert.ok((await page("/@bob", chain)).body.includes(`<a href="/@bob/nfts">4 NFTs created by Bob &lt;b&gt;</a>`));
    assert.ok(!(await page("/@bob", profile())).body.includes("/@bob/nfts"));
});

test("an NFTs tab with nothing in it, of nobody, or that cannot be read", async () => {
    const none = await page("/@bob/nfts", profile());
    assert.deepEqual([none.status, none.robots], [200, "noindex, follow"]);
    assert.match(none.description, /has not created an NFT/);
    const unknown = await page("/@bob/nfts", { ...profile(), "pixamind_nft.list_created": new Error("account does not exist") });
    assert.equal(unknown.robots, "noindex, follow");
    assert.equal((await page("/@nobody/nfts", { "condenser_api.get_accounts": [] })).status, 404);
    // never "none" because a node is down: the caller answers 503 (index.js)
    await assert.rejects(page("/@bob/nfts", { ...profile(), "pixamind_nft.list_created": "DOWN" }));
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
