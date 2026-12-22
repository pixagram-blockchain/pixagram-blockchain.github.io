import * as React from "preact/compat";
import { t, useLanguage } from "../utils/text";

/* ════════════════════════════════════════════════════════════════════════
 * NftPill — "Is a NFT", on the card of a post that is minted as an NFT.
 *
 * A white rounded pill at the top right of the post's image, just below the
 * card's header. The cards decide whether to show it (utils/nft isNftPost:
 * the post says `nft_minted`, or this session minted it) and where:
 *
 *   · `floating` (the default): absolutely placed in the corner of its
 *     positioned parent — the artwork's ButtonBase in PaperCard, a cover's in
 *     PaperCardBlog. It takes no room, so it never changes a card's height,
 *     and it is not a control: a click on it is a click on the image, which
 *     opens the post.
 *   · `floating={false}`: an inline pill, for a blog card that has no cover
 *     to sit on.
 *
 * `label`: other words in the same pill. The wallet's NFTs tab lists nothing
 * but NFTs, so there it says "Creator" on the ones the account minted.
 *
 * One static style object per variant and one text node: a card pays nothing
 * for it unless its post is an NFT.
 * ════════════════════════════════════════════════════════════════════════ */

const PILL = Object.freeze({
    display: "inline-flex",
    alignItems: "center",
    height: 22,
    padding: "0 10px",
    borderRadius: 11,
    backgroundColor: "#ffffff",
    color: "#000000",
    fontFamily: '"Industry Book", "Normative Pro"',
    fontSize: "0.75rem",
    fontWeight: "bold",
    lineHeight: "22px",
    letterSpacing: "0.02em",
    whiteSpace: "nowrap",
    userSelect: "none",
    // Stays readable on a white artwork.
    boxShadow: "0 1px 3px rgba(0, 0, 0, 0.45)",
});

const PILL_FLOATING = Object.freeze({
    ...PILL,
    position: "absolute",
    top: 10,
    right: 10,
    zIndex: 2,
    pointerEvents: "none",
});

const NftPill = React.memo(function NftPill({ floating = true, label = "" }) {
    useLanguage();
    return (
        <span style={floating ? PILL_FLOATING : PILL} data-nft-pill="">
            {label || t("components.paper_card.is_a_nft")}
        </span>
    );
});

export default NftPill;
