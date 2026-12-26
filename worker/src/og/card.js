// The share image (og:image) of an artwork, a written post and a profile:
// 1200 × 630, in Pixagram's identity.
//
//   artwork   the whole picture, never cropped, on giant pixels of its own colours
//   post      the title, with the cover dissolving into pixels behind it
//   profile   the avatar, who it is, and the latest artworks in a row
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

/**
 * @param {object} facts  { author: {account, name, avatar}, about, artworks: picture[] }
 */
export function profileCard(kit, facts) {
    const { bold, book, other } = kit.faces;
    const { author, artworks } = facts;
    const canvas = blank(WIDTH, HEIGHT);
    rainbowGround(canvas);
    dim(canvas, (x, y) => footlight(y) * 0.8);

    const x = 56;
    const size = artworks.length ? 208 : 300;
    const top = artworks.length ? 48 : 110;
    const left = author.avatar ? x + size + 40 : x;
    const width = WIDTH - EDGE - left;

    const handle = "@" + author.account;
    const name = setIn(author.name, [bold, other]);
    const heading = fit(name || { text: handle, face: bold }, { width, maxLines: 1, sizes: [80, 72, 64, 56, 50] });
    let y = top + (name ? 66 : 84);
    let body = lines(heading, left, y);
    const boxes = places(heading, left, y);
    if (name) {
        y += 46;
        body += text(handle, book, left, y, 36, "#c4c4c4");
        boxes.push(place(handle, book, left, y, 36));
    }
    const about = setIn(facts.about, [book, other]);
    if (about) {
        const block = fit(about, { width, maxLines: 2, sizes: [32, 29] });
        body += lines(block, left, y + 50, SOFT);
        boxes.push(...places(block, left, y + 50));
    }
    calm(canvas, CELL, 0, boxes, 80);
    if (author.avatar) portrait(canvas, author.avatar, x, top, size, 4);

    // The latest artworks in a row that runs off the card, like the wall of
    // the landing page.
    const tile = 222, row = 292;
    const pictures = [];
    let at = x;
    for (const picture of artworks) {
        if (at >= WIDTH) break;
        const w = Math.round(Math.min(tile * 1.5, Math.max(tile * 0.74, (tile * picture.width) / picture.height)));
        draw(canvas, resample(picture, w, tile, covering(picture, w, tile, 0.3)), at, row, { radius: 24 });
        pictures.push([at, row, w, tile]);
        at += w + 18;
    }
    return finish(kit, canvas, body, { pictures });
}
