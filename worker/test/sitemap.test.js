import test from "node:test";
import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import { syncPosts, handleSitemap } from "../src/sitemap.js";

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
