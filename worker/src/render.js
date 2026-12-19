// What each address says to a crawler: the <head> facts (title, description,
// canonical, share preview, structured data) and the page's content as plain
// HTML. shell.js writes the result into index.html.
//
// Everything here comes from the chain and is written by users, so every
// value goes through esc() (or micromark) before it reaches markup.

import { getPost, getProfile, getCommunity, listPosts, RpcError } from "./chain.js";
import { describeArtwork } from "./image.js";
import { renderMarkdown } from "./markdown.js";
import {
    esc, isoDate, humanDate, plainText, truncate, parseMeta, cleanTags,
    isDeleted, isNsfw, isArtworkBody, count, COMMUNITY_RE,
} from "./util.js";

const ORG_ID = "https://pixagram.com/#organization";

// How long the edge keeps a rendered page, in seconds.
const TTL = { post: 300, list: 120, profile: 300, community: 300, shell: 600, notFound: 60, gone: 3600 };

/** The site's own defaults; a page overrides what it knows better. */
function basePage(site, overrides) {
    return {
        status: 200,
        robots: "index, follow, max-image-preview:large",
        title: "Pixagram — Post. Vote. Comment. Earn. Repeat.",
        description: "Any photo to pixel art in three clicks, free. Stored 100% on-chain — no broken links, no algorithm rationing your reach. Your work, permanently yours.",
        canonical: null,
        ogType: "website",
        twitterCard: "summary_large_image",
        image: { url: site.origin + "/og-image.jpg", width: 1200, height: 630, alt: "Pixagram — pixel art you own, 100% on-chain." },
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

/** The chain answered and the answer is "there is no such thing". */
const isMissing = (error) => error instanceof RpcError && (error.notFound || error.code === -32602);

const nav = (links) =>
    `<nav aria-label="Pixagram">${links.map(([href, label]) => `<a href="${esc(href)}">${esc(label)}</a>`).join(" · ")}</nav>`;

const wrap = (kind, inner) => `<main id="pxg-ssr" data-kind="${kind}">${inner}</main>`;

const person = (site, account) => ({
    "@type": "Person",
    name: account,
    alternateName: "@" + account,
    url: `${site.origin}/@${account}`,
});

// ── Posts ────────────────────────────────────────────────────────────────

async function postPage(env, site, route) {
    let post;
    try {
        post = await getPost(env, route.author, route.permlink);
    } catch (error) {
        if (isMissing(error)) return notFoundPage(site);
        throw error;
    }
    if (!post || !post.author || !post.permlink) return notFoundPage(site);

    const meta = parseMeta(post.json_metadata);
    if (isDeleted(post, meta)) return gonePage(site);

    const author = post.author;
    const category = String(post.category || route.tag);
    const path = `/${category}/@${author}/${post.permlink}`;
    const url = site.origin + path;
    const rawTitle = String(post.title || "").trim();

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

    const artwork = isArtworkBody(post.body);
    const community = COMMUNITY_RE.test(category) ? category : "";
    const communityTitle = community ? String(post.community_title || community) : "";
    const tags = cleanTags(meta, category).filter((t) => !COMMUNITY_RE.test(t));
    const published = isoDate(post.created);
    const modified = isoDate(post.updated) || published;
    const votes = Number(stats.total_votes) || (Array.isArray(post.active_votes) ? post.active_votes.length : 0);
    const comments = Number(post.children) || 0;
    const mdOptions = { imageProxy: site.imageProxy, siteOrigin: site.origin };

    const byline =
        `<p>By <a href="/@${esc(author)}" rel="author">@${esc(author)}</a>` +
        (published ? ` · <time datetime="${esc(published)}">${esc(humanDate(post.created))}</time>` : "") +
        (community ? ` · in <a href="/${esc(community)}">${esc(communityTitle)}</a>` : "") +
        `</p>`;
    const tagLine = tags.length
        ? `<p>Tags: ${tags.map((t) => `<a href="/trending/${esc(t)}" rel="tag">#${esc(t)}</a>`).join(" ")}</p>`
        : "";
    const statLine = `<p>${esc(count(votes, "vote", "votes"))} · ${esc(count(comments, "comment", "comments"))}</p>`;
    const footer = nav([["/", "Pixagram"], ["/trending/", "Trending pixel art"], [`/@${author}`, `More from @${author}`]]);
    const interaction = [
        { "@type": "InteractionCounter", interactionType: "https://schema.org/LikeAction", userInteractionCount: votes },
        { "@type": "InteractionCounter", interactionType: "https://schema.org/CommentAction", userInteractionCount: comments },
    ];
    const articleMeta = [
        ["property", "article:author", `${site.origin}/@${author}`],
        ...(published ? [["property", "article:published_time", published]] : []),
        ...(modified ? [["property", "article:modified_time", modified]] : []),
        ...tags.slice(0, 8).map((t) => ["property", "article:tag", t]),
        ...(nsfw ? [["name", "rating", "adult"]] : []),
    ];

    if (artwork) {
        const art = describeArtwork(post, env);
        // A body that says it is a picture but is not one: a broken artwork.
        if (!art) return shellOnly(site, { canonical: url, title: `Post by @${author} | Pixagram`, ttl: TTL.post });

        const title = rawTitle || `Pixel art by @${author}`;
        const descriptionSource = typeof meta.description === "string" ? meta.description : "";
        const descriptionText = plainText(descriptionSource);
        const description = descriptionText
            ? truncate(descriptionText, 200)
            : `${title} — pixel art by @${author}, stored 100% on-chain on Pixagram.`;
        const shown = art.large || { path: art.path, width: art.width, height: art.height };
        const imageUrl = site.origin + shown.path;
        const alt = `${title} — pixel art by @${author}`;
        const size = shown.width && shown.height ? ` width="${shown.width}" height="${shown.height}"` : "";
        const place = meta.place && typeof meta.place === "object" && typeof meta.place.name === "string"
            ? [meta.place.name, meta.place.region].filter((v) => typeof v === "string" && v.trim()).join(", ")
            : "";

        const body = wrap("artwork",
            `<article><header><h1>${esc(title)}</h1>${byline}</header>` +
            `<figure><img src="${esc(shown.path)}"${size} alt="${esc(alt)}" loading="lazy" decoding="async" fetchpriority="low">` +
            `<figcaption>${esc(alt)}</figcaption></figure>` +
            (descriptionSource.trim() ? `<div>${renderMarkdown(descriptionSource, mdOptions).html}</div>` : "") +
            (place ? `<p>Place: ${esc(place)}</p>` : "") +
            tagLine + statLine + `</article>` + footer);

        const imageNode = {
            "@type": "ImageObject",
            "@id": url + "#image",
            contentUrl: imageUrl,
            url: imageUrl,
            name: title,
            ...(descriptionText ? { caption: truncate(descriptionText, 300) } : {}),
            ...(shown.width && shown.height ? { width: shown.width, height: shown.height } : {}),
            encodingFormat: art.large ? "image/png" : art.mime,
            creator: person(site, author),
            creditText: `@${author} on Pixagram`,
            representativeOfPage: true,
        };
        const postNode = {
            "@type": "SocialMediaPosting",
            "@id": url + "#post",
            url,
            mainEntityOfPage: url,
            headline: truncate(title, 110),
            ...(descriptionText ? { text: truncate(descriptionText, 5000) } : {}),
            ...(published ? { datePublished: published } : {}),
            ...(modified ? { dateModified: modified } : {}),
            author: person(site, author),
            image: { "@id": url + "#image" },
            ...(tags.length ? { keywords: tags.join(", ") } : {}),
            commentCount: comments,
            interactionStatistic: interaction,
            publisher: { "@id": ORG_ID },
        };

        return basePage(site, {
            title: `${truncate(title, 70)} — pixel art by @${author} | Pixagram`,
            description,
            canonical: url,
            ogType: "article",
            image: { url: imageUrl, width: shown.width, height: shown.height, alt },
            keywords: tags.join(", ") || null,
            author: "@" + author,
            extraMeta: articleMeta,
            jsonLd: [{ "@context": "https://schema.org", "@graph": [postNode, imageNode] }],
            body,
            ttl: TTL.post,
        });
    }

    // A written post: Markdown.
    const title = rawTitle || `Post by @${author}`;
    const rendered = renderMarkdown(post.body, mdOptions);
    const text = plainText(post.body);
    const description = text ? truncate(text, 200) : `${title} — a post by @${author} on Pixagram.`;
    const cover = rendered.firstImage
        ? (site.imageProxy ? site.imageProxy + encodeURIComponent(rendered.firstImage) : rendered.firstImage)
        : null;

    const body = wrap("post",
        `<article><header><h1>${esc(title)}</h1>${byline}</header>` +
        `<div>${rendered.html}</div>${tagLine}${statLine}</article>` +
        nav([
            ["/", "Pixagram"],
            ...(community ? [[`/${community}`, communityTitle]] : [["/trending/", "Trending pixel art"]]),
            [`/@${author}`, `More from @${author}`],
        ]));

    const postNode = {
        "@context": "https://schema.org",
        "@type": "BlogPosting",
        "@id": url + "#post",
        url,
        mainEntityOfPage: url,
        headline: truncate(title, 110),
        description,
        ...(published ? { datePublished: published } : {}),
        ...(modified ? { dateModified: modified } : {}),
        author: person(site, author),
        ...(cover ? { image: [cover] } : {}),
        ...(communityTitle ? { articleSection: communityTitle } : {}),
        ...(tags.length ? { keywords: tags.join(", ") } : {}),
        wordCount: text ? text.split(/\s+/).length : 0,
        commentCount: comments,
        interactionStatistic: interaction,
        publisher: { "@id": ORG_ID },
    };

    return basePage(site, {
        title: `${truncate(title, 80)} — @${author} | Pixagram`,
        description,
        canonical: url,
        ogType: "article",
        ...(cover ? { image: { url: cover, width: 0, height: 0, alt: title } } : { twitterCard: "summary" }),
        keywords: tags.join(", ") || null,
        author: "@" + author,
        extraMeta: [...articleMeta, ...(communityTitle ? [["property", "article:section", communityTitle]] : [])],
        jsonLd: [postNode],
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
            title: String(post.title || "").trim() || (artwork ? `Pixel art by @${post.author}` : `Post by @${post.author}`),
            snippet: truncate(plainText(snippetSource), 160),
            date: post.created,
        });
    }
    return items;
}

function listHtml(items) {
    if (!items.length) return "";
    return `<ol>${items.map((it) =>
        `<li><a href="${esc(it.path)}">${esc(it.title)}</a> by <a href="/@${esc(it.author)}">@${esc(it.author)}</a>` +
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

async function profilePage(env, site, route) {
    let profile, posts;
    try {
        [profile, posts] = await Promise.all([
            getProfile(env, route.account),
            listPosts(env, "blog", route.account, { truncate: 240 }).catch(() => []),
        ]);
    } catch (error) {
        if (isMissing(error)) return notFoundPage(site);
        throw error;
    }
    if (!profile || !profile.name) return notFoundPage(site);

    const account = profile.name;
    const info = (profile.metadata && profile.metadata.profile) || {};
    const displayName = typeof info.name === "string" && info.name.trim() ? info.name.trim() : "";
    const about = plainText(typeof info.about === "string" ? info.about : "");
    const location = typeof info.location === "string" ? info.location.trim() : "";
    const website = typeof info.website === "string" && /^https?:\/\/[^\s"'<>]+$/i.test(info.website.trim()) ? info.website.trim() : "";
    const followers = Number(profile.stats && profile.stats.followers) || 0;
    const following = Number(profile.stats && profile.stats.following) || 0;
    const postCount = Number(profile.post_count) || 0;
    const url = site.origin + route.canonical;
    const name = displayName || "@" + account;
    const items = listItems(site, posts);

    const description = about
        ? truncate(`${name} on Pixagram: ${about}`, 200)
        : `Pixel art and posts by @${account} on Pixagram — ${count(followers, "follower", "followers")}, ${count(postCount, "post", "posts")}.`;

    const body = wrap("profile",
        `<h1>${esc(displayName ? `${displayName} (@${account})` : `@${account}`)}</h1>` +
        (about ? `<p>${esc(about)}</p>` : "") +
        (location ? `<p>Location: ${esc(location)}</p>` : "") +
        (website ? `<p>Website: <a href="${esc(website)}" rel="nofollow ugc noopener">${esc(website)}</a></p>` : "") +
        `<p>${esc(count(followers, "follower", "followers"))} · ${esc(count(following, "following", "following"))} · ${esc(count(postCount, "post", "posts"))}` +
        (profile.created ? ` · joined <time datetime="${esc(isoDate(profile.created))}">${esc(humanDate(profile.created))}</time>` : "") + `</p>` +
        (items.length ? `<h2>Latest posts</h2>${listHtml(items)}` : "") +
        nav([["/", "Pixagram"], ["/trending/", "Trending pixel art"]]));

    const created = isoDate(profile.created);
    const ld = {
        "@context": "https://schema.org",
        "@type": "ProfilePage",
        url,
        ...(created ? { dateCreated: created } : {}),
        mainEntity: {
            "@type": "Person",
            "@id": url + "#person",
            name,
            alternateName: "@" + account,
            identifier: account,
            url,
            ...(about ? { description: truncate(about, 500) } : {}),
            ...(website ? { sameAs: [website] } : {}),
            interactionStatistic: [{ "@type": "InteractionCounter", interactionType: "https://schema.org/FollowAction", userInteractionCount: followers }],
            agentInteractionStatistic: { "@type": "InteractionCounter", interactionType: "https://schema.org/WriteAction", userInteractionCount: postCount },
        },
    };

    return basePage(site, {
        robots: INDEXED_PROFILE_TABS.has(route.tab) ? "index, follow, max-image-preview:large" : "noindex, follow",
        title: `${truncate(displayName ? `${displayName} (@${account})` : `@${account}`, 80)} | Pixagram`,
        description,
        canonical: url,
        ogType: "profile",
        twitterCard: "summary",
        author: "@" + account,
        extraMeta: [["property", "profile:username", account]],
        jsonLd: [ld],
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
        case "profile": return profilePage(env, site, route);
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
