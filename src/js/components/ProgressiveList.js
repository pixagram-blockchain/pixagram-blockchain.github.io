import { useEffect, useState } from "preact/hooks";

// ── ProgressiveList — a long list mounted a few rows per frame ───────────
//
// A thread of forty comments is a few hundred components. Mounted in one go it
// froze the post that had just been opened while its transition was running.
// The first rows (what fits on the screen) are drawn at once, the rest follow
// PER_FRAME at a time, below the fold and in order, so nothing on the screen
// moves. Rows that are drawn stay drawn: sorting the list, or a refresh that
// adds to it, does not start over. An empty list does (another thread loading).
//
//   <ProgressiveList items={comments}>{(comment, i) => <Row key=… />}</ProgressiveList>

const FIRST = 5;
const PER_FRAME = 2;

export default function ProgressiveList({ items, children: renderRow }) {
    const total = items.length;
    const [drawn, setDrawn] = useState(FIRST);

    useEffect(() => {
        if (total === 0) { setDrawn(FIRST); return undefined; }
        if (drawn >= total) return undefined;
        const frame = requestAnimationFrame(() => setDrawn(drawn + PER_FRAME));
        return () => cancelAnimationFrame(frame);
    }, [drawn, total]);

    return drawn >= total ? items.map(renderRow) : items.slice(0, drawn).map(renderRow);
}
