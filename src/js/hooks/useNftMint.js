import * as React from "preact/compat";
import { markMinted } from "../utils/nft";

const { useCallback, useEffect, useState } = React;

/* ════════════════════════════════════════════════════════════════════════
 * hooks/useNftMint — what a page needs for the card menu's "Mint NFTs".
 *
 * Feed, FeedPersonal and Profile each show artwork cards with the same ⋮
 * menu, and each used to carry its own copy of the wiring a menu dialog
 * takes (PromotePostDialog's: lazy component, open/closed state, handlers,
 * Suspense). The two halves of minting are here once instead:
 *
 *   useMintNftDialog({ api, account, fallback })
 *       → { onMintNft, mintNftDialog }
 *     `onMintNft(card)` is the menu's callback; `mintNftDialog` is the
 *     element to render (null until the entry is first used: the dialog's
 *     chunk — and the license wording it compiles — loads on first use and
 *     stays mounted afterwards, the card kept past the close so the dialog
 *     fades out on what it was showing). It is mounted by the page and not
 *     through pages/Index's dialog slot on purpose: that slot holds ONE
 *     dialog, and signing needs it for the active key (the unlock dialog),
 *     which would take the mint dialog down mid-mint.
 *
 *   useMintedCards(api, setCards)
 *     keeps a list of cards true to a mint: on the API's `nft_minted` —
 *     whichever dialog sent it, this page's or PostDialog's own — the card
 *     of that post is restated (utils/nft markMinted: a new object, so the
 *     memoized card repaints with its "Is a NFT" pill and its menu stops
 *     offering Mint, Edit and Delete). The indexer says the same on the
 *     post a block or two later; nothing has to be refetched.
 * ════════════════════════════════════════════════════════════════════════ */

const LazyMintNftDialog = React.lazy(() => import("../components/MintNftDialog"));

// Before its first use: not mounted at all.
const CLOSED = Object.freeze({ open: false, data: null });

export function useMintNftDialog({ api, account, fallback = null }) {
    const [state, setState] = useState(CLOSED);
    const onMintNft = useCallback((data) => { setState({ open: true, data }); }, []);
    const close = useCallback(() => { setState((s) => (s.open ? { open: false, data: s.data } : s)); }, []);

    const mintNftDialog = state.data ? (
        <React.Suspense fallback={fallback}>
            <LazyMintNftDialog
                open={state.open}
                onClose={close}
                api={api}
                account={account}
                data={state.data}
            />
        </React.Suspense>
    ) : null;

    return { onMintNft, mintNftDialog };
}

export function useMintedCards(api, setCards) {
    useEffect(() => {
        const emitter = api && api.eventEmitter;
        if (!emitter || typeof setCards !== "function") return undefined;
        const onMinted = (payload) => {
            if (!payload || !payload.author || !payload.permlink) return;
            setCards((prev) => markMinted(prev, payload.author, payload.permlink));
        };
        emitter.on("nft_minted", onMinted);
        return () => { emitter.off("nft_minted", onMinted); };
    }, [api, setCards]);
}
