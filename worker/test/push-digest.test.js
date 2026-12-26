import test from "node:test";
import assert from "node:assert/strict";
import {
    CATEGORIES, ALL_CATEGORIES, cleanGap, cleanCats, padId, normalize, normalizeAll,
    rulesFrom, decide, decideEarly, sentence, tally, compose, composeTest, landingUrl, tagFor,
} from "../src/push/digest.js";
import { STRINGS, LANGUAGES, pickLanguage, word } from "../src/push/i18n.js";
import { MAX_PAYLOAD } from "../src/push/webpush.js";

const HOUR = 3600_000;
const MIN = 60_000;
const T0 = Date.UTC(2026, 11, 25, 8, 0, 0);
const rules = rulesFrom({});            // 10 min, 8 h, 30 days
const chainDate = (ms) => new Date(ms).toISOString().slice(0, 19);

// A notification the way bridge.account_notifications returns it. The id is
// the indexer's: seconds since genesis, the type, a counter.
let counter = 0;
const TYPE_IDS = { set_role: 2, set_props: 3, mute_post: 5, error: 10, subscribe: 11, reply: 12, reply_comment: 13, reblog: 14, follow: 15, mention: 16, vote: 17 };
function note(type, at, extra = {}) {
    const seconds = BigInt(Math.floor(at / 1000) - 1458835200);
    const id = (((seconds << 6n) | BigInt(TYPE_IDS[type] || 20)) << 22n) | BigInt(++counter % 4000000);
    const messages = {
        reply: "@alice replied to your post", reply_comment: "@carol replied to your comment", mention: "@dave mentioned you and 2 others",
        follow: "@erin followed you", reblog: "@frank reblogged your post", vote: "@whale voted on your post ($1.78)",
        set_props: '@portal-112997 set properties {"lang": "en", "title": "PixDraft"}', set_role: "@portal-112997 set your role to admin",
        mute_post: "@mod.one muted your post - off topic", error: "error: invalid padding: description", subscribe: "@gina subscribed to PixDraft",
    };
    return { id: String(id), type, score: 25, date: chainDate(at), msg: messages[type] || "@someone did something", url: "@alice/some-permlink", ...extra };
}
const row = (extra = {}) => ({ gap: 2, cats: ALL_CATEGORIES, created_at: T0, seen_at: T0, pushed_id: "", last_push_at: 0, ...extra });

test("a notification, as the rules read it", () => {
    const reply = normalize(note("reply", T0 + 5 * MIN));
    assert.equal(reply.cat, "replies");
    assert.equal(reply.important, true);
    assert.equal(reply.actor, "alice");
    assert.equal(reply.ts, T0 + 5 * MIN);
    assert.match(reply.id, /^\d{20}$/);

    const vote = normalize(note("vote", T0));
    assert.deepEqual([vote.cat, vote.important, vote.actor, vote.value], ["votes", false, "whale", "($1.78)"]);
    assert.equal(normalize(note("mention", T0)).actor, "dave");
    assert.equal(normalize(note("mute_post", T0)).actor, "mod.one");
    assert.equal(normalize(note("mute_post", T0)).important, true);

    // Not pushed: the indexer's error reports, types this file does not know, broken entries.
    assert.equal(normalize(note("error", T0)), null);
    assert.equal(normalize(note("brand_new_type", T0)), null);
    assert.equal(normalize({ ...note("reply", T0), id: "12ab" }), null);
    assert.equal(normalize({ ...note("reply", T0), date: "yesterday" }), null);
    assert.equal(normalize(null), null);

    // Ids are 64-bit: compared as padded strings, never as numbers.
    assert.equal(padId("91099840821329921"), "00091099840821329921");
    assert.ok(padId("91099840821329921") < padId("91099840821329922"));
    assert.ok(padId("9") < padId("10"));
    assert.equal(padId("1.5"), "");

    const list = normalizeAll([note("follow", T0 + MIN), note("reply", T0 + 3 * MIN), note("error", T0 + 4 * MIN), note("vote", T0 + 2 * MIN)]);
    assert.deepEqual(list.map((i) => i.type), ["reply", "vote", "follow"]);
    assert.deepEqual(normalizeAll("nope"), []);
});

test("chain text cannot break a notification's one line", () => {
    const hostile = normalize(note("mute_post", T0, { msg: "@mod.one muted your post - line one\nline two\u202Etxet desrever\u2028" + "x".repeat(400) }));
    assert.ok(!/[\n\u202e\u2028]/.test(hostile.msg));
    assert.ok(hostile.msg.length <= 160);
    assert.equal(hostile.actor, "mod.one");
    // An "@name" that is not at the start, or not an account name, is not an actor.
    assert.equal(normalize(note("mute_post", T0, { msg: "error @alice replied" })).actor, "");
    assert.equal(normalize(note("reply", T0, { msg: "@ALICE replied to your post" })).actor, "");
});

test("settings are kept inside their bounds", () => {
    assert.deepEqual([0, 1, 2.4, 8, 9, 100, -3, "4", "x", null, undefined].map((v) => cleanGap(v)), [1, 1, 2, 8, 8, 8, 1, 4, 2, 1, 2]);
    assert.equal(cleanGap(undefined, 3), 3);
    assert.deepEqual([63, 0, 5, 64, 127, -1, 1.5, "7", null].map(cleanCats), [63, 0, 5, 0, 63, 63, 63, 7, 0]);
    const r = rulesFrom({ PUSH_POLL_MINUTES: "5", PUSH_SUMMARY_HOURS: "6", PUSH_DORMANT_DAYS: "0" });
    assert.deepEqual(r, { pollMs: 5 * MIN, summaryMs: 6 * HOUR, dormantMs: 0 });
    assert.deepEqual(rulesFrom({ PUSH_POLL_MINUTES: "", PUSH_SUMMARY_HOURS: "junk" }), rules);
});

test("the first important notification after a quiet time goes out at once", () => {
    const now = T0 + 20 * MIN;
    const items = normalizeAll([note("reply", T0 + 12 * MIN)]);
    const d = decide(row(), items, now, rules);
    assert.equal(d.send, true);
    assert.equal(d.fresh.length, 1);
    assert.equal(d.newestId, items[0].id);
});

test("after a push the device is left alone for its gap, whatever arrives", () => {
    const pushedAt = T0 + 20 * MIN;
    const items = normalizeAll([note("reply", T0 + 12 * MIN), note("mention", T0 + 40 * MIN), note("reply", T0 + 50 * MIN)]);
    const pushed = row({ last_push_at: pushedAt, pushed_id: items[2].id });
    for (const gap of [1, 2, 8]) {
        const quiet = decide({ ...pushed, gap }, items, pushedAt + gap * HOUR - MIN, rules);
        assert.deepEqual(quiet, { send: false, dueAt: pushedAt + gap * HOUR, reason: "quiet" });
        const after = decide({ ...pushed, gap }, items, pushedAt + gap * HOUR, rules);
        assert.equal(after.send, true);
        assert.equal(after.fresh.length, 2);
    }
    // No request to the chain is needed to know a row is still quiet.
    assert.equal(decideEarly(pushed, pushedAt + HOUR, rules).reason, "quiet");
    assert.equal(decideEarly(pushed, pushedAt + 2 * HOUR, rules), null);
});

test("followers, reblogs and votes wait for the summary; something important carries them along", () => {
    const pushedAt = T0;
    const base = row({ last_push_at: pushedAt, pushed_id: padId("1") });
    const small = normalizeAll([note("follow", T0 + 30 * MIN), note("vote", T0 + 45 * MIN), note("reblog", T0 + 50 * MIN)]);

    // 3 h after the last push: the gap (2 h) is over, the summary (8 h) is not.
    const wait = decide(base, small, pushedAt + 3 * HOUR, rules);
    assert.equal(wait.send, false);
    assert.equal(wait.reason, "summary later");
    assert.equal(wait.dueAt, pushedAt + 3 * HOUR + rules.pollMs, "looked at again soon: a reply may come first");
    // Just before the summary is due, the next look is the summary's time.
    assert.equal(decide(base, small, pushedAt + 8 * HOUR - 2 * MIN, rules).dueAt, pushedAt + 8 * HOUR);
    // 8 h: the summary.
    const summary = decide(base, small, pushedAt + 8 * HOUR, rules);
    assert.equal(summary.send, true);
    assert.equal(summary.unseen.length, 3);

    // A reply at 3 h takes the three along.
    const withReply = normalizeAll([note("reply", T0 + 170 * MIN)]).concat(small);
    const carried = decide(base, withReply, pushedAt + 3 * HOUR, rules);
    assert.equal(carried.send, true);
    assert.equal(carried.unseen.length, 4);

    // A gap longer than the summary time wins: never sooner than the account asked.
    const slow = { ...base, gap: 8 };
    assert.equal(decide(slow, small, pushedAt + 7 * HOUR, rulesFrom({ PUSH_SUMMARY_HOURS: "4" })).reason, "quiet");

    // Never pushed yet: the first one goes out even when it is only a follower.
    assert.equal(decide(row(), normalizeAll([note("follow", T0 + MIN)]), T0 + 5 * MIN, rules).send, true);
});

test("what the account has seen in the app, or what came before it subscribed, is not pushed", () => {
    const items = normalizeAll([note("reply", T0 - HOUR), note("reply", T0 + 10 * MIN), note("mention", T0 + 30 * MIN)]);
    // Subscribed at T0: the reply of an hour before is nobody's business.
    const fresh = decide(row(), items, T0 + 40 * MIN, rules);
    assert.equal(fresh.unseen.length, 2);
    // The app was opened at T0 + 20 min: only the mention is left.
    const seen = decide(row({ seen_at: T0 + 20 * MIN }), items, T0 + 40 * MIN, rules);
    assert.equal(seen.unseen.length, 1);
    assert.equal(seen.fresh[0].type, "mention");
    // Opened after everything: nothing to say, look again later.
    assert.deepEqual(decide(row({ seen_at: T0 + 35 * MIN }), items, T0 + 40 * MIN, rules), { send: false, dueAt: T0 + 50 * MIN, reason: "nothing new" });
    // Already announced, not seen yet: counted in the next summary, but no reason for one.
    const announced = row({ pushed_id: items[0].id, last_push_at: T0 + 31 * MIN });
    assert.equal(decide(announced, items, T0 + 31 * MIN + 2 * HOUR, rules).reason, "nothing new");
    const more = normalizeAll([note("reply", T0 + 3 * HOUR)]).concat(items);
    const next = decide(announced, more, T0 + 31 * MIN + 3 * HOUR, rules);
    assert.equal(next.send, true);
    assert.equal(next.fresh.length, 1);
    assert.equal(next.unseen.length, 3, "the summary still counts what was announced and not opened");
});

test("only the categories switched on count", () => {
    const items = normalizeAll([note("follow", T0 + MIN), note("vote", T0 + 2 * MIN), note("reply", T0 + 3 * MIN), note("set_role", T0 + 4 * MIN)]);
    const now = T0 + 10 * MIN;
    assert.equal(decide(row({ cats: CATEGORIES.replies }), items, now, rules).unseen.length, 1);
    assert.equal(decide(row({ cats: CATEGORIES.follows | CATEGORIES.votes }), items, now, rules).unseen.length, 2);
    assert.equal(decide(row({ cats: CATEGORIES.mentions }), items, now, rules).reason, "nothing new");
    assert.equal(decide(row({ cats: CATEGORIES.community }), items, now, rules).fresh[0].type, "set_role");
    // Everything off: asleep, without asking the chain.
    assert.equal(decideEarly(row({ cats: 0 }), now, rules).reason, "nothing switched on");
});

test("an account that stopped coming gets nothing more until it comes back", () => {
    const items = normalizeAll([note("reply", T0 + 31 * 24 * HOUR)]);
    const now = T0 + 31 * 24 * HOUR + MIN;
    const gone = decide(row(), items, now, rules);
    assert.deepEqual([gone.send, gone.reason], [false, "dormant"]);
    assert.equal(gone.dueAt, now + 24 * HOUR, "asleep: a visit wakes the row, not a timer");
    assert.equal(decideEarly(row(), now, rules).reason, "dormant", "known without asking the chain");
    // The same account, had it opened the app eleven days ago.
    const back = decide(row({ seen_at: T0 + 20 * 24 * HOUR }), items, now, rules);
    assert.equal(back.send, true);
    assert.equal(decide(row(), items, now, rulesFrom({ PUSH_DORMANT_DAYS: "0" })).send, true, "0 switches the rule off");
});

test("a busy day, five notifications an hour: one push per gap, each one a summary", () => {
    // 19 hours of the busiest account measured on the chain: a notification
    // every 12 minutes, mostly replies.
    const events = [];
    for (let m = 6; m < 19 * 60; m += 12) events.push(note(m % 60 === 6 ? "follow" : "reply_comment", T0 + m * MIN));
    for (const gap of [1, 2, 4, 8]) {
        let r = row({ gap });
        const pushes = [];
        for (let now = T0; now <= T0 + 19 * HOUR; now += 5 * MIN) {
            const visible = normalizeAll(events.filter((e) => Date.parse(e.date + "Z") <= now).slice(-100));
            const d = decide(r, visible, now, rules);
            if (!d.send) continue;
            pushes.push({ at: now, count: d.unseen.length });
            r = { ...r, last_push_at: now, pushed_id: d.newestId };
        }
        // The first at 08:10 (the first look after the first notification),
        // then one each time the gap is over: 19, 10, 5 and 3 pushes for 95 notifications.
        assert.equal(pushes.length, Math.floor((19 * 60 - 10) / (gap * 60)) + 1, `gap ${gap} h`);
        assert.equal(pushes[0].at, T0 + 10 * MIN);
        for (let i = 1; i < pushes.length; i++) assert.ok(pushes[i].at - pushes[i - 1].at >= gap * HOUR, `gap ${gap} h is kept`);
        assert.ok(pushes[pushes.length - 1].count > 1);
    }
});

test("the push: the most important new line, then the count of what is unseen", () => {
    const items = normalizeAll([
        note("follow", T0 + MIN), note("follow", T0 + 2 * MIN), note("vote", T0 + 3 * MIN),
        note("reply", T0 + 4 * MIN), note("reply_comment", T0 + 5 * MIN), note("reblog", T0 + 6 * MIN),
    ]);
    const d = decide(row(), items, T0 + 10 * MIN, rules);
    const push = compose({ origin: "https://pixagram.com", account: "bob", lang: "en", shared: false, fresh: d.fresh, unseen: d.unseen, full: false });
    assert.equal(push.web_push, 8030);
    const n = push.notification;
    assert.equal(n.title, "@carol replied to your comment", "the newest important one leads, not the newest one");
    assert.equal(n.body, "Replies 2 · Followers 2 · Reblogs 1 · Votes 1");
    assert.equal(n.navigate, "https://pixagram.com/trending/?pwa=notifications&account=bob");
    assert.equal(n.tag, "pxg-notifications-bob");
    // Only members the Push API's declarative form lists, and no badge
    // count beside them (see compose()).
    const DECLARED = ["title", "body", "navigate", "tag", "lang", "dir", "icon", "badge", "image", "timestamp", "renotify", "silent", "requireInteraction", "data", "actions"];
    assert.deepEqual(Object.keys(n).filter((k) => !DECLARED.includes(k)), []);
    assert.deepEqual(Object.keys(push).sort(), ["notification", "web_push"]);
    assert.ok(n.renotify === true && n.tag.length > 0, "renotify needs a tag");
    assert.equal(n.lang, "en");
    assert.equal(n.icon, "https://pixagram.com/src/images/manifest/icons/icon-192.png");
    assert.deepEqual(n.data, { account: "bob", count: 6, newest: items[0].id });
    assert.equal(n.timestamp, T0 + 5 * MIN);

    // One notification: its sentence, nothing to count.
    const one = normalizeAll([note("vote", T0 + MIN)]);
    const single = compose({ origin: "https://pixagram.com", account: "bob", lang: "fr", shared: false, fresh: one, unseen: one, full: false });
    assert.equal(single.notification.title, "@whale a voté pour votre publication ($1.78)");
    assert.equal(single.notification.body, "");
    // Several accounts on one device: the push says whose it is.
    const shared = compose({ origin: "https://pixagram.com", account: "bob", lang: "es", shared: true, fresh: d.fresh, unseen: d.unseen, full: true });
    assert.equal(shared.notification.title, "@carol respondió a tu comentario");
    assert.equal(shared.notification.body, "@bob · Respuestas 2 · Seguidores 2 · Reblogs 1 · Votos 1 +");
    // A moderator's note is the chain's own text; community settings are worded.
    const moderation = normalizeAll([note("mute_post", T0 + MIN), note("set_props", T0 + 2 * MIN)]);
    assert.equal(sentence(moderation[1], "de"), "@mod.one muted your post - off topic");
    assert.equal(sentence(moderation[0], "de"), "@portal-112997 hat die Community-Einstellungen aktualisiert");
    assert.equal(sentence({ ...moderation[1], actor: "", msg: "" }, "it"), "Nuove notifiche");
    assert.equal(tally(moderation, "ja", false), "コミュニティ 2");
    assert.equal(landingUrl("https://x.test", "a.b-c"), "https://x.test/trending/?pwa=notifications&account=a.b-c");
    assert.equal(tagFor("bob"), "pxg-notifications-bob");

    const check = composeTest({ origin: "https://pixagram.com", account: "bob", lang: "pt" });
    assert.equal(check.notification.title, "As notificações estão ativadas");
    assert.equal(check.notification.body, "Este dispositivo passa a receber as notificações de @bob.");
    assert.equal(check.notification.tag, "pxg-test");
});

test("every language has every string, with its placeholders, and fits a push", () => {
    assert.equal(LANGUAGES.length, 27);
    assert.deepEqual([...LANGUAGES].sort(), "bn cs da de el en es fi fr hi hu id it ja ko nl no pl pt ro ru sk sv ta tr uk zh".split(" "));
    const keys = Object.keys(STRINGS.en);
    assert.equal(keys.length, 16);
    const longest = { id: "9".repeat(20), type: "reply_comment", cat: "replies", important: true, ts: T0, actor: "a".repeat(16), value: "", msg: "" };
    for (const lang of LANGUAGES) {
        assert.deepEqual(Object.keys(STRINGS[lang]), keys, lang);
        for (const key of keys) {
            const s = STRINGS[lang][key];
            assert.ok(typeof s === "string" && s.trim() === s && s.length > 0, `${lang}.${key}`);
            const expected = ["reply", "reply_comment", "mention", "follow", "reblog", "vote", "set_props"].includes(key) ? ["{actor}"]
                : key === "test_body" ? ["{account}"] : [];
            assert.deepEqual(s.match(/\{[^}]*\}/g) || [], expected, `${lang}.${key}`);
        }
        // The largest summary this file can write, in every language, with a full page of every category.
        const unseen = [];
        for (const cat of Object.keys(CATEGORIES)) for (let i = 0; i < 17; i++) unseen.push({ ...longest, cat });
        const push = compose({ origin: "https://pixagram.com", account: "b".repeat(16), lang, shared: true, fresh: [longest], unseen, full: true });
        const bytes = new TextEncoder().encode(JSON.stringify(push)).length;
        assert.ok(bytes < MAX_PAYLOAD / 2, `${lang}: ${bytes} bytes`);
        assert.ok(push.notification.title.includes("@" + "a".repeat(16)), lang);
    }
    assert.equal(pickLanguage("fr-CH"), "fr");
    assert.equal(pickLanguage("PT_br"), "pt");
    assert.equal(pickLanguage("xx"), "en");
    assert.equal(pickLanguage("constructor"), "en");
    assert.equal(word("xx", "replies"), "Replies");
    assert.equal(word("de", "no_such_key"), "");
});
