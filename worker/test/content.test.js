// What a page says about a post besides its own words: the language, the
// picture that stands for it, and the notices to the search engines.
import test from "node:test";
import assert from "node:assert/strict";
import { languageOf, declaredLanguage } from "../src/language.js";
import { coverOf, plainPicture } from "../src/cover.js";
import { isKeyPath, keyFile, notify } from "../src/indexnow.js";
import { profileOf, line, displayNameOf, readingMinutes, optional, opening } from "../src/util.js";

test("the language of a text, when it is clear", () => {
    for (const [language, text] of [
        ["en", "This is a small piece I made for the weekend challenge, and I am happy with how it looks."],
        ["es", "Hoy fue un día muy bonito con mi familia y los amigos de siempre en la playa"],
        ["pt", "Este é um desenho que eu fiz para o concurso e não ficou como eu queria, mas é meu"],
        ["fr", "Voici une nouvelle illustration pour le concours, avec des couleurs qui me plaisent"],
        ["de", "Das ist ein neues Bild für den Wettbewerb und ich bin mit den Farben sehr zufrieden"],
        ["it", "Questo è un disegno che ho fatto per il concorso della settimana con gli amici"],
        ["id", "Ini adalah gambar yang saya buat untuk kontes dan saya sangat senang dengan hasilnya"],
        ["th", "วันนี้ฉันไปทำบุญที่วัดกับครอบครัว"], ["ko", "오늘은 가족과 함께 공원에 갔습니다"],
        ["ja", "今日は家族と公園へ行きました。とても楽しかったです"], ["zh", "今天我和家人一起去公园玩得很开心"],
        ["ru", "Сегодня мы с семьёй ходили в парк"], ["uk", "Сьогодні ми з родиною ходили у парк, її друзі теж"], ["ar", "ذهبنا اليوم إلى الحديقة مع العائلة"],
    ]) assert.equal(languageOf(text), language, text);
    for (const text of ["", null, "Gato", "GM GM GM", "Pixel Cat #42", "PIXA PXS PXP HIVE STEEM", "https"]) assert.equal(languageOf(text), null, String(text));
});

test("the language an app declared", () => {
    assert.equal(declaredLanguage("es-MX"), "es-MX");
    assert.equal(declaredLanguage(" en "), "en");
    for (const value of ["", "english", "e", '"><script>', null, 4, ["en"]]) assert.equal(declaredLanguage(value), null, String(value));
});

test("the cover a post declares, else the first picture of its text", () => {
    const first = "https://pics.example/first.png";
    assert.deepEqual(coverOf({ image: ["https://pics.example/a.png", "https://pics.example/b.png"] }, first), { url: "https://pics.example/a.png" });
    assert.deepEqual(coverOf({ image: "//pics.example/a.png" }, first), { url: "https://pics.example/a.png" });
    assert.deepEqual(coverOf({}, first), { url: first });
    assert.equal(coverOf({}, null), null);
    // what is not the address of a picture is as if it were not there
    for (const image of ["http://pics.example/a.png", "javascript:alert(1)", 'https://x/"onerror="y', [], [null], {}, 7, "data:text/html;base64,AAAA"]) {
        assert.deepEqual(coverOf({ image }, first), { url: first }, JSON.stringify(image));
    }
    const gradient = coverOf({ image: "data:image/svg+xml;base64," + btoa("<svg/>") }, first);
    assert.deepEqual(gradient, { svg: "<svg/>" });
    assert.deepEqual([...coverOf({ image: "data:image/png;base64,iVBORw==" }, first).bytes], [0x89, 0x50, 0x4e, 0x47]);
    // for a search engine a gradient is no picture
    assert.equal(plainPicture(gradient, first), first);
    assert.equal(plainPicture(gradient, null), null);
    assert.equal(plainPicture({ url: "https://pics.example/a.png" }, first), "https://pics.example/a.png");
});

test("one notice names every address once, and says when it was not taken", async () => {
    const real = globalThis.fetch;
    const key = "0123456789abcdef0123456789abcdef";
    const sent = [];
    let answer = () => new Response(null, { status: 202 });
    globalThis.fetch = async (url, init) => { sent.push([String(url), JSON.parse(init.body)]); return answer(); };
    try {
        const urls = ["https://pixagram.com/a", "https://pixagram.com/b", "https://pixagram.com/a"];
        assert.deepEqual(await notify(key, "https://pixagram.com", urls), { sent: 2, status: 202 });
        assert.equal(sent[0][0], "https://api.indexnow.org/indexnow");
        assert.deepEqual(sent[0][1].urlList, urls.slice(0, 2));
        assert.deepEqual(await notify(key, "https://pixagram.com", []), { sent: 0 });
        assert.deepEqual(await notify("", "https://pixagram.com", urls), { sent: 0 });
        assert.equal(sent.length, 1, "nothing to say, or no key: no request");
        answer = () => new Response(null, { status: 403 });
        assert.deepEqual(await notify(key, "https://pixagram.com", urls), { sent: 0, status: 403, error: "HTTP 403" });
        answer = () => { throw new Error("offline"); };
        assert.deepEqual(await notify(key, "https://pixagram.com", urls), { sent: 0, error: "offline" });
    } finally { globalThis.fetch = real; }
});

test("only an address of the key's shape is looked up", async () => {
    assert.equal(isKeyPath("/0123456789abcdef0123456789abcdef.txt"), true);
    for (const path of ["/robots.txt", "/0123456789abcdef.txt", "/x/0123456789abcdef0123456789abcdef.txt", "/0123456789ABCDEF0123456789ABCDEF.txt", "/.txt"]) {
        assert.equal(isKeyPath(path), false, path);
    }
    // before the first run there is no table, and without a database nothing at all
    const empty = { prepare: () => ({ first: async () => { throw new Error("no such table: state"); } }) };
    assert.equal((await keyFile({ DB: empty }, "/0123456789abcdef0123456789abcdef.txt")).status, 404);
    assert.equal((await keyFile({}, "/0123456789abcdef0123456789abcdef.txt")).status, 404);
});

test("profile fields come from the posting metadata first", () => {
    const profile = (name) => JSON.stringify({ profile: { name } });
    assert.deepEqual(profileOf({ posting_json_metadata: profile("New"), json_metadata: profile("Old") }), { name: "New" });
    assert.deepEqual(profileOf({ posting_json_metadata: "", json_metadata: profile("Old") }), { name: "Old" });
    for (const odd of [null, {}, { posting_json_metadata: "not json" }, { posting_json_metadata: '{"profile":["x"]}' }]) assert.deepEqual(profileOf(odd), {});
    assert.equal(line("  a \n b\t c "), "a b c");
    assert.equal(line({ toString: () => "x" }), "");
    assert.equal(displayNameOf({ name: "Alice Doe" }, "alice"), "Alice Doe");
    for (const name of ["alice", "Alice", "@Alice", "", null, 5]) assert.equal(displayNameOf({ name }, "alice"), "", String(name));
});

test("the opening of a post: its first paragraphs, not its headings or captions", () => {
    const source = "# Title\n\n![x](https://pics.example/a.png)\n*Made with SDXL*\n\n## Intro\n\nFirst **paragraph** here.\n\n| a | b |\n|---|---|\n\n```js\nlet x;\n```\n\nSecond one.";
    assert.equal(opening(source).replace("Made with SDXL ", ""), "First paragraph here. Second one.");
    assert.equal(opening("*A caption*\n\nThe text."), "The text.");
    assert.equal(opening("## Only a heading"), "Only a heading");
    assert.equal(opening(null), "");
    assert.equal(readingMinutes(""), 1);
    assert.equal(readingMinutes("word ".repeat(1000).trim()), 5);
});

test("optional() does not wait for what is late, and does not fail", async () => {
    assert.equal(await optional(Promise.resolve(1), 0), 1);
    assert.equal(await optional(Promise.reject(new Error("x")), 0), 0);
    const started = Date.now();
    let late;
    assert.equal(await optional(new Promise((resolve) => { late = setTimeout(resolve, 5000, 1); }), 0, 30), 0);
    clearTimeout(late);
    assert.ok(Date.now() - started < 1000);
});
