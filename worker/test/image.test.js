import test from "node:test";
import assert from "node:assert/strict";
import { inflateSync } from "node:zlib";
import { parseDataUri, base64ToBytes, inspectImage, upscaleFactor, encodeScaledPng, describeArtwork, describeAvatar, shownPicture, stillWebp } from "../src/image.js";

// A 2 × 2 lossless WebP (red, green / blue, white), made with libwebp.
const WEBP_2X2 = "UklGRiwAAABXRUJQVlA4TB8AAAAvAUAAAB8gEEjeHzqN+RcQFPwf3fxHZA/gBgwR/Q8BAA==";

test("parseDataUri accepts raster pictures only", () => {
    assert.equal(parseDataUri("data:image/webp;base64," + WEBP_2X2).ext, "webp");
    assert.equal(parseDataUri("data:image/svg+xml;base64,PHN2Zz48L3N2Zz4="), null);
    assert.equal(parseDataUri("data:text/html;base64,PGI+"), null);
    assert.equal(parseDataUri("data:image/png;base64,@@@"), null);
    assert.equal(parseDataUri("## not a picture"), null);
});

test("inspectImage reads the size and refuses a wrong type", () => {
    const bytes = base64ToBytes(WEBP_2X2);
    assert.deepEqual(inspectImage(bytes, "image/webp"), { mime: "image/webp", width: 2, height: 2 });
    assert.equal(inspectImage(bytes, "image/png"), null);
    const png = new Uint8Array(33);
    png.set([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 13, 0x49, 0x48, 0x44, 0x52, 0, 0, 1, 0, 0, 0, 0, 0x80]);
    assert.deepEqual(inspectImage(png, "image/png"), { mime: "image/png", width: 256, height: 128 });
});

test("upscaleFactor aims at a width of 1200 px with whole factors", () => {
    assert.equal(upscaleFactor(214, 288), 6);   // 1284 × 1728
    assert.equal(upscaleFactor(288, 162), 5);   // 1440 × 810
    assert.equal(upscaleFactor(144, 208), 9);
    assert.equal(upscaleFactor(1200, 800), 1);
    assert.equal(upscaleFactor(32, 32), 10);
    assert.equal(upscaleFactor(0, 0), 1);
    // never more than about 4.2 million pixels
    for (const [w, h] of [[1100, 1100], [300, 1100], [128, 128], [600, 2000]]) {
        const k = upscaleFactor(w, h);
        assert.ok(k === 1 || w * k * h * k <= 4_200_000, `${w} × ${h} × ${k}`);
    }
});

test("describeArtwork gives the addresses the image handler serves", () => {
    const post = { author: "alice", permlink: "my-cat", body: "data:image/webp;base64," + WEBP_2X2 };
    const art = describeArtwork(post, {});
    assert.equal(art.path, "/_art/@alice/my-cat.webp");
    assert.deepEqual(art.large, { path: "/_art/@alice/my-cat.large.png", width: 20, height: 20, factor: 10 });
    assert.deepEqual(shownPicture(art), art.large);
    const plain = describeArtwork(post, { ART_UPSCALE: "off" });
    assert.equal(plain.large, null);
    assert.deepEqual(shownPicture(plain), { path: "/_art/@alice/my-cat.webp", width: 2, height: 2 });
    assert.equal(describeArtwork({ ...post, body: "hello" }, {}), null);
});

test("a body cut short still says what the picture is", () => {
    const whole = describeArtwork({ author: "a", permlink: "b", body: "data:image/webp;base64," + WEBP_2X2 }, {});
    for (const length of [64, 65, 66, 67]) {
        const cut = describeArtwork({ author: "a", permlink: "b", body: ("data:image/webp;base64," + WEBP_2X2).slice(0, length) }, {});
        assert.deepEqual(cut.large, whole.large, `${length} characters`);
    }
    assert.equal(describeArtwork({ author: "a", permlink: "b", body: "data:image/webp;base64,UklGR" }, {}), null);
});

test("an avatar has an address of its own", () => {
    const avatar = describeAvatar("top.witness", { profile_image: "data:image/webp;base64," + WEBP_2X2 }, {});
    assert.equal(avatar.path, "/_avatar/@top.witness.webp");
    assert.equal(avatar.large.path, "/_avatar/@top.witness.large.png");
    assert.equal(describeAvatar("a", { profile_image: "https://example.org/me.png" }, {}), null);
    assert.equal(describeAvatar("a", {}, {}), null);
});

test("stillWebp takes the first frame out of an animation", () => {
    const still = base64ToBytes(WEBP_2X2);
    assert.equal(stillWebp(still), still);
    assert.equal(stillWebp(new Uint8Array(40)), null);

    // RIFF, VP8X with the animation flag, ANIM, then the still file's own chunk as a frame.
    const chunk = (name, data) => {
        const out = new Uint8Array(8 + data.length + (data.length & 1));
        for (let i = 0; i < 4; i++) out[i] = name.charCodeAt(i);
        new DataView(out.buffer).setUint32(4, data.length, true);
        out.set(data, 8);
        return out;
    };
    const join = (...parts) => { const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0)); let o = 0; for (const p of parts) { out.set(p, o); o += p.length; } return out; };
    const frame = still.subarray(12);
    const file = (first) => {
        const body = join(
            new TextEncoder().encode("WEBP"),
            chunk("VP8X", new Uint8Array([0x02, 0, 0, 0, 1, 0, 0, 1, 0, 0])),
            chunk("ANIM", new Uint8Array(6)),
            chunk("ANMF", join(new Uint8Array([0, 0, 0, 0, 0, 0, 1, 0, 0, 1, 0, 0, 100, 0, 0, 0]), first)));
        return join(chunk("RIFF", body));
    };
    const animated = file(frame);
    assert.equal(inspectImage(animated, "image/webp").animated, true);
    assert.deepEqual(stillWebp(animated), still);
    // a frame with an alpha channel of its own needs the extended header
    const alpha = stillWebp(file(join(chunk("ALPH", new Uint8Array([0, 1])), frame)));
    const info = inspectImage(alpha, "image/webp");
    assert.deepEqual([info.width, info.height, info.animated], [2, 2, false]);
    assert.equal(new DataView(alpha.buffer).getUint32(4, true), alpha.length - 8);
});

function decodePng(bytes) {
    const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    assert.deepEqual([...bytes.subarray(0, 8)], [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
    let o = 8, ihdr = null;
    const idat = [];
    while (o < bytes.length) {
        const len = view.getUint32(o);
        const type = String.fromCharCode(...bytes.subarray(o + 4, o + 8));
        const data = bytes.subarray(o + 8, o + 8 + len);
        if (type === "IHDR") ihdr = { width: view.getUint32(o + 8), height: view.getUint32(o + 12), depth: data[8], color: data[9] };
        if (type === "IDAT") idat.push(data);
        o += 12 + len;
    }
    const bpp = ihdr.color === 6 ? 4 : 3;
    const raw = inflateSync(Buffer.concat(idat.map((d) => Buffer.from(d))));
    const stride = 1 + ihdr.width * bpp;
    const pixels = new Uint8Array(ihdr.width * ihdr.height * bpp);
    for (let y = 0; y < ihdr.height; y++) {
        const filter = raw[y * stride];
        for (let i = 0; i < ihdr.width * bpp; i++) {
            const x = raw[y * stride + 1 + i];
            const left = i >= bpp ? pixels[y * ihdr.width * bpp + i - bpp] : 0;
            const up = y > 0 ? pixels[(y - 1) * ihdr.width * bpp + i] : 0;
            pixels[y * ihdr.width * bpp + i] = (x + (filter === 1 ? left : filter === 2 ? up : 0)) & 0xff;
        }
    }
    return { ...ihdr, bpp, pixels };
}

test("encodeScaledPng writes a valid, exactly enlarged PNG", async () => {
    // 2 × 2: red, green / blue, half-transparent white
    const rgba = new Uint8Array([255, 0, 0, 255, 0, 255, 0, 255, 0, 0, 255, 255, 255, 255, 255, 128]);
    const { bytes, width, height } = await encodeScaledPng(rgba, 2, 2, 3);
    assert.equal(width, 6);
    assert.equal(height, 6);
    const png = decodePng(bytes);
    assert.equal(png.color, 6);
    for (let y = 0; y < 6; y++) for (let x = 0; x < 6; x++) {
        const s = ((y / 3 | 0) * 2 + (x / 3 | 0)) * 4;
        assert.deepEqual([...png.pixels.subarray((y * 6 + x) * 4, (y * 6 + x) * 4 + 4)], [...rgba.subarray(s, s + 4)], `pixel ${x},${y}`);
    }
    // fully opaque pictures are written without the alpha channel
    const opaque = await encodeScaledPng(new Uint8Array([1, 2, 3, 255, 4, 5, 6, 255]), 2, 1, 2);
    const o = decodePng(opaque.bytes);
    assert.equal(o.color, 2);
    assert.deepEqual([...o.pixels], [1, 2, 3, 1, 2, 3, 4, 5, 6, 4, 5, 6, 1, 2, 3, 1, 2, 3, 4, 5, 6, 4, 5, 6]);
});
