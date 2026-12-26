// The Worker's side of a send: its settings, its VAPID keys and the tokens
// made with them. Shared by the cron run (dispatch.js) and by "Send a test
// notification" (api.js).

import { importVapidKeys, vapidToken, vapidAuthorization, sendPush, topicFor } from "./webpush.js";
import { readState, writeState } from "./store.js";

const HOUR = 3600_000;

/**
 * What wrangler.jsonc and the secret say.
 *
 *   PUSH_DB             the D1 database (binding)
 *   VAPID_PUBLIC_KEY    var: browsers subscribe with it, so it is public
 *   VAPID_PRIVATE_KEY   secret (`wrangler secret put VAPID_PRIVATE_KEY`)
 *   VAPID_SUBJECT       var: how a push service can reach the sender,
 *                       "mailto:…" or "https://…"; the site's address when empty
 *   PUSH                "off" switches everything off without removing the keys
 *
 * Without the database or one of the keys nothing is offered: /_push/config
 * says so and the app shows no switch.
 *
 * @param {string} origin  the site's address, for the default subject
 */
export function pushSettings(env, origin) {
    const publicKey = String(env.VAPID_PUBLIC_KEY || "").trim();
    const privateKey = String(env.VAPID_PRIVATE_KEY || "").trim();
    const ttl = Number(env.PUSH_TTL_SECONDS);
    return {
        enabled: !!env.PUSH_DB && !!publicKey && !!privateKey && String(env.PUSH || "on").toLowerCase() !== "off",
        publicKey,
        privateKey,
        subject: String(env.VAPID_SUBJECT || "").trim() || origin,
        // How long a push service keeps a message for a device that is
        // offline. A day: a phone switched on in the morning still gets the
        // evening's summary, and nothing older.
        ttl: Number.isFinite(ttl) && ttl > 0 ? Math.min(Math.floor(ttl), 28 * 86400) : 86400,
    };
}

// Importing the keys signs and verifies once: done once per isolate, not per
// run. Keyed by the strings, so new keys are picked up after a deploy.
let imported = null;
async function vapidKeys(settings) {
    const source = settings.publicKey + "|" + settings.privateKey;
    if (!imported || imported.source !== source) {
        imported = { source, keys: importVapidKeys(settings.publicKey, settings.privateKey) };
        imported.keys.catch(() => { imported = null; });
    }
    return imported.keys;
}

// A token says "this sender, for this push service, until then". Apple asks
// not to make a new one more than once an hour, and no service takes one
// that runs for more than a day: each is made for twelve hours and used for
// eleven, kept in D1 so every run does not start with new ones.
const TOKEN_LIFETIME = 12 * HOUR;
const TOKEN_MARGIN = HOUR;

export class Sender {
    /**
     * @param {object} env
     * @param {object} db        env.PUSH_DB, schema in place
     * @param {ReturnType<typeof pushSettings>} settings
     */
    constructor(env, db, settings) {
        this.env = env;
        this.db = db;
        this.settings = settings;
        this.kept = null;          // Promise<Map>: the tokens D1 holds
        this.making = new Map();   // audience → Promise<string>
        this.topics = new Map();
    }

    /** The Authorization header for `endpoint`'s push service. */
    async authorization(endpoint, now) {
        const keys = await vapidKeys(this.settings);
        const audience = new URL(endpoint).origin;
        if (!this.making.has(audience)) {
            this.making.set(audience, (async () => {
                // The key is part of the name: a token of the previous key pair is of no use.
                const name = `vapid:${keys.publicKey.slice(0, 16)}:${audience}`;
                if (!this.kept) this.kept = readState(this.db, "vapid:", now).catch(() => new Map());
                const kept = (await this.kept).get(name);
                if (kept) return kept;
                const expires = now + TOKEN_LIFETIME;
                const token = await vapidToken(keys, audience, this.settings.subject, expires / 1000);
                try { await writeState(this.db, name, token, expires - TOKEN_MARGIN).run(); } catch (error) { console.warn("[push] token not kept:", error && error.message); }
                return token;
            })());
        }
        return vapidAuthorization(await this.making.get(audience), keys.publicKey);
    }

    /**
     * @param {{endpoint: string, p256dh: string, auth: string, account: string}} row
     * @param {object} payload   what compose() returns
     * @param {number} now
     * @param {{topic?: boolean, urgent?: boolean}} [options]
     *   topic false: do not let it replace, or be replaced by, another message.
     *   urgent: "Urgency: high", for which a push service may wake a phone
     *   that is saving its battery; without it ("normal") the service may
     *   hold the message until the phone is awake.
     */
    async send(row, payload, now, options = {}) {
        let authorization;
        try {
            authorization = await this.authorization(row.endpoint, now);
        } catch (error) {
            // The keys themselves: every send would fail the same way.
            return { outcome: "rejected", status: 0, detail: String(error && error.message || error) };
        }
        let topic;
        if (options.topic !== false) {
            if (!this.topics.has(row.account)) this.topics.set(row.account, await topicFor("pxg-notifications:" + row.account));
            topic = this.topics.get(row.account);
        }
        return sendPush(row, new TextEncoder().encode(JSON.stringify(payload)), {
            authorization,
            ttl: this.settings.ttl,
            urgency: options.urgent ? "high" : "normal",
            topic,
            timeoutMs: Number(this.env.PUSH_SEND_TIMEOUT_MS) || 10000,
        });
    }
}
