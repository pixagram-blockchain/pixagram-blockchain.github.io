// The pixel work behind the share images. Pure functions, no Workers APIs.
//
// A picture is { data, width, height }: RGBA, eight bits a channel, the shape
// ImageData has and the WebP decoder returns.

/** A new picture, opaque black. */
export function blank(width, height) {
    const data = new Uint8ClampedArray(width * height * 4);
    for (let i = 3; i < data.length; i += 4) data[i] = 255;
    return { data, width, height };
}

/** Whether every pixel is solid. */
export function isOpaque(picture) {
    for (let i = 3; i < picture.data.length; i += 4) if (picture.data[i] !== 255) return false;
    return true;
}

/** Which source pixels one row (or column) of the result is made of. */
function spans(offset, length, count, limit) {
    const step = length / count;
    const most = Math.ceil(step) + 1;
    const first = new Int32Array(count);
    const used = new Int32Array(count);
    const weight = new Float32Array(count * most);
    for (let i = 0; i < count; i++) {
        const from = offset + i * step;
        const to = from + step;
        const start = Math.min(limit - 1, Math.max(0, Math.floor(from)));
        const end = Math.min(limit, Math.max(start + 1, Math.ceil(to - 1e-6)));
        first[i] = start;
        used[i] = Math.min(most, end - start);
        let sum = 0;
        for (let k = 0; k < used[i]; k++) {
            const part = Math.max(1e-6, Math.min(to, start + k + 1) - Math.max(from, start + k));
            weight[i * most + k] = part;
            sum += part;
        }
        for (let k = 0; k < used[i]; k++) weight[i * most + k] /= sum;
    }
    return { first, used, weight, most };
}

/**
 * A picture (or the `crop` of it) at another size, by area: a pixel of the
 * result is the average of the part of the source it covers.
 *
 * Enlarged this way, pixel art keeps every source pixel a flat square with
 * straight edges, at a factor that is not a whole number too. Reduced this
 * way, a photo does not break into jagged lines.
 */
export function resample(source, width, height, crop = null) {
    const c = crop || { x: 0, y: 0, width: source.width, height: source.height };
    const across = spans(c.x, c.width, width, source.width);
    const down = spans(c.y, c.height, height, source.height);
    const top = down.first[0];
    const rows = down.first[height - 1] + down.used[height - 1] - top;
    const src = source.data;

    // Rows first, into floats, with the colours weighted by their opacity.
    const half = new Float32Array(width * rows * 4);
    for (let y = 0; y < rows; y++) {
        const line = (y + top) * source.width * 4;
        for (let x = 0; x < width; x++) {
            let r = 0, g = 0, b = 0, a = 0;
            for (let k = 0; k < across.used[x]; k++) {
                const s = line + (across.first[x] + k) * 4;
                const w = across.weight[x * across.most + k] * src[s + 3];
                r += src[s] * w; g += src[s + 1] * w; b += src[s + 2] * w; a += w;
            }
            const o = (y * width + x) * 4;
            half[o] = r; half[o + 1] = g; half[o + 2] = b; half[o + 3] = a;
        }
    }

    const data = new Uint8ClampedArray(width * height * 4);
    for (let y = 0; y < height; y++) {
        const start = down.first[y] - top;
        for (let x = 0; x < width; x++) {
            let r = 0, g = 0, b = 0, a = 0;
            for (let k = 0; k < down.used[y]; k++) {
                const s = ((start + k) * width + x) * 4;
                const w = down.weight[y * down.most + k];
                r += half[s] * w; g += half[s + 1] * w; b += half[s + 2] * w; a += half[s + 3] * w;
            }
            const o = (y * width + x) * 4;
            if (a > 0) { data[o] = r / a; data[o + 1] = g / a; data[o + 2] = b / a; data[o + 3] = a; }
        }
    }
    return { data, width, height };
}

/** The part of a picture that fills width × height without distorting it. */
export function covering(source, width, height, focusY = 0.5) {
    const scale = Math.max(width / source.width, height / source.height);
    const w = Math.min(source.width, width / scale), h = Math.min(source.height, height / scale);
    return { x: (source.width - w) / 2, y: (source.height - h) * focusY, width: w, height: h };
}

/** How much of the pixel (x, y) a rounded rectangle covers, 0 to 1. */
function coverage(x, y, width, height, radius) {
    const cx = x + 0.5 < radius ? radius : x + 0.5 > width - radius ? width - radius : x + 0.5;
    const cy = y + 0.5 < radius ? radius : y + 0.5 > height - radius ? height - radius : y + 0.5;
    const d = Math.hypot(x + 0.5 - cx, y + 0.5 - cy);
    return d === 0 ? 1 : Math.min(1, Math.max(0, radius - d + 0.5));
}

/**
 * Draws `source` on `target` with its top left corner at (left, top).
 * `mask(x, y)`, 0 to 1, is asked for every pixel of the source.
 */
export function draw(target, source, left, top, { radius = 0, alpha = 1, mask = null } = {}) {
    const T = target.data, S = source.data;
    const x0 = Math.max(0, -left), x1 = Math.min(source.width, target.width - left);
    const y0 = Math.max(0, -top), y1 = Math.min(source.height, target.height - top);
    for (let y = y0; y < y1; y++) {
        const nearEdge = radius > 0 && (y < radius || y >= source.height - radius);
        for (let x = x0; x < x1; x++) {
            const s = (y * source.width + x) * 4;
            let a = (S[s + 3] / 255) * alpha;
            if (nearEdge && (x < radius || x >= source.width - radius)) a *= coverage(x, y, source.width, source.height, radius);
            if (mask) a *= mask(x, y);
            if (a <= 0) continue;
            const t = ((y + top) * target.width + x + left) * 4;
            T[t] += (S[s] - T[t]) * a;
            T[t + 1] += (S[s + 1] - T[t + 1]) * a;
            T[t + 2] += (S[s + 2] - T[t + 2]) * a;
        }
    }
    return target;
}

/**
 * Lays a drawing over `target`, both the same size. The colours of the
 * drawing are already multiplied by their opacity, which is how the SVG
 * renderer returns them.
 */
export function lay(target, drawing) {
    const T = target.data, S = drawing.data;
    for (let i = 0; i < T.length; i += 4) {
        const a = S[i + 3];
        if (a === 0) continue;
        const k = 1 - a / 255;
        T[i] = S[i] + T[i] * k;
        T[i + 1] = S[i + 1] + T[i + 1] * k;
        T[i + 2] = S[i + 2] + T[i + 2] * k;
    }
    return target;
}

/** Multiplies the light of every pixel by `level(x, y)`. */
export function dim(target, level) {
    const T = target.data;
    for (let y = 0, i = 0; y < target.height; y++) {
        for (let x = 0; x < target.width; x++, i += 4) {
            const k = level(x, y);
            T[i] *= k; T[i + 1] *= k; T[i + 2] *= k;
        }
    }
    return target;
}

/**
 * Darkens the squares of a grid that lie under a text, each as much as it
 * needs for white letters to stand out, and no other. `boxes` are the places
 * the text takes, [left, top, right, bottom]; `limit` is the light a square
 * may keep, 0 to 255.
 */
export function calm(target, cell, left, boxes, limit = 96) {
    const T = target.data;
    const histogram = new Uint32Array(256);
    for (let y = 0; y < target.height; y += cell) {
        for (let x = left > 0 ? (left % cell) - cell : left; x < target.width; x += cell) {
            const x0 = Math.max(0, x), x1 = Math.min(target.width, x + cell), y1 = Math.min(target.height, y + cell);
            if (x1 <= x0 || !boxes.some(([l, t, r, b]) => l < x1 && r > x0 && t < y1 && b > y)) continue;
            // As light as its lighter parts: one white line in a dark square
            // is in the way of a letter as well. A stray pixel is not.
            histogram.fill(0);
            for (let py = y; py < y1; py++) {
                for (let px = x0, i = (py * target.width + x0) * 4; px < x1; px++, i += 4) {
                    histogram[(T[i] * 54 + T[i + 1] * 183 + T[i + 2] * 19) >> 8]++;
                }
            }
            let light = 255;
            for (let above = 0, stray = (x1 - x0) * (y1 - y) * 0.06; light > 0; light--) {
                above += histogram[light];
                if (above > stray) break;
            }
            if (light <= limit) continue;
            const k = limit / light;
            for (let py = y; py < y1; py++) {
                for (let px = x0, i = (py * target.width + x0) * 4; px < x1; px++, i += 4) {
                    T[i] *= k; T[i + 1] *= k; T[i + 2] *= k;
                }
            }
        }
    }
    return target;
}

/** A number from 0 to 1 that is always the same for the same cell. */
export function grain(x, y) {
    let h = Math.imul(x + 11, 374761393) + Math.imul(y + 7, 668265263);
    h = Math.imul(h ^ (h >>> 13), 1274126177);
    return ((h ^ (h >>> 16)) >>> 0) / 4294967296;
}

/**
 * Fills a grid of `cell` × `cell` squares, one per pixel of `source`:
 * the picture as very large pixels. `tone(column, row)` is how much of the
 * square's colour is laid over what is there (0: none of it).
 */
export function mosaic(target, source, cell, left, top, tone) {
    const T = target.data, S = source.data;
    for (let row = 0; row < source.height; row++) {
        for (let column = 0; column < source.width; column++) {
            const a = tone(column, row);
            if (!(a > 0)) continue;
            const s = (row * source.width + column) * 4;
            const x0 = Math.max(0, left + column * cell), x1 = Math.min(target.width, left + (column + 1) * cell);
            const y0 = Math.max(0, top + row * cell), y1 = Math.min(target.height, top + (row + 1) * cell);
            for (let y = y0; y < y1; y++) {
                for (let x = x0, t = (y * target.width + x0) * 4; x < x1; x++, t += 4) {
                    T[t] += (S[s] - T[t]) * a;
                    T[t + 1] += (S[s + 1] - T[t + 1]) * a;
                    T[t + 2] += (S[s + 2] - T[t + 2]) * a;
                }
            }
        }
    }
    return target;
}

/** Colour strength, as the "saturate" of an SVG filter means it: 1 leaves the picture as it is. */
export function grade(picture, saturate) {
    const d = picture.data;
    for (let i = 0; i < d.length; i += 4) {
        const grey = 0.213 * d[i] + 0.715 * d[i + 1] + 0.072 * d[i + 2];
        for (let c = i; c < i + 3; c++) d[c] = grey + (d[c] - grey) * saturate;
    }
    return picture;
}
