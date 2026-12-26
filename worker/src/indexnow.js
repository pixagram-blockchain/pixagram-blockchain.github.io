// IndexNow: telling search engines about a page the moment it is new.
//
// Bing, Yandex, Naver, Seznam and Yep take part and pass a notice on to each
// other; Google does not, and reads the sitemap. Bing's index also serves
// other engines and assistants, DuckDuckGo and Copilot among them.
//
// The post index already finds every new post within ten minutes
// (sitemap.js). It hands them over here, and one request names them all.
//
// A notice carries a key, and the engines check that this site serves it at
// /<key>.txt. Nobody else is meant to know it, so it is not in the
// repository: the first run makes one and keeps it in the database. INDEXNOW
// "off" stops the notices.
//
// https://www.indexnow.org/documentation

const ENDPOINT = "https://api.indexnow.org/indexnow";
const MAX_URLS = 10_000; // the protocol's own limit for one request
const KEY_PATH = /^\/([0-9a-f]{32})\.txt$/;

export const isEnabled = (env) => !!env.DB && String(env.INDEXNOW || "on").toLowerCase() !== "off";

async function readKey(db) {
    const row = await db.prepare("SELECT v FROM state WHERE k = 'indexnow_key'").first();
    return row ? row.v : "";
}

/** This site's key. The table "state" has to be there (sitemap.js, ensureSchema). */
export async function keyOf(db) {
    const known = await readKey(db);
    if (known) return known;
    // Two runs at once: the first one's key stays.
    await db.prepare("INSERT OR IGNORE INTO state (k, v) VALUES ('indexnow_key', ?)")
        .bind(crypto.randomUUID().replaceAll("-", "")).run();
    return readKey(db);
}

/** An address that could be the key's: 32 hexadecimal characters. */
export const isKeyPath = (pathname) => KEY_PATH.test(pathname);

/** The key, when that is the one asked for; else a plain 404. */
export async function keyFile(env, pathname) {
    const [, asked] = KEY_PATH.exec(pathname) || [];
    // No table before the first run: no key either.
    const key = isEnabled(env) ? await readKey(env.DB).catch(() => "") : "";
    const found = !!key && asked === key;
    return new Response(found ? key : "Not found", {
        status: found ? 200 : 404,
        headers: { "content-type": "text/plain; charset=utf-8", "cache-control": "no-store", "x-robots-tag": "noindex" },
    });
}

/**
 * @param {string} key     keyOf()
 * @param {string} origin  "https://pixagram.com"
 * @param {string[]} urls  addresses that are new, changed or gone
 * @returns {Promise<{sent: number, status?: number, error?: string}>}
 *          error: not delivered, worth another try
 */
export async function notify(key, origin, urls) {
    const urlList = [...new Set(urls)].slice(0, MAX_URLS);
    if (!key || !urlList.length) return { sent: 0 };
    try {
        const res = await fetch(ENDPOINT, {
            method: "POST",
            headers: { "content-type": "application/json; charset=utf-8" },
            body: JSON.stringify({ host: new URL(origin).host, key, keyLocation: `${origin}/${key}.txt`, urlList }),
            signal: AbortSignal.timeout(8000),
        });
        await res.body?.cancel();
        // 200: taken. 202: taken, the key will be checked.
        if (res.status === 200 || res.status === 202) return { sent: urlList.length, status: res.status };
        return { sent: 0, status: res.status, error: `HTTP ${res.status}` };
    } catch (error) {
        return { sent: 0, error: String(error && error.message || error) };
    }
}
