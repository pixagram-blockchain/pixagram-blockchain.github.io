import { useState, useEffect } from "preact/compat";
import { NO_HOLDINGS, createNftHoldings } from "../utils/walletNfts";

/* ════════════════════════════════════════════════════════════════════════
 * useCreatedNfts — the NFTs an account minted, for the NFTs tab of a profile.
 *
 * The reader is the wallet's (utils/walletNfts), asked only for its created
 * half. It starts the first time the tab is shown for an account and is kept
 * while the profile is, so coming back to the tab reads nothing again; an NFT
 * action sent from this session (a mint, a purchase, a new price) refreshes it.
 * ════════════════════════════════════════════════════════════════════════ */

/**
 * @param {object}  api      PixaProxyAPI
 * @param {string}  account  whose NFTs, "" until its profile has loaded (the
 *                           API is initialized by then)
 * @param {boolean} shown    the tab is on screen
 * @returns {{source: object|null, holdings: object}} the reader, and its latest snapshot
 */
const useCreatedNfts = (api, account, shown) => {
    const [wanted, setWanted] = useState("");
    if (shown && account && wanted !== account) setWanted(account);
    const reading = account && wanted === account ? account : "";

    const [source, setSource] = useState(null);
    const [holdings, setHoldings] = useState(NO_HOLDINGS);
    useEffect(() => {
        if (!api || !reading) return undefined;
        const reader = createNftHoldings({ api, account: reading, onChange: setHoldings });
        setHoldings(NO_HOLDINGS);
        setSource(reader);
        reader.loadCreated();
        return () => reader.dispose();
    }, [api, reading]);

    // Another profile: nothing of the previous one, not even for a frame.
    return source && source.account === reading
        ? { source, holdings }
        : { source: null, holdings: NO_HOLDINGS };
};

export default useCreatedNfts;
