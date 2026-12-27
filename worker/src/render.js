// What each address says to a crawler: the <head> facts (title, description,
// canonical, share preview, structured data) and the page's content as plain
// HTML. shell.js writes the result into index.html.
//
// Everything here comes from the chain and is written by users, so every
// value goes through esc() (or micromark) before it reaches markup.

import { getDiscussion, getProfile, getAccount, getCommunity, listPosts, listCreatedNfts, olderPosts, isMissing } from "./chain.js";
import { describeArtwork, describeAvatar, shownPicture } from "./image.js";
import { renderMarkdown } from "./markdown.js";
import { coverOf, plainPicture } from "./cover.js";
import { commentTree, commentsHtml, commentsLd } from "./thread.js";
import { languageOf, declaredLanguage } from "./language.js";
import { ORG_ID, website, person, counter, webPage, breadcrumbs, graph } from "./structured.js";
import { postCardPath, profileCardPath, profileWorks, profileStats, portalOf, nftWorks, nftsCardPath } from "./og/address.js";
import { publishedBy } from "./sitemap.js";
import { createdNfts } from "./nfts.js";
import {
    esc, isoDate, humanDate, plainText, opening, truncate, parseMeta, cleanTags, line, profileOf, displayNameOf,
    readingMinutes, isDeleted, isNsfw, isArtworkBody, count, optional, COMMUNITY_RE,
} from "./util.js";

// How long the edge keeps a rendered page, in seconds.
const TTL = { post: 300, list: 120, profile: 300, community: 300, shell: 600, notFound: 60, gone: 3600 };

/** The site's own defaults; a page overrides what it knows better. */
function basePage(site, overrides) {
    return {
        status: 200,
        robots: "index, follow, max-image-preview:large",
        title: "Pixagram — Post. Vote. Comment. Earn. Repeat.",
        // For share previews, which name the site beside it; null: the title.
        socialTitle: null,
        description: "Any photo to pixel art in three clicks, free. Stored 100% on-chain — no broken links, no algorithm rationing your reach. Your work, permanently yours.",
        canonical: null,
        // Of the content, not of the app around it; null: not known.
        language: null,
        ogType: "website",
        twitterCard: "summary_large_image",
        image: { url: site.origin + "/og-image.jpg", type: "image/jpeg", width: 1200, height: 630, alt: "Pixagram — pixel art you own, 100% on-chain." },
        keywords: null,
        author: "Pixagram SA",
        extraMeta: [],
        jsonLd: [],
        body: null,
        ttl: TTL.shell,
        ...overrides,
    };
}

const shellOnly = (site, overrides) => basePage(site, { robots: "noindex, follow", ...overrides });

const notFoundPage = (site) =>
    shellOnly(site, { status: 404, title: "Not found | Pixagram", description: "This page does not exist on Pixagram.", ttl: TTL.notFound });

const gonePage = (site) =>
    shellOnly(site, { status: 410, title: "Deleted post | Pixagram", description: "This post was deleted by its author.", ttl: TTL.gone });

const nav = (links) =>
    `<nav aria-label="Pixagram">${links.map(([href, label]) => `<a href="${esc(href)}">${esc(label)}</a>`).join(" · ")}</nav>`;

/** Where the page is in the site, from the top down; the last step is the page itself. */
const trailHtml = (trail) =>
    `<nav aria-label="Breadcrumb">${trail.map(([name, path], i) => (i < trail.length - 1 ? `<a href="${esc(path)}">${esc(name)}</a>` : esc(name))).join(" › ")}</nav>`;

const wrap = (kind, inner, language = null) =>
    `<main id="pxg-ssr" data-kind="${kind}"${language ? ` lang="${esc(language)}"` : ""}>${inner}</main>`;

/** The branded share image (og/), or null where they are switched off (OG_CARDS). */
const card = (site, path, alt) =>
    (site.cards === false ? null : { url: site.origin + path, type: "image/jpeg", width: 1200, height: 630, alt });

/** Slack and others print these two pairs under a preview. */
const labels = (first, second) => [
    ["name", "twitter:label1", first[0]], ["name", "twitter:data1", first[1]],
    ["name", "twitter:label2", second[0]], ["name", "twitter:data2", second[1]],
];

// ── Posts ────────────────────────────────────────────────────────────────

async function postPage(env, site, route) {
    let discussion, older, profile;
    try {
        [discussion, older, profile] = await Promise.all([
            // The post and its comments; the other two are for good measure.
            getDiscussion(env, route.author, route.permlink),
            optional(olderPosts(env, route.author, route.permlink), []),
            optional(getProfile(env, route.author), null),
        ]);
    } catch (error) {
        if (isMissing(error)) return notFoundPage(site);
        throw error;
    }
    const post = discussion && discussion[`${route.author}/${route.permlink}`];
    if (!post || !post.author || !post.permlink) return notFoundPage(site);

    const meta = parseMeta(post.json_metadata);
    if (isDeleted(post, meta)) return gonePage(site);

    const author = post.author;
    const category = String(post.category || route.tag);
    const url = `${site.origin}/${category}/@${author}/${post.permlink}`;

    // A reply has an address too; the thread it belongs to is the page worth
    // indexing, so a reply only gets the app.
    if (post.depth > 0) {
        return shellOnly(site, { canonical: url, title: `Comment by @${author} | Pixagram`, ttl: TTL.post });
    }

    const stats = post.stats || {};
    const hidden = stats.gray === true || stats.hide === true;
    const nsfw = isNsfw(post, meta);
    if (hidden || (nsfw && !site.indexNsfw)) {
        return shellOnly(site, {
            canonical: url,
            robots: "noindex, nofollow",
            title: `${nsfw ? "Sensitive content" : "Post"} by @${author} | Pixagram`,
            extraMeta: nsfw ? [["name", "rating", "adult"]] : [],
            ttl: TTL.post,
        });
    }

    const name = displayNameOf(profile && profile.metadata && profile.metadata.profile, author);
    const tree = commentTree(discussion, post);
    const about = {
        post, meta, url, category, nsfw, tree, author, name,
        who: name ? `${name} (@${author})` : `@${author}`,
        community: COMMUNITY_RE.test(category) ? category : "",
        communityTitle: portalOf(post),
        tags: cleanTags(meta, category).filter((t) => !COMMUNITY_RE.test(t)),
        published: isoDate(post.created),
        modified: isoDate(post.updated) || isoDate(post.created),
        votes: Number(stats.total_votes) || (Array.isArray(post.active_votes) ? post.active_votes.length : 0),
        comments: Number(post.children) || 0,
        others: listItems(site, older),
    };
    return isArtworkBody(post.body) ? artworkPage(env, site, about) : writtenPage(site, about);
}

const markdownOptions = (site) => ({ imageProxy: site.imageProxy, siteOrigin: site.origin });

/** "By Alice (@alice) · Dec 18, 2026 · in Discussions" */
const byline = (a) =>
    `<p>By <a href="/@${esc(a.author)}" rel="author">${esc(a.who)}</a>` +
    (a.published ? ` · <time datetime="${esc(a.published)}">${esc(humanDate(a.post.created))}</time>` : "") +
    (a.community ? ` · in <a href="/${esc(a.community)}">${esc(a.communityTitle)}</a>` : "") + `</p>`;

const tagLine = (tags) =>
    (tags.length ? `<p>Tags: ${tags.map((t) => `<a href="/trending/${esc(t)}" rel="tag">#${esc(t)}</a>`).join(" ")}</p>` : "");

const statLine = (a) => `<p>${esc(count(a.votes, "vote", "votes"))} · ${esc(count(a.comments, "comment", "comments"))}</p>`;

/**
 * What follows a post: its comments, and what its author published before.
 * The second list is how every post is linked from another page: a profile
 * lists the latest twenty, and from there each post leads to older ones.
 */
const afterPost = (site, a, heading) =>
    (a.tree.length ? `<section><h2>Comments</h2>${commentsHtml(a.tree, markdownOptions(site))}</section>` : "") +
    (a.others.length ? `<section><h2>${esc(heading)}</h2>${listHtml(a.others, { byline: false })}</section>` : "");

/** What the structured data says of any post, artwork or text. */
const postingLd = (site, a) => ({
    "@id": a.url + "#post",
    url: a.url,
    mainEntityOfPage: { "@id": a.url },
    ...(a.published ? { datePublished: a.published } : {}),
    ...(a.modified ? { dateModified: a.modified } : {}),
    author: person(site, a.author, a.name),
    ...(a.tags.length ? { keywords: a.tags.join(", ") } : {}),
    commentCount: a.comments,
    interactionStatistic: [counter("LikeAction", a.votes), counter("CommentAction", a.comments)],
    ...(a.tree.length ? { comment: commentsLd(a.tree, site, a.category) } : {}),
    publisher: { "@id": ORG_ID },
});

const articleMeta = (site, a) => [
    ["property", "article:author", `${site.origin}/@${a.author}`],
    ...(a.published ? [["property", "article:published_time", a.published]] : []),
    ...(a.modified ? [["property", "article:modified_time", a.modified]] : []),
    ...a.tags.slice(0, 8).map((t) => ["property", "article:tag", t]),
    ...(a.nsfw ? [["name", "rating", "adult"]] : []),
];

/** A description for search results: the author's words, completed with the facts when they are few. */
const described = (words, facts) =>
    truncate(words.length >= 110 ? words : `${words}${/[.!?…。]$/.test(words) ? "" : "."} ${facts}`, 200);

const dated = (a) => (a.published ? `, ${humanDate(a.post.created)}` : "");

/** From the site to the post: its portal, or its first tag. */
const postTrail = (site, a, title) => [
    ["Pixagram", "/"],
    a.community ? [a.communityTitle, "/" + a.community] : a.tags.length ? ["#" + a.tags[0], "/trending/" + a.tags[0]] : ["Trending pixel art", "/trending/"],
    [title, a.url.slice(site.origin.length)],
];

// ── An artwork ───────────────────────────────────────────────────────────

const FORMATS = { webp: "WebP", png: "PNG", gif: "GIF", jpg: "JPEG", avif: "AVIF" };

/** The terms an artwork was published under, in a sentence: { text, open }, or null. `open`: a license, not a reservation. */
function licenseOf(meta) {
    const license = meta.license && typeof meta.license === "object" ? meta.license : {};
    if (license.type === "ALL_RIGHTS_RESERVED") return { text: "All rights reserved.", open: false };
    if (license.type !== "PIXA_LICENSE") return null;
    // The rights of a visitor (src/js/utils/pixa_license.js): what a person
    // who finds the picture in a search may do with it.
    const rights = (license.rightsConfiguration && license.rightsConfiguration.visitorRights) || {};
    const may = [], mayNot = [];
    if (rights["share-without-attribution"] === true) may.push("share the artwork");
    else (rights["share-with-attribution"] === true ? may : mayNot).push("share the artwork with credit to the artist");
    if ("modify-and-share" in rights) (rights["modify-and-share"] === true ? may : mayNot).push("modify it");
    if ("ai-training" in rights) (rights["ai-training"] === true ? may : mayNot).push("use it to train AI");
    const list = (items) => items.join(", ").replace(/, ([^,]*)$/, " and $1");
    return {
        text: ["PIXA NFT License 1.0.", may.length ? `Visitors may ${list(may)}.` : "", mayNot.length ? `They may not ${list(mayNot)}.` : ""].filter(Boolean).join(" "),
        open: true,
    };
}

/**
 * How the picture was made, as its author declared it (json_metadata.oc and
 * .ai, src/js/utils/ai_provenance.js), and the IPTC term for it. An AI label
 * names the technology, as the app's does.
 */
function originOf(meta) {
    const oc = meta.oc === true || meta.oc === "true" || meta.oc === 1 ? true
        : meta.oc === false || meta.oc === "false" || meta.oc === 0 ? false : null;
    const ai = truncate(line(meta.ai), 256);
    return {
        original: oc, ai,
        source: ai ? `https://schema.org/${oc ? "CompositeWithTrainedAlgorithmicMedia" : "TrainedAlgorithmicMedia"}DigitalSource` : null,
    };
}

function placeOf(meta) {
    const place = meta.place && typeof meta.place === "object" ? meta.place : {};
    return line(place.name) ? [line(place.name), line(place.region)].filter(Boolean).join(", ") : "";
}

function artworkPage(env, site, a) {
    const { post, meta, url } = a;
    const art = describeArtwork(post, env);
    // A body that says it is a picture but is not one: a broken artwork.
    if (!art) return shellOnly(site, { canonical: url, title: `Post by @${a.author} | Pixagram`, ttl: TTL.post });

    const title = line(post.title) || `Pixel art by @${a.author}`;
    const words = typeof meta.description === "string" ? meta.description : "";
    const text = plainText(words);
    const language = languageOf(`${line(post.title)}. ${text}`);
    const hashtags = a.tags.filter((t) => t !== "pixelart").slice(0, 4).map((t) => "#" + t).join(" ");
    const description = described(text || title, `Pixel art by ${a.who}${dated(a)}, on Pixagram${hashtags ? `: ${hashtags}` : "."}`);
    const alt = `${title} — pixel art by @${a.author}`;
    const shown = shownPicture(art);
    const license = licenseOf(meta);
    const origin = originOf(meta);
    const place = placeOf(meta);
    const trail = postTrail(site, a, title);

    const facts = [
        `Size: ${art.width} × ${art.height} pixels`,
        `File: ${FORMATS[art.ext]}, ${(art.bytes.length / 1000).toFixed(1)} kB, stored whole on the Pixa blockchain`,
        origin.original === null ? "" : origin.original ? "Original content" : "Not original content",
        origin.ai ? `AI used: ${origin.ai}` : "",
        place ? `Place: ${place}` : "",
    ].filter(Boolean).map((fact) => `<li>${esc(fact)}</li>`).join("") +
        (license ? `<li id="license">License: ${esc(license.text)}</li>` : "");

    const body = wrap("artwork",
        trailHtml(trail) +
        `<article><header><h1>${esc(title)}</h1>${byline(a)}</header>` +
        `<figure><img src="${esc(shown.path)}" width="${shown.width}" height="${shown.height}" alt="${esc(alt)}" loading="lazy" decoding="async" fetchpriority="low">` +
        `<figcaption>${esc(alt)}</figcaption></figure>` +
        (words.trim() ? `<div>${renderMarkdown(words, markdownOptions(site)).html}</div>` : "") +
        `<ul>${facts}</ul>${tagLine(a.tags)}${statLine(a)}</article>` +
        afterPost(site, a, `More pixel art by ${a.name || "@" + a.author}`) +
        nav([["/", "Pixagram"], ["/trending/", "Trending pixel art"], [`/@${a.author}`, `More from @${a.author}`]]), language);

    const year = a.published ? a.published.slice(0, 4) : "";
    const picture = {
        "@type": "ImageObject",
        "@id": url + "#image",
        contentUrl: site.origin + shown.path,
        url: site.origin + shown.path,
        name: title,
        caption: text ? truncate(text, 300) : alt,
        width: shown.width, height: shown.height,
        encodingFormat: art.large ? "image/png" : art.mime,
        ...(a.published ? { uploadDate: a.published } : {}),
        creator: person(site, a.author, a.name),
        creditText: `${a.who} on Pixagram`,
        ...(license && origin.original !== false ? { copyrightNotice: `© ${year} ${a.who}`.replace("©  ", "© ") } : {}),
        // Both lead to the terms on this page: Google Images shows them.
        ...(license && license.open ? { license: url + "#license", acquireLicensePage: url } : {}),
        ...(origin.source ? { digitalSourceType: origin.source } : {}),
        ...(place ? { contentLocation: { "@type": "Place", name: place } } : {}),
        representativeOfPage: true,
    };
    const posting = {
        "@type": "SocialMediaPosting",
        ...postingLd(site, a),
        ...(line(post.title) ? { headline: truncate(title, 110) } : {}),
        ...(text ? { text: truncate(text, 5000) } : {}),
        ...(language ? { inLanguage: language } : {}),
        image: { "@id": url + "#image" },
    };

    const social = `${truncate(title, 70)} — pixel art by @${a.author}`;
    return basePage(site, {
        title: `${social} | Pixagram`,
        socialTitle: social,
        description,
        canonical: url,
        language,
        ogType: "article",
        image: card(site, postCardPath(post), alt)
            || { url: site.origin + shown.path, type: art.large ? "image/png" : art.mime, width: shown.width, height: shown.height, alt },
        keywords: a.tags.join(", ") || null,
        author: a.who,
        extraMeta: [...articleMeta(site, a), ...labels(["Artist", a.who], ["Artwork", `${art.width} × ${art.height} pixels, on chain`])],
        jsonLd: [graph(
            webPage(site, {
                url, name: title, description, language, image: { "@id": url + "#image" }, main: { "@id": url + "#post" },
                crumbs: true, published: a.published, modified: a.modified,
            }),
            posting, picture, breadcrumbs(site, url, trail), website(site))],
        body,
        ttl: TTL.post,
    });
}

// ── A written post ───────────────────────────────────────────────────────

function writtenPage(site, a) {
    const { post, meta, url } = a;
    const title = line(post.title) || `Post by @${a.author}`;
    const rendered = renderMarkdown(post.body, markdownOptions(site));
    const text = plainText(post.body);
    const language = declaredLanguage(meta.language) || languageOf(`${line(post.title)}. ${text}`);
    const summary = plainText(typeof meta.description === "string" ? meta.description : "") || opening(post.body);
    const description = described(summary || title, `By ${a.who}${a.communityTitle ? ` in ${a.communityTitle}` : ""}${dated(a)}, on Pixagram.`);
    const minutes = readingMinutes(text);
    const trail = postTrail(site, a, title);

    const plain = plainPicture(coverOf(meta, rendered.firstImage), rendered.firstImage);
    const plainUrl = plain && site.imageProxy ? site.imageProxy + encodeURIComponent(plain) : plain;
    const share = card(site, postCardPath(post), `${title} — ${a.who} on Pixagram`);
    // The picture structured data names has to be on the page.
    const figure = plainUrl && !rendered.html.includes(`src="${esc(plainUrl)}"`)
        ? `<figure><img src="${esc(plainUrl)}" alt="${esc(title)}" loading="lazy" decoding="async"></figure>` : "";

    const body = wrap("post",
        trailHtml(trail) +
        `<article><header><h1>${esc(title)}</h1>${byline(a)}</header>` +
        `${figure}<div>${rendered.html}</div>${tagLine(a.tags)}${statLine(a)}</article>` +
        afterPost(site, a, `More from ${a.name || "@" + a.author}`) +
        nav([
            ["/", "Pixagram"],
            ...(a.community ? [[`/${a.community}`, a.communityTitle]] : [["/trending/", "Trending pixel art"]]),
            [`/@${a.author}`, `More from @${a.author}`],
        ]), language);

    const picture = plainUrl || (share && share.url);
    const posting = {
        "@type": "BlogPosting",
        ...postingLd(site, a),
        headline: truncate(title, 110),
        description,
        ...(picture ? { image: [picture] } : {}),
        ...(a.communityTitle ? { articleSection: a.communityTitle } : {}),
        ...(language ? { inLanguage: language } : {}),
        wordCount: text ? text.split(/\s+/).length : 0,
        timeRequired: `PT${minutes}M`,
    };

    return basePage(site, {
        title: `${truncate(title, 80)} — @${a.author} | Pixagram`,
        socialTitle: truncate(title, 110),
        description,
        canonical: url,
        language,
        ogType: "article",
        ...(share ? { image: share } : plainUrl ? { image: { url: plainUrl, width: 0, height: 0, alt: title } } : { twitterCard: "summary" }),
        keywords: a.tags.join(", ") || null,
        author: a.who,
        extraMeta: [
            ...articleMeta(site, a),
            ...(a.communityTitle ? [["property", "article:section", a.communityTitle]] : []),
            ...labels(["Written by", a.who], ["Reading time", `${minutes} min`]),
        ],
        jsonLd: [graph(
            webPage(site, {
                url, name: title, description, language, image: picture, main: { "@id": url + "#post" },
                crumbs: true, published: a.published, modified: a.modified,
            }),
            posting, breadcrumbs(site, url, trail), website(site))],
        body,
        ttl: TTL.post,
    });
}

// ── Lists (feeds, portals, a profile's posts) ────────────────────────────

/** Raw condenser posts → the ones a list page shows, with what it prints. */
function listItems(site, posts) {
    const items = [];
    for (const post of posts) {
        if (!post || post.depth > 0 || !post.author || !post.permlink) continue;
        const meta = parseMeta(post.json_metadata);
        if (isDeleted(post, meta)) continue;
        if (isNsfw(post, meta) && !site.indexNsfw) continue;
        const artwork = isArtworkBody(post.body);
        const category = String(post.category || "");
        if (!/^[a-z0-9\-]+$/.test(category)) continue;
        const snippetSource = artwork ? (typeof meta.description === "string" ? meta.description : "") : post.body;
        items.push({
            path: `/${category}/@${post.author}/${post.permlink}`,
            author: post.author,
            title: line(post.title) || (artwork ? `Pixel art by @${post.author}` : `Post by @${post.author}`),
            snippet: truncate(plainText(snippetSource), 160),
            date: post.created,
            post, artwork,
        });
    }
    return items;
}

function listHtml(items, { byline: named = true } = {}) {
    if (!items.length) return "";
    return `<ol>${items.map((it) =>
        `<li><a href="${esc(it.path)}">${esc(it.title)}</a>` + (named ? ` by <a href="/@${esc(it.author)}">@${esc(it.author)}</a>` : "") +
        (it.snippet ? ` — ${esc(it.snippet)}` : "") + `</li>`).join("")}</ol>`;
}

const itemListLd = (site, items) => (items.length ? {
    mainEntity: {
        "@type": "ItemList",
        itemListElement: items.map((it, i) => ({ "@type": "ListItem", position: i + 1, url: site.origin + it.path, name: it.title })),
    },
} : {});

const SORT_WORDS = {
    trending: { adjective: "Trending", about: "trending right now" },
    hot: { adjective: "Hot", about: "getting the most attention right now" },
    created: { adjective: "New", about: "published most recently" },
    promoted: { adjective: "Promoted", about: "promoted by their authors" },
};

async function feedPage(env, site, route) {
    const posts = await listPosts(env, route.sort, route.tag, { truncate: 240 });
    const items = listItems(site, posts);
    const words = SORT_WORDS[route.sort] || SORT_WORDS.trending;
    const url = site.origin + route.canonical;
    const heading = route.tag ? `${words.adjective} pixel art tagged #${route.tag}` : `${words.adjective} pixel art`;
    const description = route.tag
        ? `Pixel art and posts tagged #${route.tag} on Pixagram, ${words.about}. Every artwork is stored 100% on-chain.`
        : `The pixel art ${words.about} on Pixagram. Every artwork is stored 100% on-chain and voted on by the community.`;

    const body = wrap("feed",
        `<h1>${esc(heading)}</h1><p>${esc(description)}</p>${listHtml(items)}` +
        nav([["/", "Pixagram"], ["/trending/", "Trending"], ["/created/", "New"], ["/hot/", "Hot"]]));

    // One list per tag is worth indexing; the other sorts are the same posts
    // in another order.
    const indexable = route.sort === "trending" && items.length > 0;
    return basePage(site, {
        robots: indexable ? "index, follow, max-image-preview:large" : "noindex, follow",
        title: `${route.tag ? `#${route.tag} — ${words.adjective.toLowerCase()} pixel art` : `${words.adjective} pixel art`} | Pixagram`,
        description,
        canonical: url,
        keywords: route.tag || null,
        jsonLd: [{ "@context": "https://schema.org", "@type": "CollectionPage", url, name: heading, description, ...itemListLd(site, items), publisher: { "@id": ORG_ID } }],
        body,
        ttl: TTL.list,
    });
}

async function communityPage(env, site, route) {
    let community, posts;
    try {
        [community, posts] = await Promise.all([
            getCommunity(env, route.name),
            // Without a sort in the address the list is the newest posts:
            // "trending" only holds posts still in their payout window, and a
            // quiet portal would look empty.
            listPosts(env, route.sort || "created", route.name, { truncate: 240 }).catch(() => []),
        ]);
    } catch (error) {
        if (isMissing(error)) return notFoundPage(site);
        throw error;
    }
    if (!community || !community.name) return notFoundPage(site);

    const title = String(community.title || community.name).trim();
    const about = plainText(community.about || "");
    const url = site.origin + route.canonical;
    const items = listItems(site, posts);
    const description = about
        ? truncate(`${title}: ${about}`, 200)
        : `${title} — a portal on Pixagram, the on-chain social network for pixel art.`;
    const long = typeof community.description === "string" && community.description.trim()
        ? `<div>${renderMarkdown(community.description, { imageProxy: site.imageProxy, siteOrigin: site.origin }).html}</div>`
        : "";

    const body = wrap("community",
        `<h1>${esc(title)}</h1>` + (about ? `<p>${esc(about)}</p>` : "") + long +
        `<p>${esc(count(community.subscribers, "subscriber", "subscribers"))}</p>` +
        (items.length ? `<h2>Posts</h2>${listHtml(items)}` : "") +
        nav([["/", "Pixagram"], ["/trending/", "Trending pixel art"]]));

    const sensitive = community.is_nsfw === true && !site.indexNsfw;
    const indexable = !route.editor && !sensitive;
    return basePage(site, {
        robots: indexable ? "index, follow, max-image-preview:large" : "noindex, follow",
        title: `${truncate(title, 70)} — portal | Pixagram`,
        description,
        canonical: url,
        jsonLd: [{ "@context": "https://schema.org", "@type": "CollectionPage", url, name: title, description, ...itemListLd(site, items), publisher: { "@id": ORG_ID } }],
        body: sensitive ? null : body,
        ttl: TTL.community,
    });
}

const INDEXED_PROFILE_TABS = new Set(["", "posts"]);

/** The https addresses a profile names as its own: its website, then its links. */
function ownLinks(profile) {
    const out = [];
    const add = (value, label) => {
        const address = line(value);
        if (/^https?:\/\/[^\s"'<>]+$/i.test(address) && !out.some((link) => link.address === address)) out.push({ address, label: line(label) || address });
    };
    add(profile.website, "");
    if (Array.isArray(profile.links)) profile.links.slice(0, 12).forEach((link) => link && add(link.value, link.name));
    return out;
}

async function profilePage(env, site, route) {
    // The same account with its avatar, which the summary leaves out.
    const whole = getAccount(env, route.account);
    let [summary, stored, posts, index, minted] = await Promise.all([
        getProfile(env, route.account).catch((error) => { if (isMissing(error)) return null; throw error; }),
        optional(whole, null, 2500),
        listPosts(env, "blog", route.account, { truncate: 240 }).catch(() => []),
        optional(publishedBy(env, route.account), null, 1000),
        // Only how many: they have a page of their own, linked from this one.
        optional(listCreatedNfts(env, route.account, 1), null, 1000),
    ]);
    if (!summary || !summary.name) {
        // The accounts the chain began with (@pixa.team) are not in the
        // node's social index, which has the summaries. They have a page too.
        stored = stored || await whole;
        if (!stored) return notFoundPage(site);
        summary = { name: stored.name, created: stored.created, post_count: stored.post_count };
    }

    const account = summary.name;
    const info = stored ? profileOf(stored) : (summary.metadata && summary.metadata.profile) || {};
    const displayName = displayNameOf(info, account);
    const name = displayName || "@" + account;
    const who = displayName ? `${displayName} (@${account})` : `@${account}`;
    const about = plainText(typeof info.about === "string" ? info.about : "");
    const location = line(info.location);
    const links = ownLinks(info);
    const followers = Number(summary.stats && summary.stats.followers) || 0;
    const following = Number(summary.stats && summary.stats.following) || 0;
    const written = Number(summary.post_count) || 0; // the chain counts comments too
    const url = site.origin + route.canonical;
    const items = listItems(site, posts);
    const own = items.filter((it) => it.author === account);
    const works = profileWorks(posts, account, index);
    const nfts = Number(minted && minted.total) || 0;
    const language = languageOf([about, ...own.slice(0, 8).map((it) => `${it.title}. ${it.snippet}`)].join(" "));
    const avatar = describeAvatar(account, info, env);
    const picture = avatar ? shownPicture(avatar) : null;
    const trail = [["Pixagram", "/"], [who, route.canonical]];

    // The latest titles make the description of a short profile its own.
    const latest = own.slice(0, 3).map((it) => `“${truncate(it.title, 40)}”`).join(", ");
    const intro = about ? `${who} on Pixagram: ${about}` : `Pixel art and posts by ${who} on Pixagram`;
    const description = truncate(intro.length < 130 && latest
        ? `${intro}${/[.!?…。]$/.test(intro) ? "" : "."} Latest: ${latest}.` : intro, 200);

    const body = wrap("profile",
        trailHtml(trail) +
        (picture ? `<img src="${esc(picture.path)}" width="${avatar.width}" height="${avatar.height}" alt="${esc(`Avatar of ${who}`)}" loading="lazy" decoding="async" fetchpriority="low">` : "") +
        `<h1>${esc(who)}</h1>` +
        (about ? `<p>${esc(about)}</p>` : "") +
        (location ? `<p>Location: ${esc(location)}</p>` : "") +
        (links.length ? `<p>Links: ${links.map((link) => `<a href="${esc(link.address)}" rel="nofollow ugc noopener">${esc(link.label)}</a>`).join(" · ")}</p>` : "") +
        `<p>${works.total && works.total.artworks ? `${esc(count(works.total.artworks, "artwork", "artworks"))} · ` : ""}${esc(count(followers, "follower", "followers"))} · ${esc(count(following, "following", "following"))} · ${esc(count(written, "post or comment", "posts and comments"))}` +
        (summary.created ? ` · joined <time datetime="${esc(isoDate(summary.created))}">${esc(humanDate(summary.created))}</time>` : "") + `</p>` +
        (nfts ? `<p><a href="/@${esc(account)}/nfts">${esc(count(nfts, "NFT", "NFTs"))} created by ${esc(name)}</a></p>` : "") +
        (items.length ? `<h2>Latest posts</h2>${listHtml(items)}` : "") +
        nav([["/", "Pixagram"], ["/trending/", "Trending pixel art"]]), language);

    const image = picture ? {
        "@type": "ImageObject", "@id": url + "#avatar", contentUrl: site.origin + picture.path, url: site.origin + picture.path,
        width: picture.width, height: picture.height, caption: `Avatar of ${who}`,
    } : null;
    const stats = profileStats(works, { followers, created: (stored || summary).created });
    const share = card(site, profileCardPath(account, info, works, stats),
        [`${who} on Pixagram`, ...stats.filter((fact) => !fact.startsWith("On Pixagram"))].join(" · "));
    const created = isoDate(summary.created);
    const page = webPage(site, {
        type: "ProfilePage", url, name: who, description, language, crumbs: true,
        image: image ? { "@id": url + "#avatar" } : share && share.url,
        main: {
            ...person(site, account, displayName),
            identifier: account,
            ...(about ? { description: truncate(about, 500) } : {}),
            ...(image ? { image: { "@id": url + "#avatar" } } : {}),
            ...(location ? { homeLocation: { "@type": "Place", name: location } } : {}),
            ...(links.length ? { sameAs: links.map((link) => link.address) } : {}),
            interactionStatistic: [counter("FollowAction", followers)],
            agentInteractionStatistic: counter("WriteAction", written),
        },
        ...(created ? { dateCreated: created } : {}),
        // What the person published, each as its own page describes it.
        ...(own.length ? {
            hasPart: own.map((it) => {
                const art = it.artwork ? describeArtwork(it.post, env) : null;
                const at = isoDate(it.date);
                return {
                    "@type": it.artwork ? "SocialMediaPosting" : "BlogPosting",
                    "@id": site.origin + it.path + "#post",
                    url: site.origin + it.path,
                    headline: truncate(it.title, 110),
                    ...(at ? { datePublished: at } : {}),
                    author: { "@id": url + "#person" },
                    ...(art ? { image: site.origin + shownPicture(art).path } : {}),
                };
            }),
        } : {}),
    });

    const title = `${truncate(who, 80)} — pixel art and posts`;
    return basePage(site, {
        robots: INDEXED_PROFILE_TABS.has(route.tab) ? "index, follow, max-image-preview:large" : "noindex, follow",
        title: `${title} | Pixagram`,
        socialTitle: title,
        description,
        canonical: url,
        language,
        ogType: "profile",
        ...(share ? { image: share } : { twitterCard: "summary", ...(picture ? { image: { url: site.origin + picture.path, width: picture.width, height: picture.height, alt: `Avatar of ${who}` } } : {}) }),
        author: who,
        extraMeta: [["property", "profile:username", account], ...labels(["Followers", followers.toLocaleString("en-US")], ["Following", following.toLocaleString("en-US")])],
        jsonLd: [graph(page, image, breadcrumbs(site, url, trail), website(site))],
        body,
        ttl: TTL.profile,
    });
}

// ── The NFTs tab of a profile ────────────────────────────────────────────

const PICTURED_NFTS = 12; // of those listed, how many with their artwork

/** The NFTs an account created, whoever holds their editions now. */
async function nftsPage(env, site, route) {
    // Without the NFTs there is nothing to say here: like a feed that cannot
    // be read, the page is then left to the app, and not kept.
    const [stored, created] = await Promise.all([getAccount(env, route.account), createdNfts(env, route.account)]);
    if (!stored) return notFoundPage(site);

    const account = stored.name;
    const info = profileOf(stored);
    const displayName = displayNameOf(info, account);
    const who = displayName ? `${displayName} (@${account})` : `@${account}`;
    const url = site.origin + route.canonical;
    const items = created.items.filter((item) => !item.nsfw || site.indexNsfw).map((item) => ({
        ...item,
        path: `/${item.category}/@${item.author}/${item.permlink}`,
        name: item.title || `${item.width ? "Pixel art" : "Post"} by @${item.author}`,
        // Leads to the file as it is on chain where there is no enlarged one (art.js).
        picture: item.width ? `/_art/@${item.author}/${item.permlink}.large.png` : null,
    }));
    const total = created.all ? items.length : created.total;
    const heading = `NFTs by ${who}`;
    const latest = items.slice(0, 3).map((item) => `“${truncate(item.name, 40)}”`).join(", ");
    const description = truncate(total
        ? `${count(total, "NFT", "NFTs")} created by ${who} on Pixagram, stored 100% on-chain. Latest: ${latest}.`
        : `${who} has not created an NFT on Pixagram yet.`, 200);
    const trail = [["Pixagram", "/"], [who, "/@" + account], ["NFTs", route.canonical]];

    const listing = items.map((item, i) => {
        const minted = isoDate(item.minted);
        return `<li>` + (item.picture && i < PICTURED_NFTS
            ? `<img src="${esc(item.picture)}" width="${item.width}" height="${item.height}" alt="${esc(`${item.name} — NFT by @${account}`)}" loading="lazy" decoding="async" fetchpriority="low"> ` : "") +
            `<a href="${esc(item.path)}">${esc(item.name)}</a>` +
            (item.editions ? ` — ${esc(count(item.editions, "edition", "editions"))}` : "") +
            (minted ? `, minted <time datetime="${esc(minted)}">${esc(humanDate(item.minted))}</time>` : "") + `</li>`;
    }).join("");
    const body = wrap("nfts",
        trailHtml(trail) + `<h1>${esc(heading)}</h1><p>${esc(description)}</p>` +
        (listing ? `<ol>${listing}</ol>` : "") +
        nav([["/", "Pixagram"], [`/@${account}`, `More from @${account}`], ["/trending/", "Trending pixel art"]]));

    const avatar = describeAvatar(account, info, env);
    const picture = avatar ? shownPicture(avatar) : null;
    const works = nftWorks(created, stored.created);
    const share = card(site, nftsCardPath(account, info, works), [heading, ...works.stats.filter((fact) => !fact.startsWith("On Pixagram"))].join(" · "));
    const plain = picture ? { url: site.origin + picture.path, width: picture.width, height: picture.height, alt: `Avatar of ${who}` } : null;
    const image = plain ? { "@type": "ImageObject", "@id": url + "#image", contentUrl: plain.url, url: plain.url, width: plain.width, height: plain.height, caption: plain.alt } : null;
    return basePage(site, {
        // A tab with nothing in it is not worth a place in search results.
        robots: items.length ? "index, follow, max-image-preview:large" : "noindex, follow",
        title: `${truncate(heading, 90)} | Pixagram`,
        socialTitle: truncate(heading, 90),
        description,
        canonical: url,
        ...(share ? { image: share } : { twitterCard: "summary", ...(plain ? { image: plain } : {}) }),
        author: who,
        jsonLd: [graph(
            webPage(site, {
                type: "CollectionPage", url, name: heading, description, crumbs: true,
                image: image ? { "@id": url + "#image" } : share && share.url,
                about: person(site, account, displayName),
                ...(items.length ? {
                    main: {
                        "@type": "ItemList",
                        numberOfItems: total,
                        itemListElement: items.map((item, i) => ({ "@type": "ListItem", position: i + 1, url: site.origin + item.path, name: item.name })),
                    },
                } : {}),
            }),
            image, breadcrumbs(site, url, trail), website(site))],
        body,
        ttl: TTL.profile,
    });
}

// ── Entry ────────────────────────────────────────────────────────────────

/**
 * @param {object} env    Worker bindings
 * @param {object} site   { origin, imageProxy, indexNsfw }
 * @param {object} route  from matchRoute()
 */
export async function buildPage(env, site, route) {
    switch (route.type) {
        case "post": return postPage(env, site, route);
        case "feed": return feedPage(env, site, route);
        case "community": return communityPage(env, site, route);
        case "profile": return route.tab === "nfts" ? nftsPage(env, site, route) : profilePage(env, site, route);
        case "feedpersonal":
            // A reader's own feed: nothing in it is the same for two people.
            return shellOnly(site, { title: "Your feed | Pixagram", robots: "noindex, nofollow" });
        case "home":
            return basePage(site, { canonical: site.origin + "/" });
        default:
            return notFoundPage(site);
    }
}

/** The chain API could not be reached: the app still loads, crawlers come back later. */
export function unavailablePage(site) {
    return shellOnly(site, { status: 503, robots: "noindex", ttl: 0 });
}
