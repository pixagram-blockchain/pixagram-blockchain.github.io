// The share image (og:image) of an artwork, a written post and a profile:
// 1200 × 630, in Pixagram's identity.
//
//   artwork   the whole picture, never cropped, on giant pixels of its own colours
//   post      the title, with the cover dissolving into pixels behind it
//   profile   who it is, on the cover the person chose, with the latest
//             artworks or texts
//   NFTs tab  the same person, with the NFTs they created and how many
//             editions there are of each
//
// Every card carries the same two marks: the logo in filigree, engraved in
// the background, and the watermark at the bottom right: the wordmark over
// its rainbow line, the lock-up the app stamps on downloaded artworks
// (src/js/utils/watermark.js).
//
// This file only decides what goes where. The fonts and the SVG renderer are
// handed in as a kit (engine.js in the Worker), so a card can be drawn
// anywhere those exist:
//
//   kit.faces       { bold, book, other }: Industry in two weights, and the
//                   font fetched for what it cannot print, or null (type.js)
//   kit.renderSvg   (svg) → a picture of the drawing on a transparent ground
//
// After a change to how a card looks, raise DESIGN in address.js.

import { blank, isOpaque, resample, covering, draw, lay, dim, calm, mosaic, grade, grain } from "./raster.js";
import { setIn, fit, clip, measure, heightOf, LEADING, CAPITAL } from "./type.js";
import { esc } from "../util.js";

export const WIDTH = 1200;
export const HEIGHT = 630;

const INK = "#ffffff";
const SOFT = "#dddddd";
const FAINT = "#a6a6a6";
const EDGE = 40;    // from the right edge to the text and the watermark
const FOOT = 34;    // from the bottom edge to the watermark

// The logo of src/images/manifest/icons/master-any.svg, in its own units
// (300 to 2200 both ways): the rounded square with the P cut out of it.
const LOGO = "M1150 2200L2010 2200C2114.864 2200 2200 2114.864 2200 2010L2200 490C2200 385.136 2114.864 300 2010 300L490 300C385.136 300 300 385.136 300 490L300 2010C300 2114.864 385.136 2200 490 2200L750 2200L750 830C750 785.847 785.847 750 830 750L1670 750C1714.153 750 1750 785.847 1750 830L1750 1670C1750 1714.153 1714.153 1750 1670 1750L1150 1750ZM1390 1050L1110 1050C1076.885 1050 1050 1076.885 1050 1110L1050 1390C1050 1423.115 1076.885 1450 1110 1450L1390 1450C1423.115 1450 1450 1423.115 1450 1390L1450 1110C1450 1076.885 1423.115 1050 1390 1050ZM1831 482L1686.82 482C1659.324 482 1637 504.324 1637 531.82L1637 620.18C1637 647.676 1659.324 670 1686.82 670L1750 670Q1790.5 672.5 1809 688C1827.5 703.5 1830.438 735.625 1831 750L1831 814.18C1831 841.676 1853.324 864 1880.82 864L1969.18 864C1996.676 864 2019 841.676 2019 814.18L2019 553C2018 510.667 1987.333 483.333 1940 482Z";
const LOGO_UNITS = 1900;

// The rainbow of the wordmark's line, stop for stop.
const RAINBOW = [[0, "#ff0000"], [0.1375, "#ff9900"], [0.2708, "#ffff00"], [0.4333, "#00ff00"], [0.5667, "#00ffff"], [0.6833, "#4a86e8"], [0.7958, "#0000ff"], [0.8917, "#9900ff"], [1, "#ff00ff"]];

const n = (value) => String(Math.round(value * 100) / 100);
const n4 = (value) => String(Math.round(value * 10000) / 10000);

const text = (value, face, x, y, size, fill = INK) =>
    `<text x="${n(x)}" y="${n(y)}" font-family="${face.family}" font-weight="${face.weight}" font-size="${n(size)}" fill="${fill}">${esc(value)}</text>`;

/** The lines of a fitted text, the first baseline at `y`. */
const lines = (block, x, y, fill) =>
    block.lines.map((value, i) => text(value, block.face, x, y + i * block.size * LEADING, block.size, fill)).join("");

/** The place a line takes, with a little air around it: [left, top, right, bottom], see calm(). */
const place = (value, face, x, y, size) =>
    [x - 8, y - size * CAPITAL - 8, x + measure(value, face, size) + 8, y + size * 0.22 + 4];
const places = (block, x, y) => block.lines.map((value, i) => place(value, block.face, x, y + i * block.size * LEADING, block.size));

// ── The two marks ────────────────────────────────────────────────────────

/**
 * The logo in filigree, like the watermark in the paper of a banknote: a
 * breath of white, engraved with fine waves in the colours of the rainbow.
 * It belongs to the ground: `pictures`, [left, top, width, height] each, are
 * left out of it.
 */
function filigree(pictures) {
    const x = WIDTH - 470, y = 46, size = 540;
    let waves = "";
    for (let at = 330; at < 2240; at += 52) waves += `M260 ${at}q55-34 110 0${"t110 0".repeat(17)}`;
    const holes = pictures.map(([left, top, width, height]) => `M${n(left)} ${n(top)}h${n(width)}v${n(height)}h${n(-width)}Z`).join("");
    return `<clipPath id="engraved"><path clip-rule="evenodd" d="${LOGO}"/></clipPath>` +
        `<clipPath id="ground"><path clip-rule="evenodd" d="M0 0H${WIDTH}V${HEIGHT}H0Z${holes}"/></clipPath>` +
        `<g clip-path="url(#ground)"><g transform="translate(${x} ${y}) scale(${n4(size / LOGO_UNITS)}) translate(-300 -300)">` +
        `<path fill-rule="evenodd" d="${LOGO}" fill="#ffffff" fill-opacity="0.055"/>` +
        `<path clip-path="url(#engraved)" d="${waves}" fill="none" stroke="url(#sheen)" stroke-width="6" stroke-opacity="0.28"/></g></g>`;
}

// "PIXAGRAM.COM" in Industry Bold, kerning included, in ems: where its ink
// starts and where it ends.
const WORDMARK = { start: 0.079, end: 7.313 };

/** The wordmark over its rainbow line, in the bottom right corner, in letters of 50 pixels at most. */
function watermark(faces, room = WIDTH) {
    const size = Math.min(50, room / (WORDMARK.end - WORDMARK.start + 1.66));
    const right = WIDTH - EDGE, bottom = HEIGHT - FOOT;
    const x = right - WORDMARK.end * size;
    const left = x + WORDMARK.start * size;
    const rule = Math.max(5, size * 0.14);
    const mark = size * 1.26;
    return `<path transform="translate(${n(left - mark - size * 0.4)} ${n(bottom - mark)}) scale(${n4(mark / LOGO_UNITS)}) translate(-300 -300)" fill-rule="evenodd" d="${LOGO}" fill="${INK}"/>` +
        `<text x="${n(x)}" y="${n(bottom - rule - size * 0.26)}" font-family="${faces.bold.family}" font-weight="${faces.bold.weight}" font-size="${n(size)}" fill="${INK}">` +
        `PIXAGRAM<tspan fill="#a3a3a3">.COM</tspan></text>` +
        `<rect x="${n(left)}" y="${n(bottom - rule)}" width="${n(right - left)}" height="${n(rule)}" rx="${n(rule / 2)}" fill="url(#rainbow)"/>`;
}

/**
 * Lays the text and the two marks over what is painted.
 * `room`: the width there is for the watermark; `pictures`: see filigree().
 */
function finish(kit, canvas, body, { room, pictures = [] } = {}) {
    const stops = RAINBOW.map(([at, colour]) => `<stop offset="${at}" stop-color="${colour}"/>`).join("");
    return lay(canvas, kit.renderSvg(
        `<svg xmlns="http://www.w3.org/2000/svg" width="${WIDTH}" height="${HEIGHT}" viewBox="0 0 ${WIDTH} ${HEIGHT}"><defs>` +
        `<linearGradient id="rainbow">${stops}</linearGradient>` +
        `<linearGradient id="sheen" gradientUnits="userSpaceOnUse" x1="300" y1="2200" x2="2200" y2="300">${stops}</linearGradient>` +
        `</defs>${filigree(pictures)}${body}${watermark(kit.faces, room)}</svg>`));
}

// ── Shared pieces ────────────────────────────────────────────────────────

/** A square picture with round corners, in a ring of light. */
function portrait(canvas, picture, x, y, size, ring) {
    const radius = Math.round(size * 0.2);
    if (ring) {
        const frame = blank(size + ring * 2, size + ring * 2);
        frame.data.fill(255);
        draw(canvas, frame, x - ring, y - ring, { radius: radius + ring });
        // A see-through avatar stands on the dark tile the app gives it.
        const tile = blank(size, size);
        for (let i = 0; i < tile.data.length; i += 4) tile.data[i] = tile.data[i + 1] = tile.data[i + 2] = 27;
        draw(canvas, tile, x, y, { radius });
    }
    draw(canvas, resample(picture, size, size, covering(picture, size, size)), x, y, { radius });
}

const BYLINE = 76;

/**
 * Avatar, name and handle, `BYLINE` high.
 *
 * @returns {{svg: string, boxes: number[][], paint: (canvas) => void, pictures: number[][]}}
 *          boxes: the places its text takes, for calm(); paint: draws the
 *          avatar; pictures: where that is, for filigree()
 */
function byline(kit, author, x, y, width, note = "") {
    const { bold, book, other } = kit.faces;
    const left = author.avatar ? x + BYLINE + 20 : x;
    const room = width - (left - x);
    const handle = "@" + author.account;
    const name = setIn(author.name, [bold, other]) || { text: handle, face: bold };
    const second = clip([name.text === handle ? "" : handle, note].filter(Boolean).join(" · "), book, 27, room);
    const first = clip(name.text, name.face, 34, room);
    const at = y + (second ? 32 : 50);
    return {
        svg: text(first, name.face, left, at, 34) + (second ? text(second, book, left, y + 67, 27, FAINT) : ""),
        boxes: [place(first, name.face, left, at, 34), ...(second ? [place(second, book, left, y + 67, 27)] : [])],
        paint: (canvas) => { if (author.avatar) portrait(canvas, author.avatar, x, y, BYLINE, 0); },
        pictures: author.avatar ? [[x, y, BYLINE, BYLINE]] : [],
    };
}

const PILL = 46;

/** The tags, like the app's buttons, as many as fit in one row. */
function pills(faces, labels, x, y, width) {
    let out = "", at = x;
    for (const label of labels) {
        const w = measure(label, faces.bold, 25) + 40;
        if (at + w > x + width) break;
        out += `<rect x="${n(at)}" y="${n(y)}" width="${n(w)}" height="${PILL}" rx="${PILL / 2}" fill="#ffffff" fill-opacity="0.13"/>` +
            text(label, faces.bold, at + 20, y + 32, 25, "#e6e6e6");
        at += w + 12;
    }
    return out;
}

// ── Artwork ──────────────────────────────────────────────────────────────

/** How large an artwork is shown: on whole pixels when that costs little size. */
function artworkSize({ width, height }, maxWidth, maxHeight) {
    const most = Math.min(maxWidth / width, maxHeight / height);
    const whole = Math.floor(most);
    const k = whole >= 1 && whole / most >= 0.86 ? whole : most;
    return { width: Math.max(1, Math.round(width * k)), height: Math.max(1, Math.round(height * k)) };
}

/**
 * @param {object} facts  { picture, title, author: {account, name, avatar}, tags: string[] }
 */
export function artworkCard(kit, facts) {
    const { picture, author } = facts;
    const { bold, other } = kit.faces;
    const canvas = blank(WIDTH, HEIGHT);

    const shown = artworkSize(picture, 690, 576);
    const left = picture.width < picture.height ? 35 : 27;
    const top = Math.round((HEIGHT - shown.height) / 2);

    // The ground: the artwork itself, a few pixels wide, each a square of 60.
    // Brightest around the artwork, as the app lets a picture glow, and dark
    // where the text goes.
    const cell = 60, columns = WIDTH / cell, rows = Math.ceil(HEIGHT / cell);
    const colours = grade(resample(picture, columns, rows, covering(picture, columns, rows, 0.4)), 1.3);
    const centre = (left + shown.width / 2) / cell, reach = shown.width / cell / 2;
    mosaic(canvas, colours, cell, 0, 0, (c, r) => {
        const away = Math.max(0, Math.abs(c + 0.5 - centre) - reach);
        return Math.max(0.1, 0.56 - away * 0.085) * (0.74 + grain(c, r) * 0.5);
    });

    // The text, centred between the top edge and the watermark.
    const x = left + shown.width + 48;
    const width = WIDTH - EDGE - x;
    const highest = 46, lowest = 500;
    const below = 40 + BYLINE + (facts.tags.length ? 34 + PILL : 0);
    const title = fit(setIn(facts.title, [bold, other]) || { text: `Pixel art by @${author.account}`, face: bold }, {
        width, maxLines: width > 560 ? 3 : 4, maxHeight: lowest - highest - below, sizes: [80, 74, 68, 62, 56, 50, 45, 40],
    });
    const y = Math.max(highest, (highest + lowest - heightOf(title) - below) / 2);
    const baseline = y + title.size * CAPITAL;
    const bylineAt = Math.round(y + heightOf(title) + 40);
    const by = byline(kit, author, x, bylineAt, width);
    calm(canvas, cell, 0, places(title, x, baseline));
    calm(canvas, cell, 0, by.boxes, 60);
    by.paint(canvas);

    // Round corners and a hairline of light, like the app's own; an artwork
    // cut out of a transparent ground has an outline of its own instead.
    const framed = isOpaque(picture);
    if (framed) {
        const frame = blank(shown.width + 4, shown.height + 4);
        frame.data.fill(255);
        draw(canvas, frame, left - 2, top - 2, { radius: 28, alpha: 0.34 });
    }
    draw(canvas, resample(picture, shown.width, shown.height), left, top, { radius: framed ? 26 : 0 });

    return finish(kit, canvas,
        lines(title, x, baseline) + by.svg +
        pills(kit.faces, facts.tags.map((tag) => "#" + tag), x, bylineAt + BYLINE + 34, width),
        { room: width, pictures: [[left, top, shown.width, shown.height], ...by.pictures] });
}

// ── Written post ─────────────────────────────────────────────────────────

const CELL = 42;
const COVER_LEFT = 402; // where the squares of a cover begin

/**
 * The cover, dissolving into squares of its own colours towards the left.
 * A cover that is only a gradient (what the app's editor makes) has nothing
 * to show in detail: it is squares all the way.
 */
function dissolve(canvas, picture, detail) {
    const from = COVER_LEFT, solid = 860;
    const columns = Math.ceil((WIDTH - from) / CELL), rows = HEIGHT / CELL;
    const width = columns * CELL;
    // The subject of an upright picture is usually in its upper part.
    const crop = covering(picture, width, HEIGHT, picture.height > picture.width ? 0.22 : 0.42);
    const at = (c, r) => (c * CELL) / (solid - from) + (grain(c, r) - 0.5) * 0.62;
    mosaic(canvas, resample(picture, columns, rows, crop), CELL, from, 0, (c, r) => {
        const t = at(c, r);
        if (t < 0.16) return 0;
        return Math.min(detail ? 1 : 0.8 + grain(r, c) * 0.2, 0.25 + (t - 0.16) * 1.1);
    });
    if (!detail) return;
    draw(canvas, resample(picture, width, HEIGHT, crop), from, 0, {
        mask: (x, y) => (at(Math.floor(x / CELL), Math.floor(y / CELL)) > 0.86 ? 1 : 0),
    });
}

/**
 * Without a picture: the rainbow that crosses the landing page, in giant
 * pixels, an arc around the bottom right corner with red on the outside.
 */
function rainbowGround(canvas) {
    const columns = Math.ceil(WIDTH / CELL), rows = HEIGHT / CELL;
    const stops = RAINBOW.map(([at, colour]) => [at, [1, 3, 5].map((i) => parseInt(colour.slice(i, i + 2), 16))]);
    // 0 on the outer edge of the arc, 1 on the inner one.
    const across = (c, r) => (1.22 - Math.hypot(((columns - c) / columns) * 1.35, ((rows + 4 - r) / rows) * 0.86)) / 0.94;
    const colours = { data: new Uint8ClampedArray(columns * rows * 4), width: columns, height: rows };
    for (let r = 0; r < rows; r++) {
        for (let c = 0; c < columns; c++) {
            const t = Math.min(1, Math.max(0, across(c, r)));
            let i = 1;
            while (i < stops.length - 1 && stops[i][0] < t) i++;
            const [from, low] = stops[i - 1], [to, high] = stops[i];
            const k = Math.min(1, Math.max(0, (t - from) / (to - from)));
            const o = (r * columns + c) * 4;
            for (let j = 0; j < 3; j++) colours.data[o + j] = low[j] + (high[j] - low[j]) * k;
            colours.data[o + 3] = 255;
        }
    }
    mosaic(canvas, colours, CELL, 0, 0, (c, r) => {
        const t = across(c, r);
        return Math.min(1, Math.max(0, t * 7 + 0.25)) * Math.min(1, Math.max(0, (1.15 - t) * 3)) * (0.36 + grain(c, r) * 0.36);
    });
}

/** How much light is left towards the bottom, so the watermark reads on any picture. */
const footlight = (y) => Math.min(1, Math.max(0.05, (602 - y) / 210));

/**
 * @param {object} facts  { cover: picture|null, detail, title, section, author, note }
 *   detail: false for a cover that is only a gradient
 *   section: the title of the portal, or ""
 *   note: beside the handle, "7 min read"
 */
export function postCard(kit, facts) {
    const { bold, other } = kit.faces;
    const canvas = blank(WIDTH, HEIGHT);
    if (facts.cover) dissolve(canvas, facts.cover, facts.detail);
    else rainbowGround(canvas);
    dim(canvas, (x, y) => Math.min(1, Math.max(0.16, (x - 420) / 420)) * footlight(y));

    const x = 56, width = 760;
    let y = 62;
    let body = "";
    const section = setIn(facts.section, [bold, other]);
    if (section) {
        const label = clip(section.text, section.face, 26, 520);
        body += `<rect x="${x}" y="${y}" width="${n(measure(label, section.face, 26) + 44)}" height="50" rx="25" fill="${INK}"/>` +
            text(label, section.face, x + 22, y + 34, 26, "#000000");
        y += 76;
    }
    const title = fit(setIn(facts.title, [bold, other]) || { text: `A post by @${facts.author.account}`, face: bold },
        { width, maxLines: 4, sizes: [84, 76, 70, 64, 58, 52, 47] });
    const baseline = y + title.size * CAPITAL + 6;
    // Never as wide as to reach the watermark.
    const by = byline(kit, facts.author, x, Math.round(y + heightOf(title) + title.size * 0.3 + 32), 620, facts.note);
    const grid = facts.cover ? COVER_LEFT : 0;
    calm(canvas, CELL, grid, places(title, x, baseline));
    calm(canvas, CELL, grid, by.boxes, 60);
    by.paint(canvas);
    return finish(kit, canvas, body + lines(title, x, baseline) + by.svg, { pictures: by.pictures });
}

// ── Profile ──────────────────────────────────────────────────────────────

const SHORE = 7; // squares: how far down the cover of a profile reaches

/**
 * The cover of a profile across the top, on whole pixels where its size
 * allows (one of 240 × 80 is shown five times as large). Downwards it comes
 * apart into squares of its colours, mirrored below like a shore in water.
 */
function shore(canvas, picture) {
    const columns = Math.ceil(WIDTH / CELL), rows = HEIGHT / CELL, high = SHORE * CELL;
    const crop = covering(picture, WIDTH, high, 0.5);
    const squares = grade(resample(picture, columns, SHORE, crop), 1.15);
    const colours = { data: new Uint8ClampedArray(columns * rows * 4), width: columns, height: rows };
    for (let r = 0; r < rows; r++) {
        const from = Math.max(0, r < SHORE ? r : SHORE * 2 - 1 - r) * columns * 4;
        colours.data.set(squares.data.subarray(from, from + columns * 4), r * columns * 4);
    }
    mosaic(canvas, colours, CELL, 0, 0, (c, r) =>
        (r < SHORE ? 0.6 + grain(c, r) * 0.4 : Math.max(0.05, 0.5 - (r - SHORE) * 0.08) * (0.45 + grain(c, r) * 0.75)));
    draw(canvas, resample(picture, WIDTH, high, crop), 0, 0, {
        mask: (x, y) => {
            const c = Math.floor(x / CELL), r = Math.floor(y / CELL);
            return (SHORE - r) / 3 + (grain(c, r) - 0.5) * 0.9 > 0.6 ? 1 : 0;
        },
    });
}

/** A number that is always the same for the same text. */
function seedOf(value) {
    let h = 0x811c9dc5;
    for (let i = 0; i < value.length; i++) h = Math.imul(h ^ value.charCodeAt(i), 0x01000193);
    return h >>> 0;
}

/** Squares in one colour and its neighbours: the ones that belong to `seed`. */
function hued(seed, columns, rows, light) {
    const out = { data: new Uint8ClampedArray(columns * rows * 4), width: columns, height: rows };
    for (let r = 0; r < rows; r++) {
        for (let c = 0; c < columns; c++) {
            // From hue, saturation (0.72) and lightness.
            const hue = ((seed % 360) + ((c + r) / (columns + rows)) * 50) / 30;
            const l = light * (0.72 + grain(c + (seed % 97), r) * 0.56);
            const reach = 0.72 * Math.min(l, 1 - l);
            const o = (r * columns + c) * 4;
            [0, 8, 4].forEach((shift, i) => {
                const k = (shift + hue) % 12;
                out.data[o + i] = 255 * (l - reach * Math.max(-1, Math.min(k - 3, 9 - k, 1)));
            });
            out.data[o + 3] = 255;
        }
    }
    return out;
}

/**
 * The avatar in its ring. An account without one has a tile in a colour of
 * its own, with its initial, like the app's hover card.
 * @returns {string} the initial, or nothing
 */
function portraitOf(kit, canvas, author, x, y, size) {
    portrait(canvas, author.avatar || hued(seedOf(author.account), 6, 6, 0.42), x, y, size, 4);
    if (author.avatar) return "";
    const face = kit.faces.bold, letter = author.account[0].toUpperCase(), height = size * 0.6;
    return text(letter, face, x + (size - measure(letter, face, height)) / 2, y + (size + height * CAPITAL) / 2, height);
}

/**
 * Name, handle and about, one under the other, in the room there is.
 * @returns {{height: number, set: (x: number, y: number) => {svg: string, boxes: number[][]}}}
 *          y: the top of the name's capitals
 */
function identity(kit, facts, { width, height, sizes, nameLines, aboutLines }) {
    const { bold, book, other } = kit.faces;
    const handle = "@" + facts.author.account;
    const name = setIn(facts.author.name, [bold, other]);
    const called = name || { text: handle, face: bold };
    // On one line if that leaves it large enough, else on two.
    const oneLine = sizes.filter((size) => size >= 48 && measure(called.text, called.face, size) <= width);
    const heading = fit(called, { width, maxLines: oneLine.length ? 1 : nameLines, sizes: oneLine.length ? oneLine : sizes });
    const under = heading.size * (CAPITAL + (heading.lines.length - 1) * LEADING);
    const handleAt = under + (name ? 47 : 0);
    const aboutAt = handleAt + (name ? 50 : 56);
    const about = setIn(facts.about, [book, other]);
    const most = Math.min(aboutLines, 1 + Math.floor((height - 8 - aboutAt) / (32 * LEADING)));
    const block = about && most > 0 ? fit(about, { width, maxLines: most, sizes: [32, 29] }) : null;
    return {
        height: 8 + (block ? aboutAt + (block.lines.length - 1) * block.size * LEADING : handleAt),
        set(x, y) {
            const baseline = y + heading.size * CAPITAL;
            return {
                svg: lines(heading, x, baseline) + (name ? text(handle, book, x, y + handleAt, 35, "#cfcfcf") : "") +
                    (block ? lines(block, x, y + aboutAt, SOFT) : ""),
                boxes: [
                    ...places(heading, x, baseline), ...(name ? [place(handle, book, x, y + handleAt, 35)] : []),
                    ...(block ? places(block, x, y + aboutAt) : []),
                ],
            };
        },
    };
}

/**
 * One to three pictures, whole, as large as they fit together: [left, top,
 * width, height] each. Of several, a very long or very tall one is cut to
 * leave room for the others.
 */
export function gallery(pictures, width, height, gap) {
    const alone = pictures.length === 1;
    const shapes = pictures.map((picture) => picture.width / picture.height).map((shape) => (alone ? shape : Math.min(2, Math.max(0.6, shape))));
    const sum = (values) => values.reduce((total, value) => total + value, 0);
    let at = 0;
    const next = (length) => { const start = at; at += length + gap; return start; };

    // side by side
    const h = Math.min(height, (width - gap * (shapes.length - 1)) / sum(shapes));
    const options = [shapes.map((shape) => [next(shape * h), 0, shape * h, h])];
    // one above the other
    at = 0;
    const w = Math.min(width, (height - gap * (shapes.length - 1)) / sum(shapes.map((shape) => 1 / shape)));
    options.push(shapes.map((shape) => [0, next(w / shape), w, w / shape]));
    // one of three large, the other two stacked beside it, or under it in a row
    if (shapes.length === 3) {
        for (const lead of [0, 1, 2]) {
            const others = [0, 1, 2].filter((i) => i !== lead);
            const [a, b, c] = [shapes[lead], ...others.map((i) => shapes[i])];
            const spots = (first, second, third) => { const out = []; out[lead] = first; out[others[0]] = second; out[others[1]] = third; return out; };

            const stacked = 1 / (1 / b + 1 / c); // the shape of the two together
            const tall = Math.min(height, (width - gap + gap * stacked) / (a + stacked)), side = (tall - gap) * stacked;
            options.push(spots([0, 0, a * tall, tall], [a * tall + gap, 0, side, side / b], [a * tall + gap, side / b + gap, side, side / c]));

            const wide = Math.min(width, (height - gap + gap / (b + c)) / (1 / a + 1 / (b + c))), low = (wide - gap) / (b + c);
            options.push(spots([0, 0, wide, wide / a], [0, wide / a + gap, b * low, low], [b * low + gap, wide / a + gap, c * low, low]));
        }
    }
    // The arrangement where all of them are large, not one at the cost of another.
    const score = (boxes) => sum(boxes.map(([, , across, down]) => Math.log(across * down)));
    return options.reduce((best, one) => (score(one) > score(best) ? one : best)).map((box) => box.map(Math.round));
}

/** How light a picture is, by its lighter parts, 0 to 255. */
function lightOf(picture) {
    const values = [];
    for (let i = 0; i < picture.data.length; i += 4) values.push((picture.data[i] * 54 + picture.data[i + 1] * 183 + picture.data[i + 2] * 19) >> 8);
    return values.sort((a, b) => a - b)[Math.floor(values.length * 0.94)] || 1;
}

/**
 * The latest texts of an account that has no artworks: a panel for each, its
 * title on its cover.
 * @returns {{svg: string, boxes: number[][]}} boxes: [left, top, width, height] of the panels
 */
function panels(kit, canvas, written, x, y, width, height) {
    const { bold, other } = kit.faces;
    const gap = 16, tall = Math.round(Math.min(230, (height - gap * (written.length - 1)) / written.length));
    const boxes = [];
    let svg = "", top = Math.round(y + (height - tall * written.length - gap * (written.length - 1)) / 2);
    for (const post of written) {
        const ground = post.cover || hued(seedOf(post.title), 15, 6, 0.4);
        const panel = resample(ground, width, tall, covering(ground, width, tall, 0.4));
        // Dark enough for white letters, whatever the cover; darkest where a line begins.
        const light = lightOf(resample(panel, 32, 12));
        dim(panel, (px) => Math.min(1, (62 + (px / width) * 78) / light));
        const title = fit(setIn(post.title, [bold, other]) || { text: `A post by @${post.author}`, face: bold }, {
            width: width - 64, maxLines: 3, maxHeight: tall - 34, sizes: written.length === 1 ? [48, 44, 40, 36, 32] : [35, 32, 29, 26],
        });
        const under = title.size * (CAPITAL + (title.lines.length - 1) * LEADING);
        const first = (tall - under) / 2 + title.size * CAPITAL;
        // A dark cover may still have bright lines where the letters go.
        calm(panel, 24, 0, places(title, 32, first), 92);
        draw(canvas, panel, x, top, { radius: 24 });
        svg += lines(title, x + 32, top + first);
        boxes.push([x, top, width, tall]);
        top += tall + gap;
    }
    return { svg, boxes };
}

/** The cover the person chose, or the rainbow. `wall`: the name lies on it, beside the avatar. */
function profileGround(canvas, cover, wall) {
    if (cover) shore(canvas, cover);
    else rainbowGround(canvas);
    dim(canvas, (px, py) => {
        if (!cover) return footlight(py) * 0.8;
        if (!wall) return 0.92;
        // Beside the avatar the name lies on the cover: darker there, square by square.
        const c = Math.floor(px / CELL), r = Math.floor(py / CELL);
        return Math.min(0.96, Math.max(0.2, 0.24 + ((c - 9) / 14) * 0.7 + (grain(c, r + 40) - 0.5) * 0.18));
    });
}

/** What the numbers say, in the corner the watermark leaves free. */
function numbers(kit, canvas, stats, x) {
    const { book } = kit.faces;
    let shown = stats.length;
    const joined = () => stats.slice(0, shown).join(" · ");
    while (shown > 1 && measure(joined(), book, 28) > 640) shown--;
    if (!shown) return "";
    const foot = HEIGHT - FOOT - 8;
    calm(canvas, CELL, 0, [place(joined(), book, x, foot, 28)], 50);
    return text(joined(), book, x, foot, 28, "#c8c8c8");
}

/**
 * Three arrangements, by what the account has published:
 *
 *   four artworks or more   who it is beside the avatar, the artworks in a
 *                           row that runs off the card, like the wall of the
 *                           landing page
 *   up to three artworks,   who it is on the left, those large on the right
 *   or only texts
 *   nothing yet             who it is, larger
 *
 * The ground is the cover the person chose for the profile, else the rainbow.
 *
 * @param {object} facts  { author: {account, name, avatar}, about, cover: picture|null,
 *                          artworks: picture[], written: {title, author, cover: picture|null}[], stats: string[] }
 *   stats: the line at the bottom, the most important first: what does not fit is left out
 */
export function profileCard(kit, facts) {
    const { author, artworks, written, stats } = facts;
    const canvas = blank(WIDTH, HEIGHT);
    const x = 56, wall = artworks.length > 3;

    profileGround(canvas, facts.cover, wall);
    let body = numbers(kit, canvas, stats, x);

    const pictures = [];
    const hang = (picture, left, top, width, height, crop) => {
        draw(canvas, resample(picture, width, height, crop), left, top, { radius: 24 });
        pictures.push([left, top, width, height]);
    };
    const introduce = (who, left, top, size, textLeft, textTop) => {
        const { svg, boxes } = who.set(textLeft, textTop);
        calm(canvas, CELL, 0, boxes, 80);
        body += svg + portraitOf(kit, canvas, author, left, top, size);
        pictures.push([left, top, size, size]);
    };

    if (wall) {
        const size = 208, top = 44, left = x + size + 40, tile = 222;
        const who = identity(kit, facts, { width: WIDTH - EDGE - left, height: size, sizes: [80, 72, 64, 56, 50], nameLines: 1, aboutLines: 2 });
        introduce(who, x, top, size, left, top + (size - who.height) / 2);
        const natural = artworks.map((picture) => Math.min(tile * 1.5, Math.max(tile * 0.74, (tile * picture.width) / picture.height)));
        // A few upright ones would end in the middle of the card: they are
        // cut wider, up to the edge the watermark ends at.
        const free = WIDTH - EDGE - x - 18 * (artworks.length - 1);
        const wider = Math.min(1.4, Math.max(1, free / natural.reduce((sum, width) => sum + width, 0)));
        let at = x;
        artworks.forEach((picture, i) => {
            if (at >= WIDTH) return;
            const width = Math.round(natural[i] * wider);
            hang(picture, at, 288, width, tile, covering(picture, width, tile, 0.3));
            at += width + 18;
        });
        return finish(kit, canvas, body, { pictures });
    }

    const some = artworks.length + written.length > 0;
    const size = some ? 180 : 224, highest = 54, lowest = 526, gap = 40;
    const who = identity(kit, facts, {
        width: some ? 500 : 1040, height: lowest - highest - size - gap,
        sizes: some ? [72, 66, 60, 54, 48, 42] : [96, 86, 76, 66, 58], nameLines: 2, aboutLines: 3,
    });
    // In the middle of its column; on a cover at the top, where that is.
    const top = facts.cover ? highest : Math.round(highest + (lowest - highest - size - gap - who.height) / 2);
    introduce(who, x, top, size, x, top + size + gap);

    const right = { left: 600, top: 54, width: 560, height: 446 };
    if (artworks.length) {
        const spots = gallery(artworks, right.width, right.height, 18);
        const across = Math.max(...spots.map(([l, , w]) => l + w)), down = Math.max(...spots.map(([, t, , h]) => t + h));
        spots.forEach(([l, t, w, h], i) => hang(artworks[i],
            right.left + right.width - across + l, right.top + Math.round((right.height - down) / 2) + t, w, h, covering(artworks[i], w, h, 0.4)));
    } else if (written.length) {
        const { svg, boxes } = panels(kit, canvas, written, right.left, right.top, right.width, right.height);
        body += svg;
        pictures.push(...boxes);
    }
    return finish(kit, canvas, body, { pictures });
}

// ── The NFTs tab of a profile ────────────────────────────────────────────

/** A white label, like the one with the portal on a written post. */
const label = (face, value, x, y) =>
    `<rect x="${n(x)}" y="${n(y)}" width="${n(measure(value, face, 26) + 44)}" height="${PILL}" rx="${PILL / 2}" fill="${INK}"/>` +
    text(value, face, x + 22, y + 32, 26, "#000000");

/** How many editions there are, in the corner of the picture; nothing where it would not fit, or would run off the card. */
function editionsOn(face, count, [left, top, width, height]) {
    const value = count ? `${count.toLocaleString("en-US")} ${count === 1 ? "edition" : "editions"}` : "";
    const wide = measure(value, face, 22) + 32;
    if (!value || wide + 24 > Math.min(width, WIDTH - left) || height < 90) return "";
    const y = top + height - 12 - 40;
    return `<rect x="${n(left + 12)}" y="${n(y)}" width="${n(wide)}" height="40" rx="20" fill="#000000" fill-opacity="0.74"/>` +
        text(value, face, left + 28, y + 27.5, 22);
}

/**
 * Arranged like the profile, so both are seen to be the same person's, but
 * about the NFTs: they are larger, and each says how many editions it has.
 *
 * @param {object} facts  { author: {account, name, avatar}, cover: picture|null,
 *                          nfts: {picture, editions}[], stats: string[] }
 */
export function nftsCard(kit, facts) {
    const { bold } = kit.faces;
    const { author, nfts, stats } = facts;
    const canvas = blank(WIDTH, HEIGHT);
    const x = 56, wall = nfts.length > 3, gap = 18;
    profileGround(canvas, facts.cover, wall);
    let body = numbers(kit, canvas, stats, x);

    const pictures = [];
    const hang = ({ picture, editions }, left, top, width, height, upper) => {
        draw(canvas, resample(picture, width, height, covering(picture, width, height, upper)), left, top, { radius: 24 });
        pictures.push([left, top, width, height]);
        body += editionsOn(bold, editions, [left, top, width, height]);
    };
    const introduce = (who, left, top, size, textLeft, labelTop, textTop) => {
        const { svg, boxes } = who.set(textLeft, textTop);
        calm(canvas, CELL, 0, boxes, 80);
        body += svg + label(bold, "NFTs", textLeft, labelTop) + portraitOf(kit, canvas, author, left, top, size);
        pictures.push([left, top, size, size]);
    };
    const named = { author, about: "" };

    if (wall) {
        const size = 160, top = 40, left = x + size + 36, tile = 286, under = 226;
        const who = identity(kit, named, { width: WIDTH - EDGE - left, height: size, sizes: [64, 58, 52, 48, 42], nameLines: 1, aboutLines: 0 });
        const start = top + Math.max(0, (size - PILL - 18 - who.height) / 2);
        introduce(who, x, top, size, left, start, start + PILL + 18);
        // A row that runs off the card. Upright ones that would end before
        // its edge are cut wider, up to where the watermark ends.
        const natural = nfts.map(({ picture }) => Math.min(tile * 1.5, Math.max(tile * 0.74, (tile * picture.width) / picture.height)));
        const free = WIDTH - EDGE - x - gap * (nfts.length - 1);
        const wider = Math.min(1.4, Math.max(1, free / natural.reduce((sum, width) => sum + width, 0)));
        let at = x;
        nfts.forEach((nft, i) => {
            if (at >= WIDTH) return;
            const width = Math.round(natural[i] * wider);
            hang(nft, at, under, width, tile, 0.3);
            at += width + gap;
        });
        return finish(kit, canvas, body, { pictures });
    }

    const some = nfts.length > 0;
    const size = some ? 168 : 200, highest = 54, lowest = 526;
    const above = size + 32 + PILL + 24; // the avatar and the label, with the room under each
    const who = identity(kit, named, {
        width: some ? 500 : 1040, height: lowest - highest - above,
        sizes: some ? [72, 66, 60, 54, 48, 42] : [96, 86, 76, 66, 58], nameLines: some ? 2 : 1, aboutLines: 0,
    });
    const top = facts.cover ? highest : Math.round(highest + Math.max(0, lowest - highest - above - who.height) / 2);
    introduce(who, x, top, size, x, top + size + 32, top + above);

    if (some) {
        const right = { left: 600, top: 54, width: 560, height: 446 };
        const spots = gallery(nfts.map((nft) => nft.picture), right.width, right.height, gap);
        const across = Math.max(...spots.map(([l, , w]) => l + w)), down = Math.max(...spots.map(([, t, , h]) => t + h));
        spots.forEach(([l, t, w, h], i) => hang(nfts[i],
            right.left + right.width - across + l, right.top + Math.round((right.height - down) / 2) + t, w, h, 0.4));
    }
    return finish(kit, canvas, body, { pictures });
}
