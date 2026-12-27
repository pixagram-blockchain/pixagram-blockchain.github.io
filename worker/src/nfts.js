// The NFTs an account created, for the NFTs tab of its profile: the page
// (render.js) and its share image (og/index.js) read them here, so both say
// the same.

import { listCreatedNfts, describePosts } from "./chain.js";
import { line } from "./util.js";

const MOST = 100; // the indexer's maximum for one answer, of either call

const whole = (value) => (Number.isInteger(value) && value > 0 ? value : 0);

/**
 * @returns {Promise<{items: object[], total: number, all: boolean}>}
 *   items: newest first, { author, permlink, category, title, editions,
 *          minted, nsfw, width, height }; width and height are the artwork's,
 *          0 for a text
 *   total: how many the account made, those not in `items` included
 *   all: `items` holds every one of them
 */
export async function createdNfts(env, account) {
    const answer = await listCreatedNfts(env, account, MOST);
    const nfts = answer.nfts.filter((nft) => nft && nft.author === account && nft.post_exists !== false
        && /^[a-z0-9.\-]{1,256}$/.test(String(nft.permlink)));
    const posts = await describePosts(env, nfts.map((nft) => [nft.author, nft.permlink]));
    const items = [];
    nfts.forEach((nft, i) => {
        const post = posts[i];
        if (!post || post.author !== nft.author || post.permlink !== nft.permlink) return;
        const category = String(post.category || "");
        if (!/^[a-z0-9\-]+$/.test(category)) return;
        const content = post.content && typeof post.content === "object" ? post.content : {};
        const image = content.image && typeof content.image === "object" ? content.image : {};
        const sized = whole(image.width) && whole(image.height);
        items.push({
            author: nft.author, permlink: nft.permlink, category,
            title: line(post.title),
            editions: whole(nft.editions),
            minted: String(nft.minted || ""),
            nsfw: content.nsfw === true
                || (Array.isArray(content.tags) && content.tags.some((tag) => typeof tag === "string" && tag.toLowerCase() === "nsfw")),
            width: sized ? image.width : 0, height: sized ? image.height : 0,
        });
    });
    return { items, total: Math.max(items.length, whole(answer.total)), all: answer.has_more !== true };
}
