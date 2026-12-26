// The cron run: who is due, what is new for them, one push each at most.
//
// Every five minutes (wrangler.jsonc, "triggers"). A run takes the accounts
// that have a row whose time has come, the longest-waiting first, and for
// each one:
//
//   1. takes its due rows, writing their next look in the same statement
//      (store.claimRows), so two runs never work on the same row;
//   2. settles, without asking anything, the rows that wait for a reason the
//      chain cannot change (digest.decideEarly);
//   3. reads the account's notifications once, however many devices it has;
//   4. decides per device (digest.decide) and sends what is to be sent.
//
// Cost of a quiet account: one row written and one request to the chain
// node per PUSH_POLL_MINUTES. Of a device that was just pushed: nothing until
// its gap is over.
//
// What goes wrong is contained: a node that does not answer leaves the rows
// for the next look, a push service that does not answer backs the row off,
// an address that no longer exists removes the device, and so do
// MAX_FAILS sends in a row that did not get through (about five days of
// trying): its browser is asked again at its next visit, and subscribes
// afresh. Nothing here can fail the Worker's other cron job (index.js runs
// the two apart).

import { getNotifications, RpcError } from "../chain.js";
import { ensureSchema, dueAccounts, claimRows, settle, forgetDevice, countRowsOfDevice, writeState } from "./store.js";
import { normalizeAll, decide, decideEarly, compose, rulesFrom, cleanGap } from "./digest.js";
import { Sender, pushSettings } from "./send.js";

const HOUR = 3600_000;
// The most the node returns in one answer, and all a summary needs.
const PAGE = 100;
// Accounts worked on at the same time: each is one request to the chain
// node, then one to a push service per device.
const CONCURRENCY = 6;
// Sends in a row, to one device, that a push service did not take. Past the
// first few the row is tried every six hours (backoff), so this is about
// five days. What is left then is a subscription made with keys this Worker
// no longer has, or a push service that is not coming back.
export const MAX_FAILS = 20;

const bounded = (value, fallback, min, max) => {
    const n = Number(value);
    return Number.isFinite(n) && value !== "" && value != null ? Math.min(max, Math.max(min, n)) : fallback;
};

/** After the n-th failure in a row: twice as long each time, six hours at most. */
export function backoff(fails, retryAfterSeconds, pollMs) {
    const wait = Math.min(pollMs * 2 ** Math.min(Math.max(fails, 1), 10), 6 * HOUR);
    return Math.max(wait, (Number(retryAfterSeconds) || 0) * 1000);
}

/**
 * One run.
 *
 * @param {object} env
 * @param {string} origin  the site's address: where a push leads, and the default VAPID subject
 * @param {number} [now]
 * @returns {Promise<object>} what happened, for the log
 */
export async function dispatchPush(env, origin, now = Date.now()) {
    const settings = pushSettings(env, origin);
    if (!settings.enabled) return { skipped: "not configured" };
    const db = env.PUSH_DB;
    await ensureSchema(db);

    const rules = rulesFrom(env);
    const sender = new Sender(env, db, settings);
    const started = Date.now();
    // A cron run may last 15 minutes; this one stops taking accounts well
    // before the next one starts. What is left stays due.
    const budget = bounded(env.PUSH_RUN_SECONDS, 240, 5, 840) * 1000;
    const report = { accounts: 0, asked: 0, sent: 0, waiting: 0, gone: 0, retry: 0, rejected: 0, errors: 0, left: 0 };

    const accounts = await dueAccounts(db, now, bounded(env.PUSH_BATCH_ACCOUNTS, 500, 1, 20000));
    const untilNextLook = now + rules.pollMs;

    async function work(account) {
        const rows = await claimRows(db, account, now, untilNextLook);
        if (!rows.length) return;
        report.accounts++;
        const writes = [];
        const later = (row, dueAt) => {
            report.waiting++;
            // The claim already wrote "look again after the poll interval".
            if (dueAt !== untilNextLook) writes.push(settle(db, row.id, row.account, { due_at: dueAt }));
        };

        const open = [];
        for (const row of rows) {
            const early = decideEarly(row, now, rules);
            if (early) later(row, early.dueAt);
            else open.push(row);
        }

        if (open.length) {
            let raw = null;
            try {
                raw = await getNotifications(env, account, PAGE);
                report.asked++;
            } catch (error) {
                // The indexer does not know the account (yet): nothing to say.
                if (error instanceof RpcError && error.notFound) raw = [];
                else {
                    // No node answered. The rows keep the claim's time and are
                    // asked about again then; nothing is lost, the cursor has
                    // not moved.
                    report.errors++;
                    console.warn(`[push] @${account}: ${error && error.message}`);
                }
            }
            if (raw) {
                const items = normalizeAll(raw);
                const full = raw.length >= PAGE;
                for (const row of open) {
                    const decision = decide(row, items, now, rules);
                    if (!decision.send) { later(row, decision.dueAt); continue; }

                    const shared = (await countRowsOfDevice(db, row.id)) > 1;
                    const payload = compose({ origin, account, lang: row.lang, shared, fresh: decision.fresh, unseen: decision.unseen, full });
                    // Somebody spoke to the account: urgent, which a push
                    // service may wake a sleeping phone for. A summary of
                    // followers and votes can wait for the phone to wake.
                    const result = await sender.send(row, payload, now, { urgent: decision.fresh.some((item) => item.important) });
                    const fails = (Number(row.fails) || 0) + 1;
                    if (result.outcome === "ok") {
                        report.sent++;
                        writes.push(settle(db, row.id, account, {
                            last_push_at: now, pushed_id: decision.newestId, fails: 0, due_at: now + cleanGap(row.gap) * HOUR,
                        }));
                    } else if (result.outcome === "gone") {
                        report.gone++;
                        writes.push(forgetDevice(db, row.id));
                    } else if (fails >= MAX_FAILS) {
                        report.gone++;
                        console.warn(`[push] ${new URL(row.endpoint).host}: ${fails} sends in a row did not get through (last: ${result.status}), device removed`);
                        writes.push(forgetDevice(db, row.id));
                    } else if (result.outcome === "retry") {
                        report.retry++;
                        writes.push(settle(db, row.id, account, { fails, due_at: now + backoff(fails, result.retryAfter, rules.pollMs) }));
                    } else {
                        // The request itself was refused (keys, token, size):
                        // the same request would be refused again. Said loudly,
                        // tried again much later, the device kept.
                        report.rejected++;
                        console.error(`[push] refused by ${new URL(row.endpoint).host} (${result.status}): ${result.detail}`);
                        writes.push(settle(db, row.id, account, { fails, due_at: now + 6 * HOUR }));
                    }
                }
            }
        }
        if (writes.length) await db.batch(writes);
    }

    let next = 0;
    const lane = async () => {
        while (next < accounts.length && Date.now() - started < budget) {
            const account = accounts[next++];
            try {
                await work(account);
            } catch (error) {
                report.errors++;
                console.error(`[push] @${account}:`, error && error.stack || error);
            }
        }
    };
    await Promise.all(Array.from({ length: Math.min(CONCURRENCY, accounts.length) }, lane));
    report.left = accounts.length - next;

    try {
        await writeState(db, "run:last", JSON.stringify({ at: now, ms: Date.now() - started, ...report })).run();
    } catch { /* the report is also in the log */ }
    return report;
}
