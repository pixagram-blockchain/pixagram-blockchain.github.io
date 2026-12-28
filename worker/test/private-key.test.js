// The app's private keys: src/js/utils/api/private-key.js.
//
// The app's code, not the Worker's, tested here because this is the test run
// the deployment has. It runs against the dpixa the app is built with: the
// cleanup after a signature once looked for a field dpixa does not have, and
// nothing said so (the production build drops the console's messages).
import test from "node:test";
import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { copyFileSync, mkdtempSync, rmSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";

// The app's package.json names no module type: the .mjs extension says it.
const dir = mkdtempSync(join(tmpdir(), "private-key-"));
const copy = join(dir, "private-key.mjs");
copyFileSync(new URL("../../src/js/utils/api/private-key.js", import.meta.url), copy);
const { secretOfWif, zeroPrivateKey } = await import(pathToFileURL(copy).href);
test.after(() => rmSync(dir, { recursive: true, force: true }));

// dpixa is the app's dependency: there after `npm ci` in the repository's root.
// PixaProxyAPI loads the browser build; the wallet's backup takes the package.
const app = createRequire(new URL("../../package.json", import.meta.url));
const BUILDS = ["@pixagram/dpixa/dist/dpixa", "@pixagram/dpixa"].map((name) => {
    let dpixa = null;
    try { dpixa = app(name); } catch { /* skipped */ }
    return [name, dpixa];
});

const ascii = (text) => new TextEncoder().encode(text);
const isZero = (bytes) => bytes.length > 0 && bytes.every((byte) => byte === 0);

for (const [name, dpixa] of BUILDS) {
    const options = { skip: dpixa ? false : "the app's dependencies are not installed" };
    const read = (wif) => secretOfWif(typeof wif === "string" ? ascii(wif) : wif, dpixa.cryptoUtils.doubleSha256);

    test(`${name}: a WIF is read the way dpixa reads it`, options, () => {
        for (let i = 0; i < 2000; i++) {
            // Small secrets too: their leading zeros are the hard case of base58.
            const secret = randomBytes(32);
            secret.fill(0, 0, i % 32);
            if (isZero(secret)) secret[31] = 1;
            const wif = new dpixa.PrivateKey(secret).toString();
            assert.deepEqual(Buffer.from(read(wif)), secret);
            assert.deepEqual(Buffer.from(dpixa.PrivateKey.fromString(wif).key), secret);
        }
    });

    test(`${name}: a key made of it signs and names the same account`, options, () => {
        const wif = dpixa.PrivateKey.fromLogin("somebody", "a password", "active").toString();
        const theirs = dpixa.PrivateKey.fromString(wif);
        const ours = dpixa.PrivateKey.from(read(wif));
        const digest = dpixa.cryptoUtils.sha256("a transaction");
        assert.equal(ours.toString(), wif);
        assert.equal(ours.createPublic().toString(), theirs.createPublic().toString());
        assert.equal(ours.sign(digest).toString(), theirs.sign(digest).toString());
        const other = dpixa.PrivateKey.fromLogin("else", "a password", "memo").createPublic();
        assert.deepEqual(ours.get_shared_secret(other), theirs.get_shared_secret(other));
    });

    test(`${name}: what is not a private key is refused, as dpixa refuses it`, options, () => {
        const wif = dpixa.PrivateKey.fromSeed("seed").toString();
        const refused = [
            "", " ", "1", wif + " ", " " + wif, "1" + wif, wif + "1", wif.slice(0, -1), wif.slice(1), wif + wif,
            wif.replace(/.$/, (c) => (c === "2" ? "3" : "2")), "0" + wif.slice(1), "l" + wif.slice(1), "é" + wif.slice(1),
            dpixa.PrivateKey.fromSeed("seed").createPublic().toString(), "z".repeat(51), "a password",
        ];
        for (const text of refused) {
            assert.throws(() => read(text), text);
            assert.throws(() => dpixa.PrivateKey.fromString(text), text);
        }
        // One character changed, anywhere.
        for (let i = 0; i < wif.length; i++) {
            const changed = wif.slice(0, i) + (wif[i] === "7" ? "8" : "7") + wif.slice(i + 1);
            assert.throws(() => read(changed), changed);
        }
    });

    test(`${name}: nothing of the secret is left on the way`, options, () => {
        const wif = ascii(dpixa.PrivateKey.fromSeed("seed").toString());
        const before = Uint8Array.from(wif);
        let body = null;
        const secret = secretOfWif(wif, (bytes) => { body = bytes; return dpixa.cryptoUtils.doubleSha256(bytes); });
        assert.ok(isZero(body), "the decoded WIF is overwritten");
        assert.ok(!isZero(secret));
        assert.deepEqual(wif, before, "the caller's bytes are the caller's to overwrite");
        assert.throws(() => secretOfWif(wif, (bytes) => { body = bytes; return new Uint8Array(32); }));
        assert.ok(isZero(body), "and so it is when the checksum is wrong");
    });

    test(`${name}: a private key is overwritten once it has served`, options, () => {
        const { PrivateKey } = dpixa;
        const wif = PrivateKey.fromSeed("seed").toString();
        for (const pk of [PrivateKey.from(read(wif)), PrivateKey.fromString(wif), PrivateKey.fromLogin("a", "b", "active"), PrivateKey.fromSeed("c")]) {
            const held = Object.values(pk).filter((value) => value instanceof Uint8Array);
            assert.equal(zeroPrivateKey(pk), true, "dpixa keeps the secret where it can be overwritten");
            assert.ok(held.length > 0 && held.every(isZero));
            assert.throws(() => pk.sign(dpixa.cryptoUtils.sha256("a transaction")), "it cannot sign any more");
        }
        const secret = read(wif);
        zeroPrivateKey(PrivateKey.from(secret));
        assert.ok(isZero(secret), "dpixa made no copy of its own");
        assert.equal(zeroPrivateKey(null), false);
        assert.equal(zeroPrivateKey(undefined), false);
        assert.equal(zeroPrivateKey({}), false);
    });
}
