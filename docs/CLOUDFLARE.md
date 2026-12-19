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
| `/pixelart/@author/permlink` (artwork) | title, description, canonical, share preview, the picture as an `<img>`, description, place, tags, `SocialMediaPosting` + `ImageObject` data |
| `/portal-N/@author/permlink` (written post) | the same, with the Markdown body as HTML and `BlogPosting` data |
| `/@account` | name, about, counts, latest posts, `ProfilePage` data |
| `/trending/`, `/trending/tag` | the list as links |
| `/portal-N` | title, about, newest posts |
| `/_art/@author/permlink.webp` | the artwork's bytes, as stored on chain |
| `/_art/@author/permlink.large.png` | the same pixels enlarged by a whole factor to about 1200 px |
| `/sitemap.xml`, `/sitemaps/*` | every post, author and portal |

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

## What you need

1. **A Cloudflare account on the Workers Paid plan** (5 USD a month, 10 million
   Worker requests included; requests for static files are free). The Free
   plan allows 10 ms of CPU per request. Measured locally, rendering a long
   written post takes about 15 ms (17 kB of Markdown) and an enlarged PNG
   about 50 ms, so both would fail there.
2. **The pixagram.com zone on Cloudflare.** A Worker custom domain needs it.
   Today the nameservers are GoDaddy's (`ns29` / `ns30.domaincontrol.com`).
3. Node 22.13 or later.

## First deploy (preview address, the live site is untouched)

```sh
npm run build                       # or keep the client/ that is already there
node scripts/cf-assets.mjs          # assembles dist/ and dist-big/
cd worker
npm install
npm test
npx wrangler login
node ../scripts/cf-big-assets.mjs   # uploads dist-big/ to R2
npx wrangler deploy
```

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

1. **Commit a `package-lock.json` that matches `package.json`.** The one in
   the repository (commit `b43ba47`) does not, so `npm ci` stops at once. The
   one delivered with these files does. It was made with `npm install` on
   19 Dec 2026 and changes only what `package.json` asks for: seven versions
   (`@pixagram/dpixa` 1.5.4 → 1.6.0, `@pixagram/upscaler` 0.4.1 → 0.5.0,
   `smart-downscaler` 0.7.0 → 1.0.1, `probe-image-size`, `sanitize-html`,
   `svgo`, `baseline-browser-mapping`), two additions (`@pixagram/eve`,
   `@pixagram/vtracer`) and twenty entries nothing needs any more. A clean
   build from it, in a folder with the same path as yours, gave all 349 files
   of `client/` byte-identical to the committed build. If `package.json` has
   changed since that commit, run `npm install` yourself and commit the
   result instead.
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

1. Add `pixagram.com` to Cloudflare. **Check that every DNS record was
   imported**: `api`, the mail records (MX, SPF, DKIM), anything else. Leave
   `api` on "DNS only" so the API path does not change.
2. Change the nameservers at the registrar to the two Cloudflare gives you and
   wait for the zone to be active. The site is still served by GitHub Pages.
3. In Cloudflare DNS, delete the four apex `A` records (185.199.108–111.153)
   and the `www` CNAME. A custom domain cannot be created on a hostname that
   has a CNAME.
4. In `worker/wrangler.jsonc`, uncomment `routes`, then `npx wrangler deploy`.
   Cloudflare creates the DNS records and the certificates. Expect about a
   minute between steps 3 and 4 where the site does not answer: do it at a
   quiet hour.
5. Zone settings: turn on "Always Use HTTPS". Leave Rocket Loader and Email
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
- Logs: `npx wrangler tail`.

## Settings (`worker/wrangler.jsonc`, `vars`)

| Name | Default | Meaning |
|---|---|---|
| `SITE_ORIGIN` | `https://pixagram.com` | written into canonical URLs, previews and sitemaps |
| `API_NODES` | api.pixagram.com, pixarex.net, merlion.surf | tried in order |
| `API_TIMEOUT_MS` | `2500` | per node; a page gives up after 5 s in all |
| `IMAGE_PROXY_BASE` | the app's image proxy | `""` serves post images from their own address |
| `ART_UPSCALE` | `on` | `off`: pages use the original WebP (needed on the Free plan) |
| `INDEX_NSFW` | `off` | `on`: NSFW posts are rendered, listed and marked `rating: adult` |
| `SITEMAP_HEAD_PAGES` | `10` | pages of 20 new posts one Cron run reads |
| `SITEMAP_BACKFILL_PAGES` | `20` | pages of 20 older posts per run until the chain has been read once |

## Keeping it in step with the app

- `worker/src/routes.js` mirrors `PAGE_ROUTES`, `POST_URL_REGEX` and
  `splitMetaPath` of `src/js/utils/constants.js`. An address the app knows and
  this file does not is answered with the app and a 404 status.
- `worker/src/shell.js` relies on three things in `template.html`:
  `<title>` as a child of `<head>`, `<div id="app">`, and the `loaded` class
  the app sets on `<body>`.
- `scripts/cf-assets.mjs` lists what is published. A new top-level file or
  folder the app requests at run time must be added there. It also expects
  one line of the form `var V = "…";` in `service-worker.js` and stops with an
  error if it is not there.
- Stop `wrangler dev` before running `cf-assets.mjs`: it deletes and rebuilds
  `dist/`.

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

**The build**, on a clean Linux machine with Node 22, every step of the
`build` job in order: `npm ci`, the webpack build with `webpack.ci.js` (3 to 4
minutes on two cores, and the process exits), `cf-assets.mjs`, the Worker's
tests, the deploy dry run, the tar file. The built app was then served through
the Worker and loaded in Chrome: a first visit, the service worker installing
under the stamped version, and a return visit answered by the service worker.
This used the delivered `package-lock.json`. Built in a folder with the same
path as the committed build, all 349 files came out byte-identical to it; in
another folder, 335 did, the rest differing by that path.

**Not tested:** the workflow on GitHub itself (it passes `actionlint`), a
deploy to a real Cloudflare account, `cf-big-assets.mjs` against real R2 (its
commands were checked with a stand-in), the custom-domain cut-over, and
Google's own tools.
