// What the share images are drawn with, in the Worker: the SVG renderer
// (resvg), the JPEG encoder (mozjpeg), the site's font, and the decoders for
// the pictures that go on a card.
//
// Every module is imported when the first card is drawn and not before:
// nearly all requests are pages, and they should not wait for three
// megabytes of WebAssembly to be loaded.

import { Resvg, initWasm } from "@resvg/resvg-wasm";
import encodeJpeg, { init as initJpeg } from "@jsquash/jpeg/encode.js";

import { decodeWebp } from "../webp.js";
import { inspectImage, stillWebp } from "../image.js";
import { readFont, withWeight } from "./type.js";

let started = null;

async function start() {
    const [resvg, mozjpeg, bold, book] = (await Promise.all([
        import("@resvg/resvg-wasm/index_bg.wasm"),
        import("@jsquash/jpeg/codec/enc/mozjpeg_enc.wasm"),
        import("../../../src/fonts/industry/IndustryBold.ttf"),
        import("../../../src/fonts/industry/IndustryBook.ttf"),
    ])).map((module) => module.default);
    await Promise.all([initWasm(resvg), initJpeg(mozjpeg)]);
    return {
        bold: readFont(withWeight(bold, 700), "Industry", 700),
        book: readFont(withWeight(book, 400), "Industry", 400),
    };
}

/** @returns {Promise<{bold: import("./type.js").Face, book: import("./type.js").Face}>} */
export function industry() {
    if (!started) started = start();
    return started;
}

/** Runs the renderer and frees its memory, which the garbage collector does not see. */
function render(svg, options, images = []) {
    const drawing = new Resvg(svg, options);
    let image = null;
    try {
        for (const [address, bytes] of images) drawing.resolveImage(address, bytes);
        image = drawing.render();
        return { data: new Uint8ClampedArray(image.pixels), width: image.width, height: image.height };
    } finally {
        if (image) image.free();
        drawing.free();
    }
}

/** The kit card.js draws with. `other`: the font for what Industry cannot print, or null. */
export async function kit(other = null) {
    const faces = { ...(await industry()), other };
    const font = {
        fontBuffers: [faces.bold, faces.book, other].filter(Boolean).map((face) => face.bytes),
        defaultFontFamily: "Industry",
        loadSystemFonts: false,
    };
    return { faces, renderSvg: (svg) => render(svg, { font }) };
}

// ── Pictures in ──────────────────────────────────────────────────────────

// Decoded, a picture takes four bytes a pixel, twice over while it is copied
// out of the decoder, and a Worker has 128 MB for everything it is doing.
const MAX_WEBP_PIXELS = 5_000_000;
const MAX_OTHER_PIXELS = 8_000_000;
const MAX_SIDE = 1680;

const NAME = "https://picture.invalid/";

const kindOf = (b) =>
    b[0] === 0x52 && b[8] === 0x57 ? "image/webp"
        : b[0] === 0x89 && b[1] === 0x50 ? "image/png"
            : b[0] === 0xff && b[1] === 0xd8 ? "image/jpeg"
                : b[0] === 0x47 && b[1] === 0x49 ? "image/gif" : "";

/**
 * A WebP, PNG, JPEG or GIF file → its pixels (the first frame of an animated
 * one). A photo larger than a card needs comes back smaller.
 */
export async function decodePicture(bytes) {
    const mime = bytes && kindOf(bytes);
    const info = mime ? inspectImage(bytes, mime) : null;
    if (!info || !info.width || !info.height) throw new Error("not a picture that can be read");
    const pixels = info.width * info.height;

    if (mime === "image/webp") {
        const still = stillWebp(bytes);
        if (!still || pixels > MAX_WEBP_PIXELS) throw new Error(`WebP of ${info.width} × ${info.height} not decoded`);
        return decodeWebp(still);
    }
    if (pixels > MAX_OTHER_PIXELS) throw new Error(`picture of ${info.width} × ${info.height} not decoded`);
    await industry(); // the renderer reads the other formats
    const k = Math.min(1, MAX_SIDE / Math.max(info.width, info.height));
    const width = Math.max(1, Math.round(info.width * k)), height = Math.max(1, Math.round(info.height * k));
    return render(
        `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}">` +
        `<image href="${NAME}" width="${width}" height="${height}" preserveAspectRatio="none"${k === 1 ? ` image-rendering="optimizeSpeed"` : ""}/></svg>`,
        {}, [[NAME, bytes]]);
}

/**
 * The gradient the app's editor makes, small: it is shown as squares, so 160
 * pixels are plenty. Its blur and its film grain are left out, which is what
 * takes seconds to draw; averaging it into squares blurs it anyway.
 */
export async function decodeGradient(svg) {
    await industry();
    const plain = svg
        .replace(/\sfilter="url\([^"]*\)"/g, "")
        .replace(/<rect\b[^>]*mix-blend-mode[^>]*\/>/g, "");
    return render(plain, { fitTo: { mode: "width", value: 160 } });
}

// ── The file out ─────────────────────────────────────────────────────────

// WhatsApp asks for less than 600 kB, and is known to drop the picture from
// about 300 kB on. Nearly every card is well below that; one of a very
// detailed artwork is written again, a little coarser.
const MAX_CARD_BYTES = 295_000;
const QUALITIES = [86, 74, 60];

/**
 * JPEG, which every network and messenger shows. Full colour resolution:
 * halved, as JPEG does by default, it frays the edges of pixel art. Not
 * progressive: a third of the time for the same size.
 */
export async function encodeCard(picture) {
    await industry();
    let jpeg;
    for (const quality of QUALITIES) {
        jpeg = new Uint8Array(await encodeJpeg(picture, { quality, baseline: true, progressive: false, auto_subsample: false, chroma_subsample: 1 }));
        if (jpeg.length <= MAX_CARD_BYTES) break;
    }
    return jpeg;
}
