// JSON-RPC client for the Pixa API nodes.
//
// The nodes in API_NODES are tried in order. A node that is down, slow,
// starting up or answering with a gateway error is skipped; an answer the
// chain itself gave ("post does not exist") is final and is not retried on
// another node.

export class RpcError extends Error {
    constructor(message, code) {
        super(message);
        this.name = "RpcError";
        this.code = code;
    }
    /** The chain says the post / account / community is not there. */
    get notFound() {
        return /does not exist|not found|invalid account|invalid community/i.test(this.message);
    }
    /**
     * It says something about the node, not about what was asked. A
     * blockchain node that is starting answers with status 200 that it could
     * not find the API; a social index without its database, that it has an
     * internal error.
     */
    get ofNode() {
        return this.code === -32603 || /could not find (api|method)|internal error|database lock|unavailable|timed? ?out/i.test(this.message);
    }
}

/** The chain answered, and the answer is "there is no such thing". */
export const isMissing = (error) => error instanceof RpcError && (error.notFound || error.code === -32602);

export class UpstreamError extends Error {
    constructor(message) {
        super(message);
        this.name = "UpstreamError";
    }
}

// A node that failed is asked last for a while, or every call of a page would
// wait for it again. By API: behind one address the social index (bridge) can
// be up while the blockchain node (condenser_api) is down.
const REST_MS = 60_000;
const resting = new Map(); // "https://node bridge" → until when

/** The nodes in the order to ask them for a method of `api`. */
function nodes(env, api) {
    const given = String(env.API_NODES || "https://api.pixagram.com")
        .split(",").map((s) => s.trim().replace(/\/+$/, "")).filter(Boolean);
    const list = given.length ? given : ["https://api.pixagram.com"];
    const now = Date.now();
    const rests = (node) => (resting.get(`${node} ${api}`) || 0) > now;
    return [...list.filter((node) => !rests(node)), ...list.filter(rests)];
}

/**
 * @param {object} env     Worker bindings (API_NODES, API_TIMEOUT_MS)
 * @param {string} method  "bridge.get_post", "condenser_api.get_content"…
 * @param {object|Array} params
 */
export async function rpc(env, method, params) {
    const timeout = Number(env.API_TIMEOUT_MS) || 2500;
    const body = JSON.stringify({ jsonrpc: "2.0", id: 1, method, params });
    const api = method.split(".")[0];
    let lastError = null;
    const failed = (node, reason) => {
        resting.set(`${node} ${api}`, Date.now() + REST_MS);
        lastError = new UpstreamError(`${node}: ${reason}`);
    };

    for (const node of nodes(env, api)) {
        let res;
        try {
            res = await fetch(node, {
                method: "POST",
                headers: { "content-type": "application/json", "user-agent": "pixagram-web-worker/1.0" },
                body,
                signal: AbortSignal.timeout(timeout),
            });
        } catch (error) {
            failed(node, error && error.message);
            continue;
        }
        if (!res.ok) {
            failed(node, `HTTP ${res.status}`);
            try { await res.body?.cancel(); } catch { /* nothing to release */ }
            continue;
        }
        let data;
        try {
            data = await res.json();
        } catch (error) {
            failed(node, "unreadable answer");
            continue;
        }
        const error = data && data.error ? new RpcError(String(data.error.message || "RPC error"), data.error.code) : null;
        if (error && error.ofNode) {
            failed(node, error.message.slice(0, 160));
            continue;
        }
        resting.delete(`${node} ${api}`);
        if (error) throw error;
        return data ? data.result : null;
    }
    throw lastError || new UpstreamError("no API node configured");
}

// ── The calls the renderers make ──────────────────────────────────────────

export function getPost(env, author, permlink) {
    return rpc(env, "bridge.get_post", { author, permlink, observer: "" });
}

/**
 * A post with every reply under it, as { "author/permlink": post }. The post
 * itself is one of the entries, so this takes the place of getPost where the
 * replies are wanted too. A post that does not exist fails like getPost.
 */
export function getDiscussion(env, author, permlink) {
    return rpc(env, "bridge.get_discussion", { author, permlink, observer: "" });
}

export function getProfile(env, account) {
    return rpc(env, "bridge.get_profile", { account });
}

/**
 * An account as the chain stores it. Its avatar and cover are pictures kept
 * in the profile metadata, and bridge.get_profile leaves those two empty.
 * null when there is no such account.
 */
export async function getAccount(env, name) {
    const result = await rpc(env, "condenser_api.get_accounts", [[name]]);
    const account = Array.isArray(result) ? result[0] : null;
    return account && account.name === name ? account : null;
}

/**
 * What an account's own posts were before one of them, newest first, reblogs
 * left out, bodies cut to `truncate` characters.
 */
export async function olderPosts(env, author, permlink, { limit = 10, truncate = 240 } = {}) {
    const result = await rpc(env, "condenser_api.get_discussions_by_author_before_date",
        [author, permlink, "1969-12-31T23:59:59", limit, truncate]);
    return Array.isArray(result) ? result : [];
}

export function getCommunity(env, name) {
    return rpc(env, "bridge.get_community", { name, observer: "" });
}

export function listCommunities(env, limit = 100) {
    return rpc(env, "bridge.list_communities", { limit });
}

/**
 * The NFTs an account minted, newest first, whoever holds their editions now:
 * what the app's NFTs tab lists (pixamind_nft, the indexer's own namespace).
 *
 * @returns {Promise<{nfts: object[], total: number, has_more?: boolean}>}
 */
export async function listCreatedNfts(env, account, limit = 100) {
    const nothing = { nfts: [], total: 0 };
    try {
        const result = await rpc(env, "pixamind_nft.list_created", { account, limit });
        return result && Array.isArray(result.nfts) ? result : nothing;
    } catch (error) {
        // An account the indexer does not know has made none. "Method not
        // found" (-32601) is about the node, and says nothing of the account.
        if (isMissing(error) && error.code !== -32601) return nothing;
        throw error;
    }
}

/**
 * Title, category, tags and picture size of up to 100 posts, without their
 * bodies, in the order asked; null for a post the indexer does not know.
 *
 * @param {[string, string][]} posts  [author, permlink] each
 */
export async function describePosts(env, posts) {
    const result = posts.length ? await rpc(env, "pixamind_content.get_content_metadata", { posts }) : [];
    return Array.isArray(result) ? result : [];
}

// ── The calls the push notifications make (src/push) ─────────────────────

/**
 * An account's notifications, newest first: the list the app's bell shows
 * (same call, same default score threshold). A node answers `null` for an
 * account that has none.
 */
export async function getNotifications(env, account, limit = 100) {
    const result = await rpc(env, "bridge.account_notifications", { account, limit });
    return Array.isArray(result) ? result : [];
}

/**
 * Whether `signature` over the 32-byte `hash` is one the chain would take
 * from `account` for a posting operation: its posting key, its active or
 * owner key, or an account it gave posting rights to. The node decides, with
 * the code that checks transactions (verify_authority), so the answer is the
 * chain's own, multi-signature accounts included.
 *
 * @param {string} hash       64 hex characters
 * @param {string} signature  130 hex characters, as dpixa prints one
 * @returns {Promise<boolean>}
 * @throws {UpstreamError} no node could be asked, or the node does not serve the call
 */
export async function verifyPostingSignature(env, account, hash, signature) {
    try {
        const result = await rpc(env, "database_api.verify_signatures", {
            hash,
            signatures: [signature],
            required_owner: [],
            required_active: [],
            required_posting: [account],
            required_other: [],
        });
        return !!(result && result.valid === true);
    } catch (error) {
        if (!(error instanceof RpcError)) throw error;
        // A node without database_api cannot answer the question at all.
        if (/could not find (method|api)/i.test(error.message)) throw new UpstreamError("verify_signatures is not served: " + error.message);
        // Anything else is the node's opinion of the input: a signature no
        // key can be read from, an account name that is not one.
        return false;
    }
}

/**
 * A page of posts with bodies cut to `truncate` characters: twenty artworks
 * are about 60 kB this way instead of 600 kB. The condenser calls return the
 * same order as bridge.get_ranked_posts, which the app uses.
 *
 * @param {"trending"|"hot"|"created"|"promoted"|"blog"} sort
 * @param {string} tag  a tag, a portal name, or the account for "blog"
 */
export async function listPosts(env, sort, tag, { limit = 20, truncate = 1, start = null } = {}) {
    const query = { tag: tag || "", limit, truncate_body: truncate };
    if (start) {
        query.start_author = start.author;
        query.start_permlink = start.permlink;
    }
    const result = await rpc(env, `condenser_api.get_discussions_by_${sort}`, [query]);
    return Array.isArray(result) ? result : [];
}
