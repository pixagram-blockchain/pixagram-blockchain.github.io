import * as React from "preact/compat";
import withStyles from "@material-ui/core/styles/withStyles";
import Dialog from "@material-ui/core/Dialog";
import IconButton from "@material-ui/core/IconButton";
import ButtonBase from "@material-ui/core/ButtonBase";
import Typography from "@material-ui/core/Typography";
import CircularProgress from "@material-ui/core/CircularProgress";
import CloseIcon from "@material-ui/icons/Close";
import HistoryRounded from "@material-ui/icons/HistoryRounded";

import { inspectImageDataUri } from "../utils/api/sanitizer";
import { isStoreBuild, getStoreName } from "../utils/store";
import { formatDate, formatInteger } from "../utils/numberFormat";
import { t, useLanguage } from "../utils/text";
import { diffWords, diffText, EQUAL, DELETE } from "../utils/textDiff";
import {
    BODY, META, FIELD,
    bodyKindOf, maskDataUris, metaChanges, metaSummaryOf, isNsfwMeta, isDeletedMeta,
    historyRefOf, changedOf, needsBodies, weightOf, base64Bytes, fingerprint,
} from "../utils/postHistory";

const { useState, useEffect, useCallback, useMemo, useRef } = React;

/* ════════════════════════════════════════════════════════════════════════
 * PostHistoryDialog — what a post or a comment was, version by version.
 *
 * An author can change a post after it was published: its title, its tags
 * and description, its text, the artwork itself. The chain keeps the latest
 * state; the indexer keeps them all (api.content.getPostHistory — Pixamind's
 * pixamind_content.get_post_history). This dialog lists them, newest first,
 * and for the one picked shows either what it changed from the version
 * before ("Changes") or what it was in full ("This version"):
 *
 *   title     word by word: taken out struck through, put in highlighted
 *   content   a text the same way, the lines that did not move folded away;
 *             an artwork as two pictures, before and after
 *   details   json_metadata key by key: tags added and removed, switches
 *             flipped (NSFW, original content), texts and pictures replaced
 *
 * It opens from anywhere through one event, like the Data Inspector:
 *
 *   actions.trigger_post_history({ author, permlink, data })
 *
 * (pages/Index.js: dispatcher "POST_HISTORY" → dialog registry
 * `post_history`). `data`, optional, is the card or comment it was opened
 * from: it names the post when `author` / `permlink` do not, and carries the
 * NSFW label the listing gave it.
 *
 * What is loaded: the list of versions first, WITHOUT their bodies (an
 * artwork is its body, up to a megabyte per version), then the bodies of the
 * one or two versions on screen, kept while they fit BODY_CACHE_CHARS.
 *
 * Three things it holds itself to:
 *
 *   · Nothing here is markup. A body is the text its author sent, shown as
 *     text nodes; a picture is shown only after the app's one gate for
 *     base64 pictures passed it (inspectImageDataUri), and a picture named
 *     by an address is never fetched — its address is printed.
 *   · Mature content follows the reader's settings, as on the cards, and an
 *     earlier version is not a way around them. With "show NSFW" off, the
 *     pictures of a post labelled NSFW in ANY of its versions are blurred
 *     (an author may have replaced the picture and dropped the label), and
 *     every other picture is first classified on this device. In the store
 *     builds a mature picture is not shown at all (utils/store.js). Like the
 *     cards, it fails open: a classifier that cannot run hides nothing.
 *   · A deleted post stays deleted. Pixagram deletes softly — a flag in
 *     json_metadata, and the artwork wiped from the body — because a post
 *     that has votes cannot leave the chain. The history still holds what
 *     was there before; for a post whose latest version is marked deleted
 *     the dialog says so and shows none of it.
 * ════════════════════════════════════════════════════════════════════════ */

// Versions read per call (the node's maximum), and how many a list goes up to.
const LIST_PAGE = 100;
const LIST_MAX = 1000;
// Bodies kept in memory, in characters: about three artworks at their largest.
const BODY_CACHE_CHARS = 3200000;
// Lines kept around a change; the rest of an unchanged passage is folded.
const CONTEXT_LINES = 2;
// A version's text is printed up to here until the reader asks for all of it.
const FULL_TEXT_CHARS = 12000;
// A text of the details longer than this, or of several lines, is compared
// like a body (folded lines) and not like a title (one sentence).
const SENTENCE_CHARS = 140;
const VALUE_CHARS = 280;

const MOBILE = "@media (max-width: 767px)";
const MONO = "'Geist Mono', monospace";
const HEADING = '"Industry Book", "Normative Pro"';

const K = "components.post_history_dialog.";

const styles = () => ({
    dialog: {
        "& .MuiDialog-paper": {
            backgroundColor: "#181818",
            color: "#ddd",
            borderRadius: 21,
            width: "100%",
            maxWidth: 1040,
            // Measured visible height (utils/viewport), not vh: on phones vh
            // counts the hidden toolbar and pushes the bottom off screen.
            height: "calc(var(--app-h, 100vh) * 0.86)",
            maxHeight: "calc(var(--app-h, 100vh) * 0.86)",
            margin: 16,
            overflow: "hidden",
            display: "flex",
            flexDirection: "column",
        },
        [MOBILE]: {
            "& .MuiDialog-paper": { margin: 0, borderRadius: 0, height: "100%", maxHeight: "100%", maxWidth: "100%" },
        },
    },
    titleBar: {
        display: "flex",
        alignItems: "center",
        gap: 12,
        padding: "14px 12px 12px 20px",
        borderBottom: "1px solid #262626",
        flexShrink: 0,
    },
    titleIcon: { color: "#888", flexShrink: 0 },
    titleText: { flex: 1, minWidth: 0 },
    heading: { color: "#fff", fontWeight: "bold", fontFamily: HEADING, fontSize: "1.1rem", lineHeight: 1.3 },
    subject: {
        color: "#888",
        fontSize: "0.8rem",
        overflow: "hidden",
        textOverflow: "ellipsis",
        whiteSpace: "nowrap",
    },
    subjectTitle: { color: "#bbb" },
    closeButton: { color: "#888", "&:hover": { color: "#ddd" } },

    body: { display: "flex", flex: 1, minHeight: 0, [MOBILE]: { flexDirection: "column" } },
    centered: {
        flex: 1,
        display: "flex",
        flexDirection: "column",
        alignItems: "center",
        justifyContent: "center",
        gap: 14,
        padding: "24px 32px",
        textAlign: "center",
        color: "#999",
        fontSize: "0.9rem",
        lineHeight: 1.5,
    },
    centeredStrong: { color: "#ddd", fontFamily: HEADING, fontWeight: "bold", fontSize: "1rem" },
    linkButton: {
        color: "#bbb",
        textDecoration: "underline",
        fontSize: "0.85rem",
        padding: "2px 6px",
        borderRadius: 8,
        "&:hover": { color: "#fff" },
    },

    // ── The versions, newest first: a column on a desktop, a strip on a phone.
    versions: {
        width: 264,
        flexShrink: 0,
        overflowY: "auto",
        borderRight: "1px solid #262626",
        padding: "10px 8px 16px 8px",
        "&::-webkit-scrollbar": { width: 4, height: 4 },
        "&::-webkit-scrollbar-thumb": { background: "#2c2c2c", borderRadius: 6 },
        [MOBILE]: {
            width: "100%",
            display: "flex",
            gap: 6,
            overflowX: "auto",
            overflowY: "hidden",
            borderRight: "none",
            borderBottom: "1px solid #262626",
            padding: "8px 10px",
            WebkitOverflowScrolling: "touch",
        },
    },
    version: {
        display: "block",
        width: "100%",
        textAlign: "left",
        padding: "9px 12px 10px 12px",
        borderRadius: 14,
        color: "#bbb",
        marginBottom: 2,
        "&:hover": { backgroundColor: "#202020" },
        "&:focus-visible": { outline: "2px solid #666", outlineOffset: -2 },
        [MOBILE]: { width: "auto", minWidth: 148, flexShrink: 0, marginBottom: 0 },
    },
    versionSelected: { backgroundColor: "#262626 !important", color: "#fff" },
    versionHead: { display: "flex", alignItems: "center", gap: 8 },
    versionName: { fontFamily: HEADING, fontWeight: "bold", fontSize: "0.9rem", whiteSpace: "nowrap" },
    versionBadge: {
        fontSize: "0.65rem",
        lineHeight: 1,
        padding: "3px 7px",
        borderRadius: 8,
        border: "1px solid #3a3a3a",
        color: "#999",
        whiteSpace: "nowrap",
    },
    versionDate: { display: "block", fontSize: "0.75rem", color: "#888", marginTop: 3, whiteSpace: "nowrap" },
    versionWhat: {
        display: "block",
        fontSize: "0.75rem",
        color: "#777",
        marginTop: 2,
        overflow: "hidden",
        textOverflow: "ellipsis",
        whiteSpace: "nowrap",
    },
    versionsNote: { color: "#666", fontSize: "0.72rem", lineHeight: 1.4, padding: "10px 12px 0 12px", [MOBILE]: { display: "none" } },

    // ── The version picked.
    detail: {
        flex: 1,
        minWidth: 0,
        minHeight: 0,
        overflowY: "auto",
        padding: "16px 22px 28px 22px",
        "&::-webkit-scrollbar": { width: 6 },
        "&::-webkit-scrollbar-thumb": { background: "#2c2c2c", borderRadius: 6 },
        [MOBILE]: { padding: "14px 14px 24px 14px", WebkitOverflowScrolling: "touch" },
    },
    detailHead: { display: "flex", alignItems: "flex-start", flexWrap: "wrap", gap: "10px 16px", marginBottom: 6 },
    detailTitle: { flex: 1, minWidth: 180 },
    detailName: { color: "#fff", fontFamily: HEADING, fontWeight: "bold", fontSize: "1rem" },
    detailFacts: { color: "#888", fontSize: "0.78rem", marginTop: 2 },
    modes: { display: "inline-flex", padding: 3, borderRadius: 14, backgroundColor: "#101010", flexShrink: 0 },
    mode: {
        padding: "6px 14px",
        borderRadius: 11,
        fontSize: "0.8rem",
        fontFamily: HEADING,
        color: "#888",
        "&:hover": { color: "#ddd" },
        "&:focus-visible": { outline: "2px solid #666" },
    },
    modeOn: { backgroundColor: "#2a2a2a", color: "#fff !important" },

    section: { marginTop: 20 },
    sectionLabel: {
        color: "#888",
        fontSize: "0.68rem",
        textTransform: "uppercase",
        letterSpacing: "0.08em",
        marginBottom: 8,
    },
    note: { color: "#888", fontSize: "0.85rem", lineHeight: 1.5 },
    notice: {
        marginTop: 16,
        padding: "12px 14px",
        borderRadius: 14,
        backgroundColor: "#202020",
        color: "#bbb",
        fontSize: "0.85rem",
        lineHeight: 1.5,
    },
    spinner: { display: "flex", alignItems: "center", gap: 10, color: "#888", fontSize: "0.85rem", padding: "6px 0" },

    // ── Text. Everything an author wrote is printed with these: as it was
    //    typed (pre-wrap), never as markup.
    sentence: { color: "#ddd", fontSize: "1rem", lineHeight: 1.55, whiteSpace: "pre-wrap", overflowWrap: "anywhere" },
    text: {
        borderRadius: 14,
        border: "1px solid #2a2a2a",
        overflow: "hidden",
        fontSize: "0.86rem",
        lineHeight: 1.6,
    },
    same: { padding: "6px 14px", color: "#999", whiteSpace: "pre-wrap", overflowWrap: "anywhere" },
    changed: {
        padding: "8px 14px 8px 11px",
        color: "#ddd",
        backgroundColor: "#1f1f1f",
        borderLeft: "3px solid #777",
        whiteSpace: "pre-wrap",
        overflowWrap: "anywhere",
    },
    fold: {
        display: "block",
        width: "100%",
        padding: "5px 14px",
        textAlign: "left",
        color: "#777",
        backgroundColor: "#141414",
        fontSize: "0.74rem",
        "&:hover": { color: "#ccc", backgroundColor: "#1a1a1a" },
        "&:focus-visible": { outline: "2px solid #666", outlineOffset: -2 },
    },
    // No colour says which is which: the app is black and white, and red and
    // green would also fail one reader in twelve. Taken out is dim and struck
    // through; put in is white on a lighter ground.
    // Greyscale, like the rest of the app: what was removed sinks (darker,
    // struck through), what was added stands out (lighter).
    del: {
        color: "#8c8c8c",
        textDecoration: "line-through",
        textDecorationColor: "#9a9a9a",
        backgroundColor: "rgba(0, 0, 0, 0.38)",
        borderRadius: 3,
        boxDecorationBreak: "clone",
        WebkitBoxDecorationBreak: "clone",
    },
    ins: {
        color: "#fff",
        textDecoration: "none",
        backgroundColor: "rgba(255, 255, 255, 0.17)",
        borderRadius: 3,
        boxDecorationBreak: "clone",
        WebkitBoxDecorationBreak: "clone",
    },
    lineBreak: { opacity: 0.6, userSelect: "none" },
    plain: {
        padding: "10px 14px",
        color: "#ccc",
        whiteSpace: "pre-wrap",
        overflowWrap: "anywhere",
    },

    // ── Pictures.
    pair: {
        display: "grid",
        gridTemplateColumns: "1fr 1fr",
        gap: 14,
        alignItems: "start",
        [MOBILE]: { gridTemplateColumns: "1fr" },
    },
    side: { minWidth: 0 },
    sideLabel: { color: "#999", fontSize: "0.75rem", fontFamily: HEADING, marginBottom: 6 },
    picture: { margin: 0, minWidth: 0 },
    pictureFrame: {
        position: "relative",
        overflow: "hidden",
        borderRadius: 14,
        backgroundColor: "#0c0c0c",
        display: "flex",
        alignItems: "center",
        justifyContent: "center",
        minHeight: 96,
    },
    pictureImg: {
        display: "block",
        width: "100%",
        height: "auto",
        maxHeight: 440,
        objectFit: "contain",
        imageRendering: "pixelated",
        userSelect: "none",
    },
    pictureSmall: { maxWidth: 260, "& $pictureImg": { maxHeight: 180 } },
    pictureBlurred: { filter: "blur(28px)", transform: "scale(1.15)" },
    pictureVeil: {
        position: "absolute",
        top: 0,
        right: 0,
        bottom: 0,
        left: 0,
        display: "flex",
        alignItems: "center",
        justifyContent: "center",
        padding: 12,
        textAlign: "center",
        color: "#ddd",
        fontSize: "0.8rem",
        backgroundColor: "rgba(0, 0, 0, 0.35)",
    },
    pictureFacts: { color: "#777", fontSize: "0.72rem", fontFamily: MONO, marginTop: 6 },
    pictureNote: {
        padding: "18px 14px",
        borderRadius: 14,
        backgroundColor: "#141414",
        color: "#888",
        fontSize: "0.82rem",
        lineHeight: 1.5,
    },

    // ── Details.
    row: {
        display: "grid",
        gridTemplateColumns: "150px 1fr",
        gap: "4px 16px",
        padding: "10px 0",
        borderTop: "1px solid #242424",
        "&:first-child": { borderTop: "none", paddingTop: 0 },
        [MOBILE]: { gridTemplateColumns: "1fr" },
    },
    rowLabel: { color: "#999", fontSize: "0.82rem", minWidth: 0, overflowWrap: "anywhere" },
    rowPath: { display: "block", color: "#666", fontFamily: MONO, fontSize: "0.7rem", marginTop: 2 },
    rowValue: { minWidth: 0, color: "#ddd", fontSize: "0.88rem", lineHeight: 1.55 },
    chips: { display: "flex", flexWrap: "wrap", gap: 6 },
    chip: {
        padding: "3px 10px",
        borderRadius: 10,
        backgroundColor: "#242424",
        color: "#bbb",
        fontSize: "0.8rem",
        overflowWrap: "anywhere",
    },
    chipAdded: { backgroundColor: "rgba(255, 255, 255, 0.17)", color: "#fff", textDecoration: "none" },
    chipRemoved: {
        backgroundColor: "transparent",
        border: "1px solid #333",
        color: "#7d7d7d",
        textDecoration: "line-through",
    },
    value: { fontFamily: MONO, fontSize: "0.8rem", overflowWrap: "anywhere", whiteSpace: "pre-wrap" },
    arrow: { color: "#666", margin: "0 8px", userSelect: "none" },

    statusBar: {
        display: "flex",
        alignItems: "center",
        flexWrap: "wrap",
        gap: "4px 18px",
        padding: "8px 20px",
        borderTop: "1px solid #262626",
        color: "#777",
        fontSize: "0.72rem",
        minHeight: 36,
        flexShrink: 0,
        [MOBILE]: { padding: "6px 12px" },
    },
    legend: { display: "inline-flex", alignItems: "center", gap: 12 },
    statusEnd: { marginLeft: "auto" },
});

// ── Pictures and mature content ──────────────────────────────────────────
// See the header: with "show NSFW" off, a picture nobody labelled is asked
// to the on-device classifier before it is shown (utils/nsfw.js, the cards'
// own). One answer per picture, kept for the session.

const STORE_BUILD = isStoreBuild();
const PICTURE_VERDICTS_MAX = 64;
const pictureVerdicts = new Map();   // picture → Promise<boolean>
let classifier = null;

function loadClassifier() {
    if (!classifier) {
        classifier = import("../utils/nsfw")
            .then((m) => (m && (m.default || m)) || null)
            .catch(() => { classifier = null; return null; });
    }
    return classifier;
}

function dataUriBlob(uri) {
    const comma = uri.indexOf(",");
    const binary = atob(uri.slice(comma + 1));
    const bytes = new Uint8Array(binary.length);
    for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
    return new Blob([bytes], { type: uri.slice(5, uri.indexOf(";")) });
}

/** Whether this device calls a picture mature; false when it cannot say. */
function isMaturePicture(uri, info) {
    const key = uri.length + ":" + fingerprint(uri);
    let verdict = pictureVerdicts.get(key);
    if (!verdict) {
        verdict = loadClassifier()
            .then((mod) => {
                if (!mod || typeof mod.classifyImage !== "function") return false;
                return mod.classifyImage(dataUriBlob(uri), { width: info.width, height: info.height })
                    .then((answer) => !!(answer && answer.ok && answer.nsfw));
            })
            .catch(() => false);
        if (pictureVerdicts.size >= PICTURE_VERDICTS_MAX) pictureVerdicts.delete(pictureVerdicts.keys().next().value);
        pictureVerdicts.set(key, verdict);
    }
    return verdict;
}

const FORMATS = Object.freeze({
    "image/webp": "WebP", "image/png": "PNG", "image/gif": "GIF", "image/jpeg": "JPEG", "image/svg+xml": "SVG",
});

/**
 * One picture of a version: an artwork, a cover. `gate` says how mature
 * content is treated here — { show: the reader chose to see NSFW,
 * labelled: a version of this post carries the NSFW label }.
 */
const HistoryPicture = React.memo(function HistoryPicture({ classes, src, gate, small }) {
    useLanguage();
    // The app's one gate for base64 pictures: well-formed, the declared type
    // matching the file's first bytes, no decompression bomb, a safe SVG.
    const info = useMemo(() => inspectImageDataUri(src), [src]);
    const show = !!(gate && gate.show);
    const labelled = !!(gate && gate.labelled);
    const asks = info.ok && !show && !labelled;
    const [answer, setAnswer] = useState(null);   // { src, mature } | null

    useEffect(() => {
        if (!asks) return undefined;
        let cancelled = false;
        isMaturePicture(src, info).then((mature) => { if (!cancelled) setAnswer({ src, mature }); });
        return () => { cancelled = true; };
    }, [src, asks]); // eslint-disable-line react-hooks/exhaustive-deps

    if (!info.ok) return <div className={classes.pictureNote}>{t(K + "picture_blocked")}</div>;

    const verdict = answer && answer.src === src ? answer.mature : null;
    const pending = asks && verdict === null;
    const mature = !show && (labelled || verdict === true);
    if (mature && STORE_BUILD) {
        return <div className={classes.pictureNote}>{t(K + "picture_not_in_store", { store: getStoreName() })}</div>;
    }

    const comma = src.indexOf(",");
    const facts = [
        info.width > 0 && info.height > 0 ? info.width + " × " + info.height : "",
        weightOf(base64Bytes(src.slice(comma + 1))),
        FORMATS[info.mime] || info.mime || "",
    ].filter(Boolean).join(" · ");

    return (
        <figure className={classes.picture + (small ? " " + classes.pictureSmall : "")}>
            <div className={classes.pictureFrame}>
                {pending ? (
                    <CircularProgress size={22} style={{ color: "#666" }} />
                ) : (
                    <img
                        src={src}
                        alt=""
                        draggable={false}
                        referrerPolicy="no-referrer"
                        className={classes.pictureImg + (mature ? " " + classes.pictureBlurred : "")}
                    />
                )}
                {mature ? <span className={classes.pictureVeil}>{t(K + "picture_sensitive")}</span> : null}
            </div>
            <figcaption className={classes.pictureFacts}>{facts}</figcaption>
        </figure>
    );
});

// ── Text ─────────────────────────────────────────────────────────────────

const WHITESPACE_ONLY = /^\s+$/;

/** The parts of a comparison, as text nodes: kept, taken out, put in. */
function Parts({ classes, parts }) {
    // All of it replaced by something else: the old above, the new below.
    // (Inside a sentence the two stand side by side, where the change is.)
    if (parts.length === 2 && parts[0].op === DELETE && parts[1].op !== EQUAL) {
        return (
            <React.Fragment>
                <del className={classes.del}>{parts[0].text.replace(/\n+$/, "")}</del>
                <br />
                <ins className={classes.ins}>{parts[1].text}</ins>
            </React.Fragment>
        );
    }
    return parts.map((part, i) => {
        if (part.op === EQUAL) return <span key={i}>{part.text}</span>;
        const Tag = part.op === DELETE ? "del" : "ins";
        // A change of line breaks alone has nothing to strike through or to
        // highlight: each one is drawn.
        if (WHITESPACE_ONLY.test(part.text) && part.text.indexOf("\n") !== -1) {
            return (
                <Tag key={i} className={part.op === DELETE ? classes.del : classes.ins}>
                    {part.text.split("\n").map((piece, j, all) => (
                        <React.Fragment key={j}>
                            {piece}
                            {j < all.length - 1 ? <React.Fragment><span className={classes.lineBreak}>↵</span>{"\n"}</React.Fragment> : null}
                        </React.Fragment>
                    ))}
                </Tag>
            );
        }
        return <Tag key={i} className={part.op === DELETE ? classes.del : classes.ins}>{part.text}</Tag>;
    });
}

/** Two short texts, as one sentence. */
const SentenceChanges = React.memo(function SentenceChanges({ classes, before, after }) {
    useLanguage();
    const parts = useMemo(() => diffWords(before, after), [before, after]);
    if (before === after) return <div className={classes.note}>{t(K + "no_visible_change")}</div>;
    return <div className={classes.sentence}><Parts classes={classes} parts={parts} /></div>;
});

/**
 * Two texts of any length: the passages that changed, each with a couple of
 * lines around it; the rest folded, one click away.
 */
const TextChanges = React.memo(function TextChanges({ classes, before, after }) {
    useLanguage();
    const diff = useMemo(() => {
        const a = maskDataUris(before);
        const b = maskDataUris(after);
        return { ...diffText(a.text, b.text), pictures: a.pictures + b.pictures };
    }, [before, after]);
    const [unfolded, setUnfolded] = useState(null);   // { diff, open: Set<block index> }
    const open = unfolded && unfolded.diff === diff ? unfolded.open : null;
    const unfold = useCallback((index) => {
        setUnfolded((was) => {
            const next = new Set(was && was.diff === diff ? was.open : []);
            next.add(index);
            return { diff, open: next };
        });
    }, [diff]);

    if (diff.tooLarge) return <div className={classes.notice}>{t(K + "text_too_long")}</div>;
    if (diff.identical) return <div className={classes.note}>{t(K + "no_visible_change")}</div>;

    const last = diff.blocks.length - 1;
    const rows = [];
    diff.blocks.forEach((block, index) => {
        if (block.type === "change") {
            rows.push(<div key={index} className={classes.changed}><Parts classes={classes} parts={block.parts} /></div>);
            return;
        }
        const lines = block.lines;
        // Lines kept below the change above, and above the change below.
        const head = index === 0 ? 0 : CONTEXT_LINES;
        const tail = index === last ? 0 : CONTEXT_LINES;
        if ((open && open.has(index)) || lines.length <= head + tail + 1) {
            rows.push(<div key={index} className={classes.same}>{lines.join("\n")}</div>);
            return;
        }
        if (head) rows.push(<div key={index + "h"} className={classes.same}>{lines.slice(0, head).join("\n")}</div>);
        rows.push(
            <ButtonBase key={index + "f"} className={classes.fold} onClick={() => unfold(index)}>
                {t(K + "unchanged_lines", { count: formatInteger(lines.length - head - tail) })}
            </ButtonBase>
        );
        if (tail) rows.push(<div key={index + "t"} className={classes.same}>{lines.slice(-tail).join("\n")}</div>);
    });

    return (
        <React.Fragment>
            <div className={classes.text}>{rows}</div>
            {diff.pictures > 0 ? <div className={classes.note} style={{ marginTop: 8 }}>{t(K + "pictures_as_marks")}</div> : null}
        </React.Fragment>
    );
});

/** A text as it was written, in full. */
const PlainText = React.memo(function PlainText({ classes, text }) {
    useLanguage();
    const masked = useMemo(() => maskDataUris(text), [text]);
    const [all, setAll] = useState(null);   // the text shown in full, when asked
    const whole = all === masked.text;
    const long = masked.text.length > FULL_TEXT_CHARS;
    return (
        <React.Fragment>
            <div className={classes.text}>
                <div className={classes.plain}>{long && !whole ? masked.text.slice(0, FULL_TEXT_CHARS) + "…" : masked.text}</div>
                {long && !whole ? (
                    <ButtonBase className={classes.fold} onClick={() => setAll(masked.text)}>{t(K + "show_everything")}</ButtonBase>
                ) : null}
            </div>
            {masked.pictures > 0 ? <div className={classes.note} style={{ marginTop: 8 }}>{t(K + "pictures_as_marks")}</div> : null}
        </React.Fragment>
    );
});

// ── Content (a version's body) ───────────────────────────────────────────

/** One body, whatever it holds. */
function Body({ classes, body, gate }) {
    const kind = bodyKindOf(body);
    if (kind === BODY.PICTURE) return <HistoryPicture classes={classes} src={body.trim()} gate={gate} />;
    if (kind === BODY.ERASED) return <div className={classes.pictureNote}>{t(K + "artwork_erased")}</div>;
    if (kind === BODY.EMPTY) return <div className={classes.pictureNote}>{t(K + "empty")}</div>;
    return <PlainText classes={classes} text={body} />;
}

/** What an edit changed in the body: two texts compared, or the two bodies side by side. */
function BodyChanges({ classes, before, after, gate }) {
    if (before === after) return <div className={classes.note}>{t(K + "no_visible_change")}</div>;
    if (bodyKindOf(before) === BODY.TEXT && bodyKindOf(after) === BODY.TEXT) {
        return <TextChanges classes={classes} before={before} after={after} />;
    }
    return (
        <div className={classes.pair}>
            <div className={classes.side}>
                <div className={classes.sideLabel}>{t(K + "before")}</div>
                <Body classes={classes} body={before} gate={gate} />
            </div>
            <div className={classes.side}>
                <div className={classes.sideLabel}>{t(K + "after")}</div>
                <Body classes={classes} body={after} gate={gate} />
            </div>
        </div>
    );
}

// ── Details (json_metadata) ──────────────────────────────────────────────

// The keys Pixagram writes, by the names the app already gives them where it
// has some (the Details tab of a post, EditPostDialog). "NSFW" is not
// translated anywhere in the app. Any other key shows as it is spelt.
const META_LABELS = Object.freeze({
    tags: "words.tags",
    description: "words.description",
    oc: "components.post_dialog.original_content",
    ai: "components.post_dialog.ai_used",
    image: K + "cover",
    license: K + "license",
    deleted: "components.edit_post_dialog.deleted",
    format: K + "format",
    app: K + "app",
});

function MetaLabel({ classes, path }) {
    const cut = path.indexOf(".");
    const top = cut === -1 ? path : path.slice(0, cut);
    const known = Object.prototype.hasOwnProperty.call(META_LABELS, top);
    return (
        <div className={classes.rowLabel}>
            {top === "nsfw" ? "NSFW" : known ? t(META_LABELS[top]) : <span className={classes.value}>{top}</span>}
            {cut === -1 ? null : <span className={classes.rowPath}>{path.slice(cut + 1)}</span>}
        </div>
    );
}

const switchWord = (value) => t(K + (value === true ? "yes" : value === false ? "no" : "not_declared"));

/** A value of the details as text: a word as it is, anything else as JSON, cut when long. */
const valueText = (value) => {
    if (value === undefined || value === null || value === "") return "—";
    let text = typeof value === "string" ? value : "";
    if (typeof value !== "string") {
        try { text = JSON.stringify(value); } catch (e) { text = String(value); }
    }
    return text.length > VALUE_CHARS ? text.slice(0, VALUE_CHARS) + "…" : text;
};

/** A picture of the details: shown when it is one the gate lets through, its address printed otherwise. */
function MetaPicture({ classes, value, gate }) {
    if (!value) return <span className={classes.value}>—</span>;
    if (/^data:image\//i.test(value)) return <HistoryPicture classes={classes} src={value} gate={gate} small />;
    return <span className={classes.value}>{valueText(value)}</span>;
}

function MetaChange({ classes, change, gate }) {
    let value;
    if (change.kind === META.LIST) {
        value = change.reordered ? (
            <span className={classes.note}>{t(K + "order_changed")}</span>
        ) : (
            <div className={classes.chips}>
                {change.removed.map((word, i) => <del key={"r" + i} className={classes.chip + " " + classes.chipRemoved}>{word}</del>)}
                {change.added.map((word, i) => <ins key={"a" + i} className={classes.chip + " " + classes.chipAdded}>{word}</ins>)}
            </div>
        );
    } else if (change.kind === META.SWITCH) {
        value = (
            <span>
                <del className={classes.del}>{switchWord(change.before)}</del>
                <span className={classes.arrow}>→</span>
                <ins className={classes.ins}>{switchWord(change.after)}</ins>
            </span>
        );
    } else if (change.kind === META.TEXT) {
        const long = change.before.length > SENTENCE_CHARS || change.after.length > SENTENCE_CHARS
            || change.before.indexOf("\n") !== -1 || change.after.indexOf("\n") !== -1;
        value = long
            ? <TextChanges classes={classes} before={change.before} after={change.after} />
            : <SentenceChanges classes={classes} before={change.before} after={change.after} />;
    } else if (change.kind === META.PICTURE) {
        value = (
            <div className={classes.pair}>
                <div className={classes.side}>
                    <div className={classes.sideLabel}>{t(K + "before")}</div>
                    <MetaPicture classes={classes} value={change.before} gate={gate} />
                </div>
                <div className={classes.side}>
                    <div className={classes.sideLabel}>{t(K + "after")}</div>
                    <MetaPicture classes={classes} value={change.after} gate={gate} />
                </div>
            </div>
        );
    } else {
        value = (
            <span className={classes.value}>
                <del className={classes.del}>{valueText(change.before)}</del>
                <span className={classes.arrow}>→</span>
                <ins className={classes.ins}>{valueText(change.after)}</ins>
            </span>
        );
    }
    return (
        <div className={classes.row}>
            <MetaLabel classes={classes} path={change.path} />
            <div className={classes.rowValue}>{value}</div>
        </div>
    );
}

/** What an edit changed in the details. */
const MetaChanges = React.memo(function MetaChanges({ classes, before, after, gate }) {
    useLanguage();
    const { changes, more } = useMemo(() => metaChanges(before, after), [before, after]);
    // The node compares the two strings, this compares what they say: an edit
    // that wrote the same details again, in another order, lands here.
    if (changes.length === 0) return <div className={classes.note}>{t(K + "nothing_shown_changed")}</div>;
    return (
        <div>
            {changes.map((change) => <MetaChange key={change.kind + ":" + change.path} classes={classes} change={change} gate={gate} />)}
            {more > 0 ? <div className={classes.note} style={{ marginTop: 8 }}>{t(K + "other_changes", { count: formatInteger(more) })}</div> : null}
        </div>
    );
});

/** What a version says of itself in the details. */
const MetaSummary = React.memo(function MetaSummary({ classes, json, gate }) {
    useLanguage();
    const meta = useMemo(() => metaSummaryOf(json), [json]);
    const rows = [];
    const row = (path, value) => rows.push(
        <div key={path} className={classes.row}>
            <MetaLabel classes={classes} path={path} />
            <div className={classes.rowValue}>{value}</div>
        </div>
    );
    if (meta.tags.length) {
        row("tags", <div className={classes.chips}>{meta.tags.map((tag, i) => <span key={i} className={classes.chip}>{tag}</span>)}</div>);
    }
    if (meta.description) row("description", <div className={classes.sentence} style={{ fontSize: "0.88rem" }}>{meta.description}</div>);
    if (meta.nsfw) row("nsfw", switchWord(true));
    if (meta.oc !== null) row("oc", switchWord(meta.oc));
    if (meta.ai) row("ai", meta.ai);
    if (/^data:image\//i.test(meta.cover)) row("image", <HistoryPicture classes={classes} src={meta.cover} gate={gate} small />);
    if (meta.app) row("app", <span className={classes.value}>{valueText(meta.app)}</span>);
    return rows.length ? <div>{rows}</div> : <div className={classes.note}>{t(K + "no_details")}</div>;
});

// ── Versions ─────────────────────────────────────────────────────────────

const FIELD_LABELS = Object.freeze({
    [FIELD.TITLE]: K + "title",
    [FIELD.BODY]: K + "content",
    [FIELD.META]: K + "details",
});

const DATE_TIME = Object.freeze({ dateStyle: "medium", timeStyle: "short" });
const DATE_TIME_SECONDS = Object.freeze({ dateStyle: "long", timeStyle: "medium" });

/** What a version did, in a few words, for the list. */
const whatOf = (version) => {
    if (version.created) return t(K + "published");
    const changed = changedOf(version);
    if (changed === null) return t(K + "first_recorded");
    if (changed.length === 0) return t(K + "no_change");
    return changed.map((field) => t(FIELD_LABELS[field])).join(" · ");
};

const VersionRow = React.memo(function VersionRow({ classes, version, selected, current, onSelect }) {
    useLanguage();
    const pick = useCallback(() => onSelect(version.version), [onSelect, version.version]);
    return (
        <ButtonBase
            className={classes.version + (selected ? " " + classes.versionSelected : "")}
            onClick={pick}
            aria-current={selected ? "true" : undefined}
            data-version={version.version}
        >
            <span className={classes.versionHead}>
                <span className={classes.versionName}>{t(K + "version_n", { n: formatInteger(version.version) })}</span>
                {current ? <span className={classes.versionBadge}>{t(K + "current")}</span> : null}
                {version.created ? <span className={classes.versionBadge}>{t(K + "original")}</span> : null}
            </span>
            <span className={classes.versionDate}>{version.timestamp ? formatDate(version.timestamp, DATE_TIME) : "—"}</span>
            <span className={classes.versionWhat}>{whatOf(version)}</span>
        </ButtonBase>
    );
});

const IDLE = Object.freeze({ key: "", status: "idle", versions: [], total: 0, complete: true, cut: false, code: "" });

/**
 * The versions of a post, without bodies, page by page: all of them, or the
 * newest LIST_MAX when there are more (`cut`). The newest are the ones that
 * count: the last one is the post as it stands, and says whether it was
 * deleted.
 */
async function readVersions(api, author, permlink, alive) {
    const read = (start) => api.content.getPostHistory(author, permlink, { start, limit: LIST_PAGE, bodies: false });
    const first = await read(1);
    const from = Math.max(1, first.total - LIST_MAX + 1);
    let versions = from === 1 ? first.versions : [];
    let next = versions.length ? versions[versions.length - 1].version + 1 : from;
    while (alive() && next <= first.total && versions.length < LIST_MAX) {
        const page = await read(next);
        if (page.versions.length === 0) break;
        versions = versions.concat(page.versions);
        next = page.versions[page.versions.length - 1].version + 1;
    }
    const last = versions.length ? versions[versions.length - 1].version : 0;
    return { versions, total: Math.max(first.total, last), complete: first.complete, cut: from > 1 };
}

function PostHistoryDialogInner({ classes, open, onClose, api, author, permlink, data, nsfw }) {
    useLanguage();

    // The post asked for: by name, or the one the card or comment is of.
    const target = useMemo(
        () => historyRefOf(author && permlink ? { author, permlink } : data),
        [author, permlink, data]
    );
    const subject = target ? target.author + "/" + target.permlink : "";
    const canRead = !!(api && api.content && typeof api.content.getPostHistory === "function");

    const [list, setList] = useState(IDLE);
    const [selected, setSelected] = useState(0);        // a version number
    const [mode, setMode] = useState("changes");        // "changes" | "full"
    const [bodies, setBodies] = useState(() => new Map());   // version number → body
    const [bodyFailure, setBodyFailure] = useState("");      // the request that failed
    const [attempt, setAttempt] = useState(0);
    const detailRef = useRef(null);
    const openedFor = useRef("");                            // the post this opening is of

    // ── The list of versions, read on every opening, and again on "Retry"
    //    (the reader then stays on the version they were looking at).
    useEffect(() => {
        if (!open) { openedFor.current = ""; return undefined; }
        const again = openedFor.current === subject;
        openedFor.current = subject;
        setBodies(new Map());
        setBodyFailure("");
        if (!again) {
            setMode("changes");
            setSelected(0);
        }
        if (!subject || !canRead) {
            setList({ ...IDLE, key: subject, status: "error", code: "NOT_SUPPORTED" });
            return undefined;
        }
        let cancelled = false;
        setList({ ...IDLE, key: subject, status: "loading" });
        readVersions(api, target.author, target.permlink, () => !cancelled).then(
            (read) => {
                if (cancelled) return;
                setList({ key: subject, status: "ready", versions: read.versions, total: read.total, complete: read.complete, cut: read.cut, code: "" });
                const newest = read.versions.length ? read.versions[read.versions.length - 1].version : 0;
                setSelected((was) => (again && read.versions.some((v) => v.version === was) ? was : newest));
            },
            (e) => {
                if (cancelled) return;
                console.warn("[PostHistoryDialog] history not read:", e && e.message);
                setList({ ...IDLE, key: subject, status: "error", code: (e && e.code) || "HISTORY_UNAVAILABLE" });
            }
        );
        return () => { cancelled = true; };
    }, [open, subject, canRead, attempt]); // eslint-disable-line react-hooks/exhaustive-deps

    const ready = list.key === subject && list.status === "ready";
    const versions = ready ? list.versions : IDLE.versions;
    const index = versions.findIndex((v) => v.version === selected);
    const current = index === -1 ? null : versions[index];
    const previous = index > 0 ? versions[index - 1] : null;
    const latest = versions.length ? versions[versions.length - 1] : null;
    const changed = changedOf(current);

    // A deleted post stays deleted (see the header).
    const deleted = !!latest && isDeletedMeta(latest.json_metadata);
    // "Changes" needs a version before, and the indexer's word on what moved.
    const comparable = !!current && !!previous && changed !== null;
    const view = comparable ? mode : "full";

    const gate = useMemo(() => ({
        show: nsfw === true,
        labelled: (!!data && data.nsfw === true) || versions.some((v) => isNsfwMeta(v.json_metadata)),
    }), [nsfw, data, versions]);

    // ── The bodies on screen: this version's, and for a change of the body
    //    the one before it. One read answers both (they follow each other).
    const wanted = useMemo(() => {
        if (!current || deleted) return [];
        if (view === "full") return [current.version];
        return needsBodies(current) && previous ? [previous.version, current.version] : [];
    }, [current, previous, view, deleted]);
    const wantedKey = subject + "#" + wanted.join(",");

    useEffect(() => {
        if (!open || !ready || wanted.length === 0) return undefined;
        const missing = wanted.filter((n) => !bodies.has(n));
        if (missing.length === 0) return undefined;
        let cancelled = false;
        const start = missing[0];
        const limit = missing[missing.length - 1] - start + 1;
        api.content.getPostHistory(target.author, target.permlink, { start, limit, bodies: true }).then(
            (page) => {
                if (cancelled) return;
                // A body counts when it is of the version listed: the same
                // operation (numbers move once, when a node fills in the
                // versions from before it recorded them).
                const listedAs = new Map(versions.map((v) => [v.version, v.op_id]));
                const read = new Map();
                for (const v of page.versions) {
                    if (typeof v.body === "string" && v.op_id === listedAs.get(v.version)) read.set(v.version, v.body);
                }
                if (missing.some((n) => !read.has(n))) { setBodyFailure(wantedKey); return; }
                setBodies((was) => {
                    // What is on screen first, then what was there while it
                    // fits: the map is always in that order, newest read first.
                    const next = new Map();
                    let chars = 0;
                    const keep = (n, body) => { if (!next.has(n)) { next.set(n, body); chars += body.length; } };
                    for (const n of wanted) keep(n, read.has(n) ? read.get(n) : was.get(n));
                    for (const [n, body] of was) {
                        if (chars + body.length > BODY_CACHE_CHARS) break;
                        keep(n, body);
                    }
                    return next;
                });
                setBodyFailure("");
            },
            (e) => {
                if (cancelled) return;
                console.warn("[PostHistoryDialog] bodies not read:", e && e.message);
                setBodyFailure(wantedKey);
            }
        );
        return () => { cancelled = true; };
    }, [open, ready, wantedKey, attempt]); // eslint-disable-line react-hooks/exhaustive-deps

    const bodiesHere = wanted.every((n) => bodies.has(n));
    const bodiesFailed = !bodiesHere && bodyFailure === wantedKey;

    const select = useCallback((n) => {
        setSelected(n);
        setBodyFailure("");
        if (detailRef.current) detailRef.current.scrollTop = 0;
    }, []);
    const retry = useCallback(() => { setBodyFailure(""); setAttempt((n) => n + 1); }, []);
    const showChanges = useCallback(() => setMode("changes"), []);
    const showFull = useCallback(() => setMode("full"), []);

    // The dialog is a portal on document.body: without this, the arrows that
    // move through the versions would also move the feed behind (its own
    // key handler is on document). Escape passes: it closes the dialog.
    const onKeyDown = useCallback((e) => {
        if (e.key === "Escape" || e.key === "Esc") return;
        e.stopPropagation();
        if (index === -1 || (e.key !== "ArrowUp" && e.key !== "ArrowDown")) return;
        // Newest first on screen: up is the version after.
        const next = versions[index + (e.key === "ArrowUp" ? 1 : -1)];
        if (!next) return;
        e.preventDefault();
        select(next.version);
    }, [versions, index, select]);
    const paperProps = useMemo(() => ({ onKeyDown, onKeyUp: (e) => { if (e.key !== "Escape" && e.key !== "Esc") e.stopPropagation(); } }), [onKeyDown]);

    const listed = useMemo(() => versions.slice().reverse(), [versions]);
    const title = deleted ? "" : ((latest && latest.title) || (data && typeof data.title === "string" ? data.title : ""));

    // ── What is said in place of the history.
    let message = null;
    if (!subject) {
        message = { strong: t(K + "not_found") };
    } else if (list.key !== subject || list.status === "loading" || list.status === "idle") {
        message = { loading: true, text: t(K + "loading") };
    } else if (list.status === "error") {
        message = list.code === "NOT_SUPPORTED" ? { strong: t(K + "not_supported") }
            : list.code === "NOT_FOUND" ? { strong: t(K + "not_found") }
                : { strong: t(K + "could_not_load"), retry: true };
    } else if (deleted) {
        message = { strong: t(K + "deleted_title"), text: t(K + "deleted_body") };
    } else if (versions.length === 0) {
        message = { strong: t(K + "nothing_recorded") };
    }

    // ── The version picked.
    let detail = null;
    if (!message && current) {
        const sections = [];
        const section = (key, label, content) => sections.push(
            <div key={key} className={classes.section}>
                <div className={classes.sectionLabel}>{label}</div>
                {content}
            </div>
        );
        const body = bodies.get(current.version);
        const bodyBefore = previous ? bodies.get(previous.version) : undefined;
        const waiting = bodiesFailed ? (
            <div className={classes.note}>
                {t(K + "could_not_load")}{" "}
                <ButtonBase className={classes.linkButton} onClick={retry}>{t(K + "retry")}</ButtonBase>
            </div>
        ) : (
            <div className={classes.spinner}><CircularProgress size={16} style={{ color: "#666" }} />{t(K + "loading")}</div>
        );

        if (view === "changes") {
            if (changed.length === 0) {
                sections.push(<div key="none" className={classes.notice}>{t(K + "no_change")}</div>);
            }
            if (changed.indexOf(FIELD.TITLE) !== -1) {
                section("title", t(K + "title"), <SentenceChanges classes={classes} before={previous.title} after={current.title} />);
            }
            if (changed.indexOf(FIELD.BODY) !== -1) {
                section("body", t(K + "content"), bodiesHere
                    ? <BodyChanges classes={classes} before={bodyBefore} after={body} gate={gate} />
                    : waiting);
            }
            if (changed.indexOf(FIELD.META) !== -1) {
                section("meta", t(K + "details"),
                    <MetaChanges classes={classes} before={previous.json_metadata} after={current.json_metadata} gate={gate} />);
            }
        } else {
            if (current.title) section("title", t(K + "title"), <div className={classes.sentence}>{current.title}</div>);
            section("body", t(K + "content"), bodiesHere ? <Body classes={classes} body={body} gate={gate} /> : waiting);
            section("meta", t(K + "details"), <MetaSummary classes={classes} json={current.json_metadata} gate={gate} />);
        }

        detail = (
            <div className={classes.detail} ref={detailRef}>
                <div className={classes.detailHead}>
                    <div className={classes.detailTitle}>
                        <div className={classes.detailName}>{t(K + "version_n", { n: formatInteger(current.version) })}</div>
                        <div className={classes.detailFacts}>
                            {current.timestamp ? formatDate(current.timestamp, DATE_TIME_SECONDS) : ""}
                            {current.block_num ? " · " + t(K + "block_n", { block: formatInteger(current.block_num) }) : ""}
                        </div>
                    </div>
                    {comparable ? (
                        <div className={classes.modes} role="tablist">
                            <ButtonBase role="tab" aria-selected={view === "changes"}
                                        className={classes.mode + (view === "changes" ? " " + classes.modeOn : "")}
                                        onClick={showChanges}>{t(K + "changes")}</ButtonBase>
                            <ButtonBase role="tab" aria-selected={view === "full"}
                                        className={classes.mode + (view === "full" ? " " + classes.modeOn : "")}
                                        onClick={showFull}>{t(K + "this_version")}</ButtonBase>
                        </div>
                    ) : null}
                </div>
                {current.created && versions.length === 1 ? <div className={classes.notice}>{t(K + "never_edited")}</div> : null}
                {!current.created && changed === null ? <div className={classes.notice}>{t(K + "earlier_not_recorded")}</div> : null}
                {sections}
            </div>
        );
    }

    return (
        <Dialog className={classes.dialog} open={!!open} onClose={onClose} fullWidth maxWidth="md" PaperProps={paperProps}>
            <div className={classes.titleBar}>
                <HistoryRounded className={classes.titleIcon} />
                <div className={classes.titleText}>
                    <Typography component="div" className={classes.heading}>{t(K + "edit_history")}</Typography>
                    {target ? (
                        <div className={classes.subject}>
                            {title ? <span className={classes.subjectTitle}>{title} · </span> : null}@{target.author}
                        </div>
                    ) : null}
                </div>
                <IconButton className={classes.closeButton} onClick={onClose} size="small" aria-label={t("words.close")}>
                    <CloseIcon fontSize="small" />
                </IconButton>
            </div>

            <div className={classes.body}>
                {message ? (
                    <div className={classes.centered}>
                        {message.loading ? <CircularProgress size={28} style={{ color: "#666" }} /> : null}
                        {message.strong ? <div className={classes.centeredStrong}>{message.strong}</div> : null}
                        {message.text ? <div>{message.text}</div> : null}
                        {message.retry ? <ButtonBase className={classes.linkButton} onClick={retry}>{t(K + "retry")}</ButtonBase> : null}
                    </div>
                ) : (
                    <React.Fragment>
                        <div className={classes.versions}>
                            {listed.map((version) => (
                                <VersionRow
                                    key={version.version}
                                    classes={classes}
                                    version={version}
                                    selected={version.version === selected}
                                    current={latest !== null && version.version === latest.version}
                                    onSelect={select}
                                />
                            ))}
                            {list.cut ? <div className={classes.versionsNote}>{t(K + "latest_only")}</div>
                                : list.complete ? null : <div className={classes.versionsNote}>{t(K + "earlier_not_recorded")}</div>}
                        </div>
                        {detail}
                    </React.Fragment>
                )}
            </div>

            <div className={classes.statusBar}>
                {!message && view === "changes" ? (
                    <span className={classes.legend}>
                        <del className={classes.del}>{t(K + "removed")}</del>
                        <ins className={classes.ins}>{t(K + "added")}</ins>
                    </span>
                ) : null}
                {!message ? (
                    <span className={classes.statusEnd}>{t(K + "versions_count", { count: formatInteger(list.total) })}</span>
                ) : null}
            </div>
        </Dialog>
    );
}

export default withStyles(styles)(PostHistoryDialogInner);
