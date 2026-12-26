// Which language a post is written in.
//
// The app shell says <html lang="en">, and the app itself reads and sets that
// attribute for its own interface, so it stays. But three posts in ten are
// not in English, and Bing and screen readers go by what a page declares. The
// language found here is declared for the post's own block, in its
// structured data and in the Content-Language header.
//
// Told by the script where that is enough, by the small words of a language
// otherwise. When neither is clear the answer is null and nothing is declared.

const SCRIPTS = [
    [/\p{Script=Thai}/gu, "th"], [/\p{Script=Hangul}/gu, "ko"], [/[\p{Script=Hiragana}\p{Script=Katakana}]/gu, "ja"],
    [/\p{Script=Han}/gu, "zh"], [/\p{Script=Arabic}/gu, "ar"], [/\p{Script=Hebrew}/gu, "he"], [/\p{Script=Greek}/gu, "el"],
    [/\p{Script=Devanagari}/gu, "hi"], [/\p{Script=Bengali}/gu, "bn"], [/\p{Script=Tamil}/gu, "ta"], [/\p{Script=Cyrillic}/gu, "ru"],
];

const WORDS = {
    en: "the and is of to in that it for with this you was are on my have not be at from by we they your what all can will just his her so more when i a an as has our me were do like",
    es: "el la de que y en los las un una por con para es del se no mi lo como más muy está al este esta todo pero su yo hoy fue me sus hay son nos cuando ser tiene ya sin o le qué desde",
    pt: "o a de que e do da em um uma para com não os as dos das mais muito está você é meu minha no na foi eu por se ele ela isso são ao mas hoje",
    fr: "le la les de des et en un une du que est pour dans qui pas sur au avec ce je vous mon ma nous il elle sont plus cette mais aux ou très été c'est",
    de: "der die das und ist in den von zu mit sich auf für nicht ein eine im dem ich wir es auch als an war hat aber wie noch nur sind bei",
    it: "il la di che e un una per con non sono del della le i gli mi si è più da questo questa anche ma come al nel alla",
    id: "yang dan di dengan untuk ini itu dari ada saya tidak ke pada adalah akan juga kami kita bisa sebuah oleh karena atau satu sudah hari",
    tr: "ve bir bu için ile çok da de ne o ama ben gibi daha en var değil olan olarak kadar sonra",
    pl: "i w na z do się nie to jest że o jak po za od ale co są przez dla tak jego był",
    vi: "và của là có không một trong cho được người với các những này đã tôi khi để từ về",
};
const LISTS = Object.entries(WORDS).map(([language, words]) => [language, new Set(words.split(" "))]);
// A word several languages share counts for less.
const SHARED = new Map();
for (const [, set] of LISTS) for (const word of set) SHARED.set(word, (SHARED.get(word) || 0) + 1);

/**
 * @param {string} text  plain text, a title and the beginning of the body, say
 * @returns {string|null} "es", "en", "th"…
 */
export function languageOf(text) {
    const sample = String(text || "").slice(0, 4000);
    const letters = (sample.match(/\p{L}/gu) || []).length;
    if (letters < 12) return null;

    for (const [script, language] of SCRIPTS) {
        const share = (sample.match(script) || []).length / letters;
        // Japanese mixes its syllables with Chinese characters.
        if (share > (language === "ja" ? 0.15 : 0.4)) {
            return language === "ru" && /[іїєґ]/i.test(sample) ? "uk" : language;
        }
    }

    const words = sample.toLowerCase().match(/[\p{L}\p{M}'’]+/gu) || [];
    const scores = LISTS.map(([language, set]) => {
        let score = 0;
        for (const word of words) if (set.has(word)) score += 1 / SHARED.get(word);
        return [language, score];
    }).sort((a, b) => b[1] - a[1]);
    const [[language, best], [, second]] = scores;
    return best >= 2 && best >= second * 1.6 && best / words.length > 0.06 ? language : null;
}

/** What the author's app declared ("en", "es-MX"), or null. */
export const declaredLanguage = (value) =>
    typeof value === "string" && /^[a-z]{2,3}(-[a-z0-9]{2,8})?$/i.test(value.trim()) ? value.trim() : null;
