// ═════════════════════════════════════════════════════════════════════════════
// utils/nftLicense.js — the license of an NFT, compiled to the text the chain keeps
// ═════════════════════════════════════════════════════════════════════════════
// A post carries its license as data: json_metadata.license holds the PIXA
// LICENSE customization (rights granted, royalty, governing law), and the
// License dialog and the PDF render the wording around it. An NFT carries its
// license as TEXT: nft_mint takes the full terms, up to 72 KiB of UTF-8, the
// chain keeps their SHA-256 and nothing can change them afterwards.
//
// compileNftLicense() writes that text: the whole agreement in plain text, no
// markup, with every field of the license filled in —
//
//   · what it is the license of: the NFT's id, the artwork's title, the
//     author's name and account, the post's address, the number of editions
//     and the royalty the chain will pay;
//   · every right, each stated as granted or not (a dependent right is not
//     granted without its parent, as the License editor enforces);
//   · the royalty and the four governing-law fields inside the wording.
//
// Nothing is left as a placeholder: a field that is missing is a reason not
// to mint (licenseProblems lists them; compileNftLicense throws on any), and
// so is a token in the wording that this compiler does not know — the PDF
// prints "[Not Specified]" there, which a text kept for good must never say.
//
// The text is written in ONE language whatever the UI's (NFT_LICENSE_LANGUAGE,
// English — the language the license was written in, and the one every key of
// the catalogue exists in): the terms of an NFT have to read the same for its
// author, its holders and a court, and a machine-translated agreement stored
// for good would be a liability. The License dialog still shows the terms in
// the reader's language.
//
// The same inputs always give the same text (no date, no clock), so what the
// Mint dialog previews is byte for byte what it signs.

import { PIXA_LICENSE_BASE } from "./pixa_license";
import { resolveDefaultLicense } from "./default_license";
import { loadLocale } from "./text";
import { docTranslator } from "./docLanguage";
import { royaltyTextOf } from "./nft";

/** The language every NFT license is written in. */
export const NFT_LICENSE_LANGUAGE = "en";
/** Longest value of a one-line field of the license (a name, a title, a place). */
export const LICENSE_FIELD_MAX = 160;

export const GOVERNING_LAW_FIELDS = Object.freeze(["jurisdiction", "court", "arbitrationLocation", "arbitrationRules"]);

// The tokens of the wording and where their values come from.
const KNOWN_TOKENS = Object.freeze(["royaltyPercentage", ...GOVERNING_LAW_FIELDS]);

// Same order the License dialog and the PDF show the rights in.
const CATEGORY_ORDER = Object.freeze(["basic", "commercial", "creative", "digital", "media", "display", "educational", "advanced"]);

const isPlainObject = (value) => !!value && typeof value === "object" && !Array.isArray(value);

/**
 * A value typed into a one-line field, as the license prints it: control
 * characters and line breaks become spaces (a line break in a title must not
 * start a section of its own), runs of whitespace collapse, ends are trimmed.
 */
export const cleanLicenseLine = (value, max = LICENSE_FIELD_MAX) => (
    String(value == null ? "" : value)
        // eslint-disable-next-line no-control-regex
        .replace(/[\u0000-\u001f\u007f-\u009f\u2028\u2029]+/g, " ")
        .replace(/\s+/g, " ")
        .trim()
        .slice(0, max)
        .trim()
);

/** json_metadata of a post or card, as an object ({} when it has none). */
const metaOf = (post) => {
    const raw = post ? post.json_metadata : null;
    if (isPlainObject(raw)) return raw;
    if (typeof raw !== "string" || raw === "") return {};
    try {
        const parsed = JSON.parse(raw);
        return isPlainObject(parsed) ? parsed : {};
    } catch (_) {
        return {};
    }
};

/** Every right of `base` set to `value`, in the customization's shape. */
const allRights = (base, value) => {
    const out = { holderRights: {}, visitorRights: {} };
    const options = (base.sections || []).find((s) => s && s.id === "license-options");
    for (const category of ((options && options.rightsCategories) || [])) {
        const key = category.id === "holder-rights" ? "holderRights" : "visitorRights";
        for (const right of (category.rights || [])) out[key][right.id] = value;
    }
    return out;
};

/**
 * The complete license customization a mint of `post` starts from:
 *
 *   · the post's own PIXA_LICENSE (json_metadata.license), resolved against
 *     the current base — a right added since gets its default, a dependent
 *     right never outlives its parent (utils/default_license);
 *   · a post published as "ALL_RIGHTS_RESERVED" (other front ends write that
 *     type) starts with nothing granted but personal display, which is what
 *     holding an NFT means at the very least;
 *   · a post with no license starts from the author's default license
 *     (Settings → Licensing, `storedDefault`), else the standard terms.
 *
 * It is a starting point: the author reviews and edits it in the Mint dialog.
 */
export const licenseOfPost = (post, storedDefault = null, base = PIXA_LICENSE_BASE) => {
    const stored = metaOf(post).license;
    if (isPlainObject(stored) && stored.type === "ALL_RIGHTS_RESERVED") {
        const rightsConfiguration = allRights(base, false);
        rightsConfiguration.holderRights["personal-display"] = true;
        return resolveDefaultLicense({ rightsConfiguration, royaltyPercentage: 0, isCustomized: true }, base);
    }
    if (isPlainObject(stored) && (stored.type === "PIXA_LICENSE" || isPlainObject(stored.rightsConfiguration))) {
        return resolveDefaultLicense(stored, base);
    }
    return resolveDefaultLicense(storedDefault, base);
};

/**
 * The one-line fields of a license that are still empty, by name — out of
 * "authorName", "title" and the four governing-law fields. Empty list: every
 * field is filled in.
 */
export const licenseProblems = ({ authorName, title, governingLaw } = {}) => {
    const missing = [];
    if (cleanLicenseLine(authorName) === "") missing.push("authorName");
    if (cleanLicenseLine(title) === "") missing.push("title");
    const law = isPlainObject(governingLaw) ? governingLaw : {};
    for (const field of GOVERNING_LAW_FIELDS) {
        if (cleanLicenseLine(law[field]) === "") missing.push(field);
    }
    return missing;
};

/** A translator in the license's language (its catalogue is loaded first). */
export const loadLicenseTranslator = async () => {
    await loadLocale(NFT_LICENSE_LANGUAGE);
    return docTranslator(NFT_LICENSE_LANGUAGE);
};

const incomplete = (message, fields) => Object.assign(new Error(message), { code: "LICENSE_INCOMPLETE", fields });

// A section's wording as plain text: the catalogue marks the filled-in values
// bold (**…**) for the dialog and the PDF.
const plain = (text) => String(text == null ? "" : text).replace(/\*\*/g, "");

// Replace every {token} of `content` with its value. split/join: a value is
// inserted verbatim, whatever it holds ("$&", another token's name…).
const fill = (content, values) => {
    const found = String(content).match(/\{[A-Za-z]+\}/g) || [];
    for (const token of found) {
        if (!KNOWN_TOKENS.includes(token.slice(1, -1))) {
            throw incomplete(`The license wording has a field this version cannot fill in: ${token}`, [token.slice(1, -1)]);
        }
    }
    let out = String(content);
    for (const name of KNOWN_TOKENS) out = out.split(`{${name}}`).join(values[name]);
    return out;
};

const rightsLines = (category, configuration, words) => {
    const key = category.id === "holder-rights" ? "holderRights" : "visitorRights";
    const chosen = isPlainObject(configuration && configuration[key]) ? configuration[key] : {};
    const rights = Array.isArray(category.rights) ? category.rights : [];
    const byId = {};
    for (const right of rights) byId[right.id] = right;

    const granted = (right) => {
        const own = typeof chosen[right.id] === "boolean" ? chosen[right.id] : !!right.defaultValue;
        if (!own) return false;
        return right.dependsOn && byId[right.dependsOn] ? granted(byId[right.dependsOn]) : true;
    };

    const groups = {};
    for (const right of rights) {
        const id = right.category || "basic";
        if (!groups[id]) groups[id] = { label: "", rights: [] };
        if (!groups[id].label && right.categoryLabel) groups[id].label = right.categoryLabel;
        groups[id].rights.push(right);
    }
    const order = CATEGORY_ORDER.filter((id) => groups[id]).concat(Object.keys(groups).filter((id) => !CATEGORY_ORDER.includes(id)));

    const lines = [];
    for (const id of order) {
        const group = groups[id];
        lines.push(`${group.label || (id.charAt(0).toUpperCase() + id.slice(1))}:`);
        for (const right of group.rights) {
            const indent = right.dependsOn ? "    " : "  ";
            const note = right.note ? ` (${right.note})` : "";
            lines.push(`${indent}[${granted(right) ? words.can : words.cant}] ${right.label}${note}`);
        }
    }
    return lines;
};

/**
 * The license of an NFT as plain text, every field filled in.
 *
 * @param {object} tr       a translator in the license's language (loadLicenseTranslator)
 * @param {object} input
 * @param {object} input.customization  the license customization (rights, governing law)
 * @param {{ name: string, username: string }} input.author
 * @param {{ title: string, url: string }} input.artwork
 * @param {string} input.nftId          "@author/permlink/0"
 * @param {number} input.editions       1 to 10,000
 * @param {number} input.royaltyBps     the royalty the mint sets, in basis points
 * @returns {string} the text nft_mint carries
 * @throws an Error with code "LICENSE_INCOMPLETE" and `fields` when a field is missing
 */
export const compileNftLicense = (tr, input) => {
    const { customization, author, artwork, nftId, editions, royaltyBps } = input || {};
    const law = isPlainObject(customization && customization.governingLaw) ? customization.governingLaw : {};

    const authorName = cleanLicenseLine(author && author.name);
    const username = cleanLicenseLine(author && author.username, 16);
    const title = cleanLicenseLine(artwork && artwork.title, 256);
    const url = cleanLicenseLine(artwork && artwork.url, 512);

    const missing = licenseProblems({ authorName, title, governingLaw: law });
    if (username === "") missing.push("username");
    if (url === "") missing.push("url");
    if (typeof nftId !== "string" || nftId === "") missing.push("nftId");
    if (!Number.isInteger(editions) || editions < 1) missing.push("editions");
    if (!Number.isInteger(royaltyBps) || royaltyBps < 0 || royaltyBps > 10000) missing.push("royalty");
    if (missing.length > 0) throw incomplete(`License fields missing: ${missing.join(", ")}`, missing);

    const lic = PIXA_LICENSE_BASE.localize(tr.text);
    const royalty = royaltyTextOf(royaltyBps);
    const values = { royaltyPercentage: royalty };
    for (const field of GOVERNING_LAW_FIELDS) values[field] = cleanLicenseLine(law[field]);
    const words = {
        can: tr.upper(tr.t("components.pixa_license.can")),
        cant: tr.upper(tr.t("components.pixa_license.cant")),
    };

    const out = [];
    out.push(lic.name);
    out.push(lic.description);
    out.push("");
    out.push(tr.t("components.pixa_license.nft_line", { id: nftId }));
    out.push(tr.t("components.pixa_license.artwork_line", { title }));
    out.push(tr.t("components.pixa_license.author_name_username", { name: authorName, username }));
    out.push(tr.t("components.pixa_license.url_line", { url }));
    out.push(tr.t("components.pixa_license.editions_line", { editions: String(editions) }));
    out.push(tr.t("components.pixa_license.royalty_line", { royalty }));
    out.push("");

    if (lic.explanation) {
        out.push(tr.upper(tr.t("components.license_dialog.about_this_license")));
        out.push("");
        out.push(`${tr.t("components.license_dialog.purpose")} ${plain(lic.explanation.purpose)}`);
        out.push("");
        out.push(`${tr.t("components.license_dialog.how_it_works")} ${plain(lic.explanation.mechanism)}`);
        const terms = isPlainObject(lic.explanation.keyTerms) ? Object.keys(lic.explanation.keyTerms) : [];
        if (terms.length > 0) {
            out.push("");
            out.push(tr.t("components.license_dialog.key_terms"));
            for (const term of terms) out.push(`  ${term}: ${plain(lic.explanation.keyTerms[term])}`);
        }
        out.push("");
    }

    for (const section of (lic.sections || [])) {
        if (section.type === "intro") {
            out.push(section.title);
            out.push("");
            out.push(plain(fill(section.content, values)));
            out.push("");
            continue;
        }
        out.push(`${section.number}. ${tr.upper(section.title)}`);
        out.push("");
        out.push(plain(fill(section.content, values)));
        out.push("");
        if (section.id === "license-options") {
            for (const category of (section.rightsCategories || [])) {
                out.push(tr.upper(category.title));
                out.push("");
                for (const line of rightsLines(category, customization && customization.rightsConfiguration, words)) out.push(line);
                out.push("");
            }
        }
    }

    return out.join("\n").replace(/\n{3,}/g, "\n\n").trim() + "\n";
};

// ── Size and fingerprint ───────────────────────────────────────────────────

/** Bytes of `text` in UTF-8 — the unit of the chain's license limit. */
export const utf8Bytes = (text) => {
    const s = String(text == null ? "" : text);
    if (typeof TextEncoder !== "undefined") return new TextEncoder().encode(s).length;
    let bytes = 0;
    for (let i = 0; i < s.length; i++) {
        const code = s.charCodeAt(i);
        if (code < 0x80) bytes += 1;
        else if (code < 0x800) bytes += 2;
        else if (code >= 0xd800 && code <= 0xdbff && i + 1 < s.length) { bytes += 4; i++; }
        else bytes += 3;
    }
    return bytes;
};

// SHA-256 of a text, to compare with the chain's `license_sha256`: utils/nft
// has it (the NFTs tab verifies a license without loading this compiler).
export { sha256Hex } from "./nft";
