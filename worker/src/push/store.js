// Who gets pushes: one row per device and account, in D1.
//
// A device is a browser's push subscription: an address at its vendor's push
// service and two keys. The address is the row's identity (its SHA-256, so a
// log line or a query never carries the address itself), and knowing it is
// what lets a browser change or remove its own rows: nobody else has it but
// the push service and this table.
//
// A device may be subscribed for several accounts (the app logs several in);
// each account has its own row, with its own settings and its own clock.
//
// Times are milliseconds. Notification ids are kept as zero-padded text
// (digest.padId): they are 64-bit, and D1 hands integers back as JavaScript
// numbers.

const SCHEMA = [
    `CREATE TABLE IF NOT EXISTS push_subs (
        id TEXT NOT NULL,
        account TEXT NOT NULL,
        endpoint TEXT NOT NULL,
        p256dh TEXT NOT NULL,
        auth TEXT NOT NULL,
        lang TEXT NOT NULL DEFAULT 'en',
        gap INTEGER NOT NULL DEFAULT 2,
        cats INTEGER NOT NULL DEFAULT 63,
        created_at INTEGER NOT NULL,
        updated_at INTEGER NOT NULL,
        seen_at INTEGER NOT NULL,
        pushed_id TEXT NOT NULL DEFAULT '',
        last_push_at INTEGER NOT NULL DEFAULT 0,
        due_at INTEGER NOT NULL,
        fails INTEGER NOT NULL DEFAULT 0,
        test_at INTEGER NOT NULL DEFAULT 0,
        PRIMARY KEY (id, account)
    ) WITHOUT ROWID`,
    `CREATE INDEX IF NOT EXISTS push_subs_due ON push_subs (due_at)`,
    `CREATE INDEX IF NOT EXISTS push_subs_account ON push_subs (account)`,
    // Small things kept between runs: the VAPID tokens, the last run's report.
    `CREATE TABLE IF NOT EXISTS push_state (k TEXT PRIMARY KEY, v TEXT NOT NULL, exp INTEGER NOT NULL DEFAULT 0) WITHOUT ROWID`,
];

// Once per database object (per isolate), like the post index (sitemap.js):
// the statements do nothing when the tables are there, so there is no
// migration step before the first deploy.
const schemaReady = new WeakSet();
export async function ensureSchema(db) {
    if (schemaReady.has(db)) return;
    await db.batch(SCHEMA.map((sql) => db.prepare(sql)));
    schemaReady.add(db);
}

/** A device's id: the SHA-256 of its endpoint, in hex. */
export async function deviceId(endpoint) {
    const digest = new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(String(endpoint))));
    let hex = "";
    for (const byte of digest) hex += byte.toString(16).padStart(2, "0");
    return hex;
}

// How many rows one device or one account may have. Past the limit the row
// that was touched longest ago goes: a phone replaced, a browser reinstalled.
export const MAX_ACCOUNTS_PER_DEVICE = 8;
export const MAX_DEVICES_PER_ACCOUNT = 12;

/**
 * Subscribes a device for an account, or refreshes the row it has: the keys
 * and the settings are replaced, the row's clock (what was pushed, when) is
 * kept.
 *
 * @param {object} sub  { id, account, endpoint, p256dh, auth, lang, gap, cats }
 * @returns {Promise<{created: boolean}>}
 */
export async function saveSubscription(db, sub, now) {
    const existing = await db.prepare("SELECT 1 AS n FROM push_subs WHERE id = ? AND account = ?").bind(sub.id, sub.account).first();
    await db.prepare(
        `INSERT INTO push_subs (id, account, endpoint, p256dh, auth, lang, gap, cats, created_at, updated_at, seen_at, due_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT (id, account) DO UPDATE SET
           endpoint = excluded.endpoint, p256dh = excluded.p256dh, auth = excluded.auth,
           lang = excluded.lang, gap = excluded.gap, cats = excluded.cats,
           updated_at = excluded.updated_at, seen_at = excluded.seen_at, fails = 0,
           due_at = MIN(due_at, excluded.due_at)`)
        .bind(sub.id, sub.account, sub.endpoint, sub.p256dh, sub.auth, sub.lang, sub.gap, sub.cats, now, now, now, now)
        .run();
    // The same browser under its other accounts: one endpoint, one set of keys.
    await db.prepare("UPDATE push_subs SET endpoint = ?, p256dh = ?, auth = ? WHERE id = ? AND account <> ?")
        .bind(sub.endpoint, sub.p256dh, sub.auth, sub.id, sub.account).run();
    if (!existing) {
        await db.batch([
            db.prepare(
                `DELETE FROM push_subs WHERE account = ?1 AND id NOT IN
                   (SELECT id FROM push_subs WHERE account = ?1 ORDER BY updated_at DESC, id LIMIT ?2)`)
                .bind(sub.account, MAX_DEVICES_PER_ACCOUNT),
            db.prepare(
                `DELETE FROM push_subs WHERE id = ?1 AND account NOT IN
                   (SELECT account FROM push_subs WHERE id = ?1 ORDER BY updated_at DESC, account LIMIT ?2)`)
                .bind(sub.id, MAX_ACCOUNTS_PER_DEVICE),
        ]);
    }
    return { created: !existing };
}

const PUBLIC_COLUMNS = "account, lang, gap, cats, created_at, last_push_at";

/** What a device may know about itself: its accounts and their settings. */
export async function rowsOfDevice(db, id) {
    const { results } = await db.prepare(`SELECT ${PUBLIC_COLUMNS} FROM push_subs WHERE id = ? ORDER BY account`).bind(id).all();
    return results || [];
}

export function getRow(db, id, account) {
    return db.prepare("SELECT * FROM push_subs WHERE id = ? AND account = ?").bind(id, account).first();
}

export async function countRowsOfDevice(db, id) {
    const row = await db.prepare("SELECT COUNT(*) AS n FROM push_subs WHERE id = ?").bind(id).first();
    return row ? Number(row.n) || 0 : 0;
}

/**
 * New settings for one row. The row is looked at again at the next run: a
 * shorter gap may let through what was waiting.
 * @param {{gap?: number, cats?: number, lang?: string}} prefs  only the keys given change
 * @returns {Promise<boolean>} false when the device has no row for the account
 */
export async function setPrefs(db, id, account, prefs, now) {
    const sets = [];
    const values = [];
    for (const key of ["gap", "cats", "lang"]) {
        if (prefs[key] === undefined) continue;
        sets.push(`${key} = ?`);
        values.push(prefs[key]);
    }
    sets.push("updated_at = ?", "due_at = MIN(due_at, ?)");
    values.push(now, now);
    const result = await db.prepare(`UPDATE push_subs SET ${sets.join(", ")} WHERE id = ? AND account = ?`).bind(...values, id, account).run();
    return changes(result) > 0;
}

/** Removes a device's row for one account, or all of its rows. */
export async function removeRows(db, id, account = null) {
    const statement = account
        ? db.prepare("DELETE FROM push_subs WHERE id = ? AND account = ?").bind(id, account)
        : db.prepare("DELETE FROM push_subs WHERE id = ?").bind(id);
    return changes(await statement.run());
}

/**
 * The account was looked at in the app, on a device that is subscribed for
 * it. Every device of the account learns it: what was read on the phone is
 * not pushed to the laptop. A row that was asleep because the account had
 * stopped coming (digest.decideEarly) is due again at once.
 *
 * @returns {Promise<boolean>} false when the device has no row for the account
 */
export async function markSeen(db, id, account, now, dormantMs) {
    const own = await db.prepare("SELECT 1 AS n FROM push_subs WHERE id = ? AND account = ?").bind(id, account).first();
    if (!own) return false;
    // SQLite reads the old values on the right-hand side: "was it dormant".
    await db.prepare(
        `UPDATE push_subs SET
           due_at = CASE WHEN ?3 > 0 AND ?1 - MAX(seen_at, created_at) > ?3 THEN MIN(due_at, ?1) ELSE due_at END,
           seen_at = MAX(seen_at, ?1)
         WHERE account = ?2`)
        .bind(now, account, dormantMs).run();
    return true;
}

/**
 * The browser replaced its subscription (pushsubscriptionchange): the rows
 * move to the new address with everything they hold.
 * @returns {Promise<number>} rows moved
 */
export async function rotate(db, oldId, next, now) {
    if (oldId === next.id) {
        return changes(await db.prepare("UPDATE push_subs SET endpoint = ?, p256dh = ?, auth = ?, updated_at = ?, fails = 0 WHERE id = ?")
            .bind(next.endpoint, next.p256dh, next.auth, now, oldId).run());
    }
    const { results } = await db.prepare("SELECT account FROM push_subs WHERE id = ?").bind(oldId).all();
    const accounts = (results || []).map((r) => r.account);
    if (!accounts.length) return 0;
    await db.batch([
        // A row the new address already has for one of these accounts is the
        // newer statement of the same thing.
        db.prepare(`DELETE FROM push_subs WHERE id = ?1 AND account IN (SELECT account FROM push_subs WHERE id = ?2)`).bind(oldId, next.id),
        db.prepare("UPDATE push_subs SET id = ?, endpoint = ?, p256dh = ?, auth = ?, updated_at = ?, fails = 0 WHERE id = ?")
            .bind(next.id, next.endpoint, next.p256dh, next.auth, now, oldId),
    ]);
    return accounts.length;
}

// ── For the cron run (dispatch.js) ───────────────────────────────────────

/** The accounts with a row that is due, the longest-waiting first. */
export async function dueAccounts(db, now, limit) {
    const { results } = await db.prepare(
        "SELECT account FROM push_subs WHERE due_at <= ? GROUP BY account ORDER BY MIN(due_at) LIMIT ?").bind(now, limit).all();
    return (results || []).map((r) => r.account);
}

/**
 * Takes an account's due rows for this run. Their next look is written in
 * the same statement, so a second run starting meanwhile does not take them
 * too, and a row with nothing to send needs no further write: `until` is
 * the "nothing new" answer.
 */
export async function claimRows(db, account, now, until) {
    const { results } = await db.prepare(
        "UPDATE push_subs SET due_at = ? WHERE account = ? AND due_at <= ? RETURNING *").bind(until, account, now).all();
    return results || [];
}

/** Writes a row's outcome: any of due_at, last_push_at, pushed_id, fails. */
export function settle(db, id, account, fields) {
    const sets = [];
    const values = [];
    for (const key of ["due_at", "last_push_at", "pushed_id", "fails", "test_at"]) {
        if (fields[key] === undefined) continue;
        sets.push(`${key} = ?`);
        values.push(fields[key]);
    }
    if (!sets.length) return null;
    return db.prepare(`UPDATE push_subs SET ${sets.join(", ")} WHERE id = ? AND account = ?`).bind(...values, id, account);
}

/** A push service said the address is gone: every account's row on it goes. */
export function forgetDevice(db, id) {
    return db.prepare("DELETE FROM push_subs WHERE id = ?").bind(id);
}

// ── Small things kept between runs ───────────────────────────────────────

/** @returns {Promise<Map<string, string>>} the entries under `prefix` that have not expired */
export async function readState(db, prefix, now) {
    const { results } = await db.prepare("SELECT k, v FROM push_state WHERE k >= ?1 AND k < ?2 AND (exp = 0 OR exp > ?3)")
        .bind(prefix, prefix + "\uffff", now).all();
    return new Map((results || []).map((r) => [r.k, r.v]));
}

/** @param {number} exp  ms after which the entry is void; 0 = kept */
export function writeState(db, key, value, exp = 0) {
    return db.prepare("INSERT INTO push_state (k, v, exp) VALUES (?, ?, ?) ON CONFLICT (k) DO UPDATE SET v = excluded.v, exp = excluded.exp")
        .bind(key, String(value), exp);
}

/** D1 reports changed rows in `meta.changes`. */
function changes(result) {
    return Number(result && result.meta && result.meta.changes) || 0;
}
