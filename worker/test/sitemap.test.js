import test from "node:test";
import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import { syncPosts, announcePosts, handleSitemap, publishedBy } from "../src/sitemap.js";
import { keyFile } from "../src/indexnow.js";

// The slice of the D1 API the Worker uses, over an in-memory SQLite database.
function fakeD1() {
    const db = new DatabaseSync(":memory:");
    const statement = (sql, params = []) => ({
        bind: (...values) => statement(sql, values),
        first: async () => db.prepare(sql).get(...params) ?? null,
        all: async () => ({ results: db.prepare(sql).all(...params) }),
        run: async () => { db.prepare(sql).run(...params); return { success: true }; },
        _run: () => db.prepare(sql).run(...params),
    });
    return {
        prepare: (sql) => statement(sql),
        batch: async (statements) => {
            db.exec("BEGIN");
            try { for (const s of statements) s._run(); db.exec("COMMIT"); } catch (error) { db.exec("ROLLBACK"); throw error; }
            return statements.map(() => ({ success: true }));
        },
        exec: (sql) => db.exec(sql),
        one: (sql) => db.prepare(sql).get(),
        count: () => db.prepare("SELECT COUNT(*) AS n FROM posts").get().n,
        state: (k) => (db.prepare("SELECT v FROM state WHERE k = ?").get(k) || {}).v,
    };
}

// A chain with `posts` (newest first) that answers get_discussions_by_created
// the way the node does: 20 at most, the cursor's own post first.
function chain(posts) {
    let calls = 0;
    const real = globalThis.fetch;
    globalThis.fetch = async (url, init) => {
        const { params } = JSON.parse(init.body);
        const q = params[0];
        calls++;
        let from = 0;
        if (q.start_author) from = Math.max(0, posts.findIndex((p) => p.author === q.start_author && p.permlink === q.start_permlink));
        return Response.json({ jsonrpc: "2.0", id: 1, result: posts.slice(from, from + q.limit) });
    };
    return { restore: () => { globalThis.fetch = real; }, calls: () => calls };
}

const stamp = (n) => new Date(Date.UTC(2026, 8, 1) + n * 60_000).toISOString().slice(0, 19);
const make = (n, extra = {}) => ({
    author: "user" + (n % 7), permlink: "post-" + n, category: n % 10 === 0 ? "portal-1" : "pixelart", depth: 0,
    created: stamp(n), last_update: stamp(n), body: n % 10 === 0 ? "Some text" : "data:image/webp;base64,UklGR",
    json_metadata: JSON.stringify(n % 50 === 7 ? { nsfw: true } : {}), ...extra,
});
const newestFirst = (from, to) => { const out = []; for (let n = to; n >= from; n--) out.push(make(n)); return out; };

const site = { origin: "https://pixagram.com", indexNsfw: false };
// The first 96 characters of a 2 × 2 WebP, which is what the index reads of a body.
const PICTURE = "data:image/webp;base64,UklGRiwAAABXRUJQVlA4TB8AAAAvAUAAAB8gEEjeHzqN+RcQFPwf3fxHZA/gBgwR/Q8BAA==".slice(0, 96);

test("the first runs read the whole chain, later runs only what is new", async () => {
    const DB = fakeD1();
    const env = { DB, API_NODES: "https://node.test", SITEMAP_HEAD_PAGES: "2", SITEMAP_BACKFILL_PAGES: "5" };
    let posts = newestFirst(1, 333);
    let api = chain(posts);
    try {
        const first = await syncPosts(env);
        assert.equal(first.backfillDone, false);
        assert.ok(DB.count() > 100 && DB.count() < 333);
        for (let i = 0; i < 10 && DB.state("backfill_done") !== "1"; i++) await syncPosts(env);
        assert.equal(DB.state("backfill_done"), "1");
        assert.equal(DB.count(), 333);

        // nothing new: one page, and done
        const before = api.calls();
        const idle = await syncPosts(env);
        assert.equal(api.calls() - before, 1);
        assert.equal(idle.backfillDone, true);

        // five new posts
        api.restore();
        posts = newestFirst(1, 338);
        api = chain(posts);
        await syncPosts(env);
        assert.equal(DB.count(), 338);
    } finally { api.restore(); }
});

test("more new posts than one run reads are caught up by the next runs", async () => {
    const DB = fakeD1();
    const env = { DB, API_NODES: "https://node.test", SITEMAP_HEAD_PAGES: "2", SITEMAP_BACKFILL_PAGES: "50" };
    let api = chain(newestFirst(1, 100));
    try {
        await syncPosts(env);
        await syncPosts(env);
        assert.equal(DB.count(), 100);
        assert.equal(DB.state("backfill_done"), "1");

        // the trigger was paused: 400 posts arrive, a run reads 2 pages (39 new posts)
        api.restore();
        api = chain(newestFirst(1, 500));
        await syncPosts(env);
        assert.ok(DB.count() < 500);
        assert.ok(DB.state("gap"), "the unread stretch is remembered");

        // 30 more arrive while the gap is still open
        api.restore();
        api = chain(newestFirst(1, 530));
        for (let i = 0; i < 20 && (DB.state("gap") || DB.count() < 530); i++) await syncPosts(env);
        assert.equal(DB.state("gap"), undefined);
        assert.equal(DB.count(), 530);
    } finally { api.restore(); }
});

test("sitemap files", async () => {
    const DB = fakeD1();
    const env = { DB, API_NODES: "https://node.test", SITEMAP_HEAD_PAGES: "10", SITEMAP_BACKFILL_PAGES: "50" };
    const api = chain(newestFirst(1, 120));
    try {
        await syncPosts(env);
        const index = await (await handleSitemap(env, site, "/sitemap.xml")).text();
        assert.ok(index.includes("<loc>https://pixagram.com/sitemaps/pages.xml</loc>"));
        assert.ok(index.includes("<loc>https://pixagram.com/sitemaps/profiles-1.xml</loc>"));
        assert.ok(index.includes("<loc>https://pixagram.com/sitemaps/posts-2026-09-1.xml</loc>"));

        const res = await handleSitemap(env, site, "/sitemaps/posts-2026-09-1.xml");
        assert.equal(res.status, 200);
        const xml = await res.text();
        // 120 posts, 2 of them NSFW (n = 7, 57, 107 → three)
        assert.equal(xml.split("<url>").length - 1, 117);
        assert.ok(xml.includes("<loc>https://pixagram.com/portal-1/@user3/post-10</loc><lastmod>2026-09-01T00:10:00Z</lastmod>"));
        assert.ok(!xml.includes("/post-7<"));

        const profiles = await (await handleSitemap(env, site, "/sitemaps/profiles-1.xml")).text();
        assert.equal(profiles.split("<url>").length - 1, 7);

        assert.equal((await handleSitemap(env, site, "/sitemaps/posts-2026-09-2.xml")).status, 404);
        assert.equal((await handleSitemap(env, site, "/sitemaps/posts-2025-01-1.xml")).status, 404);
        assert.equal((await handleSitemap(env, site, "/sitemaps/../etc.xml")).status, 404);
    } finally { api.restore(); }
});

test("artworks are listed with their picture", async () => {
    const DB = fakeD1();
    const env = { DB, API_NODES: "https://node.test" };
    const api = chain([
        make(3, { body: PICTURE, permlink: "art" }), make(2, { body: "data:image/gif;base64," + btoa("GIF89a" + "\x10\0\x10\0".padEnd(60, "\0")), permlink: "gif" }),
        make(1, { body: "Some text", permlink: "words" }),
    ]);
    try {
        await syncPosts(env);
        const xml = await (await handleSitemap(env, site, "/sitemaps/posts-2026-09-1.xml")).text();
        assert.ok(xml.includes('xmlns:image="http://www.google.com/schemas/sitemap-image/1.1"'));
        assert.ok(xml.includes("<image:image><image:loc>https://pixagram.com/_art/@user3/art.large.png</image:loc></image:image>"), xml);
        assert.ok(xml.includes("<image:loc>https://pixagram.com/_art/@user2/gif.gif</image:loc>"), xml);
        assert.equal(xml.split("<image:loc>").length - 1, 2);
    } finally { api.restore(); }
});

test("a table made before pictures were listed gets them", async () => {
    const DB = fakeD1();
    DB.exec(`CREATE TABLE posts (author TEXT NOT NULL, permlink TEXT NOT NULL, category TEXT NOT NULL, created TEXT NOT NULL, updated TEXT NOT NULL,
        kind INTEGER NOT NULL DEFAULT 0, flags INTEGER NOT NULL DEFAULT 0, PRIMARY KEY (author, permlink)) WITHOUT ROWID;
        CREATE TABLE state (k TEXT PRIMARY KEY, v TEXT NOT NULL) WITHOUT ROWID; INSERT INTO state VALUES ('backfill_done', '1');`);
    const posts = newestFirst(1, 130).map((p) => ({ ...p, body: p.body.startsWith("data:") ? PICTURE : p.body }));
    for (const p of posts) DB.exec(`INSERT INTO posts VALUES ('${p.author}', '${p.permlink}', '${p.category}', '${p.created}Z', '${p.created}Z', 0, 0)`);
    const env = { DB, API_NODES: "https://node.test", SITEMAP_HEAD_PAGES: "1", SITEMAP_BACKFILL_PAGES: "2" };
    const api = chain(posts);
    try {
        // the sitemap works at once, and stays whole while the pictures come in
        assert.equal((await (await handleSitemap(env, site, "/sitemaps/posts-2026-09-1.xml")).text()).split("<url>").length - 1, 130);
        for (let i = 0; i < 12 && DB.state("backfill_done") !== "1"; i++) await syncPosts(env);
        assert.equal(DB.state("backfill_done"), "1");
        assert.equal(DB.count(), 130);
        assert.equal(DB.one("SELECT COUNT(*) AS n FROM posts WHERE image = '.large.png'").n, 117); // every tenth is a text
    } finally { api.restore(); }
});

test("new, edited and removed posts are announced once, and again when it fails", async () => {
    const DB = fakeD1();
    const env = { DB, API_NODES: "https://node.test" };
    const now = Date.now();
    const at = (minutes) => new Date(now - minutes * 60_000).toISOString().slice(0, 19);
    const post = (author, permlink, created, extra = {}) => ({ author, permlink, category: "pixelart", depth: 0, created, last_update: created, body: "text", json_metadata: "{}", ...extra });
    let posts = [post("ann", "new", at(5)), post("bob", "adult", at(6), { json_metadata: '{"nsfw":true}' }), post("cat", "old", at(5000))];
    const notices = [];
    let status = 202;
    const real = globalThis.fetch;
    globalThis.fetch = async (url, init) => {
        if (String(url).startsWith("https://api.indexnow.org/")) { notices.push(JSON.parse(init.body)); return new Response(null, { status }); }
        const { params: [q] } = JSON.parse(init.body);
        const from = q.start_author ? posts.findIndex((p) => p.author === q.start_author && p.permlink === q.start_permlink) : 0;
        return Response.json({ result: posts.slice(from, from + q.limit) });
    };
    try {
        await syncPosts(env);
        assert.equal((await announcePosts(env, site)).sent, 2);
        const key = DB.state("indexnow_key");
        assert.match(key, /^[0-9a-f]{32}$/);
        assert.deepEqual(notices[0], {
            host: "pixagram.com", key, keyLocation: `https://pixagram.com/${key}.txt`,
            urlList: ["https://pixagram.com/pixelart/@ann/new", "https://pixagram.com/@ann"], // not the NSFW one, not the old one
        });
        // nothing changed: nothing said
        assert.deepEqual(await announcePosts(env, site), { sent: 0 });
        assert.equal(notices.length, 1);

        // an edit and a removal, while the service is refusing
        posts = [{ ...posts[0], last_update: at(1), json_metadata: '{"tags":["deleted"]}' }, posts[1], { ...posts[2], last_update: at(2) }];
        status = 429;
        await syncPosts(env);
        assert.equal((await announcePosts(env, site)).error, "HTTP 429");
        status = 200;
        assert.equal((await announcePosts(env, site)).sent, 2);
        assert.deepEqual(notices[2].urlList.sort(), ["https://pixagram.com/pixelart/@ann/new", "https://pixagram.com/pixelart/@cat/old"]);
        assert.equal(notices[2].key, key, "the same key every time");

        // the engines find it where the notice says, and nobody finds it elsewhere
        const file = await keyFile(env, `/${key}.txt`);
        assert.deepEqual([file.status, await file.text()], [200, key]);
        const guess = await keyFile(env, `/${"0".repeat(32)}.txt`);
        assert.deepEqual([guess.status, await guess.text()], [404, "Not found"]);

        const off = { ...env, INDEXNOW: "off" };
        assert.deepEqual(await announcePosts(off, site), { skipped: true });
        assert.equal((await keyFile(off, `/${key}.txt`)).status, 404);
    } finally { globalThis.fetch = real; }
});

test("the index knows what one account has published", async () => {
    const DB = fakeD1();
    const env = { DB, API_NODES: "https://node.test" };
    const by = (author, n, extra = {}) => make(n, { author, permlink: "p" + n, ...extra });
    const api = chain([
        ...Array.from({ length: 8 }, (_, i) => by("ann", 20 - i, { body: PICTURE })), by("ann", 9, { body: "Some text" }),
        by("ann", 8, { body: PICTURE, json_metadata: '{"nsfw":true}' }), by("bob", 7, { body: PICTURE }),
    ]);
    try {
        await syncPosts(env);
        const ann = await publishedBy(env, "ann");
        assert.deepEqual([ann.artworks, ann.texts], [8, 1]);
        assert.deepEqual(ann.latest, ["p20", "p19", "p18", "p17", "p16", "p15"]);
        assert.deepEqual(await publishedBy(env, "nobody"), { artworks: 0, texts: 0, latest: [] });
        assert.equal(await publishedBy({}, "ann"), null);
    } finally { api.restore(); }
});
