/**
 * A private key, for no longer than a signature takes.
 *
 * dpixa signs with a PrivateKey object, which holds the 32 secret bytes. This
 * module makes that object's bytes out of a WIF, and overwrites them after.
 *
 *   const pk = PrivateKey.from(secretOfWif(wifBytes, cryptoUtils.doubleSha256));
 *   try { return pk.sign(digest); } finally { zeroPrivateKey(pk); }
 *
 * Why not PrivateKey.fromString(wif): it takes a string, which can never be
 * overwritten, and its decoder leaves three more copies of the secret behind
 * (dpixa 1.8.0: the base58 digits, the decoded WIF and its body), which nobody
 * outside can reach.
 *
 * What JavaScript leaves out of reach either way: the signing library turns
 * the secret into a BigInt while it signs.
 *
 * It imports nothing, so worker/test/private-key.test.js runs it as it is,
 * against the dpixa the app is built with.
 *
 * @module private-key
 */

const ALPHABET = '123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz';
const NO_DIGIT = 255;
const DIGITS = new Uint8Array(128).fill(NO_DIGIT);
for (let i = 0; i < ALPHABET.length; i++) DIGITS[ALPHABET.charCodeAt(i)] = i;

// A decoded WIF: network id (1 byte), secret (32), checksum (4).
const NETWORK_ID = 0x80;
const SECRET_END = 33;
const WIF_SIZE = 37;

// An explicit ArrayBuffer is outside the engine's moving heap, so fill(0)
// reaches the only copy (CryptoUtils.secureAlloc says why).
const alloc = (size) => new Uint8Array(new ArrayBuffer(size));

/**
 * The 32 secret bytes of a WIF.
 *
 * @param {Uint8Array} wif - the WIF as ASCII bytes, the way a YOLOBuffer
 *        carries it. Left as it is: whoever owns it overwrites it.
 * @param {(bytes: Uint8Array) => Uint8Array} doubleSha256 - dpixa's cryptoUtils.doubleSha256
 * @returns {Uint8Array} the secret, for the caller to overwrite (zeroPrivateKey)
 * @throws {Error} on whatever PrivateKey.fromString refuses: a character that
 *         is not base58, another network, another length, a wrong checksum
 */
export function secretOfWif(wif, doubleSha256) {
    const decoded = alloc(WIF_SIZE);
    try {
        for (const code of wif) {
            let carry = code < DIGITS.length ? DIGITS[code] : NO_DIGIT;
            if (carry === NO_DIGIT) throw new Error('Not a private key: invalid base58 character');
            for (let i = WIF_SIZE - 1; i >= 0; i--) {
                carry += 58 * decoded[i];
                decoded[i] = carry & 0xff;
                carry >>= 8;
            }
            if (carry) throw new Error('Not a private key: too long');
        }
        // A leading "1" is a zero byte in base58, which no network id is.
        if (wif[0] === 0x31 || decoded[0] !== NETWORK_ID) throw new Error('Not a private key: network id mismatch');
        const checksum = doubleSha256(decoded.subarray(0, SECRET_END));
        for (let i = 0; i < WIF_SIZE - SECRET_END; i++) {
            if (checksum[i] !== decoded[SECRET_END + i]) throw new Error('Not a private key: checksum mismatch');
        }
        const secret = alloc(SECRET_END - 1);
        secret.set(decoded.subarray(1, SECRET_END));
        return secret;
    } finally {
        decoded.fill(0);
    }
}

/**
 * Overwrite the secret a dpixa PrivateKey holds, once it has signed.
 *
 * Every byte array of the object is overwritten, whatever its name (dpixa calls
 * it `key`): a cleanup that looks for one name does nothing, without a word, on
 * the day it is another. The test holds it to the dpixa that is installed.
 *
 * @param {object|null|undefined} pk
 * @returns {boolean} whether there was something to overwrite
 */
export function zeroPrivateKey(pk) {
    let zeroed = false;
    for (const value of pk ? Object.values(pk) : []) {
        if (value instanceof Uint8Array) {
            value.fill(0);
            zeroed = true;
        }
    }
    return zeroed;
}
