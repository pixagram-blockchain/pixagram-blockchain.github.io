// ═════════════════════════════════════════════════════════════════════════════
// utils/nft.js — native NFTs: ids, amounts, and what a card knows about a mint
// ═════════════════════════════════════════════════════════════════════════════
// From hardfork 31 an author can mint one of their root posts as an NFT, in
// 1 to 10,000 editions (NftAPI in pixaproxyapi has the operations and the
// reads). The rules, as the chain applies them:
//
//   id       "@author/permlink/0" names the NFT, "@author/permlink/N" its
//            edition N (1 to 10,000)
//   mint     the author's active key; 1.000 PXS per edition, burned; editions,
//            royalty and license can never change, and the post can no longer
//            be edited or deleted
//   royalty  0 to 25 % of each later sale, paid to the author when someone
//            else sells; in basis points on chain (1000 = 10 %)
//   price    PXS only, from 0.001; a sale pays the seller in the operation
//            that changes the owner
//   reserve  the editions that never left the author and have no offer of
//            their own; edition 0 stands for it in offers and purchases
//   gift     a transfer: no payment, no royalty; to `null` it is a burn
//
// Everything a dialog checks before it lets anyone sign is here, shared by
// the card menu ("Mint NFTs"), MintNftDialog, NftActionDialog and the NFTs tab
// of PostDialog. So is what an edition is estimated at (estimateOf), for the
// NFTs tab of the wallet. Amounts are counted in thousandths of a PXS —
// integers — from the digits themselves (utils/promotion's toMillis): nothing
// goes through a float on its way to the chain.

import { accountNameOf } from "./reblog";
import { toMillis, millisToAsset, millisToNumber } from "./promotion";

export { toMillis, millisToAsset, millisToNumber };

export const NFT_SYMBOL = "PXS";
export const NFT_DECIMALS = 3;
/** The hardfork that enables nft operations. */
export const NFT_HARDFORK = 31;
/** The account an edition is given to in order to burn it. */
export const NFT_BURN_ACCOUNT = "null";

/**
 * The chain's limits as of hardfork 31. `database_api.get_nft_params` answers
 * the ones in force (api.nft.getStatus()); these stand in until it has.
 */
export const NFT_LIMITS = Object.freeze({
    maxEditions: 10000,
    maxRoyalty: 2500,              // basis points: 25 %
    maxLicenseBytes: 72 * 1024,    // UTF-8 bytes
    feePerEditionMillis: 1000,     // 1.000 PXS
});

// ── Ids ────────────────────────────────────────────────────────────────────

/** "@alice/my-artwork/0" for the NFT (the default), ".../N" for edition N. */
export const nftIdOf = (author, permlink, edition = 0) => (
    `@${accountNameOf(author)}/${permlink || ""}/${Math.max(0, Math.floor(Number(edition) || 0))}`
);

const NFT_ID_RE = /^@([a-z][a-z0-9.-]{2,15})\/(.+)\/(0|[1-9][0-9]{0,4})$/;

/** { author, permlink, edition } of an NFT id, or null when it is not one. */
export const parseNftId = (id) => {
    const m = typeof id === "string" ? NFT_ID_RE.exec(id) : null;
    if (!m) return null;
    const edition = Number(m[3]);
    return edition > NFT_LIMITS.maxEditions ? null : { author: m[1], permlink: m[2], edition };
};

// ── Editions ───────────────────────────────────────────────────────────────

/** The number typed as a count of editions: an integer, or 0 for anything else. */
export const parseEditions = (typed) => {
    const text = String(typed == null ? "" : typed).trim();
    if (!/^\d{1,6}$/.test(text)) return 0;
    return parseInt(text, 10);
};

/**
 * Why the count typed cannot be minted, or null when it can:
 *   "empty"     nothing typed yet
 *   "invalid"   not a whole number from 1
 *   "too_many"  above the chain's limit
 */
export const editionsProblem = (typed, maxEditions = NFT_LIMITS.maxEditions) => {
    const text = String(typed == null ? "" : typed).trim();
    if (text === "") return "empty";
    const n = parseEditions(text);
    if (n < 1) return "invalid";
    if (n > maxEditions) return "too_many";
    return null;
};

/** Thousandths of a PXS burned to mint `editions` editions. */
export const mintFeeMillis = (editions, feePerEditionMillis = NFT_LIMITS.feePerEditionMillis) => (
    Math.max(0, Math.floor(Number(editions) || 0)) * Math.max(0, Math.floor(Number(feePerEditionMillis) || 0))
);

// ── Royalty ────────────────────────────────────────────────────────────────

/**
 * Basis points from a percentage written as text: "10" → 1000, "2.5" or "2,5"
 * → 250, "12.34" → 1234. Counted from the digits, never through a float. null
 * for anything that is not a percentage with at most two decimals.
 */
export const royaltyBpsOf = (typed) => {
    if (typeof typed === "number") {
        if (!Number.isFinite(typed) || typed < 0) return null;
        typed = String(Math.round(typed * 100) / 100);
    }
    const text = String(typed == null ? "" : typed).trim().replace(/\s*%$/, "").replace(",", ".");
    const m = /^(\d{1,3})(?:\.(\d{0,2}))?$/.exec(text);
    if (!m) return null;
    return parseInt(m[1], 10) * 100 + parseInt(((m[2] || "") + "00").slice(0, 2), 10);
};

/** "10" from 1000, "2.5" from 250, "12.34" from 1234 — the percentage as people write it. */
export const royaltyTextOf = (bps) => {
    const n = Math.max(0, Math.floor(Number(bps) || 0));
    const whole = Math.floor(n / 100);
    const frac = String(n % 100).padStart(2, "0").replace(/0+$/, "");
    return frac ? `${whole}.${frac}` : String(whole);
};

/**
 * Why the royalty typed cannot be minted, or null when it can:
 *   "empty"     nothing typed (0 has to be typed: it is a choice)
 *   "invalid"   not a percentage with at most two decimals
 *   "too_high"  above the chain's ceiling (25 %)
 */
export const royaltyProblem = (typed, maxRoyalty = NFT_LIMITS.maxRoyalty) => {
    if (String(typed == null ? "" : typed).trim() === "") return "empty";
    const bps = royaltyBpsOf(typed);
    if (bps === null) return "invalid";
    if (bps > maxRoyalty) return "too_high";
    return null;
};

// ── Prices and sales ───────────────────────────────────────────────────────

/**
 * A price as it is being typed: digits and one decimal mark — "." or ",",
 * kept as typed — with at most three decimals and nine whole digits. Anything
 * else is dropped, so a price field only ever holds what toMillis() reads.
 * (".5" becomes "0.5", "007" becomes "7".)
 *
 * A number pasted with digit grouping is read as one where it can only be
 * one: with both marks, the last is the decimal mark ("1,234.5" and "1.234,5"
 * are 1234.5); the same mark several times between groups of three is
 * grouping ("1,234,567"). A single mark is always the decimal mark — "1,5" is
 * 1.5 in every language, as in the wallet's amount fields — and the dialogs
 * show the amount they read before anything is signed.
 */
export const cleanPriceInput = (typed) => cleanDecimalInput(typed, 9, NFT_DECIMALS);

/** A royalty in percent as it is being typed: like a price, with two decimals ("7,5", "12.25"). */
export const cleanRoyaltyInput = (typed) => cleanDecimalInput(typed, 3, 2);

function cleanDecimalInput(typed, wholeDigits, decimalDigits) {
    const text = String(typed == null ? "" : typed).replace(/[^\d.,]/g, "");
    const dots = text.split(".").length - 1;
    const commas = text.split(",").length - 1;
    let mark;                                   // where the decimal mark is in `text`, -1 for none
    if (dots > 0 && commas > 0) mark = Math.max(text.lastIndexOf("."), text.lastIndexOf(","));
    else if (dots + commas > 1 && /^\d{1,3}(?:[.,]\d{3})+$/.test(text)) mark = -1;
    else mark = text.search(/[.,]/);
    const whole = (mark < 0 ? text : text.slice(0, mark)).replace(/[.,]/g, "").replace(/^0+(?=\d)/, "").slice(0, wholeDigits);
    if (mark < 0) return whole;
    const decimals = text.slice(mark + 1).replace(/[.,]/g, "").slice(0, decimalDigits);
    return `${whole === "" ? "0" : whole}${text[mark]}${decimals}`;
}

/**
 * `cleaned`, after making the field that reported the change show it.
 *
 * A text field is given its state back as `value`, but Preact only writes to
 * the input when it renders — and it does not render when the state did not
 * change. A key the sanitizer drops (a letter in a number, a fourth decimal, a
 * character past the limit) would therefore stay on screen while the state —
 * what gets signed — does not have it. Every sanitizing handler of the NFT
 * dialogs ends with this, so a field always reads what its dialog holds.
 */
export const showCleaned = (event, cleaned) => {
    const input = event && event.target;
    if (input && typeof input.value === "string" && input.value !== cleaned) input.value = cleaned;
    return cleaned;
};

/**
 * Why the price typed cannot be asked, or null when it can:
 *   "empty"      nothing typed yet
 *   "too_small"  under 0.001 PXS, or not an amount
 */
export const priceProblem = (typed) => {
    const text = String(typed == null ? "" : typed).trim();
    if (text === "") return "empty";
    return toMillis(text) < 1 ? "too_small" : null;
};

/**
 * How a sale price is shared, in thousandths of a PXS, as the chain computes
 * it: the creator gets `price × royalty / 10000` rounded down, unless the
 * creator is the seller (a first sale, or an edition they got back), and the
 * seller gets the rest. BigInt: price × basis points outgrows a double.
 */
export const saleSplitMillis = (priceMillis, royaltyBps, sellerIsCreator = false) => {
    const price = Math.max(0, Math.floor(Number(priceMillis) || 0));
    const bps = Math.max(0, Math.min(10000, Math.floor(Number(royaltyBps) || 0)));
    const royalty = sellerIsCreator ? 0 : Number((BigInt(price) * BigInt(bps)) / 10000n);
    return { royalty, seller: price - royalty };
};

// ── What an edition is worth ───────────────────────────────────────────────

const NO_ESTIMATE = Object.freeze({ millis: 0, basis: "none" });

/**
 * What one edition of an NFT is worth, in thousandths of a PXS, as far as its
 * market tells: the last price someone paid for one, or the lowest price one
 * can be bought at right now when that is less (nobody pays more than the
 * cheapest on offer). `basis` says which of the two: "last_sale" or "floor".
 *
 * An NFT nobody has bought an edition of has no estimate (0, "none"),
 * whatever it is offered at. An asking price is the seller's alone to set and
 * a wallet is a public page: counting it would let anyone print the wealth
 * they like on theirs for the price of one mint.
 *
 * @param {object|null} nft - an NFT with its market summary, as api.nft's
 *        getNft(), listCreated() and describe() answer it
 * @returns {{millis: number, basis: ("last_sale"|"floor"|"none")}}
 */
export const estimateOf = (nft) => {
    const last = nft && nft.last_sale ? toMillis(nft.last_sale.price) : 0;
    if (last < 1) return NO_ESTIMATE;
    const floor = nft.floor ? toMillis(nft.floor.price) : 0;
    return floor > 0 && floor < last ? { millis: floor, basis: "floor" } : { millis: last, basis: "last_sale" };
};

// ── What a card knows ──────────────────────────────────────────────────────

const refOf = (post) => {
    const author = accountNameOf(post && post.author);
    return author && post.permlink ? `${author}/${post.permlink}` : "";
};

// A mint is in a block before the indexer says `nft_minted: true` on the post:
// it reads that block a block or two later, and a listing read before then
// still says false. A post minted from this session is remembered here, so
// its card, its menu and its NFTs tab agree at once. A mint is for good:
// nothing ever takes an entry back out.
const minted = new Set();   // "author/permlink"

/** Record a mint this session has just sent (MintNftDialog does, once it is in a block). */
export const rememberMint = (author, permlink) => {
    const name = accountNameOf(author);
    if (name && permlink) minted.add(`${name}/${permlink}`);
};

/** Tests only: forget every mint remembered in this session. */
export const _resetMintMemory = () => { minted.clear(); };

/**
 * Whether a post is minted as an NFT: it says so (`nft_minted`, which every
 * post the indexer returns carries), or this session minted it. `post` is a
 * post as the API returns it or a card.
 */
export const isNftPost = (post) => {
    if (!post) return false;
    if (post.nft_minted === true) return true;
    return minted.size > 0 && minted.has(refOf(post));
};

/**
 * What a card keeps of a post for the above. One definition for every page's
 * card: spread it into the card (`...nftFieldsOf(post)`), so the pill, the
 * menu's "Mint NFTs" and the NFTs tab read the same field wherever the card
 * was built.
 */
export const nftFieldsOf = (post) => ({
    nft_minted: isNftPost(post),
});

/**
 * `list` with the card of @author/permlink restated as minted: a new array
 * and a new card object when one changes (so a memoized card repaints its
 * pill), the same array otherwise.
 */
export const markMinted = (list, author, permlink) => {
    if (!Array.isArray(list)) return list;
    const ref = `${accountNameOf(author)}/${permlink || ""}`;
    let hit = false;
    const next = list.map((card) => {
        if (!card || card.nft_minted === true || refOf(card) !== ref) return card;
        hit = true;
        return { ...card, nft_minted: true };
    });
    return hit ? next : list;
};

/** Whether a card is an artwork post (PostDialog's kind), as opposed to a blog post. */
const isArtworkCard = (post) => (post._content_type || "pixel_art") !== "blog";

/**
 * Whether `viewer` can mint this post from here: their own root post, an
 * artwork (the license and the NFTs tab are the artwork's), not deleted, not
 * minted yet. The dialog reads the post and the chain's state again before it
 * lets anything be signed.
 */
export const isMintable = (post, viewer) => {
    const me = accountNameOf(viewer);
    if (!post || !me || !post.permlink) return false;
    if (accountNameOf(post.author) !== me) return false;
    if (post.parent_author) return false;                        // a reply
    if (post.deleted === true || post._deleted === true) return false;
    if (!isArtworkCard(post)) return false;
    return !isNftPost(post);
};

// ── Display ────────────────────────────────────────────────────────────────

/** Milliseconds of a chain time ("2027-01-10T12:02:03", UTC, no zone), or of a number; 0 when neither. */
export const chainTimeMs = (value) => {
    if (typeof value === "number") return Number.isFinite(value) ? value : 0;
    if (typeof value !== "string" || !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}/.test(value)) return 0;
    const ms = Date.parse(/Z$|[+-]\d{2}:?\d{2}$/.test(value) ? value : value + "Z");
    return Number.isFinite(ms) ? ms : 0;
};

// ── The artwork's address ──────────────────────────────────────────

/** Where the app is served: the address a license gives for its artwork. */
export const SITE_ORIGIN = "https://pixagram.com";

/** A post's category as one segment of its address (the rule a promotion's memo follows as well). */
const CATEGORY_SEGMENT = /^[a-z0-9][a-z0-9-]{0,62}$/;

/**
 * The artwork's address as the license states it: the post's own page,
 * "/<category>/@author/permlink" — the address the router opens it at, the
 * one the indexer gives as the post's `url` and the one a promotion names
 * (BroadcastAPI#promotionMemo). The category is the one the post was posted
 * in: the chain's word when the post was read back (`category`, which is a
 * root post's parent permlink), the card's otherwise. Never a tag or a
 * default in its place — that would be the address of another post, written
 * into a text that can never be changed — and never a category that may have
 * been cut (a post entity keeps 64 characters of it at most): "" then, and
 * the mint dialog says the address is not known instead of offering the mint.
 *
 * @param {string} author
 * @param {string} permlink
 * @param {object|null} chainPost - The post as the chain answered it, if it did
 * @param {object|null} card      - The card the dialog was opened from
 * @returns {string} The address, or "" when it cannot be stated
 */
export const artworkUrlOf = (author, permlink, chainPost, card) => {
    // The first source that says anything decides: a category that cannot be
    // written as a segment is not replaced by a weaker source's word.
    const pick = (...values) => {
        for (const value of values) {
            if (typeof value === "string" && value !== "") return CATEGORY_SEGMENT.test(value) ? value : "";
        }
        return "";
    };
    const category = pick(
        chainPost && chainPost.category, chainPost && chainPost.parent_permlink,
        card && card.category
    );
    if (typeof author !== "string" || !/^[a-z0-9][a-z0-9.-]{1,15}$/.test(author)) return "";
    if (typeof permlink !== "string" || !/^[a-z0-9][a-z0-9-]{0,255}$/.test(permlink)) return "";
    if (!category) return "";
    return `${SITE_ORIGIN}/${category}/@${author}/${permlink}`;
};

// ── The license's fingerprint ──────────────────────────────────────────────

/**
 * SHA-256 of the UTF-8 bytes of `text`, in hex — what the chain keeps of a
 * license (`license_sha256`). Comparing the two proves a text is the one that
 * was minted. null where the browser offers no SubtleCrypto (a page not
 * served over https): the caller then shows the text as unverified.
 */
export const sha256Hex = async (text) => {
    const subtle = typeof crypto !== "undefined" && crypto && crypto.subtle;
    if (!subtle || typeof TextEncoder === "undefined") return null;
    try {
        const digest = await subtle.digest("SHA-256", new TextEncoder().encode(String(text == null ? "" : text)));
        const bytes = new Uint8Array(digest);
        let hex = "";
        for (let i = 0; i < bytes.length; i++) hex += bytes[i].toString(16).padStart(2, "0");
        return hex;
    } catch (_) {
        return null;
    }
};
