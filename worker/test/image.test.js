import test from "node:test";
import assert from "node:assert/strict";
import { inflateSync } from "node:zlib";
import { parseDataUri, base64ToBytes, inspectImage, upscaleFactor, encodeScaledPng, describeArtwork } from "../src/image.js";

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

test("upscaleFactor aims at 1200 px with whole factors", () => {
    assert.equal(upscaleFactor(214, 288), 5);
    assert.equal(upscaleFactor(288, 162), 5);
    assert.equal(upscaleFactor(1200, 800), 1);
    assert.equal(upscaleFactor(32, 32), 8);
    assert.equal(upscaleFactor(0, 0), 1);
    // never more than about 4.2 million pixels
    const k = upscaleFactor(1100, 1100);
    assert.ok(1100 * k * 1100 * k <= 4_200_000);
});

test("describeArtwork gives the addresses the image handler serves", () => {
    const post = { author: "alice", permlink: "my-cat", body: "data:image/webp;base64," + WEBP_2X2 };
    const art = describeArtwork(post, {});
    assert.equal(art.path, "/_art/@alice/my-cat.webp");
    assert.deepEqual(art.large, { path: "/_art/@alice/my-cat.large.png", width: 16, height: 16, factor: 8 });
    assert.equal(describeArtwork(post, { ART_UPSCALE: "off" }).large, null);
    assert.equal(describeArtwork({ ...post, body: "hello" }, {}), null);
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
