// ═════════════════════════════════════════════════════════════════════════════
// utils/walletNfts.js — the NFTs of a wallet: what it holds, what it made
// ═════════════════════════════════════════════════════════════════════════════
// The wallet needs an account's NFTs twice: what they are worth, on every view
// (the headline total, the overview's gauge), and what they are, on the NFTs
// tab. createNftHoldings() is the one reader behind both:
//
//   owned     the NFTs the account holds editions of, all of them — the total
//             is their sum — read when the wallet opens;
//   created   the NFTs the account minted, whoever holds their editions now;
//   origins   who the account got what it holds from.
//             Only the tab shows these two, so they are read when it is first
//             shown, the created ones a page at a time.
//
// It answers with one frozen-by-convention snapshot (`onChange`), a new object
// each time something changed, so a view can compare it by identity:
//
//   phase         "idle" | "loading" | "ready" | "error", of the owned NFTs. A
//                 refresh that fails keeps what was read before.
//   owned         rows, latest acquisition first
//   capped        the account holds more than were read (OWNED_PAGES_MAX)
//   worth         thousandths of a PXS: the estimate of every edition held
//   created       rows, latest mint first — those read so far
//   createdPhase  as `phase`
//   createdMore   there are more to read (moreCreated)
//   origins       { [id]: { from, edition, gift, time } }: the latest edition
//                 of an NFT that the account got and still holds — who sold it,
//                 or gave it (`gift`), and when. null until it has been read
//
// A row is what a card of the tab prints:
//
//   id, author, permlink, title, category, nsfw, editions
//   width, height the artwork's size in pixels, 0 when the indexer has none
//   creator       the account minted it
//   held          editions of it the account holds (0: made it, kept none)
//   estimate      { millis, basis } of ONE edition — utils/nft estimateOf
//   worth         held × estimate, in thousandths of a PXS
//   asking        for an NFT that was never sold: the lowest price an edition
//                 is offered at, in thousandths of a PXS (0: not offered).
//                 Printed, never counted.
//   floor         the lowest price an edition can be bought at now, and
//   lastSale      the latest price paid for one, in thousandths of a PXS (0: none)
//   forSale       editions of it that can be bought now, whoever sells them
//
// Everything is the indexer's, which trails the chain by a block or two. After
// an NFT action sent from this session — from any dialog, the wallet's or not —
// the API's nft_* event names the block it landed in: that block is waited for,
// then everything is read again.
//
// The tab lays its cards out as a masonry, computed rather than measured: a
// card is its artwork, whose proportions the indexer knows before the artwork
// is read, between a header and a footer of a fixed height. layOut() places
// all of them for a given width, so the tab mounts only the cards in view,
// however many NFTs there are, and none ever moves while the artworks come in.

import { estimateOf, nftIdOf, toMillis } from "./nft";
import { accountNameOf } from "./reblog";

const PAGE = 100;
/** Pages of owned NFTs read for the total: 2,000 NFTs. */
const OWNED_PAGES_MAX = 20;
/** The account's NFT history, read back until every NFT it holds is accounted for, or that many pages. */
const HISTORY_PAGE = 500;
const HISTORY_PAGES_MAX = 10;
/** load() reads again only when the last answer is older than this. */
const FRESH_MS = 30_000;

const NFT_EVENTS = ["nft_minted", "nft_listed", "nft_unlisted", "nft_sold", "nft_transferred", "nft_burned"];

const NO_ROWS = Object.freeze([]);

export const NO_HOLDINGS = Object.freeze({
    phase: "idle",
    owned: NO_ROWS,
    capped: false,
    worth: 0,
    created: NO_ROWS,
    createdPhase: "idle",
    createdMore: false,
    origins: null,
});

/**
 * One row: `nft` are the terms of the NFT (author, permlink, editions),
 * `card` what describe() answered for its post (null when it knows none).
 */
const rowOf = (account, nft, held, card) => {
    const market = (card && card.nft) || null;
    const estimate = estimateOf(market);
    return {
        id: nft.nft_id,
        author: nft.author,
        permlink: nft.permlink,
        title: (card && card.title) || "",
        category: (card && card.category) || "",
        nsfw: !!(card && card.nsfw),
        width: (card && card.width) || 0,
        height: (card && card.height) || 0,
        editions: nft.editions,
        creator: nft.author === account,
        held,
        estimate,
        worth: held * estimate.millis,
        asking: estimate.millis === 0 && market && market.floor ? toMillis(market.floor.price) : 0,
        floor: market && market.floor ? toMillis(market.floor.price) : 0,
        lastSale: market && market.last_sale ? toMillis(market.last_sale.price) : 0,
        forSale: (market && market.for_sale) || 0,
    };
};

/**
 * Adds to `origins` what `events` — an account's NFT history, newest first,
 * page after page — say about where its editions came from. The first time an
 * edition of an NFT comes to the account is its latest; one that left the
 * account since (`gone`, carried from page to page) is skipped: it is not one
 * the account holds.
 */
export const traceOrigins = (origins, gone, account, events) => {
    for (const event of events) {
        const sale = event.type === "sale";
        const gift = event.type === "transfer";
        const burn = event.type === "burn";
        if (!sale && !gift && !burn) continue;
        const edition = nftIdOf(event.author, event.permlink, event.edition);
        const giver = sale ? event.seller : event.account;
        const taker = sale ? event.account : gift ? event.to : "";
        if (giver === taker) continue;
        if (giver === account) { gone.add(edition); continue; }
        if (taker !== account || gone.delete(edition)) continue;
        const id = nftIdOf(event.author, event.permlink);
        if (!origins[id]) origins[id] = { from: giver, edition: event.edition, gift, time: event.timestamp };
    }
    return origins;
};

/** `more` appended to `rows`, an NFT listed twice kept once (a list that moved between two pages). */
const append = (rows, more) => {
    const seen = new Set(rows.map((row) => row.id));
    return rows.concat(more.filter((row) => !seen.has(row.id) && seen.add(row.id)));
};

/**
 * The rows to list: the NFTs the account holds (`owned`), the ones it made
 * (`created`), or both — what it holds, then what it made and no longer holds.
 */
export const rowsFor = (holdings, owned, created) => {
    if (!owned) return created ? holdings.created : NO_ROWS;
    return created && holdings.created.length > 0 ? append(holdings.owned, holdings.created) : holdings.owned;
};

/**
 * @param {object}   params
 * @param {object}   params.api       PixaProxyAPI, initialized
 * @param {string}   params.account   whose NFTs
 * @param {function} params.onChange  called with each new snapshot
 * @returns {{account: string, api: object, load: function(boolean=): Promise<void>,
 *            loadCreated: function(boolean=): Promise<void>,
 *            loadDetails: function(): Promise<void>, moreCreated: function(): Promise<void>,
 *            dispose: function(): void}}
 */
export function createNftHoldings({ api, account, onChange }) {
    let state = NO_HOLDINGS;
    let disposed = false;
    let readAt = 0;
    // Only the newest read of a list may write; a read in flight is joined.
    let ownedRun = 0;
    let ownedRead = null;
    let createdRun = 0;
    let createdNext = null;

    const set = (change) => {
        if (disposed) return;
        state = { ...state, ...change };
        onChange(state);
    };

    const describe = async (nfts) => (nfts.length ? api.nft.describe(nfts) : NO_ROWS);

    // ── Owned ───────────────────────────────────────────────────────────
    const readOwned = async () => {
        const run = ++ownedRun;
        const current = () => !disposed && run === ownedRun;
        if (state.phase !== "ready") set({ phase: "loading" });
        try {
            const held = [];
            let start = null;
            let capped = false;
            for (let page = 0; ; page++) {
                if (page === OWNED_PAGES_MAX) { capped = true; break; }
                const answer = await api.nft.listOwned(account, start ? { limit: PAGE, start } : { limit: PAGE });
                if (!current()) return;
                held.push(...answer.nfts);
                if (!answer.has_more) break;
                start = answer.next_start;
            }
            const cards = await describe(held.map((row) => row.nft));
            if (!current()) return;
            const owned = append(NO_ROWS, held.map((row, i) => rowOf(account, row.nft, row.held, cards[i])));
            readAt = Date.now();
            set({ phase: "ready", owned, capped, worth: owned.reduce((sum, row) => sum + row.worth, 0) });
        } catch (e) {
            console.warn("[walletNfts] owned NFTs not read:", e && e.message);
            if (current() && state.phase !== "ready") set({ phase: "error" });
        }
    };

    /** Read what the account holds, unless that was just done. `force`: whatever the age of the last answer. */
    const load = (force) => {
        if (!force) {
            if (ownedRead) return ownedRead;
            if (state.phase === "ready" && Date.now() - readAt < FRESH_MS) return Promise.resolve();
        }
        const read = readOwned().finally(() => { if (ownedRead === read) ownedRead = null; });
        ownedRead = read;
        return read;
    };

    // ── Created ─────────────────────────────────────────────────────────
    const readCreated = async (start) => {
        const run = ++createdRun;
        const current = () => !disposed && run === createdRun;
        if (!start && state.createdPhase !== "ready") set({ createdPhase: "loading" });
        try {
            const answer = await api.nft.listCreated(account, start ? { limit: PAGE, start } : { limit: PAGE });
            if (!current()) return;
            const cards = await describe(answer.nfts);
            if (!current()) return;
            const rows = answer.nfts.map((nft, i) => rowOf(account, nft, nft.held_by_creator, cards[i]));
            createdNext = answer.next_start;
            set({
                createdPhase: "ready",
                created: append(start ? state.created : NO_ROWS, rows),
                createdMore: answer.has_more,
            });
        } catch (e) {
            console.warn("[walletNfts] created NFTs not read:", e && e.message);
            if (!current()) return;
            // A next page that cannot be read ends the list there: scrolling
            // must not ask for it again and again.
            if (start) set({ createdMore: false });
            else if (state.createdPhase !== "ready") set({ createdPhase: "error" });
        }
    };

    /** Read what the account minted: the first page, once — or again with `force`. */
    const loadCreated = (force) => (
        force || state.createdPhase === "idle" || state.createdPhase === "error" ? readCreated(null) : Promise.resolve()
    );

    let pageRead = null;
    /** The next page of what the account minted. */
    const moreCreated = () => {
        if (pageRead || !state.createdMore || !createdNext) return pageRead || Promise.resolve();
        pageRead = readCreated(createdNext).finally(() => { pageRead = null; });
        return pageRead;
    };

    // ── Where they came from ────────────────────────────────────────────
    let originsRun = 0;
    const readOrigins = async () => {
        const run = ++originsRun;
        const current = () => !disposed && run === originsRun;
        const origins = {};
        const gone = new Set();
        try {
            let start = null;
            for (let page = 0; page < HISTORY_PAGES_MAX; page++) {
                const answer = await api.nft.getAccountHistory(account, start ? { limit: HISTORY_PAGE, start } : { limit: HISTORY_PAGE });
                if (!current()) return;
                traceOrigins(origins, gone, account, answer.history);
                start = answer.next_start;
                if (!answer.has_more) break;
                if (state.phase === "ready" && state.owned.every((row) => row.creator || origins[row.id])) break;
            }
        } catch (e) {
            // The cards then name the author alone.
            console.warn("[walletNfts] NFT history not read:", e && e.message);
        }
        if (current()) set({ origins });
    };

    /** What only the tab shows, read once: the first page of what the account minted, and where the rest came from. */
    const loadDetails = () => {
        if (state.origins === null && originsRun === 0) readOrigins();
        return loadCreated();
    };

    // ── After an NFT action of this session ─────────────────────────────
    const onAction = async (payload) => {
        const block = payload && Number.isInteger(payload.blockNum) ? payload.blockNum : 0;
        try { if (block > 0) await api.nft.awaitIndexed(block); } catch (e) { /* read anyway */ }
        if (disposed) return;
        // The profile's NFTs tab reads the created ones alone.
        if (state.phase !== "idle") load(true);
        if (state.createdPhase === "ready") readCreated(null);
        if (originsRun > 0) readOrigins();
    };
    const emitter = api && api.eventEmitter;
    if (emitter && typeof emitter.on === "function") NFT_EVENTS.forEach((name) => emitter.on(name, onAction));

    return {
        account,
        api,
        load,
        loadCreated,
        loadDetails,
        moreCreated,
        dispose() {
            disposed = true;
            if (emitter && typeof emitter.off === "function") NFT_EVENTS.forEach((name) => emitter.off(name, onAction));
        },
    };
}

// ── Masonry ────────────────────────────────────────────────────────────────

/** Space between two cards, in px — the feed's. */
export const MASONRY_GAP = 16;
/** A column is at least this wide when there is more than one. */
const COLUMN_MIN = 260;

/** A card, around its artwork: the header (whose it is) and the footer (what it is worth), in px. */
export const CARD_HEADER = 84;
export const CARD_FOOTER = 64;

/** Taller or wider than this, an artwork is shown whole in a box of these proportions (height / width). */
const ASPECT_MIN = 0.4;
const ASPECT_MAX = 2.5;

/** height / width of the box a card's artwork gets: the artwork's own, a square when its size is unknown. */
export const aspectOf = (row) => (
    row.width > 0 && row.height > 0
        ? Math.min(ASPECT_MAX, Math.max(ASPECT_MIN, row.height / row.width))
        : 1
);

/**
 * Where every card goes in a grid `width` px wide: as many columns of equal
 * width as fit, each card under the column that is the shortest so far. A
 * card's place depends only on the cards before it, so rows added at the end
 * move none of the others.
 *
 * @param {object[]} rows
 * @param {number}   width
 * @param {number}   [count]  that many columns, instead of as many as fit
 * @returns {{columns: number, height: number,
 *            cells: Array<{left: number, top: number, width: number, height: number, artwork: number}>}}
 *          `artwork` is the height of the card's artwork; everything in whole px
 */
export const layOut = (rows, width, count = 0) => {
    if (!(width > 0) || rows.length === 0) return { columns: 0, height: 0, cells: [] };
    const columns = count > 0 ? count : Math.max(1, Math.floor((width + MASONRY_GAP) / (COLUMN_MIN + MASONRY_GAP)));
    const column = Math.max(1, Math.floor((width - (columns - 1) * MASONRY_GAP) / columns));
    // What the rounding above left over goes between the columns, so the last
    // one still ends at the right edge.
    const step = columns > 1 ? (width - column) / (columns - 1) : 0;
    const bottoms = new Array(columns).fill(0);
    const cells = rows.map((row) => {
        let shortest = 0;
        for (let i = 1; i < columns; i++) if (bottoms[i] < bottoms[shortest]) shortest = i;
        const artwork = Math.round(column * aspectOf(row));
        const cell = {
            left: Math.round(shortest * step),
            top: bottoms[shortest],
            width: column,
            height: CARD_HEADER + artwork + CARD_FOOTER,
            artwork,
        };
        bottoms[shortest] += cell.height + MASONRY_GAP;
        return cell;
    });
    return { columns, height: Math.max(...bottoms) - MASONRY_GAP, cells };
};

/** The account a wallet's NFTs are read for, from the dialog's account object ("" when there is none). */
export const holderOf = (account) => accountNameOf(account && (account.username || account.name));
