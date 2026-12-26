# Push notifications

A logged-in account can have its notifications pushed to the device it is
using: the list the bell shows, sent by the Worker that already serves the
site, at most once every few hours per device. Nothing is sent until the two
keys of "Setting it up" are in place; until then the app shows no trace of it.

## What people get

| Where | How |
|---|---|
| Android: Chrome and the browsers built on it (Edge, Samsung Internet, Opera), Firefox | in the browser, and in the installed app |
| The Play Store app | it is Chrome under the hood: the same subscription |
| Windows, macOS, Linux: Chrome, Edge, Firefox; Safari on a Mac | in the browser, and in the installed app |
| iPhone, iPad | only in the app added to the Home Screen (Share → Add to Home Screen), iOS 16.4 or later. Safari in a tab has no Push API; the app says what to do |
| The App Store app | **not covered.** Its web view has no Push API: it needs Apple's own push service and native code (see "Limits") |

That is where the Push API exists and the browser's push service is one the
Worker writes to. What was actually tried is at the end of this page: Chrome,
on a test machine, not a phone.

It is switched on in two places:

- **The bell.** The first time the list is opened on a device that can
  receive pushes, one line offers it ("Get your notifications on this device",
  *Turn on*). The line can be closed for good.
- **Settings → Notifications.** The switch, the time between two notifications
  (1 to 8 hours), what they may be about (replies, mentions, new followers,
  reblogs, votes, community), and *Send a test notification*. The gear in the
  bell's header leads there.

Turning it on asks the browser's permission, then signs a few lines of text
with the account's posting key (a session locked by a PIN asks for the PIN,
as for a vote). Nothing is broadcast to the chain.

A device can be on for several accounts. Logging an account out takes it off
that device; a session that merely ran out keeps it, since a notification is
what brings its owner back. Settings → Notifications names the accounts a
device still receives for and has one button that stops them all, also while
nobody is logged in.

## What is sent, and when

The source is `bridge.account_notifications`, the list the bell shows. An
active account gets 0.6 to 5 of these an hour (measured on the chain, 25 Dec
2026), which would be 15 to 120 pushes a day. The rules, all of them in
`decide()` of `worker/src/push/digest.js`:

1. **A device is left alone for its gap after a push**: the account's own
   setting, 1 to 8 hours, 2 unless it chose (`PUSH_DEFAULT_GAP_HOURS`).
2. **Something important goes out as soon as the gap is over**, at the next
   look (within `PUSH_POLL_MINUTES`, plus the five minutes between two runs).
3. **The rest waits for a summary**: one push every `PUSH_SUMMARY_HOURS` (8)
   at most, unless something important carries it along earlier.
4. **One push is one summary** of everything the account has not seen in the
   app yet: the most important new line as its title, the counts as its text
   ("@alice replied to your post" / "Replies 3 · Followers 1"). It replaces the
   one still showing on the device, and the one still waiting at the push
   service for a phone that is off. A push with something important in it is
   sent as urgent (`Urgency: high`): a push service may wake a phone that is
   saving its battery for it. A summary of followers, reblogs and votes is
   sent as `normal`, which it may hold until the phone is awake.
5. **What was seen in the app is never pushed.** Opening the app or its bell,
   on any device that is subscribed for the account, says so to the Worker.
6. **An account that has not opened the app for `PUSH_DORMANT_DAYS` (30) gets
   nothing more** until it comes back: pushes nobody reads cost the permission.

| Kind | Chain types | Important |
|---|---|---|
| Replies | `reply`, `reply_comment` | yes |
| Mentions | `mention` | yes |
| Community | `mute_post`, `flag_post`, `set_role` | yes: a moderator acted on the account or its post |
| Community | `unmute_post`, `pin_post`, `unpin_post`, `set_title`, `set_props`, `subscribe`, `new_community` | no |
| New followers | `follow` | no |
| Reblogs | `reblog` | no |
| Votes | `vote` | no |

`error` (the indexer's answer to the account's own refused community
operation) and any type the table does not know are never pushed.

Tapping a notification opens the app with the bell open, over whatever page
was showing. On a device with several accounts a push says whose it is, and
the tap switches to that account first.

The text is written by the Worker in the language the device had when it
subscribed (the app tells it when the language changes): the 27 languages of
the app, in `worker/src/push/i18n.js`. Moderation messages keep the chain's
own English wording, which carries the moderator's note.

## How it works

```
app (utils/push.js)                 Worker (worker/src/push)            outside
───────────────────                 ────────────────────────            ───────
permission, subscribe ───────────────────────────────────────────────►  the browser's push service
sign the proof (posting key)
POST /_push/subscribe ────────────► check the signature ─────────────►  chain node (verify_signatures)
                                    one row per device and account (D1)

                                    every 5 minutes (cron):
                                    rows that are due ────────────────►  chain node (account_notifications)
                                    decide, write the summary
                                    encrypt for that browser, sign ───►  push service ──► the device
service worker shows it  ◄──────────────────────────────────────────────────────────────┘
tap: the app opens the bell
POST /_push/seen ─────────────────► nothing already seen is pushed
```

| File | What it does |
|---|---|
| `worker/src/push/api.js` | the `/_push/*` calls |
| `worker/src/push/auth.js` | the proof a subscription carries |
| `worker/src/push/store.js` | the D1 tables (made by the Worker itself, no migration step) |
| `worker/src/push/dispatch.js` | the cron run |
| `worker/src/push/digest.js` | the rules and the text of a push. No Workers API: its tests are plain Node |
| `worker/src/push/webpush.js` | Web Push itself: VAPID (RFC 8292) and message encryption (RFC 8291), on WebCrypto, no dependency |
| `worker/src/push/send.js` | the keys and the tokens made with them |
| `worker/src/push/i18n.js` | the words, 27 languages |
| `src/js/utils/push.js` | the app's side: on, off, settings, "seen" |
| `src/js/components/PushSettings.js` | Settings → Notifications |
| `src/js/components/PushInvite.js` | the bell's invitation |
| `service-worker.js` | shows a push, opens the app on a tap, renews a replaced subscription |
| `pwa.js` | `?pwa=notifications`: opens the bell |

The payload is the declarative form of the Push API
(`{"web_push": 8030, "notification": {…}}`). Safari 18.4 and later shows it
without running any script; every other browser hands the same JSON to the
service worker, which shows the same notification.

## Setting it up

1. Make the key pair, once:

   ```sh
   node scripts/vapid-keys.mjs
   ```

   It prints two keys and writes nothing.
2. Put the **public** key in `worker/wrangler.jsonc`, `vars` →
   `VAPID_PUBLIC_KEY`, and commit it. Optionally set `VAPID_SUBJECT` to
   `mailto:` and an address a push service may write to about the sender
   (the site's address is used when it is empty).
3. Give the **private** key to the Worker, from `worker/`:

   ```sh
   npx wrangler secret put VAPID_PRIVATE_KEY
   ```

   It is a secret: whoever has it can send notifications to every subscribed
   device. Never in the repository.
4. Deploy (push to `main`, or `npx wrangler deploy`). The deploy creates the
   second D1 database, `pixagram-push`, the way it created `pixagram-seo`,
   and the Worker makes its tables at its first call. (If the database is
   not created: `npx wrangler d1 create pixagram-push`, and add the
   `database_id` it prints to `d1_databases`.)
5. Check:

   ```sh
   curl -s https://pixagram.com/_push/config      # {"enabled":true,"key":"…",…}
   ```

   then, on a phone: log in, open the bell, *Turn on*, and in Settings →
   Notifications, *Send a test notification*.

The same build can be deployed before the keys exist: `/_push/config` answers
`{"enabled":false}`, the app shows neither the section nor the invitation,
and the cron run does nothing.

**Keep the key pair.** A browser's subscription is tied to the public key it
was made with. After a new pair, every device has to subscribe again: its
pushes are refused by the push service, the Worker removes it after about
five days of trying, and the app then shows it as off and offers it again.

To run it on your machine: `npx wrangler dev` in `worker/`, with the private
key in `worker/.dev.vars` (`VAPID_PRIVATE_KEY=…`), which git ignores.
`npm run dev` (the webpack server) has no Worker behind it: the section does
not show there.

## Settings (`worker/wrangler.jsonc`, `vars`)

| Name | Default | Meaning |
|---|---|---|
| `VAPID_PUBLIC_KEY` | empty | the public key. Empty: push is off |
| `VAPID_PRIVATE_KEY` | (secret) | the private key. Missing: push is off |
| `VAPID_SUBJECT` | `SITE_ORIGIN` | `mailto:…` or `https://…`, how a push service can reach the sender |
| `PUSH_DEFAULT_GAP_HOURS` | `2` | hours a device is left alone after a push, when the account has not chosen (it can choose 1 to 8) |
| `PUSH_SUMMARY_HOURS` | `8` | followers, reblogs and votes: one summary every this many hours at most |
| `PUSH_POLL_MINUTES` | `10` | how often a quiet account's list is read. With the cron's five minutes, the longest a first reply waits |
| `PUSH_DORMANT_DAYS` | `30` | days without a visit after which an account gets nothing more. `0`: never |

Not in the file; add one to change it:

| Name | Default | Meaning |
|---|---|---|
| `PUSH` | `on` | `off` switches everything off without removing the keys |
| `PUSH_TTL_SECONDS` | `86400` | how long a push service keeps a message for a device that is off |
| `PUSH_BATCH_ACCOUNTS` | `500` | accounts one cron run takes, the longest-waiting first |
| `PUSH_RUN_SECONDS` | `240` | a run stops taking accounts after this long; the rest stays due |
| `PUSH_SEND_TIMEOUT_MS` | `10000` | per request to a push service |
| `PUSH_ENDPOINT_HOSTS` | empty | more push services, comma-separated (`push.example.net`, `*.example.net`) |

The cron trigger now fires every five minutes (`*/5`): push on every run, the
post index every ten minutes as before.

## What it costs

- **The chain node**: one `bridge.account_notifications` request per
  subscribed account per `PUSH_POLL_MINUTES`, while the account is neither
  inside its gap nor dormant: 144 a day at most, however many devices it has.
  With 1,000 accounts that is 100 requests a minute to `API_NODES`. Raising
  `PUSH_POLL_MINUTES` to 30 divides it by three and makes a first reply wait
  up to 35 minutes instead of 15.
- **D1**: one row written per device per look (the same 144 a day), plus the
  settings changes. A row is about 600 bytes.
- **The Worker**: 288 cron runs a day. One run takes up to
  `PUSH_BATCH_ACCOUNTS` accounts at about five subrequests each (Workers Paid
  allows 10,000 per invocation by default).
- **The push services** are free.

## What is kept, and who can do what

One row per device and account, in the D1 database `pixagram-push`: the
address the browser's push service gave it, the two keys a message to that
browser is encrypted with, the language, the settings, the newest
notification already announced, a count of failed sends, and six times (when
it subscribed, was last changed, last seen, last pushed, is next looked at,
last asked for a test). No key of any account: the posting key signs a text
in the browser and never leaves it.

- **Subscribing takes the account's signature.** The text says which site,
  account, device and when, and is valid for ten minutes. The chain node
  checks it the way it checks a transaction's (`database_api.verify_signatures`
  with `required_posting`), so the posting key, the active or owner key, or an
  account that was given posting rights can subscribe, and nobody else. It
  cannot be mistaken for a transaction: a transaction is signed over the
  chain's id followed by binary, and the chain's id holds zero bytes, which
  the app refuses to sign in a message.

  ```
  Pixagram push notifications
  site: https://pixagram.com
  account: alice
  device: <SHA-256 of the push address, hex>
  time: <seconds since 1970>
  ```
- **Everything else names the device by its push address**, which only that
  browser, its push service and the database know. Holding it is the right to
  change or remove that device's rows, and nothing more.
- **Only the browsers' push services are written to**: Google's, Mozilla's,
  Apple's and Microsoft's. Any other address is refused, so the Worker cannot
  be made to send requests to a host of somebody's choosing. A browser with
  another push service is told it cannot receive pushes, and its host is
  named in the log: `PUSH_ENDPOINT_HOSTS` adds it.
- **A push is readable by the device alone.** It is encrypted with that
  browser's keys; the push service carries bytes. What it says is public
  anyway: the chain's notifications of an account can be read by anyone.
- **Limits**: 30 calls a minute per visitor address and kind of call
  (`ratelimits` in `wrangler.jsonc`), one test notification per 30 seconds,
  8 accounts per device, 12 devices per account (the oldest makes room).
  Calls come from the site itself: JSON only, and an `Origin` header that is
  the site's when a browser sends one.

## Looking after it

```sh
npx wrangler tail                         # "[push] run {…}" every five minutes
npx wrangler d1 execute pixagram-push --remote --command \
  "SELECT COUNT(*) AS rows, COUNT(DISTINCT account) AS accounts, COUNT(DISTINCT id) AS devices FROM push_subs; SELECT v FROM push_state WHERE k = 'run:last'"
```

A run's report: `accounts` taken, `asked` (requests to the node), `sent`,
`waiting` (rows with nothing to send yet), `gone` (devices removed: their
address no longer exists, or 20 sends in a row failed), `retry` (a push
service was busy: backed off), `rejected` (a push service refused the
request itself), `errors`, `left` (accounts this run had no time for).

`rejected` is the one to act on. It is also logged as an error with the
service's answer, and nearly always means the keys: a private key that is
not the pair of `VAPID_PUBLIC_KEY`, or a pair changed after people
subscribed.

To take an account off every device by hand:
`DELETE FROM push_subs WHERE account = 'name'`.

## Keeping it in step with the app

- `PUSH_CATEGORIES` in `src/js/utils/push.js` and `CATEGORIES` in
  `worker/src/push/digest.js` are the same table.
- `proofMessage()` exists twice, in `src/js/utils/push.js` and in
  `worker/src/push/auth.js`: the two must give the same bytes.
- `service-worker.js` and `src/js/utils/push.js` share a cache entry
  (`pixagram-pwa-data`, `/__pwa/push.json`): the page writes it, the worker
  reads it to renew a subscription the push service replaced.
- A push leads to `/trending/?pwa=notifications&account=…` (`landingUrl()` in
  `digest.js`, `PWA_NOTIFICATIONS_PATH` in `service-worker.js`), which
  `pwa.js` turns into the event `components/MenuContent.js` opens the bell on.
- The notification tag is `pxg-notifications-<account>` (`tagFor()` in
  `digest.js`, `TAG_PREFIX` in `utils/push.js`, which takes the notification
  down when the bell is opened).
- `TYPES` in `digest.js` follows the indexer's notification types. A new type
  is not pushed until it is added there.
- `worker/src/push/i18n.js` has the app's languages. A language added to
  `src/js/locales` reads in English in a push until it is added there; a test
  fails when a language lacks a string.
- `scripts/cf-assets.mjs` publishes the two icons a push shows
  (`src/images/manifest/icons/icon-192.png`, `badge-96.png`).

## Limits

- **The App Store app gets no pushes.** Its web view has no Push API. It
  would need an APNs key from the Apple developer account, a sender for
  Apple's protocol in the Worker and code in the app's shell. The rows, the
  rules and the texts would be reused as they are.
- **A push is up to 15 minutes late** (`PUSH_POLL_MINUTES` plus the cron's
  five), by design: the Worker reads the list, the chain does not call it.
- **"Seen" comes from subscribed devices only.** Reading the bell on a
  computer that has pushes off does not hold back the phone's.
- **A tap opens the bell, not the post.** One push stands for several
  notifications; the list is where they are. A notification of an account
  that is no longer logged in on the device opens the app, without a list.
- **No number on the app's icon where Safari shows the push itself.** Where
  the service worker runs and the platform has such a number, the worker
  sets it. The declarative form has a member for it (`app_badge`), which
  Safari 18 and Safari 26 read in different places and Safari 18.6 crashes
  on (WebKit bugs 293457 and 296773): it is not sent.
- **A subscription the push service replaced while the device was offline**
  is renewed by the service worker when it can reach the Worker, and
  otherwise the next time the app is opened. If a push was tried in between,
  the device was removed, and the bell invites it again.
- **The translations of the push texts and of the settings were not reviewed
  by native speakers.**

## What was tested, and what was not

**The Worker's code**, 38 unit tests (`npm test` in `worker/` runs them with
the Worker's other tests). Encryption gives the exact bytes of RFC 8291's
example and is read back the way a browser reads it; the VAPID token of RFC
8292's example verifies and ours has its header and claims. The rules are run
over a busy day, the API and the cron run against an in-memory SQLite with a
stand-in node and stand-in push services: subscribing and what it refuses,
two runs at once, a node that is down, a push service that is busy, gone, or
refuses.

**The Worker in workerd** (`wrangler dev`, local D1), 12 steps: a proof
signed with a real posting key (dpixa) and verified with real secp256k1 by a
stand-in node, the test notification, cron runs with the clock moved in the
database, settings, a second account, a replaced subscription, the rate
limit.

**The chain node's side**, against api.pixagram.com and merlion.surf:
`database_api.verify_signatures` accepts a signature made as the app makes
it and refuses a wrong key, another text and a foreign account;
`bridge.account_notifications` gives the fields and types the rules read.

**The app**, built from source and served by that Worker, in Chrome 159 at
desktop and phone size (25 Dec 2026): logging in through the app's own
dialog with a stand-in account, the bell's invitation, *Turn on* (the
permission, the subscription made with the Worker's key, the proof signed by
the session's posting key, the row in D1), Settings → Notifications (the
slider, a category, the test), a cron push decrypted and handed to the real
service worker, which showed it and had the open app's bell recount, a tap
opening the bell over the page, a cold start from the notification's address,
off, on again, and logging out. Also: a second account on the same device
(its line in Settings, a push that says whose it is, a tap that switches to
it, with the app open and closed), a change of language carried to the
Worker and into the next push, *Turn off for all accounts*, a session that
vanished without a log-out, a browser that blocks notifications, and a Worker
without keys (no section, no invitation, no gear, one request). Ten steps at
each size and eight more, all passing on the build that is delivered.

Two things were stood in for, because the test machine cannot reach Google:
the browser's `subscribe()` (it handed out a subscription whose keys the
bench held) and the push service (it kept the encrypted messages; the bench
decrypted them like a browser and gave them to the service worker through
DevTools). The tap was a `notificationclick` event dispatched in the service
worker, which exercises everything but the browser's own focusing of the
window.

**Not tested:** a real push service (FCM, Mozilla, Apple, Microsoft) and a
real phone; Safari, on a Mac or as a Home Screen app on an iPhone, including
its declarative path; the deployed Worker, its D1 database and its
rate-limit binding; `pushsubscriptionchange` (browsers fire it rarely and on
their own); a session locked by a PIN (the proof is signed through the same
call as a vote's); the store apps. Before announcing it: switch it on on an
Android phone and on an iPhone's Home Screen app, and send the test.
