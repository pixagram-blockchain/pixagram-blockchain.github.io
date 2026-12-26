// Writes a rendered page into the app's index.html, at the edge.
//
// index.html stays the single source of truth for the app shell: this file
// never holds a copy of it. The page-specific tags the template carries for
// the landing page (title, description, canonical, Open Graph, Twitter) are
// taken out and written again from the page's own facts, so the two can
// never disagree; everything else in <head> is left as it is.
//
// The content block goes right after <div id="app">, in normal flow. The app
// renders into #app and never touches it. It stays in the document on
// purpose: the app draws an artwork on a canvas, and the <img> in this block
// is the one address Google Images can index. Once the app is up the block is
// made inert, so the keyboard, find-in-page and screen readers only meet the
// app's own copy of the content.

import { esc, jsonLd } from "./util.js";

// <meta name=…> the template sets for the landing page and a page replaces.
const REPLACED_META_NAMES = new Set(["title", "description", "keywords", "author", "robots", "rating"]);

// Open Graph wants a language with a country.
const LOCALES = {
    en: "en_US", es: "es_ES", pt: "pt_BR", fr: "fr_FR", de: "de_DE", it: "it_IT", id: "id_ID", tr: "tr_TR", pl: "pl_PL", vi: "vi_VN",
    th: "th_TH", ko: "ko_KR", ja: "ja_JP", zh: "zh_CN", ar: "ar_AR", he: "he_IL", el: "el_GR", hi: "hi_IN", bn: "bn_IN", ta: "ta_IN", ru: "ru_RU", uk: "uk_UA",
};

// body.loading sets font-size: 0 !important on <body>, so the block states
// its own. html has overflow: hidden and #app fills the viewport: the block
// sits below it and changes nothing a visitor sees. Without JavaScript the
// app cannot start, so the block becomes the page.
const STYLE =
    `<style id="pxg-ssr-style">` +
    `#pxg-ssr{box-sizing:border-box;max-width:760px;margin:0 auto;padding:24px 16px 48px;` +
    `font:16px/1.6 system-ui,-apple-system,"Segoe UI",Roboto,sans-serif;color:#d6d6d6;background:#000;overflow-wrap:anywhere}` +
    `#pxg-ssr h1{font-size:28px;line-height:1.25;margin:0 0 8px;color:#fff}` +
    `#pxg-ssr h2{font-size:21px;margin:28px 0 8px;color:#fff}` +
    `#pxg-ssr a{color:#8ab4f8}` +
    `#pxg-ssr img{max-width:100%;height:auto;image-rendering:pixelated}` +
    `#pxg-ssr figure{margin:16px 0}#pxg-ssr figcaption{font-size:13px;color:#9a9a9a}` +
    `#pxg-ssr pre{overflow:auto}#pxg-ssr table{border-collapse:collapse}#pxg-ssr td,#pxg-ssr th{border:1px solid #333;padding:4px 8px}` +
    `#pxg-ssr nav{margin-top:32px;font-size:14px}` +
    `</style>` +
    `<noscript><style>html{overflow:auto!important}#app{display:none}body.loading::before{display:none}</style></noscript>`;

const INERT_SCRIPT =
    `<script>(function(){var b=document.body,s=document.getElementById("pxg-ssr");` +
    `if(!s||!window.MutationObserver)return;` +
    `new MutationObserver(function(m,o){if(b.classList.contains("loaded")){s.setAttribute("inert","");o.disconnect()}})` +
    `.observe(b,{attributes:true,attributeFilter:["class"]})})();</script>`;

export function headHtml(page) {
    const out = [];
    const meta = (attr, name, content) => {
        if (content == null || content === "") return;
        out.push(`<meta ${attr}="${esc(name)}" content="${esc(content)}">`);
    };

    meta("name", "description", page.description);
    meta("name", "robots", page.robots);
    meta("name", "author", page.author);
    meta("name", "keywords", page.keywords);
    if (page.canonical) out.push(`<link rel="canonical" href="${esc(page.canonical)}">`);

    // The networks print the site's name beside a preview, so its title does
    // without it.
    const socialTitle = page.socialTitle || page.title;
    meta("property", "og:type", page.ogType);
    meta("property", "og:site_name", "Pixagram");
    meta("property", "og:url", page.canonical);
    meta("property", "og:title", socialTitle);
    meta("property", "og:description", page.description);
    meta("property", "og:locale", LOCALES[(page.language || "en").slice(0, 2)]);
    meta("name", "twitter:card", page.twitterCard);
    meta("name", "twitter:site", "@pixagram_omni");
    meta("name", "twitter:title", socialTitle);
    meta("name", "twitter:description", page.description);
    if (page.image && page.image.url) {
        meta("property", "og:image", page.image.url);
        meta("property", "og:image:type", page.image.type);
        if (page.image.width && page.image.height) {
            meta("property", "og:image:width", String(page.image.width));
            meta("property", "og:image:height", String(page.image.height));
        }
        meta("property", "og:image:alt", page.image.alt);
        meta("name", "twitter:image", page.image.url);
        meta("name", "twitter:image:alt", page.image.alt);
    }
    for (const [attr, name, content] of page.extraMeta || []) meta(attr, name, content);
    for (const node of page.jsonLd || []) out.push(`<script type="application/ld+json">${jsonLd(node)}</script>`);
    if (page.body) out.push(STYLE);
    return out.join("");
}

/**
 * @param {Response} shell  index.html, as the asset store serves it
 * @param {object} page     from render.js
 * @returns {Response} the same document with the page written into it (body
 *          is a stream; status and headers are the caller's to set)
 */
export function writePage(shell, page) {
    const rewriter = new HTMLRewriter()
        .on("head > title", {
            element(el) {
                el.setInnerContent(page.title);
                // Right after the title, in the first kilobytes of the
                // document: link-preview fetchers read only the beginning of
                // a page, and the template's inline styles are long.
                el.after(headHtml(page), { html: true });
            },
        })
        .on("head > meta", {
            element(el) {
                const name = (el.getAttribute("name") || el.getAttribute("property") || "").toLowerCase();
                if (REPLACED_META_NAMES.has(name) || name.startsWith("og:") || name.startsWith("twitter:") || name.startsWith("article:")) {
                    el.remove();
                }
            },
        })
        .on('head > link[rel="canonical"]', {
            element(el) { el.remove(); },
        });

    if (page.body) {
        rewriter.on("div#app", {
            element(el) { el.after(page.body + INERT_SCRIPT, { html: true }); },
        });
    }
    return rewriter.transform(shell);
}
