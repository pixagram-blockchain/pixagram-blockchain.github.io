# pixagram.com on Cloudflare

This folder set (`worker/`, `scripts/cf-*.mjs`, `webpack.ci.js`,
`.github/workflows/cloudflare.yml`) moves the site from GitHub Pages to
Cloudflare Workers, makes posts, artworks, profiles, feeds and portals
readable by search engines, and builds the app on GitHub instead of by hand.

## Why Google does not index posts today

GitHub Pages answers every address that is not a file with HTTP **404** and
serves the app through `404.html`. Measured on 19 Dec 2026:

| Address | Status |
|---|---|
| `https://pixagram.com/` | 200 |
| `https://pixagram.com/trending/` | 404 |
| `https://pixagram.com/@primerz` | 404 |
| `https://pixagram.com/sitemap.xml` | 404 |

Google does not index a 404, whatever the page then draws with JavaScript.
On top of that every address carries the landing page's title, description
and canonical URL, and there is no sitemap.

## How it works

The webpack build is served as it is, by Workers static assets. A Worker runs
only for an address that is not a file. For a post, a profile, a feed or a
portal it reads the chain API, writes the answer into `index.html` and replies
200; the app then starts on top of it exactly as it does now.

| Address | What is written into the page |
|---|---|
| `/pixelart/@author/permlink` (artwork) | title, description, canonical, share preview, the picture as an `<img>`, description, size, AI used, license, place, tags, the comments, the author's posts before this one, `SocialMediaPosting` + `ImageObject` data |
| `/portal-N/@author/permlink` (written post) | the same, with the Markdown body as HTML and `BlogPosting` data |
| `/@account` | avatar, name, about, links, counts, latest posts, `ProfilePage` data |
| `/@account/nfts` | the NFTs the account created, up to 100, with their editions and the first twelve artworks, `CollectionPage` data. Not indexed while there are none |
| `/trending/`, `/trending/tag` | the list as links |
| `/portal-N` | title, about, newest posts |
| `/_art/@author/permlink.webp` | the artwork's bytes, as stored on chain |
| `/_art/@author/permlink.large.png` | the same pixels enlarged by a whole factor to about 1200 px |
| `/_avatar/@account.webp`, `.large.png` | an account's avatar, the same two ways |
| `/_og/<version>/@author/permlink.jpg`, `/_og/<version>/@account.jpg`, `/_og/<version>/nfts/@account.jpg` | the share image of a post, a profile or its NFTs tab, see "Search and sharing" |
| `/sitemap.xml`, `/sitemaps/*` | every post, author and portal, each artwork with its picture |
| `/<key>.txt` | the key behind the notices to search engines |

The same Worker sends the push notifications (`/_push/*` and its cron
trigger): see [PUSH.md](PUSH.md).

Rules it follows:

- **Everyone gets the same HTML.** There is no crawler detection.
- **A missing post is a real 404**, a deleted one a 410. If the chain API
  cannot be reached the answer is 503 with the app, so crawlers retry and
  visitors still get the app.
- **Not indexed:** NSFW posts (`INDEX_NSFW`), posts the API marks hidden or
  greyed, replies, personal feeds, wallet and follower tabs, the
  created / hot / promoted sorts (the same posts as trending in another order).
- **The app is not changed.** The content block is placed after
  `<div id="app">`, below the viewport. It stays in the document, because the
  app draws an artwork on a canvas and the `<img>` in the block is the address
  Google Images can index. When the app is up (`body.loaded`) the block is made
  `inert`. Without JavaScript the block is the page.
- **Pages are cached at the edge:** fresh for 2 to 5 minutes, then served from
  the kept copy for up to a day while a new one is rendered in the background.
  Only the first visitor of a page waits for the chain API.
- **Returning visitors are not affected:** their service worker answers
  navigations from its cached shell, as before.

## Search and sharing

### The share image (`worker/src/og/`)

Every artwork, written post and profile has an image of its own for link
previews: a JPEG of 1200 × 630, drawn by the Worker the first time it is asked
for.

| Page | What the image shows |
|---|---|
| Artwork | the whole picture, never cropped, on giant pixels of its own colours; title, author, tags |
| Written post | title, portal, author, reading time; the cover dissolves into pixels behind them. Without a cover, the rainbow of the landing page in giant pixels |
| Profile | avatar, name, about, numbers, and what the account published, on the cover picture of the profile if it has one, else on the rainbow |
| NFTs tab of a profile | avatar, name, and the latest NFTs the person created with the editions of each, on the same ground as the profile |

All of them carry the same two marks: the logo in filigree in the background,
engraved with fine rainbow waves, and at the bottom right the watermark, the
logo and PIXAGRAM.COM over the rainbow line. Neither touches the artwork.
Where a title runs over a light part of a cover, the pixels under it are
darkened until it can be read.

A profile is arranged by what there is to show:

| The account has | On the image |
|---|---|
| four artworks or more | the latest six in a row that runs off the image |
| one to three artworks | those, large, beside the name; whole unless very long or very tall |
| only written posts | the latest three, each title on its cover |
| nothing yet | the name, larger |

An account without an avatar has a tile in a colour of its own with its
initial, as in the app's hover card. The line at the bottom says how many
artworks (or posts) there are, how many followers from ten on, and since when
the account exists. The number of artworks comes from the post index and is
left out while that is still being filled. Hidden, deleted and NSFW posts are
not shown.

**A page has two pictures, on purpose.** The share image is in `og:image`, for
the networks and messengers. Google asks for previews without text or logo, so
it is given the plain artwork, cover or avatar: in the structured data
(`primaryImageOfPage`), in the sitemap and on the page. The share image then
carries `X-Robots-Tag: noindex`, so it does not compete with the artwork in
Google Images. The plain pictures are not watermarked.

**The address holds a version**, because networks keep a preview for as long as
its address stays the same. An edited title, or a new avatar, artwork or
follower on a profile, gives a new address; the old one redirects. After
changing the design in `card.js`, raise `DESIGN` in `address.js`: every image
gets a new address. `PROFILE_DESIGN` does the same for profiles only, `NFTS_DESIGN` for their
NFTs tabs.

**Fonts.** Titles are set in Industry, read from `src/fonts/industry`. For
characters it lacks (Chinese, Japanese, Korean, Thai, Cyrillic, Arabic…) the
Worker asks Google Fonts for a Noto font that holds only the characters of that
title; visitors' browsers are not involved. The renderer sets the scripts of
India, Burma and Cambodia wrong, so for a title in one of them the image says
"Pixel art by @author" or "A post by @author" instead. Emoji are left out of
the image. The title beside the preview is always the author's own.

**What it costs.** Measured with Node on twelve artworks and 24 profiles, one
image takes about 0.25 s of CPU (0.6 s at most), then the edge keeps it for 30
days. One that
lacks something, a cover whose host did not answer for example, is kept for an
hour. Sizes are 150 to 260 kB; over 295 kB an image is written again at a lower
quality, because messengers drop large previews.

NSFW, hidden and deleted posts have no image of their own: they show
`/og-image.jpg`, or nothing when deleted. `OG_CARDS: "off"` goes back to the
plain picture as preview.

### What search engines read on a page

- One connected description per page (JSON-LD, a single `@graph`): the page,
  its breadcrumb, the post with its author and comments, the picture with its
  license, creator and origin (`digitalSourceType`, when the author declared
  the AI used).
- The comments as text, for up to 60 of them. Hidden, deleted and NSFW ones are
  left out, and so are the pictures in them.
- "More pixel art by…" / "More from…": links to the posts the author published
  before. Without them an older post was only reachable through the sitemap.
- The language of the post, when it is clear: on the content block (`lang`), in
  the structured data, in `og:locale` and in the `Content-Language` header.
  About three posts in ten are not in English. `<html lang>` stays the app's.
- A description made of the author's own first paragraph. A very short one is
  completed with the author, the date and the tags.

### Telling search engines about new posts

The run that updates the post index every ten minutes also announces what it
found through [IndexNow](https://www.indexnow.org/documentation): new and
edited posts, and the profiles they appear on. Bing, Yandex, Naver, Seznam and
Yep take part. Google does not; it reads the sitemap, which now lists the
picture of every artwork.

Each notice carries a key that the engines look up at
`https://pixagram.com/<key>.txt`. The Worker makes that key on its first run
and keeps it in the database (`indexnow_key` in the table `state`), so there is
nothing to set up and nothing in the repository. Delete the row to get a new
one. `INDEXNOW: "off"` stops the notices.

## What you need

1. **A Cloudflare account on the Workers Paid plan** (5 USD a month, 10 million
   Worker requests included; requests for static files are free). The Free
   plan allows 10 ms of CPU per request. Measured locally, rendering a long
   written post takes about 15 ms (17 kB of Markdown), an enlarged PNG about
   50 ms and a share image about 250 ms, so all three would fail there.
2. **The pixagram.com zone on Cloudflare.** A Worker custom domain needs it.
   Today the nameservers are GoDaddy's (`ns29` / `ns30.domaincontrol.com`).
3. Node 22.13 or later.

## First deploy (preview address, the live site is untouched)

```sh
npm run build                       # or keep the client/ that is already there
node scripts/cf-assets.mjs          # must end with "dist/ is complete."
cd worker
npm install
npm test
npx wrangler login
node ../scripts/cf-big-assets.mjs   # uploads dist-big/ to R2
npx wrangler deploy
```

`cf-assets.mjs` is all or nothing. If something is missing it stops with an
error and leaves no `dist/` behind, and `wrangler deploy` then refuses to run.
Never deploy after an error from it: a `dist/` without `client/` publishes a
site whose app cannot start.

`wrangler deploy` creates the D1 database (`pixagram-seo`) on the first run and
writes its id into `wrangler.jsonc`: commit that change, so the GitHub
workflow deploys to the same database. (Automatic creation is a Wrangler beta
feature. If it does not happen, run `npx wrangler d1 create pixagram-seo` and
add the `database_id` it prints to `d1_databases`.) The tables are created by
the Worker itself. The Worker answers on
`https://pixagram-web.<your-subdomain>.workers.dev` and tells crawlers not to
index that address.

One file of the build is over the 25 MiB limit of static assets:
`client/7159377c07b0033df76a.wasm`, the ONNX runtime, 26,239,907 bytes against
26,214,400. `cf-assets.mjs` puts it in `dist-big/` instead of `dist/`,
`cf-big-assets.mjs` uploads that folder to the R2 bucket
`pixagram-big-assets`, and the Worker serves the file at the same address. The
scripts do this for any file over the limit, so nothing changes when its hash
does.

Check on the preview address:

```sh
curl -sI https://<preview>/pixelart/@author/permlink     # 200, x-pxg-render: post; body=yes
curl -sI https://<preview>/pixelart/@author/nope         # 404
curl -s  https://<preview>/sitemap.xml
```

and open a few pages in a browser: the app must look and behave as on the live
site.

## Building and deploying from GitHub

`.github/workflows/cloudflare.yml` has two jobs.

| Job | Runs on | Does |
|---|---|---|
| `build` | every push to `main`, every pull request, by hand | `npm ci`, the webpack build, `cf-assets.mjs`, the Worker's tests, a deploy dry run; keeps the result for 7 days |
| `deploy` | after `build`, for `main` only | uploads `dist-big/` to R2, `wrangler deploy` |

A pull request is built and tested but never deployed, and its job has no
access to the Cloudflare token. A push that only changes `*.md`, `docs/` or
`LICENSE` does not start the workflow.

**Before the first run:**

1. **Commit the delivered `package.json` and `package-lock.json` together.**
   `npm ci` installs exactly what the lockfile lists, so the lockfile decides
   what the build is made with. The delivered one holds the versions your
   committed `client/` was built with: a clean build from it, in a folder with
   the same path as yours, gave all 349 files byte-identical to the committed
   build. Do not replace it with a freshly generated one without building and
   checking the app: a fresh `npm install` on 19 Dec 2026 changed 249 packages
   and broke the build.
   **webpack is held at `~5.106.2` in `package.json`.** `html-webpack-plugin`
   4.5.2 requires `webpack/lib/LoaderTargetPlugin`, a file webpack removed in
   5.112.0; with a newer webpack the config fails to load
   (`Cannot find module 'webpack/lib/LoaderTargetPlugin'`). To lift the pin,
   upgrade `html-webpack-plugin` to version 5 first.
2. Add two repository secrets: `CLOUDFLARE_ACCOUNT_ID` and
   `CLOUDFLARE_API_TOKEN` (a token that can edit Workers scripts and routes,
   D1 and R2).
3. Do the first deploy by hand, as above, so the D1 database id is in
   `wrangler.jsonc` before the workflow deploys.

The deploy job uses a GitHub environment named `production` (created on the
first run). Add required reviewers to it under Settings → Environments if a
deployment should wait for an approval.

### What the build does differently from a build by hand

- **No bundle analyzer.** `webpack.config.js` adds `webpack-bundle-analyzer`,
  which starts a report server when the build ends and never exits.
  `webpack.ci.js` is the same config without that plugin; the workflow runs
  `npm run build -- --config webpack.ci.js`. Local builds are unchanged.
- **`index.html` is `template.html`.** The `index.html` and `404.html` at the
  repository root are copies GitHub Pages needed; they are no longer read.
- **The service worker's version is set for you.** The worker serves chunks
  cache-first and webpack reuses chunk names, so every deploy that changes a
  file must change `V` (until now a date typed by hand). `cf-assets.mjs`
  writes `V` into `dist/service-worker.js` from a hash of the published
  files. The build is reproducible (two builds of the same source in the same
  folder gave 349 identical files), so `V` changes when something a visitor
  loads has changed and stays the same otherwise. The committed
  `service-worker.js` is not modified. `--keep-sw-version` turns this off.
- **A few chunks carry the build folder's path.** webpack writes
  `import.meta.url` of `onnxruntime-web` as an absolute `file://` address, so
  the committed build contains the path of the folder it was built in
  (`/home/asaitama/Documents/…`). A build on GitHub carries the runner's path
  instead, always the same one. That is the only difference between a build
  there and a build on your machine: 10 to 14 of the 349 files, none when the
  folder path is the same.

Once Pages is switched off, `client/` no longer needs to be committed: add
`/client` to `.gitignore` and remove it from the repository.

The root `.gitignore` gains `/dist` and `/dist-big`.

## Cut-over

Do the steps in this order. Steps 4 and 5 are the only ones that change what
visitors get.

1. Add `pixagram.com` to Cloudflare. **Check that every DNS record was
   imported**: `api`, the mail records (MX, SPF, DMARC, the three
   `protonmail*._domainkey` CNAMEs), anything else. Leave `api` and the GitHub
   records on "DNS only".
2. **Remove DNSSEC at the registrar before changing nameservers.** The domain
   was signed by GoDaddy's nameservers, and the registry holds two DS records
   for it (key tags 22148 and 57874). Cloudflare's nameservers do not have
   those keys. If the DS records are still at the registry when the
   nameservers change, every resolver that validates DNSSEC (Google,
   Cloudflare, Quad9, most providers) answers SERVFAIL for the whole domain:
   site, `api` and mail. Delete both DS records in the domain's DNSSEC
   settings at GoDaddy, and wait a day (the DS records are cached for 24
   hours) before step 3.
3. Change the nameservers at the registrar to the two Cloudflare gives you and
   wait for the zone to be active. The site is still served by GitHub Pages.
   DNSSEC can be turned on again later, in Cloudflare (DNS → Settings), which
   gives you a new DS record to enter at GoDaddy.
4. Only when the Worker is deployed and checked on its workers.dev address:
   in Cloudflare DNS, delete the apex records that point to GitHub (four `A`,
   185.199.108–111.153, and four `AAAA`, 2606:50c0:8000–8003::153) and the
   `www` CNAME. A custom domain cannot be created on a hostname that has a
   CNAME, and the old apex records would compete with the ones Cloudflare
   creates.
5. In `worker/wrangler.jsonc`, uncomment `routes`, then `npx wrangler deploy`.
   These are **custom domains** (`"custom_domain": true`): Cloudflare creates
   the DNS records and the certificates itself. Do not add a Workers *route*
   (`pixagram.com/*`) by hand instead: a route only runs on a hostname that
   still has a proxied DNS record, so with the records of step 4 gone the name
   would stop resolving. Expect about a minute between steps 4 and 5 where the
   site does not answer: do it at a quiet hour.
6. Zone settings: turn on "Always Use HTTPS". Leave Rocket Loader and Email
   Address Obfuscation off (they rewrite HTML). Under Security → Bots, check
   what is blocked if you want link previews and AI search crawlers to read
   the pages.

To go back: comment `routes` out, deploy, and put the GitHub records back.
Keep Pages enabled until you are satisfied; then disable it and delete
`static.yml`, `CNAME` and `404.html`.

## After the cut-over

- Google Search Console: verify the domain, submit
  `https://pixagram.com/sitemap.xml`, and use URL Inspection on one artwork
  and one written post.
- Run the Rich Results Test on an artwork, a written post and a profile. The
  structured data follows Google's documented types (discussion forum posting,
  image metadata, profile page, article) but was not run through Google's own
  validator.
- The post index fills by itself, newest posts first: 400 older posts every
  10 minutes (2,400 an hour) until the first post of the chain is reached.
  Progress:
  `npx wrangler d1 execute pixagram-seo --remote --command "SELECT COUNT(*) FROM posts; SELECT * FROM state"`.
- The index of a site that was already running gets a column for the pictures
  by itself on the first run after the update. The posts it holds are then read
  once more, 400 every 10 minutes, newest first, to fill it; the sitemap stays
  complete meanwhile.
- Share images: `curl -s https://pixagram.com/pixelart/@author/permlink | grep -o 'https://pixagram.com/_og/[^"]*' | head -1`
  prints the address of one. Networks show a link they already know with the
  preview they kept; Facebook's Sharing Debugger and LinkedIn's Post Inspector
  fetch it again.
- Notices to search engines are logged as `[indexnow] {"sent":…}`. Bing
  Webmaster Tools lists what it received, once the site is added there.
- Logs: `npx wrangler tail`.

## Settings (`worker/wrangler.jsonc`, `vars`)

| Name | Default | Meaning |
|---|---|---|
| `SITE_ORIGIN` | `https://pixagram.com` | written into canonical URLs, previews and sitemaps |
| `API_NODES` | api.pixagram.com, pixarex.net, merlion.surf | tried in order; one that failed is asked last for a minute |
| `API_TIMEOUT_MS` | `2500` | per node; a page gives up after 5 s in all |
| `IMAGE_PROXY_BASE` | the app's image proxy | `""` serves post images from their own address, which the page then blocks (see "Cross-origin isolation") |
| `ART_UPSCALE` | `on` | `off`: pages use the original WebP (needed on the Free plan) |
| `OG_CARDS` | `on` | `off`: link previews show the plain picture instead of the branded image (needed on the Free plan) |
| `INDEXNOW` | `on` | `off`: new posts are not announced to Bing, Yandex and the others |
| `INDEX_NSFW` | `off` | `on`: NSFW posts are rendered, listed and marked `rating: adult` |
| `SITEMAP_HEAD_PAGES` | `10` | pages of 20 new posts one Cron run reads |
| `SITEMAP_BACKFILL_PAGES` | `20` | pages of 20 older posts per run until the chain has been read once |

The `VAPID_*` and `PUSH_*` settings are those of the push notifications:
[PUSH.md](PUSH.md), "Settings".

## Cross-origin isolation

Every page and every static file is served with

```
Cross-Origin-Opener-Policy: same-origin
Cross-Origin-Embedder-Policy: require-corp
```

That makes the page *cross-origin isolated*: `crossOriginIsolated` is `true`
and `SharedArrayBuffer` exists, which is what WebAssembly threads are built
on. The headers are set in two places that must agree,
`worker/public/_headers` (static files) and `worker/src/isolation.js` (what
the Worker answers itself), and the development server sends them as well
(`devServer.headers` in `webpack.config.js`). `worker/test/isolation.test.js`
fails when the three do not agree. The `<meta http-equiv>` form
`template.html` used to carry does nothing in any browser and was removed.

**What uses the threads: the upscaler's CPU renders.** xBRZ, CRT and hexagon
are rendered on the CPU by default (`mode` in Settings), and in GPU mode too
for CRT from 6x and hexagon from 8x. On an isolated page
`src/js/utils/upscale-threads.js` starts one worker,
`upscale-threads.worker.js`, which runs the package's threaded build
(`@pixagram/upscaler/wasm-threads`) on two to four threads that share one
memory. The pictures are byte for byte those of the single-threaded build.
What changes is where they are made:

- CRT and hexagon were rendered on the main thread, which stood still for the
  length of the render. They are now rendered in the worker.
- xBRZ was already rendered off the main thread, in `WasmXbrzPool`, whose
  workers each have a memory of their own and copy their rows in and out. The
  threaded build does that work in one shared memory.

Every render the worker does not take goes the way it went before
(`WasmXbrzPool` for xBRZ, the main thread for CRT and hexagon):

| When | What happens |
|---|---|
| The page is not isolated (Safari with the softer header, a browser without `SharedArrayBuffer`) | no worker; every render the old way |
| The worker's file or the threaded build does not load | off for that page, tried again on the next |
| The worker is still starting 2.5 seconds after it was asked for | the renders waiting for it go the old way; the worker is used once it is up |
| The start never answers (20 seconds) | off, and remembered on the device for a day (`pixa_upscale_threads_off` in `localStorage`), so the next visits do not wait |
| The worker dies or stops answering | the renders it held go the old way; the next render starts a new worker, once per page |
| No render for 30 seconds | the worker and its threads are ended; the next render starts them again (about a tenth of a second) |

To see what a page does, in the browser console:

```js
__PIXA_RENDER_POOL_STATS__().cpuThreads
// { supported: true, state: "running", threads: 3, renders: 15, failures: 0, lastError: "" }
```

`state` is `running`, `starting`, `idle` (ended for being idle, or not needed
yet), `off` or `unsupported`.

webpack emits the worker file and the threaded build by itself, from
`new Worker(new URL(…))`. One rule in `webpack.config.js` is there for it: the
script that starts the threads (wasm-bindgen-rayon) imports its own package
folder, which webpack cannot resolve.

**The ONNX models stay on one thread** (`numThreads: 1` in `utils/nsfw.js`,
`@pixagram/eve`, `@pixagram/toxicity`). Threads were measured and gained
nothing: in Chrome on two cores the picture classifier takes 5 to 7 ms a
picture with one thread and 4 to 8 ms with two, and the text classifier is
two to three times slower with two (7.8, 7.1 and 18.9 ms against 2.2, 4.0 and
9.0 ms for three lengths of text). Models this small spend more on handing
work to threads than they get back.

**The rule that comes with it.** An isolated page loads from another host only
what that host allows to be embedded:

| Loaded with | Needs |
|---|---|
| `<img>`, CSS `url()`, `<script>`, `<video>`, `fetch(…, { mode: "no-cors" })` | `Cross-Origin-Resource-Policy: cross-origin` on the response |
| `<iframe>` | that header, and an embedder policy on the framed document |
| `fetch()` and XHR with CORS, WebSocket | nothing more |

Anything else is blocked, and shows in the console as
`net::ERR_BLOCKED_BY_RESPONSE.NotSameOriginAfterDefaultedToSameOriginByCoep`.

Where the app stands (22 Dec 2026):

| What | How it passes |
|---|---|
| Pictures in posts and comments | through the image proxy, which sends the header: the sanitizer rewrites every `<img>` |
| The cover of a written post: on its card, behind the open article, in the favourites list | through the image proxy (`throughImageProxy`, `utils/api/image-proxy.js`). A post written with another front end gives its cover as an address on another host |
| A picture address from chain data in a CSS background | through the image proxy: `cssBackgroundImage` (`utils/safeUrl.js`) does it for every caller |
| Pictures in the post editor, uploads to Arweave included | shown through the image proxy; the post keeps the address its author gave (`utils/ImageNode.js`) |
| Pictures of the search service: results, suggestions, the originality check | asked for with CORS, which the service allows: `searchImage` (`components/search/searchApi.js`) puts `crossOrigin` on the `<img>` |
| Guide videos of Governance → Methods (Arweave gateway) | asked for with CORS, which the gateway allows: `crossOrigin` on the `<video>` |
| Artworks, profile pictures, profile covers | on chain (`data:`), or `/_art/…` on this site |
| Turnstile | its script and its frame both send the header |
| Cloudflare analytics beacon | sends the header |
| Chain API and the app's other services | CORS requests |
| Node latency probe (`utils/settings.js`) | a CORS `HEAD`. It was `no-cors`, which is blocked: every node read as unreachable |
| Google / Apple pop-up of the sign-up | the link between the pop-up and the page is cut, so the answer arrives over the `BroadcastChannel` (`signin-callback.html` sends both ways) |

The covers are the case to remember. Of the 147 latest written posts, 57 have
their cover on another host (10 hosts, among them pixtopia.net,
shape.pixtopia.net and files.peakd.com), and one of those hosts sends the
header. Loaded as they are, nearly all of these covers would show nothing.

Not covered: the picture of an account or a portal given as an `https://`
address on another host and shown as an avatar (an `<img>`). No account has
one (all 755 were read: 458 pictures and 181 covers, every one on chain). One
that did would show its placeholder in the avatars, and its picture wherever
it is a background.

So anything new the page loads from another host has to follow the rule:

- a picture whose address comes from the chain or from a user:
  `throughImageProxy(address)` in an `<img>`, `cssBackgroundImage(address)`
  in a style;
- a picture, a video or a sound from a host that sends
  `Access-Control-Allow-Origin`: `crossOrigin="anonymous"` on the element.
  The image proxy only carries pictures;
- a script or a frame: only from a host that sends the header;
- everything else: `fetch` with CORS.

`npm run dev` sends the two headers too (`devServer.headers` in
`webpack.config.js`), so what the live site would refuse is refused on the
developer's machine first.

To check a deployment: `crossOriginIsolated` in the browser console answers
`true`, and

```sh
curl -sI https://pixagram.com/ | grep -i cross-origin
```

prints both headers.

The softer value, `Cross-Origin-Embedder-Policy: credentialless`, lifts the
rule for images, scripts and `no-cors` requests (they are then sent without
the other host's cookies). Chrome, Edge and Firefox isolate the page with it.
Safari does not know the value and serves the page without isolation.

## Keeping it in step with the app

- `worker/public/_headers`, `worker/src/isolation.js` and `devServer.headers`
  in `webpack.config.js` carry the same two headers (see "Cross-origin
  isolation").
- `DEFAULT_IMAGE_PROXY` in `worker/src/index.js` and `DEFAULT_IMAGE_PROXY_BASE`
  in `src/js/utils/api/image-proxy.js` are the same address.
- `worker/src/routes.js` mirrors `PAGE_ROUTES`, `POST_URL_REGEX` and
  `splitMetaPath` of `src/js/utils/constants.js`. An address the app knows and
  this file does not is answered with the app and a 404 status.
- `worker/src/shell.js` relies on three things in `template.html`:
  `<title>` as a child of `<head>`, `<div id="app">`, and the `loaded` class
  the app sets on `<body>`.
- `worker/src/og/card.js` holds the logo of
  `src/images/manifest/icons/master-any.svg` and the watermark of
  `src/js/utils/watermark.js` as drawings of its own. When the brand changes,
  change them there too and raise `DESIGN` in `worker/src/og/address.js`.
- `scripts/cf-assets.mjs` lists what is published. A new top-level file or
  folder the app requests at run time must be added there. It also expects
  one line of the form `var V = "…";` in `service-worker.js` and stops with an
  error if it is not there.
- Stop `wrangler dev` before running `cf-assets.mjs`: it deletes and rebuilds
  `dist/`.
- The cron trigger fires every five minutes (`triggers` in
  `wrangler.jsonc`), for the push notifications. `scheduled()` in
  `worker/src/index.js` runs the post index on the runs that fall in the
  first half of each ten minutes, so it keeps its ten-minute rhythm: a
  trigger changed to another interval changes that too.

## What was tested, and what was not

**The Worker**, locally with `wrangler dev` (workerd), the real build and the
live chain API: status codes for every kind of address, the HTML and
structured data, the image files (the enlarged PNG is pixel-identical to a
nearest-neighbour enlargement), the sitemap and its sync, behaviour when the
API is down, serve-stale caching, and the app booting in headless Chrome on
post, profile, feed and portal pages at desktop and phone sizes with the same
layout as without the content block. Hostile titles, descriptions, Markdown
and profile fields were served through the real pipeline and loaded in
Chrome: nothing ran. 33 unit tests cover routing, rendering, images and the
sync.

**Search and sharing** (26 Dec 2026), with `wrangler dev` and the live chain
API. 224 pages taken at random (78 artworks, 78 written posts, 68 profiles):
the structured data parses, every node it refers to exists, the canonical
address is the page's own, the plain picture and the share image answer, and
the four posts that must not be indexed say so. A page takes about 0.3 s when
the cache does not have it yet, a share image about 0.6 s (one waited 4.9 s for
its cover's host). The images of a few dozen posts and profiles were looked at,
and those of the worst cases: white, striped and transparent pictures, very
long titles, titles in Thai, in Chinese and of nothing but emoji, covers that
no longer exist. The update of an existing post index was run on a table with
the old layout: the column is added, the older posts are read again, no address
is lost. In headless Chrome the app starts on an artwork, a written post and a
profile, at desktop and phone size, with the content block below the screen and
inert as before. The Worker has 192 unit tests; those for the share images draw
real ones, with the Worker's own renderer, encoder and fonts.

The images of profiles were redone the same evening. For all 537 authors in the
sitemap the page and its image answer, the image at the very address the page
names; the largest has 277 kB, and one takes about 1 s when it is not in the
cache. More than fifty were looked at: every kind of profile, light and busy
covers, long names, texts in Thai, Chinese and Japanese. The blockchain node
behind api.pixagram.com failed and then restarted during these tests. Pages and
images came from merlion.surf meanwhile, which is what the rule for failing
nodes is for (`worker/src/chain.js`): one that does not answer, or says that it
does not know the API because it is still starting, is passed over.

**The build**, on a clean Linux machine with Node 22, every step of the
`build` job in order: `npm ci`, the webpack build with `webpack.ci.js` (3 to 4
minutes on two cores, and the process exits), `cf-assets.mjs`, the Worker's
tests, the deploy dry run, the tar file. The built app was then served through
the Worker and loaded in Chrome: a first visit, the service worker installing
under the stamped version, and a return visit answered by the service worker.
This used the delivered `package-lock.json`. Built in a folder with the same
path as the committed build, all 349 files came out byte-identical to it; in
another folder, 335 did, the rest differing by that path.

**Cross-origin isolation** (22 Dec 2026), with the app built from source,
served by `wrangler dev` and loaded headless against the live chain API, in
Chrome 159, Firefox 155 and WebKit 26.6 (Playwright's build of Safari's
engine, on Linux). `crossOriginIsolated` is true and isolation refuses no
request on 73 pages in Chrome and in Firefox, and on 41 of them in WebKit: the
landing page, the feeds, all 29 portals, 15 written posts with their cover on
another host (every host found), an artwork, profiles, four searches, six
Governance tabs, and the Settings, sign-up, log-in, portals and team dialogs.
In all three, covers show on the cards and behind the article through the
image proxy, the search pictures load with one CORS request each, and a guide
video of Governance → Methods plays. Three covers do not show, with or without
isolation: their address is not a picture (a web page, a post, an expired
link). In Chrome, at desktop and phone sizes: a `SharedArrayBuffer` is shared
with a worker and written there, the node latencies show in Settings,
Turnstile gives a token on a test page with the same headers and Cloudflare's
test key, the answer of the sign-up pop-up arrives through a stand-in provider
on another site, and a browser profile that holds the previous build's service
worker updates by itself and is isolated after its one reload. The
development server, started with the repository's configuration (file
watching switched off, which the test machine could not provide), sends the
two headers and serves an isolated app that shows the same covers. Eleven unit
tests: four keep the three places that set the headers in step, seven hold
the rule for a picture address (`worker/test/image-proxy.test.js`).

**Threaded upscaler** (22 Dec 2026), on a machine with two cores, in the same
three browsers. The worker file the build ships was given 1074 renders (the
three renderers, 13 scales from 1x to 32x, 11 sizes from 1 × 1 to 512 × 512,
three kinds of picture) with 2, 3 and 4 threads: every output has the size
and the SHA-256 of the single-threaded build's, in each browser and across
the three. In the app, every CPU render of a feed goes through the worker in
all three browsers, with xBRZ, CRT and hexagon, and the canvases of a feed
are the same pixels as on a copy of the site served without the two headers
(Chrome: 18 of 18 with xBRZ, 37 of 37 with hexagon, 36 of 37 with CRT, the
last one an animation that also differs between two runs of the same copy).
The worker starts in 100 to 170 ms. Opening an artwork with the CRT renderer
kept the main thread still for 310 to 550 ms at a time; with the worker, for
80 to 230 ms. An artwork that needs no new render keeps it still for 140 to
190 ms, which is the dialog's own share. With hexagon the dialog's renders
are small and the change is within the noise.
The rows of the fallback table above were produced in Chrome through a
stand-in edge that strips the two headers, or withholds or delays one file:
the pictures were all rendered the old way, the first ones at most 2.5 seconds
late in the cases that wait, and the next visit did not wait. One row was not:
a worker that dies after it started is only covered by the unit tests. The
development server runs the worker too. Fifteen unit tests drive
`upscale-threads.js` against a stand-in worker, with the real waiting times
on a mocked clock.

**Not tested:** for search and sharing: a deploy, Google's Rich Results Test,
the preview tools of the networks, and a real IndexNow notice (none was sent;
the request was checked against a stand-in). For the first move to Cloudflare:
the workflow on GitHub itself (it passes `actionlint`), a deploy to a real
Cloudflare account, `cf-big-assets.mjs` against real R2 (its commands were
checked with a stand-in), the custom-domain cut-over, and Google's own tools.
For cross-origin isolation: Safari itself on a Mac or an
iPhone, what needs a signed-in account (the post editor, the favourites list,
the wallet: their pictures were changed by reading the code), the real Google
and Apple sign-in pages, and the deployed site. For the threaded upscaler:
Safari itself, a phone, and a machine with more than two cores (three and four
threads were only checked for identical output, not for speed).
