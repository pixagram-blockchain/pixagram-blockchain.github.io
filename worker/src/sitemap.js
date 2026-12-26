// The sitemap, and the small index of posts it is written from.
//
// The chain API lists posts twenty at a time, newest first. Walking tens of
// thousands of posts on every sitemap request is not possible, so a Cron
// Trigger keeps a table in D1 (author, permlink, category, dates, kind):
//
//   · every run it reads the newest pages until it meets a post it knows;
//   · until the first full pass is done, every run also walks a few pages
//     further into the past, from where the previous run stopped.
//
// /sitemap.xml is an index of files of at most URLS_PER_FILE addresses:
//   /sitemaps/pages.xml             landing page, trending, the portals
//   /sitemaps/profiles-<n>.xml      one address per author
//   /sitemaps/posts-<yyyy>-<mm>-<n>.xml   each artwork with its picture
//
// The same table says which posts are new or were edited since the last run;
// announcePosts() tells the search engines that take notices (indexnow.js).

import { listPosts, listCommunities } from "./chain.js";
import { describeArtwork, shownPicture } from "./image.js";
import { isEnabled, keyOf, notify } from "./indexnow.js";
import { esc, isoDate, parseMeta, isDeleted, isNsfw, isArtworkBody } from "./util.js";

const URLS_PER_FILE = 5000;
const FLAG_NSFW = 1;
const FLAG_DELETED = 2;

const SCHEMA = [
    `CREATE TABLE IF NOT EXISTS posts (
        author TEXT NOT NULL,
        permlink TEXT NOT NULL,
        category TEXT NOT NULL,
        created TEXT NOT NULL,
        updated TEXT NOT NULL,
        kind INTEGER NOT NULL DEFAULT 0,
        flags INTEGER NOT NULL DEFAULT 0,
        image TEXT,
        PRIMARY KEY (author, permlink)
    ) WITHOUT ROWID`,
    `CREATE INDEX IF NOT EXISTS posts_created ON posts (created)`,
    `CREATE INDEX IF NOT EXISTS posts_updated ON posts (updated)`,
    `CREATE TABLE IF NOT EXISTS state (k TEXT PRIMARY KEY, v TEXT NOT NULL) WITHOUT ROWID`,
];

// Once per database object (per isolate): the statements do nothing when the
// tables are there, so no migration step is needed before the first deploy.
const schemaReady = new WeakSet();
async function ensureSchema(db) {
    if (schemaReady.has(db)) return;
    await db.batch(SCHEMA.map((sql) => db.prepare(sql)));
    await addImageColumn(db);
    schemaReady.add(db);
}

/**
 * A table made before the sitemap listed pictures has no column for them. It
 * is added once, and the posts already stored are read again to fill it, a
 * few pages per run, the way they were read at first.
 */
async function addImageColumn(db) {
    const columns = await db.prepare("PRAGMA table_info(posts)").all();
    if ((columns.results || []).some((column) => column.name === "image")) return;
    const newest = await db.prepare("SELECT author, permlink FROM posts ORDER BY created DESC LIMIT 1").first();
    try {
        await db.batch([
            ...(newest ? [setState(db, "backfill_cursor", JSON.stringify({ author: newest.author, permlink: newest.permlink }))] : []),
            db.prepare("DELETE FROM state WHERE k = 'backfill_done'"),
            db.prepare("ALTER TABLE posts ADD COLUMN image TEXT"),
        ]);
    } catch (error) {
        // Two requests at once: the other one has added it.
        if (!/duplicate column/i.test(String(error && error.message))) throw error;
    }
}

async function getState(db, key) {
    const row = await db.prepare("SELECT v FROM state WHERE k = ?").bind(key).first();
    return row ? row.v : null;
}

function setState(db, key, value) {
    return db.prepare("INSERT INTO state (k, v) VALUES (?, ?) ON CONFLICT (k) DO UPDATE SET v = excluded.v").bind(key, String(value));
}

/**
 * What one account has published, from the index: how many artworks and
 * texts, and its latest artworks. null without a database.
 */
export async function publishedBy(env, account) {
    if (!env.DB) return null;
    const [counts, latest] = await Promise.all([
        env.DB.prepare("SELECT kind, COUNT(*) AS n FROM posts WHERE author = ? AND flags = 0 GROUP BY kind").bind(account).all(),
        env.DB.prepare("SELECT permlink FROM posts WHERE author = ? AND kind = 0 AND flags = 0 ORDER BY created DESC LIMIT 6").bind(account).all(),
    ]);
    const of = (kind) => (counts.results.find((row) => row.kind === kind) || { n: 0 }).n;
    return { artworks: of(0), texts: of(1), latest: latest.results.map((row) => row.permlink) };
}

// ── Keeping the table up to date ─────────────────────────────────────────

const PAGE_SIZE = 20; // the API's maximum
// Of each body: enough to tell an artwork from a text, and to read the kind
// and the size of the picture.
const BODY_CHARACTERS = 96;

function rowOf(post, env) {
    if (!post || post.depth > 0 || !post.author || !post.permlink) return null;
    const category = String(post.category || "");
    if (!/^[a-z0-9\-]{1,64}$/.test(category)) return null;
    if (!/^[a-z0-9.\-]{1,32}$/.test(post.author) || !/^[a-z0-9.\-]{1,256}$/.test(post.permlink)) return null;
    const created = isoDate(post.created);
    if (!created) return null;
    const meta = parseMeta(post.json_metadata);
    let flags = 0;
    if (isNsfw(post, meta)) flags |= FLAG_NSFW;
    if (isDeleted(post, meta)) flags |= FLAG_DELETED;
    const art = isArtworkBody(post.body) ? describeArtwork(post, env) : null;
    return {
        author: post.author, permlink: post.permlink, category, created,
        updated: isoDate(post.last_update || post.updated) || created,
        kind: isArtworkBody(post.body) ? 0 : 1,
        flags,
        // What follows /_art/@author/permlink: ".large.png", ".webp"…
        image: art ? shownPicture(art).path.slice(`/_art/@${post.author}/${post.permlink}`.length) : null,
    };
}

async function store(db, rows, extra = []) {
    const insert = db.prepare(
        `INSERT INTO posts (author, permlink, category, created, updated, kind, flags, image) VALUES (?, ?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT (author, permlink) DO UPDATE SET
           category = excluded.category, updated = excluded.updated, kind = excluded.kind, flags = excluded.flags, image = excluded.image`);
    const statements = rows.map((r) => insert.bind(r.author, r.permlink, r.category, r.created, r.updated, r.kind, r.flags, r.image));
    if (statements.length || extra.length) await db.batch([...statements, ...extra]);
}

/** One page of the newest-first list, after `start` (exclusive). */
async function page(env, start) {
    const posts = await listPosts(env, "created", "", { limit: PAGE_SIZE, truncate: BODY_CHARACTERS, start });
    // A page that starts at a cursor repeats the cursor's post first.
    const fresh = start && posts.length && posts[0].author === start.author && posts[0].permlink === start.permlink
        ? posts.slice(1) : posts;
    const last = posts.length ? { author: posts[posts.length - 1].author, permlink: posts[posts.length - 1].permlink } : null;
    return { rows: fresh.map((post) => rowOf(post, env)).filter(Boolean), last, end: posts.length < PAGE_SIZE };
}

/**
 * One Cron run. Safe to run again at any time: every write is an upsert and
 * the backfill cursor is saved with the page it belongs to.
 */
export async function syncPosts(env) {
    const db = env.DB;
    if (!db) return { skipped: "no DB binding" };
    await ensureSchema(db);

    const headPages = Math.max(1, Number(env.SITEMAP_HEAD_PAGES) || 10);
    const backfillPages = Math.max(0, Number(env.SITEMAP_BACKFILL_PAGES) || 20);
    const report = { head: 0, backfill: 0, backfillDone: false };

    // 0. A stretch an earlier run could not finish (see step 1): go on from
    //    where it stopped, down to the post that was the newest back then.
    let gap = null;
    try { gap = JSON.parse((await getState(db, "gap")) || "null"); } catch { gap = null; }
    if (gap && gap.cursor && gap.until) {
        let at = gap.cursor;
        let closed = false;
        for (let i = 0; i < headPages && !closed; i++) {
            const p = await page(env, at);
            report.head += p.rows.length;
            closed = p.end || !p.last || p.rows.some((r) => r.created <= gap.until);
            at = p.last || at;
            await store(db, p.rows, [closed
                ? db.prepare("DELETE FROM state WHERE k = 'gap'")
                : setState(db, "gap", JSON.stringify({ cursor: at, until: gap.until }))]);
        }
        gap = closed ? null : { cursor: at, until: gap.until };
    } else {
        gap = null;
    }

    // 1. The newest posts, down to the newest one already stored. If more
    //    was published since the last run than one run reads (the trigger was
    //    paused, say), the rest is left as a "gap" for the next runs.
    const newest = await db.prepare("SELECT created FROM posts ORDER BY created DESC LIMIT 1").first();
    const known = newest ? newest.created : "";
    let cursor = null;
    let reached = false;
    for (let i = 0; i < headPages && !reached; i++) {
        const p = await page(env, cursor);
        await store(db, p.rows);
        report.head += p.rows.length;
        cursor = p.last;
        // On an empty table there is nothing to reach: read every page of the run.
        reached = p.end || !cursor || (known !== "" && p.rows.some((r) => r.created <= known));
    }
    if (known && !reached && cursor) {
        await setState(db, "gap", JSON.stringify({ cursor, until: gap ? gap.until : known })).run();
    }

    // 2. The past, a few pages per run, until the first post of the chain.
    if ((await getState(db, "backfill_done")) === "1") {
        report.backfillDone = true;
        return report;
    }
    let saved = await getState(db, "backfill_cursor");
    let back = null;
    if (saved) {
        try { back = JSON.parse(saved); } catch { back = null; }
    }
    if (!back) {
        const oldest = await db.prepare("SELECT author, permlink FROM posts ORDER BY created ASC LIMIT 1").first();
        back = oldest ? { author: oldest.author, permlink: oldest.permlink } : null;
    }
    for (let i = 0; i < backfillPages && back; i++) {
        const p = await page(env, back);
        if (p.end || !p.last) {
            await store(db, p.rows, [setState(db, "backfill_done", "1")]);
            report.backfill += p.rows.length;
            report.backfillDone = true;
            break;
        }
        back = p.last;
        await store(db, p.rows, [setState(db, "backfill_cursor", JSON.stringify(back))]);
        report.backfill += p.rows.length;
    }
    return report;
}

// ── Announcing what is new ───────────────────────────────────────────────

const ANNOUNCE_AT_ONCE = 2000;

/**
 * Tells the search engines behind IndexNow about the posts published or
 * edited since the last notice that was delivered, and about the profiles
 * they appear on. One that fails is made again by the next run.
 */
export async function announcePosts(env, site) {
    if (!isEnabled(env)) return { skipped: true };
    const db = env.DB;
    await ensureSchema(db);
    // The first time: the last day. The rest is in the sitemap.
    const since = (await getState(db, "announced")) || new Date(Date.now() - 86_400_000).toISOString().slice(0, 19) + "Z";
    const rows = (await db.prepare(
        "SELECT author, permlink, category, created, updated, flags FROM posts WHERE updated > ? ORDER BY updated LIMIT ?")
        .bind(since, ANNOUNCE_AT_ONCE).all()).results || [];
    if (!rows.length) return { sent: 0 };

    const urls = [];
    for (const row of rows) {
        const shown = site.indexNsfw ? !(row.flags & FLAG_DELETED) : row.flags === 0;
        const isNew = row.created > since;
        // A post that is gone is news only to an engine that has seen it.
        if (shown || !isNew) urls.push(`${site.origin}/${row.category}/@${row.author}/${row.permlink}`);
        if (shown && isNew) urls.push(`${site.origin}/@${row.author}`);
    }
    const report = await notify(await keyOf(db), site.origin, urls);
    if (!report.error) await setState(db, "announced", rows[rows.length - 1].updated).run();
    return report;
}

// ── Writing the files ────────────────────────────────────────────────────

const XML_HEAD = `<?xml version="1.0" encoding="UTF-8"?>\n`;

const xml = (body, ttl = 3600) =>
    new Response(XML_HEAD + body, {
        status: 200,
        headers: { "content-type": "application/xml; charset=utf-8", "cache-control": `public, max-age=${ttl}` },
    });

const urlset = (entries) =>
    `<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9"${entries.some((e) => e.image) ? ` xmlns:image="http://www.google.com/schemas/sitemap-image/1.1"` : ""}>\n` +
    entries.map((e) => `<url><loc>${esc(e.loc)}</loc>${e.lastmod ? `<lastmod>${esc(e.lastmod)}</lastmod>` : ""}` +
        (e.image ? `<image:image><image:loc>${esc(e.image)}</image:loc></image:image>` : "") + `</url>`).join("\n") +
    `\n</urlset>\n`;

const notFound = () => new Response("Not found", { status: 404, headers: { "content-type": "text/plain; charset=utf-8", "cache-control": "public, max-age=60" } });

const visible = (site) => (site.indexNsfw ? `(flags & ${FLAG_DELETED}) = 0` : "flags = 0");

async function indexFile(env, site) {
    const files = [{ loc: `${site.origin}/sitemaps/pages.xml` }];
    if (env.DB) {
        await ensureSchema(env.DB);
        const where = visible(site);
        const authors = await env.DB.prepare(`SELECT COUNT(DISTINCT author) AS n FROM posts WHERE ${where}`).first();
        const profileFiles = Math.ceil(((authors && authors.n) || 0) / URLS_PER_FILE);
        for (let i = 1; i <= profileFiles; i++) files.push({ loc: `${site.origin}/sitemaps/profiles-${i}.xml` });

        const months = await env.DB.prepare(
            `SELECT substr(created, 1, 7) AS month, COUNT(*) AS n, MAX(updated) AS lastmod
             FROM posts WHERE ${where} GROUP BY month ORDER BY month DESC`).all();
        for (const row of months.results || []) {
            const parts = Math.ceil(row.n / URLS_PER_FILE);
            for (let i = 1; i <= parts; i++) {
                files.push({ loc: `${site.origin}/sitemaps/posts-${row.month}-${i}.xml`, lastmod: row.lastmod });
            }
        }
    }
    return xml(
        `<sitemapindex xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">\n` +
        files.map((f) => `<sitemap><loc>${esc(f.loc)}</loc>${f.lastmod ? `<lastmod>${esc(f.lastmod)}</lastmod>` : ""}</sitemap>`).join("\n") +
        `\n</sitemapindex>\n`);
}

async function pagesFile(env, site) {
    const entries = [{ loc: site.origin + "/" }, { loc: site.origin + "/trending/" }];
    try {
        const communities = await listCommunities(env, 100);
        for (const c of Array.isArray(communities) ? communities : []) {
            if (!c || !/^portal-[0-9]+$/.test(c.name || "")) continue;
            if (c.is_nsfw === true && !site.indexNsfw) continue;
            entries.push({ loc: `${site.origin}/${c.name}` });
        }
    } catch (error) {
        console.warn("[sitemap] portals not listed:", error && error.message);
    }
    return xml(urlset(entries));
}

async function profilesFile(env, site, n) {
    if (!env.DB) return notFound();
    await ensureSchema(env.DB);
    const rows = await env.DB.prepare(
        `SELECT author, MAX(updated) AS lastmod FROM posts WHERE ${visible(site)}
         GROUP BY author ORDER BY author LIMIT ? OFFSET ?`).bind(URLS_PER_FILE, (n - 1) * URLS_PER_FILE).all();
    const list = rows.results || [];
    if (!list.length) return notFound();
    return xml(urlset(list.map((r) => ({ loc: `${site.origin}/@${r.author}`, lastmod: r.lastmod }))));
}

async function postsFile(env, site, year, month, n) {
    if (!env.DB) return notFound();
    await ensureSchema(env.DB);
    const from = `${year}-${month}`;
    const rows = await env.DB.prepare(
        `SELECT author, permlink, category, updated, image FROM posts
         WHERE created >= ? AND created < ? AND ${visible(site)}
         ORDER BY created, author, permlink LIMIT ? OFFSET ?`)
        .bind(from, from + "~", URLS_PER_FILE, (n - 1) * URLS_PER_FILE).all();
    const list = rows.results || [];
    if (!list.length) return notFound();
    return xml(urlset(list.map((r) => ({
        loc: `${site.origin}/${r.category}/@${r.author}/${r.permlink}`,
        lastmod: r.updated,
        image: r.image ? `${site.origin}/_art/@${r.author}/${r.permlink}${r.image}` : null,
    }))));
}

export const isSitemapPath = (pathname) => pathname === "/sitemap.xml" || pathname.startsWith("/sitemaps/");

export async function handleSitemap(env, site, pathname) {
    try {
        if (pathname === "/sitemap.xml") return await indexFile(env, site);
        if (pathname === "/sitemaps/pages.xml") return await pagesFile(env, site);
        let m = /^\/sitemaps\/profiles-([1-9][0-9]{0,3})\.xml$/.exec(pathname);
        if (m) return await profilesFile(env, site, Number(m[1]));
        m = /^\/sitemaps\/posts-([0-9]{4})-(0[1-9]|1[0-2])-([1-9][0-9]{0,3})\.xml$/.exec(pathname);
        if (m) return await postsFile(env, site, m[1], m[2], Number(m[3]));
        return notFound();
    } catch (error) {
        console.error("[sitemap]", error && error.stack || error);
        return new Response("Sitemap unavailable", { status: 503, headers: { "retry-after": "300", "cache-control": "no-store" } });
    }
}
