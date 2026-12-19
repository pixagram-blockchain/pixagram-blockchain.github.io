// Artwork bytes: reading a post body's data URI, measuring it, and writing an
// enlarged PNG. Pure functions (the PNG writer needs CompressionStream, which
// Workers and Node 18+ both have).

const MIME_EXT = {
    "image/webp": "webp",
    "image/png": "png",
    "image/gif": "gif",
    "image/jpeg": "jpg",
    "image/avif": "avif",
};
export const EXT_MIME = Object.fromEntries(Object.entries(MIME_EXT).map(([m, e]) => [e, m]));

// api.pixagram.com refuses a request over about 1 MiB, so no body is larger.
const MAX_DATA_URI_LENGTH = 1_500_000;

/**
 * "data:image/webp;base64,…" → { mime, ext, base64 }, or null when the body
 * is not one raster picture. SVG is refused on purpose: it is markup, and
 * this Worker serves the bytes from the site's own origin.
 */
export function parseDataUri(body) {
    const text = typeof body === "string" ? body.trim() : "";
    if (!text.startsWith("data:image/") || text.length > MAX_DATA_URI_LENGTH) return null;
    const comma = text.indexOf(",");
    if (comma < 0 || comma > 64) return null;
    const header = text.slice(5, comma).toLowerCase();
    if (!header.endsWith(";base64")) return null;
    const mime = header.slice(0, -7);
    const ext = MIME_EXT[mime];
    if (!ext) return null;
    const base64 = text.slice(comma + 1);
    if (!base64 || /[^A-Za-z0-9+/=]/.test(base64)) return null;
    return { mime, ext, base64 };
}

export function base64ToBytes(base64) {
    const binary = atob(base64);
    const bytes = new Uint8Array(binary.length);
    for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
    return bytes;
}

const ascii = (b, o, s) => {
    for (let i = 0; i < s.length; i++) if (b[o + i] !== s.charCodeAt(i)) return false;
    return true;
};

/**
 * The file type the bytes really are (their first bytes), with the pixel
 * size. null when they are not what `mime` says: a body is only served under
 * a type its own bytes agree with.
 *
 * @returns {{mime: string, width: number, height: number, animated?: boolean}|null}
 */
export function inspectImage(bytes, mime) {
    if (!bytes || bytes.length < 26) return null;

    if (mime === "image/webp") {
        if (!ascii(bytes, 0, "RIFF") || !ascii(bytes, 8, "WEBP")) return null;
        if (ascii(bytes, 12, "VP8L")) {
            if (bytes[20] !== 0x2f) return null;
            const bits = bytes[21] | (bytes[22] << 8) | (bytes[23] << 16) | (bytes[24] << 24);
            return { mime, width: (bits & 0x3fff) + 1, height: ((bits >>> 14) & 0x3fff) + 1 };
        }
        if (ascii(bytes, 12, "VP8X")) {
            if (bytes.length < 30) return null;
            return {
                mime,
                width: (bytes[24] | (bytes[25] << 8) | (bytes[26] << 16)) + 1,
                height: (bytes[27] | (bytes[28] << 8) | (bytes[29] << 16)) + 1,
                animated: (bytes[20] & 0x02) !== 0,
            };
        }
        if (ascii(bytes, 12, "VP8 ")) {
            if (bytes.length < 30) return null;
            return { mime, width: (bytes[26] | (bytes[27] << 8)) & 0x3fff, height: (bytes[28] | (bytes[29] << 8)) & 0x3fff };
        }
        return null;
    }

    if (mime === "image/png") {
        const sig = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];
        if (!sig.every((v, i) => bytes[i] === v) || !ascii(bytes, 12, "IHDR")) return null;
        const u32 = (o) => ((bytes[o] << 24) | (bytes[o + 1] << 16) | (bytes[o + 2] << 8) | bytes[o + 3]) >>> 0;
        return { mime, width: u32(16), height: u32(20) };
    }

    if (mime === "image/gif") {
        if (!ascii(bytes, 0, "GIF87a") && !ascii(bytes, 0, "GIF89a")) return null;
        return { mime, width: bytes[6] | (bytes[7] << 8), height: bytes[8] | (bytes[9] << 8) };
    }

    if (mime === "image/jpeg") {
        if (bytes[0] !== 0xff || bytes[1] !== 0xd8) return null;
        let o = 2;
        while (o + 9 < bytes.length) {
            if (bytes[o] !== 0xff) { o++; continue; }
            const marker = bytes[o + 1];
            if (marker === 0xff) { o++; continue; }
            // SOF0…SOF15, except DHT (C4), JPG (C8) and DAC (CC)
            if (marker >= 0xc0 && marker <= 0xcf && marker !== 0xc4 && marker !== 0xc8 && marker !== 0xcc) {
                return { mime, height: (bytes[o + 5] << 8) | bytes[o + 6], width: (bytes[o + 7] << 8) | bytes[o + 8] };
            }
            if (marker === 0xd8 || (marker >= 0xd0 && marker <= 0xd7) || marker === 0x01) { o += 2; continue; }
            o += 2 + ((bytes[o + 2] << 8) | bytes[o + 3]);
        }
        return null;
    }

    if (mime === "image/avif") {
        // An ISO-BMFF file whose first box is "ftyp". The size is not read:
        // AVIF bodies are served as they are and never enlarged.
        return ascii(bytes, 4, "ftyp") ? { mime, width: 0, height: 0 } : null;
    }

    return null;
}

// Social cards and Google's large image previews want about 1200 px on the
// long side. Pixel art is enlarged by a whole factor, so every source pixel
// becomes a square of the same colour and nothing is blurred.
const TARGET_LONG_SIDE = 1200;
const MAX_FACTOR = 8;
const MAX_OUTPUT_PIXELS = 4_200_000;

/** The whole factor an artwork is enlarged by; 1 means "serve it as it is". */
export function upscaleFactor(width, height) {
    if (!(width > 0) || !(height > 0)) return 1;
    const long = Math.max(width, height);
    if (long >= TARGET_LONG_SIDE) return 1;
    let k = Math.min(MAX_FACTOR, Math.ceil(TARGET_LONG_SIDE / long));
    while (k > 1 && width * k * height * k > MAX_OUTPUT_PIXELS) k--;
    return k;
}

// ── A post's picture ─────────────────────────────────────────────────────

const upscaleEnabled = (env) => String(env.ART_UPSCALE || "on").toLowerCase() !== "off";

/**
 * What a post's picture is and where it is served (see art.js for the
 * addresses). Used by the page renderers (for <img>, og:image and structured
 * data) and by the image handler, so a page never points at an address the
 * handler would redirect.
 *
 * @returns {null | {bytes: Uint8Array, mime: string, ext: string, width: number, height: number,
 *                   path: string, large: null | {path: string, width: number, height: number, factor: number}}}
 */
export function describeArtwork(post, env) {
    const parsed = parseDataUri(post && post.body);
    if (!parsed) return null;
    let bytes;
    try { bytes = base64ToBytes(parsed.base64); } catch { return null; }
    const info = inspectImage(bytes, parsed.mime);
    if (!info) return null;

    const base = `/_art/@${post.author}/${post.permlink}`;
    const art = {
        bytes, mime: parsed.mime, ext: parsed.ext,
        width: info.width, height: info.height,
        path: `${base}.${parsed.ext}`,
        large: null,
    };
    if (upscaleEnabled(env) && parsed.mime === "image/webp" && !info.animated) {
        const factor = upscaleFactor(info.width, info.height);
        if (factor > 1) {
            art.large = { path: `${base}.large.png`, width: info.width * factor, height: info.height * factor, factor };
        }
    }
    return art;
}

// ── PNG writer ───────────────────────────────────────────────────────────

let CRC_TABLE = null;
function crc32(bytes, crc = 0xffffffff) {
    if (!CRC_TABLE) {
        CRC_TABLE = new Uint32Array(256);
        for (let n = 0; n < 256; n++) {
            let c = n;
            for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
            CRC_TABLE[n] = c >>> 0;
        }
    }
    for (let i = 0; i < bytes.length; i++) crc = CRC_TABLE[(crc ^ bytes[i]) & 0xff] ^ (crc >>> 8);
    return crc;
}

function chunk(type, data) {
    const out = new Uint8Array(12 + data.length);
    const view = new DataView(out.buffer);
    view.setUint32(0, data.length);
    for (let i = 0; i < 4; i++) out[4 + i] = type.charCodeAt(i);
    out.set(data, 8);
    view.setUint32(8 + data.length, (crc32(out.subarray(4, 8 + data.length)) ^ 0xffffffff) >>> 0);
    return out;
}

async function deflate(bytes) {
    const stream = new Blob([bytes]).stream().pipeThrough(new CompressionStream("deflate"));
    return new Uint8Array(await new Response(stream).arrayBuffer());
}

/**
 * RGBA pixels enlarged `factor` times (nearest neighbour) → PNG bytes.
 *
 * The scanlines are filtered as they are written, which is what makes the
 * result small: the first line of each block of `factor` identical lines uses
 * the Sub filter (a run of one colour becomes zeros), the others use Up
 * (identical to the line above: all zeros). Fully opaque pictures are written
 * as RGB.
 *
 * @param {Uint8Array|Uint8ClampedArray} rgba  width × height × 4
 */
export async function encodeScaledPng(rgba, width, height, factor) {
    const k = Math.max(1, factor | 0);
    const W = width * k, H = height * k;

    let opaque = true;
    for (let i = 3; i < rgba.length; i += 4) if (rgba[i] !== 255) { opaque = false; break; }
    const bpp = opaque ? 3 : 4;

    const stride = 1 + W * bpp;
    const raw = new Uint8Array(stride * H);
    const line = new Uint8Array(W * bpp);

    for (let y = 0; y < height; y++) {
        // The enlarged, unfiltered line.
        let o = 0;
        for (let x = 0; x < width; x++) {
            const s = (y * width + x) * 4;
            const r = rgba[s], g = rgba[s + 1], b = rgba[s + 2], a = rgba[s + 3];
            for (let j = 0; j < k; j++) {
                line[o++] = r; line[o++] = g; line[o++] = b;
                if (!opaque) line[o++] = a;
            }
        }
        // First line of the block: Sub filter.
        let p = y * k * stride;
        raw[p++] = 1;
        for (let i = 0; i < line.length; i++) raw[p++] = (line[i] - (i >= bpp ? line[i - bpp] : 0)) & 0xff;
        // The k-1 lines below it are identical: Up filter, all zeros (the
        // buffer is zero-filled, only the filter byte has to be set).
        for (let j = 1; j < k; j++) raw[(y * k + j) * stride] = 2;
    }

    const ihdr = new Uint8Array(13);
    const view = new DataView(ihdr.buffer);
    view.setUint32(0, W);
    view.setUint32(4, H);
    ihdr[8] = 8;                 // bit depth
    ihdr[9] = opaque ? 2 : 6;    // RGB or RGBA
    const idat = await deflate(raw);

    const signature = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
    const parts = [signature, chunk("IHDR", ihdr), chunk("IDAT", idat), chunk("IEND", new Uint8Array(0))];
    const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
    let offset = 0;
    for (const part of parts) { out.set(part, offset); offset += part.length; }
    return { bytes: out, width: W, height: H };
}
