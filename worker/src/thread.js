// The comments under a post: what readers wrote about it, as HTML and as
// structured data. For an artwork, whose own page is a picture and a few
// words, they are most of the text there is.

import { renderMarkdown } from "./markdown.js";
import { esc, isoDate, humanDate, plainText, parseMeta, isDeleted, isNsfw, isArtworkBody } from "./util.js";

// Structured data has to hold a comment whole or not at all, so a very long
// one is left out rather than cut.
const MAX_COMMENTS = 60;
const MAX_LENGTH = 5000;
const MAX_DEPTH = 6;

/** Shown: not hidden by the community, not deleted, and with something to read. */
function readable(post) {
    if (!post || !post.author || !post.permlink || typeof post.body !== "string") return false;
    const stats = post.stats || {};
    if (stats.gray === true || stats.hide === true || Number(post.author_reputation) < 0) return false;
    const meta = parseMeta(post.json_metadata);
    if (isDeleted(post, meta) || isNsfw(post, meta) || isArtworkBody(post.body)) return false;
    return post.body.length <= MAX_LENGTH && plainText(post.body) !== "";
}

/**
 * The replies of a discussion as a tree, oldest first. A comment that is not
 * shown takes the answers to it along.
 *
 * @param {object} discussion  bridge.get_discussion: { "author/permlink": post }
 * @param {object} root        the post itself
 * @returns {Array<{post: object, replies: Array}>}
 */
export function commentTree(discussion, root) {
    const under = new Map();
    for (const post of Object.values(discussion || {})) {
        if (!post || !(post.depth > 0) || !readable(post)) continue;
        const parent = `${post.parent_author}/${post.parent_permlink}`;
        if (!under.has(parent)) under.set(parent, []);
        under.get(parent).push(post);
    }
    let left = MAX_COMMENTS;
    const grow = (key, depth) => {
        const out = [];
        const replies = (under.get(key) || []).sort((a, b) => (a.created < b.created ? -1 : a.created > b.created ? 1 : 0));
        for (const post of replies) {
            if (left <= 0) break;
            left--;
            out.push({ post, replies: depth < MAX_DEPTH ? grow(`${post.author}/${post.permlink}`, depth + 1) : [] });
        }
        return out;
    };
    return grow(`${root.author}/${root.permlink}`, 1);
}

const votesOf = (post) => Number(post.stats && post.stats.total_votes) || 0;

/** Pictures in comments are left out: the page has its own, and each would cost a visitor a download. */
export function commentsHtml(tree, options) {
    if (!tree.length) return "";
    return `<ol>${tree.map(({ post, replies }) => {
        const at = isoDate(post.created);
        return `<li><p><a href="/@${esc(post.author)}">@${esc(post.author)}</a>` +
            (at ? ` · <time datetime="${esc(at)}">${esc(humanDate(post.created))}</time>` : "") + `</p>` +
            renderMarkdown(post.body, { ...options, pictures: false }).html + commentsHtml(replies, options) + `</li>`;
    }).join("")}</ol>`;
}

/** The same comments for search engines, in the same order. */
export function commentsLd(tree, site, category) {
    return tree.map(({ post, replies }) => {
        const at = isoDate(post.created), edited = isoDate(post.updated);
        const votes = votesOf(post);
        return {
            "@type": "Comment",
            url: `${site.origin}/${category}/@${post.author}/${post.permlink}`,
            text: plainText(post.body),
            ...(at ? { datePublished: at } : {}),
            ...(edited && edited !== at ? { dateModified: edited } : {}),
            author: { "@type": "Person", name: post.author, url: `${site.origin}/@${post.author}` },
            ...(votes ? { interactionStatistic: { "@type": "InteractionCounter", interactionType: "https://schema.org/LikeAction", userInteractionCount: votes } } : {}),
            ...(replies.length ? { comment: commentsLd(replies, site, category) } : {}),
        };
    });
}
