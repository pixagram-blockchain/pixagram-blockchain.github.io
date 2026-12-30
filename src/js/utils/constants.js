import {createBrowserHistory} from "history";
export const HISTORY = createBrowserHistory();
// The languages that have a file in locales/. The list itself is LOCALE_FILES
// in utils/locale-status.js, which also drives the Settings picker; it is
// re-exported here so an import from either file gets the same languages.
export { LANGUAGES } from "./locale-status";

/*
 * The page routes system is working with regex, tabs system (weird) isn't great but it will change
 */
export const PAGE_ROUTES = [
    {
        page_regex: /^\/$/,
        page_name: "home",
        tabs: ""
    },
    {
        page_regex: /^\/(portal-[0-9]+)(\/(created|hot|trending|promoted))?(\/editor)?\/?$/,
        page_name: "community",
        tabs: ""
    },
    {
        // The tag takes [a-z0-9-], the characters of a post's category:
        // digits included ("/trending/web3", "/hot/3d").
        page_regex: /^\/(created|hot|trending|promoted)(\/[a-z0-9\-]+)?\/?$/,
        page_name: "feed",
        tabs: ""
    },
    {
        page_regex: /((^\/feed\/@[0-9a-z\.\-]+(\/)?)|(^\/feed(\/)?))$/,
        page_name: "feedpersonal",
        tabs: ""
    },
    {
        page_regex: /^\/@([a-z0-9\.\-]+)(\/(posts|nfts|comments|replies|history))?(\/(followers|following|wallet)(\/(overview|power|pixa|supra|nfts|history))?)?/,
        page_name: "profile",
        tabs: ""
    },
    {
        page_regex: /^\/([a-z0-9\-]+)\/@([a-z0-9\.\-]+)\/([a-z0-9\.\-]+)\/?$/,
        page_name: "post",
        tabs: ""
    },
    {
        page_regex: /^\/*/,
        page_name: "unknown",
        tabs: ""
    }
];

// True when a cold load of `pathname` mounts a page: a route other than the
// catch-all matches its page part. A navigation element is only printed as a
// link (utils/link) when this holds for its address — an address the app can
// push while a page is up but that no route matches would open an empty
// shell in a new tab. (None should exist. Community's fourth sort was one —
// its tab pushed "/portal-N/votes" where the community route lists
// "promoted" — until it became the portal's Promoted listing.)
export function isRoutablePath(pathname) {
    const page = String(pathname || "").split("#")[0].split("?")[0];
    const { path } = splitMetaPath(page);
    return PAGE_ROUTES.some((route) => route.page_name !== "unknown" && route.page_regex.test(path));
}

// We use this to know which currency to select when we have the country code known
export const CURRENCY_COUNTRIES = {
    ARS: ["AR"],
    AUD: ["AU", "CC", "CX", "HM", "KI", "NF", "NR", "TV"],
    BDT: ["BD"],
    BRL: ["BR"],
    CAD: ["CA"],
    CHF: ["CH", "LI"],
    CLP: ["CL"],
    CNY: ["CN"],
    COP: ["CO"],
    CZK: ["CZ"],
    DKK: ["DK", "FO", "GL"],
    EUR: ["AD", "AT", "AX", "BE", "BL", "CY", "DE", "EE", "ES", "FI", "FR", "GF", "GP", "GR", "IE", "IT", "LU", "MC", "ME", "MF", "MQ", "MT", "NL", "PM", "PT", "RE", "SI", "SK", "SM", "TF", "VA", "YT"],
    GBP: ["GB", "GG", "GS", "IM", "JE"],
    HKD: ["HK"],
    HUF: ["HU"],
    IDR: ["ID"],
    ILS: ["IL", "PS"],
    INR: ["IN"],
    JPY: ["JP"],
    KRW: ["KR"],
    LKR: ["LK"],
    MXN: ["MX"],
    NOK: ["BV", "NO", "SJ"],
    NZD: ["CK", "NU", "NZ", "PN", "TK"],
    PLN: ["PL"],
    RON: ["RO"],
    RUB: ["RU"],
    SAR: ["SA"],
    SEK: ["SE"],
    THB: ["TH"],
    TRY: ["TR"],
    TWD: ["TW"],
    USD: ["AS", "BQ", "EC", "FM", "GU", "IO", "MH", "MP", "PR", "PW", "TC", "TL", "UM", "US", "VG", "VI"],
    ZAR: ["ZA"],
};

// `network` marks which chain a node points at: "mainnet" for the real
// (pre-)production chain, "testnet" for the test chain. This drives node
// preference in settings.js's first-run auto-selection — mainnet nodes are
// preferred outright, regardless of ping time, so a new visitor is never
// silently auto-picked onto the testnet just because it answered faster.
//
// Optional `witness: "<account>"` names the witness operating the node. The
// Governance → Viability Management → Witnesses table marks that witness
// "API available"; without it, the witness is matched when the host of its
// on-chain `url` equals the node's host.
// `name` is the English label. Shown elsewhere through utils/displayNames
// nodeDisplayName(): `brand` stays as is, the place in brackets follows the UI
// language — `city` through locales (components.default_nodes.<city>), else
// the country `region` through Intl.DisplayNames.
export const DEFAULT_NODES = [
    {
        id: "eu-east",
        name: "Pixagram (Poland)",
        brand: "Pixagram",
        region: "PL",
        url: "https://api.pixagram.com",
        location: [52.2297, 21.0122], // Warsaw, Poland
        network: "mainnet",
    },
    {
        id: "us-central",
        name: "Rex (USA)",
        brand: "Rex",
        region: "US",
        url: "https://pixarex.net",
        location: [41.2619, -95.8608], // Council Bluffs, Iowa, USA
        network: "mainnet",
    },
    {
        id: "asia-southeast",
        name: "Merlion (Singapore)",
        brand: "Merlion",
        region: "SG",
        url: "https://merlion.surf",
        location: [1.3521, 103.8198], // Singapore
        network: "mainnet",
    },
    {
        id: "eu-central",
        name: "Blockforge (France)",
        brand: "Blockforge",
        region: "FR",
        url: "https://blockforge.lol",
        location: [48.9747, 8.1742], // Lauterbourg, France
        network: "mainnet",
    },
    {
        id: "sa-east",
        name: "Boitata (Sao Paulo)",
        brand: "Boitata",
        region: "BR",
        city: "sao_paulo",
        url: "https://boitata.quest",
        location: [-23.5505, -46.6333], // São Paulo, Brazil
        network: "mainnet",
    },
    {
        id: "eu-central-2",
        name: "Whale (Frankfurt)",
        brand: "Whale",
        region: "DE",
        city: "frankfurt",
        url: "https://whaleapi.net",
        location: [50.1109, 8.6821], // Frankfurt, DE
        network: "mainnet",
    },
];

// Hosts the app no longer connects to. Taking a node off the list above is not
// enough: a node once picked stays in the settings of whoever uses it
// (utils/settings), so an endpoint on one of these hosts reads as "none chosen".
export const RETIRED_NODE_HOSTS = ["pixa-dubai.xyz"];

// Sentinel `api_node` value meaning "use the user-supplied URL in
// settings.api_node_custom_url" instead of one of the entries above. Kept
// here (rather than inlined as a string) so settings.js, Index.js, and
// SettingsDialog.js can't drift out of sync on the literal.
export const CUSTOM_API_NODE_ID = "custom";

// Display currencies offered in Settings. Codes are a subset of
// CURRENCY_COUNTRIES (so locale-detection can preselect one) and every one
// resolves on frankfurter.dev. `symbol` is for compact display; the wallet and
// cards print the ISO code (e.g. "12.34 CHF") to stay unambiguous across the
// many currencies that share "$", "kr" or "¥".
// `name` is the English fallback; SettingsDialog shows Intl's name for `code`
// in the UI language (utils/displayNames currencyName).
export const CURRENCIES = [
    { code: "ARS", name: "Argentine Peso",      symbol: "$"   },
    { code: "AUD", name: "Australian Dollar",   symbol: "A$"  },
    { code: "BDT", name: "Bangladeshi Taka",    symbol: "৳"   },
    { code: "BRL", name: "Brazilian Real",      symbol: "R$"  },
    { code: "CAD", name: "Canadian Dollar",     symbol: "CA$" },
    { code: "CHF", name: "Swiss Franc",         symbol: "CHF" },
    { code: "CLP", name: "Chilean Peso",        symbol: "$"   },
    { code: "CNY", name: "Chinese Yuan",        symbol: "¥"   },
    { code: "COP", name: "Colombian Peso",      symbol: "$"   },
    { code: "CZK", name: "Czech Koruna",        symbol: "Kč"  },
    { code: "DKK", name: "Danish Krone",        symbol: "kr"  },
    { code: "EUR", name: "Euro",                symbol: "€"   },
    { code: "GBP", name: "British Pound",       symbol: "£"   },
    { code: "HKD", name: "Hong Kong Dollar",    symbol: "HK$" },
    { code: "HUF", name: "Hungarian Forint",    symbol: "Ft"  },
    { code: "IDR", name: "Indonesian Rupiah",   symbol: "Rp"  },
    { code: "ILS", name: "Israeli New Shekel",  symbol: "₪"   },
    { code: "INR", name: "Indian Rupee",        symbol: "₹"   },
    { code: "JPY", name: "Japanese Yen",        symbol: "¥"   },
    { code: "KRW", name: "South Korean Won",    symbol: "₩"   },
    { code: "LKR", name: "Sri Lankan Rupee",    symbol: "Rs"  },
    { code: "MXN", name: "Mexican Peso",        symbol: "$"   },
    { code: "NOK", name: "Norwegian Krone",     symbol: "kr"  },
    { code: "NZD", name: "New Zealand Dollar",  symbol: "NZ$" },
    { code: "PLN", name: "Polish Złoty",        symbol: "zł"  },
    { code: "RON", name: "Romanian Leu",        symbol: "lei" },
    { code: "RUB", name: "Russian Ruble",       symbol: "₽"   },
    { code: "SAR", name: "Saudi Riyal",         symbol: "﷼"   },
    { code: "SEK", name: "Swedish Krona",       symbol: "kr"  },
    { code: "THB", name: "Thai Baht",           symbol: "฿"   },
    { code: "TRY", name: "Turkish Lira",        symbol: "₺"   },
    { code: "TWD", name: "New Taiwan Dollar",   symbol: "NT$" },
    { code: "USD", name: "US Dollar",           symbol: "$"   },
    { code: "ZAR", name: "South African Rand",  symbol: "R"   },
];

// Quick { CODE: "symbol" } lookup derived from CURRENCIES.
export const CURRENCY_SYMBOLS = CURRENCIES.reduce((acc, c) => {
    acc[c.code] = c.symbol;
    return acc;
}, {});

export const FIRST_WEEK_DAY_BY_COUNTRY = {
    "001": "mon",
    "AD": "mon",
    "AE": "sat",
    "AF": "sat",
    "AG": "sun",
    "AI": "mon",
    "AL": "mon",
    "AM": "mon",
    "AN": "mon",
    "AR": "mon",
    "AS": "sun",
    "AT": "mon",
    "AU": "sun",
    "AX": "mon",
    "AZ": "mon",
    "BA": "mon",
    "BD": "sun",
    "BE": "mon",
    "BG": "mon",
    "BH": "sat",
    "BM": "mon",
    "BN": "mon",
    "BR": "sun",
    "BS": "sun",
    "BT": "sun",
    "BW": "sun",
    "BY": "mon",
    "BZ": "sun",
    "CA": "sun",
    "CH": "mon",
    "CL": "mon",
    "CM": "mon",
    "CN": "sun",
    "CO": "sun",
    "CR": "mon",
    "CY": "mon",
    "CZ": "mon",
    "DE": "mon",
    "DJ": "sat",
    "DK": "mon",
    "DM": "sun",
    "DO": "sun",
    "DZ": "sat",
    "EC": "mon",
    "EE": "mon",
    "EG": "sat",
    "ES": "mon",
    "ET": "sun",
    "FI": "mon",
    "FJ": "mon",
    "FO": "mon",
    "FR": "mon",
    "GB": "mon",
    "GB-alt-variant": "sun",
    "GE": "mon",
    "GF": "mon",
    "GP": "mon",
    "GR": "mon",
    "GT": "sun",
    "GU": "sun",
    "HK": "sun",
    "HN": "sun",
    "HR": "mon",
    "HU": "mon",
    "ID": "sun",
    "IE": "mon",
    "IL": "sun",
    "IN": "sun",
    "IQ": "sat",
    "IR": "sat",
    "IS": "mon",
    "IT": "mon",
    "JM": "sun",
    "JO": "sat",
    "JP": "sun",
    "KE": "sun",
    "KG": "mon",
    "KH": "sun",
    "KR": "sun",
    "KW": "sat",
    "KZ": "mon",
    "LA": "sun",
    "LB": "mon",
    "LI": "mon",
    "LK": "mon",
    "LT": "mon",
    "LU": "mon",
    "LV": "mon",
    "LY": "sat",
    "MC": "mon",
    "MD": "mon",
    "ME": "mon",
    "MH": "sun",
    "MK": "mon",
    "MM": "sun",
    "MN": "mon",
    "MO": "sun",
    "MQ": "mon",
    "MT": "sun",
    "MV": "fri",
    "MX": "sun",
    "MY": "mon",
    "MZ": "sun",
    "NI": "sun",
    "NL": "mon",
    "NO": "mon",
    "NP": "sun",
    "NZ": "mon",
    "OM": "sat",
    "PA": "sun",
    "PE": "sun",
    "PH": "sun",
    "PK": "sun",
    "PL": "mon",
    "PR": "sun",
    "PT": "sun",
    "PY": "sun",
    "QA": "sat",
    "RE": "mon",
    "RO": "mon",
    "RS": "mon",
    "RU": "mon",
    "SA": "sun",
    "SD": "sat",
    "SE": "mon",
    "SG": "sun",
    "SI": "mon",
    "SK": "mon",
    "SM": "mon",
    "SV": "sun",
    "SY": "sat",
    "TH": "sun",
    "TJ": "mon",
    "TM": "mon",
    "TR": "mon",
    "TT": "sun",
    "TW": "sun",
    "UA": "mon",
    "UM": "sun",
    "US": "sun",
    "UY": "mon",
    "UZ": "mon",
    "VA": "mon",
    "VE": "sun",
    "VI": "sun",
    "VN": "mon",
    "WS": "sun",
    "XK": "mon",
    "YE": "sun",
    "ZA": "sun",
    "ZW": "sun"
};

export const UTC_OFFSET_PER_COUNTRIES = {
    "AF": 4.3,
    "AL": 2,
    "DZ": 2,
    "AS": -11,
    "AO": 1,
    "AI": -4,
    "AG": -4,
    "AR": -3,
    "AM": 4,
    "AW": -4,
    "AU": 10,
    "AT": 1,
    "AZ": 4,
    "BS": -5,
    "BH": 3,
    "BD": 6,
    "BB": -4,
    "BY": 3,
    "BE": 1,
    "BZ": -6,
    "BJ": 1,
    "BM": -4,
    "BT": 6,
    "BO": -4,
    "BA": 1,
    "BW": 2,
    "BR": -5,
    "BG": 2,
    "BF": 0,
    "BI": 2,
    "KH": 7,
    "CM": 1,
    "CA": -6,
    "CV": -1,
    "KY": -5,
    "CF": 1,
    "TD": 1,
    "CL": -3,
    "CN": 8,
    "CX": 7,
    "CC": 6.3,
    "CO": -5,
    "KM": 3,
    "CD": 1,
    "CK": -10,
    "CR": -6,
    "CI": 0,
    "HR": 1,
    "CY": 2,
    "CZ": 1,
    "DK": 1,
    "DJ": 3,
    "DM": -4,
    "DO": -4,
    "EC": -5,
    "EG": 2,
    "SV": -6,
    "GQ": 1,
    "ER": 3,
    "EE": 2,
    "ET": 3,
    "FK": -3,
    "FO": 0,
    "FJ": 12,
    "FI": 2,
    "FR": 1,
    "GF": -3,
    "PF": -10,
    "GA": 1,
    "GM": 0,
    "GE": 4,
    "DE": 1,
    "GH": 0,
    "GI": 1,
    "GR": 2,
    "GL": -3,
    "GD": -4,
    "GP": -4,
    "GU": 10,
    "GT": -6,
    "GG": 0,
    "GN": 0,
    "GW": 0,
    "GY": -4,
    "HT": -5,
    "HM": 5,
    "VA": 1,
    "HN": -6,
    "HK": 8,
    "HU": 1,
    "IS": 0,
    "IN": 5.3,
    "ID": 7,
    "IR": 3.3,
    "IQ": 3,
    "IE": 0,
    "IM": 0,
    "IL": 2,
    "IT": 1,
    "JM": -5,
    "JP": 9,
    "JE": 0,
    "JO": 2,
    "KZ": 5,
    "KE": 3,
    "KI": 12,
    "KP": 8.3,
    "KR": 9,
    "KW": 3,
    "KG": 6,
    "LA": 7,
    "LV": 2,
    "LB": 2,
    "LS": 2,
    "LR": 0,
    "LI": 1,
    "LT": 2,
    "LU": 1,
    "MK": 1,
    "MG": 3,
    "MW": 2,
    "MY": 8,
    "MV": 5,
    "ML": 0,
    "MT": 0,
    "MH": 12,
    "MQ": -4,
    "MR": 0,
    "MU": 4,
    "YT": 3,
    "MX": -6,
    "FM": 10,
    "MD": 2,
    "MC": 1,
    "MN": 8,
    "MS": -4,
    "MA": 0,
    "MZ": 2,
    "MM": 6.3,
    "NA": 1,
    "NR": 12,
    "NP": 5.45,
    "NL": 1,
    "AN": -4,
    "NZ": 12,
    "NI": -6,
    "NE": 1,
    "NG": 1,
    "NU": -11,
    "NF": 11.3,
    "MP": 10,
    "NO": 1,
    "OM": 4,
    "PK": 5,
    "PW": 9,
    "PS": 2,
    "PA": -5,
    "PG": 10,
    "PY": -4,
    "PE": -5,
    "PH": 8,
    "PL": 1,
    "PT": 0,
    "PR": -4,
    "QA": 3,
    "RE": 4,
    "RU": 0,
    "RW": 2,
    "SH": 0,
    "KN": -4,
    "LC": -4,
    "PM": -3,
    "VC": -4,
    "WS": 13,
    "SM": 1,
    "ST": 0,
    "SA": 3,
    "SN": 0,
    "SC": 4,
    "SL": 0,
    "SG": 8,
    "SK": 1,
    "SI": 1,
    "SB": 11,
    "SO": 3,
    "ZA": 2,
    "GS": -2,
    "ES": 1,
    "LK": 5.3,
    "SD": 3,
    "SR": -3,
    "SJ": 1,
    "SZ": 2,
    "SE": 1,
    "CH": 1,
    "SY": 2,
    "TW": 8,
    "TJ": 5,
    "TZ": 3,
    "TH": 7,
    "TG": 0,
    "TK": 13,
    "TO": 13,
    "TT": 13,
    "TN": 1,
    "TR": 2,
    "TM": 5,
    "TV": 12,
    "UG": 3,
    "UA": 2,
    "AE": 4,
    "GB": 0,
    "US": -6,
    "UY": -3,
    "UZ": 5,
    "VU": 11,
    "VE": -4.3,
    "VN": 7,
    "VG": -4,
    "VI": -4,
    "WF": 12,
    "EH": 1,
    "YE": 3,
    "ZM": 1,
    "ZW": 2,
    "AX": 2,
    "AD": 1,
    "AQ": 13,
    "BV": 1,
    "IO": 6,
    "BN": 8,
    "CG": 1,
    "CU": -5,
    "TF": 5,
    "XK": 1,
    "LY": 2,
    "MO": 8,
    "NC": 11,
    "PN": -8,
    "RO": 2,
    "RS": 1,
    "ME": 1,
    "TL": 9,
    "TC": -5,
    "UM": -11
}

// ── Official governance portals ────────────────────────────────────────
// The on-chain communities that back the governance layer. `id` is the
// community's account name on the chain — the URL segment (`/portal-000001`)
// and the category a post carries — while `name` is the stable in-app key
// the components use to attach their own icon, label and description (the
// display copy is deliberately NOT here: it is per-view and gets
// translated). The ids are canonical, reserved at genesis. Every place that
// names a portal — the drawer menu (MenuContent), the governance dialog
// (GDDisruptions, GDVMProposals) and the post editor
// (LexicalTextEditorDialog) — reads from here, so a literal `portal-…` id
// never lives in a component again and the files cannot drift apart.
export const PROPOSALS_PORTAL = Object.freeze({ name: "proposals", id: "portal-156480" });

// The account of the Decentralized Pixa Fund, which pays the proposals. dpixa
// does not expose it; the chain names it in every hourly `dhf_funding` virtual
// op and in the `proposal_fee` op ({ treasury: "pixa.omnibus" }).
export const DPF_TREASURY_ACCOUNT = "pixa.omnibus";

// The eight topical portals, in display order: the drawer's governance grid
// and the Disruptions grid render exactly this sequence, after the
// proposals row.
export const COMMUNITY_PORTALS = Object.freeze([
    Object.freeze({ name: "discussions", id: "portal-130922" }),
    Object.freeze({ name: "governance",  id: "portal-130022" }),
    Object.freeze({ name: "marketing",   id: "portal-157543" }),
    Object.freeze({ name: "legal",       id: "portal-121573" }),
    Object.freeze({ name: "risks",       id: "portal-150607" }),
    Object.freeze({ name: "security",    id: "portal-140520" }),
    Object.freeze({ name: "bugs",        id: "portal-118883" }),
    Object.freeze({ name: "development", id: "portal-171204" }),
]);

// ── Community help ─────────────────────────────────────────────────────
// The Telegram group the shell links as "Ask Help": left of Portals and
// Governance in the desktop toolbar (Index.js) and above them in the compact
// ⋮ menu (ToolbarMenuOption). Both read it from here, like the portal ids
// above, so the two entry points cannot drift apart.
export const HELP_TELEGRAM_URL = "https://t.me/omnibus_pixagram/1";

// ── Developer site ─────────────────────────────────────────────────────
// Where the left menu's "Developers" row leads (MenuContent): the site of
// the Pixa chain — repositories, libraries, node software, wiki, explorer.
export const DEVELOPERS_URL = "https://pixa.org/";

// ── Reward beneficiary ─────────────────────────────────────────────────
// Every post (blog and artwork) and every comment published from the app
// pays this share of its author rewards to @rex. `weight` is in basis points
// of the author rewards (10000 = 100 %), as the chain counts it: 1500 = 15 %.
// The API (pixaproxyapi.js, PixaProxyAPI#_broadcastOperations) sends it as a
// `comment_options` beneficiary in the same transaction as the `comment`
// that creates the post or comment — the only moment the chain takes one:
// beneficiaries are set once, before the first vote. Edits keep what the
// post or comment was created with. UI that tells authors about the share
// (the editor, a post's payout details) should read it from here too.
export const REWARD_BENEFICIARY = Object.freeze({ account: "rex", weight: 1000 });

// ── Post overlay URL helpers ──────────────────────────────────────────
// The optional non-capturing tail accepts a "+meta" overlay suffix (see
// "Meta overlays" below), so a post stays a post while Settings or Info is
// open over it — also for code that tests the raw history pathname. The
// three captures are unchanged.
export const POST_URL_REGEX = /^\/([a-z0-9\-]+)\/@([a-z0-9\.\-]+)\/([a-z0-9\.\-]+)\/?(?:(?:\+|%2[bB])[^\/]*\/?)?$/;
export const COMMUNITY_TAG_REGEX = /^portal-[0-9]+$/;

export function isPostUrl(pathname) {
    return POST_URL_REGEX.test(pathname || "");
}

export function parsePostUrl(pathname) {
    const m = (pathname || "").match(POST_URL_REGEX);
    return m ? { tag: m[1], author: m[2], permlink: m[3] } : null;
}

// True when the post URL lives inside a community (category is `portal-N`).
// A community post opens in <BlogPostDialog> and its default page is
// <Community>; any other post opens in <PostDialog> on <Feed>. A page already
// on screen keeps the post over itself when it can show it — FeedPersonal and
// Profile take both kinds (OVERLAY_HOSTS_BY_POST_KIND in Index.js).
export function isCommunityPostUrl(pathname) {
    const p = parsePostUrl(pathname);
    return !!(p && COMMUNITY_TAG_REGEX.test(p.tag));
}

// The page that should host a given post URL as an overlay. Used by the
// router to decide which page component to mount when deep-linking straight
// to a post URL, and to decide whether a current page can overlay a newly
// pushed post URL without being unmounted.
export function hostPageForPostUrl(pathname) {
    return isCommunityPostUrl(pathname) ? "community" : "feed";
}

// "/@name" for an account name ("alice", "@alice") or an author object
// ({ username }); null when there is none — never the broken "/@", which no
// route parses back into a name. What an author's name or avatar prints as
// its href (utils/link); null leaves the element a plain, unlinked one.
export function profilePath(account) {
    const name = typeof account === "string" ? account : (account && account.username) || "";
    const clean = String(name).replace(/^@+/, "");
    return clean ? "/@" + clean : null;
}

export function buildPostUrl(data) {
    if (!data) return null;
    const category = (data.category || (data.tags && data.tags[0]) || "general").replace(/[^a-z0-9\-]/g, "");
    const author = ((data.author || {}).username || "").replace(/[^a-z0-9\.\-]/g, "");
    const permlink = (data.permlink || "").replace(/[^a-z0-9\.\-]/g, "");
    if (!author || !permlink) return null;
    return "/" + category + "/@" + author + "/" + permlink;
}

// ── Deleted / unavailable posts ────────────────────────────────────────
// Pixagram deletes by SOFT delete: `json_metadata.deleted = true` — never a
// tag, since tags are browsable and a deleted post must not stay enumerable
// through a tag page (see EditPostDialog / DeletePostDialog). Pixel-art posts
// additionally get their body wiped to the literal string "deleted", because a
// post carrying votes can never be removed from the chain with delete_comment.
// A few legacy posts were flagged with a `deleted` tag instead, so both shapes
// are honoured on read. This is the union of what the page-level copies used to
// do separately: Feed / FeedPersonal / Profile each carried a byte-identical
// private isDeletedPost that read RAW chain posts (_tags + json_metadata.tags),
// while the dialogs need the ENRICHED card shape (the `deleted` boolean the
// enrichment already resolved). One definition now covers both, which is the
// point — three private copies of the same predicate is how they drift.
//
// Every feed / community / profile listing filters flagged posts out, which is
// exactly why a deleted post only ever reaches a full view through a direct
// link, the browser history or a stored favorite: those are the three paths
// that resolve a post BY URL instead of picking it out of an already-filtered
// list. Without this helper the dialogs open onto an empty shell.
export function isDeletedPost(data) {
    if (!data) return false;
    if (data._deleted === true || data.deleted === true) return true;
    const tags = data._tags || data.tags || [];
    if (Array.isArray(tags) && tags.some(t => typeof t === "string" && t.toLowerCase() === "deleted")) return true;
    let meta = null;
    try {
        meta = typeof data.json_metadata === "string"
            ? JSON.parse(data.json_metadata || "{}")
            : (data.json_metadata || {});
    } catch { meta = null; }
    if (!meta) return false;
    if (meta.deleted === true || meta.deleted === "true" || meta.deleted === 1) return true;
    // Raw chain posts haven't been hydrated yet, so their tags still live in
    // json_metadata rather than _tags.
    const metaTags = Array.isArray(meta.tags) ? meta.tags : [];
    return metaTags.some(t => typeof t === "string" && t.toLowerCase() === "deleted");
}

// The four states a full-view dialog can be handed. Host pages open the dialog
// immediately with a stub built from the URL so the transition isn't gated on
// the network round-trip, then hydrate it — so a dialog can never assume it
// always holds a post.
//
//   READY     — hydrated post, render normally
//   LOADING   — orphan fetch still in flight (stub from the URL)
//   DELETED   — soft-deleted by its author, or gone from the chain
//   NOT_FOUND — fetch failed, api never came up, or the link is wrong
export const POST_STATE = Object.freeze({
    READY: "ready",
    LOADING: "loading",
    DELETED: "deleted",
    NOT_FOUND: "not_found",
});

// DELETED is checked before LOADING on purpose: a stub never carries the
// deleted flag, so the only way both are set is a hydrated-then-restubbed
// post, where "deleted" is the truthful answer.
export function getPostState(data) {
    const d = data || {};
    if (isDeletedPost(d)) return POST_STATE.DELETED;
    if (d._notFound === true) return POST_STATE.NOT_FOUND;
    if (d._loading === true) return POST_STATE.LOADING;
    return POST_STATE.READY;
}

// ── Post-dialog drawer ↔ URL-hash mapping ──────────────────────────────
// The PostDialog (and BlogPostDialog, should it adopt the same scheme)
// mirrors its drawer state in the URL hash so deep-links and the browser
// back arrow work naturally:
//
//   /…/permlink         → drawer closed (mobile only — on desktop the
//                         drawer is always visible and the URL is kept
//                         in sync with `#info` etc.)
//   /…/permlink#info    → drawer open at tab 0 (details)
//   /…/permlink#replies → drawer open at tab 1 (comments)
//   /…/permlink#nft     → drawer open at tab 2 (NFT)
//
// `POST_DRAWER_TAB_HASHES` is index-keyed; `POST_DRAWER_HASH_TABS` is the
// reverse for parsing. Tab 3 (the programmatic VotesView) is intentionally
// not represented — it isn't reachable from the tabs strip and we don't
// want it as a shareable deep-link target.
export const POST_DRAWER_TAB_HASHES = { 0: "#info", 1: "#replies", 2: "#nft" };
export const POST_DRAWER_HASH_TABS  = { info: 0, replies: 1, nft: 2 };

// Parse a URL hash (with or without the leading `#`) into a drawer tab
// index. Returns null for empty / unknown hashes so callers can cleanly
// distinguish "no drawer hash" from "drawer hash for tab 0".
export function parsePostDrawerHash(rawHash) {
    // A drawer hash may carry extra `&key=value` params after the tab name
    // (e.g. "#replies&focus=<b64>") — only the leading segment names the tab.
    const h = (rawHash || "").replace(/^#/, "").split("&")[0];
    const idx = POST_DRAWER_HASH_TABS[h];
    return idx === undefined ? null : idx;
}

// ── Post reference codec (shared by the focus deep-links below) ────────
// base64url("author/permlink"): account names and permlinks are plain
// [a-z0-9.-], so "/" is an unambiguous separator, and the alphabet swap
// (+ → -, / → _, padding stripped) keeps the value URL-safe. encodePostRef
// returns "" when it can't produce a value; decodePostRef returns null.
function encodePostRef(author, permlink) {
    const a = String(author || "").replace(/^@/, "");
    const p = String(permlink || "");
    if (!a || !p || typeof btoa !== "function") return "";
    try { return btoa(a + "/" + p).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, ""); }
    catch (e) { return ""; }
}

function decodePostRef(b64) {
    if (!b64 || typeof atob !== "function") return null;
    let raw = String(b64).replace(/-/g, "+").replace(/_/g, "/");
    while (raw.length % 4) raw += "=";
    let decoded = "";
    try { decoded = atob(raw); } catch (e) { return null; }
    const i = decoded.indexOf("/");
    if (i <= 0 || i >= decoded.length - 1) return null;
    return { author: decoded.slice(0, i), permlink: decoded.slice(i + 1) };
}

// ── Comment focus deep-links ───────────────────────────────────────────
// "#replies&focus=<b64url>" opens a post's thread with one comment pinned
// in its hover state and the tree path down to it brightened (PostDialog
// parses it; BlogPostDialog can adopt the same param). The payload is the
// post-ref codec above.
export function buildCommentFocusHash(author, permlink, tabHash) {
    const base = tabHash || POST_DRAWER_TAB_HASHES[1];
    const ref = encodePostRef(author, permlink);
    return ref ? base + "&focus=" + ref : base;
}

export function parseCommentFocusHash(rawHash) {
    const h = (rawHash || "").replace(/^#/, "");
    const part = h.split("&").find((s) => s.indexOf("focus=") === 0);
    return part ? decodePostRef(part.slice(6)) : null;
}

// ── Comment thread links ───────────────────────────────────────────────
// Where a comment or reply CARD leads: the root post of its thread, opened
// on the replies with that very comment pinned ("#replies&focus=<b64url>").
// It is the address the card's title prints in its href and the card menu's
// "Open in new tab" opens. Built only from what the card's data proves — the
// root's category, author and permlink (a comment carries its ROOT's
// category on chain) — and null otherwise, never a guess: the "general"
// placeholder buildPostUrl falls back to would be a link to nothing. A card
// that gets null simply has no href; its click resolves the root from the
// chain instead (PaperCardReply).
export function buildCommentThreadUrl(data) {
    const d = data || {};
    const nameOf = (v) => (typeof v === "string" ? v : (v && (v.username || v.name)) || "");
    const rootAuthor = nameOf(d.root_author);
    if (!d.category || !rootAuthor || !d.root_permlink) return null;
    const path = buildPostUrl({
        category: d.category,
        author: { username: rootAuthor },
        permlink: d.root_permlink,
    });
    return path ? path + buildCommentFocusHash(nameOf(d.author), d.permlink) : null;
}

// ── Feed focus deep-links ──────────────────────────────────────────────
// "/feed#focus=<b64url>" opens the personal feed scrolled to one post: the
// drawer's Friends row (MenuContent) pushes it for a friend's newest unseen
// post, and FeedPersonal consumes it — paging until the post is loaded, then
// scrolling its card into view. Same post-ref payload as the comment focus,
// but with no drawer-tab segment in front: the target is a card in the list,
// not a tab of an open dialog, so `focus=` must be the FIRST segment.
//
// It rides the URL hash on purpose. PAGE_ROUTES matches the pathname alone,
// so a query string would break the feedpersonal route while the hash is
// invisible to the router; and Index.navigate() ignores a push that keeps
// the pathname (FeedPersonal already mounted), so FeedPersonal watches
// HISTORY itself for the hash — on PUSH only, never on POP, so backing out of
// a post onto the same entry does not scroll the reader away again.
export function buildFeedFocusHash(author, permlink) {
    const ref = encodePostRef(author, permlink);
    return ref ? "#focus=" + ref : "";
}

export function parseFeedFocusHash(rawHash) {
    const h = (rawHash || "").replace(/^#/, "");
    if (h.indexOf("focus=") !== 0) return null;
    return decodePostRef(h.split("&")[0].slice(6));
}

// ── Meta overlays: the "+meta" path suffix ─────────────────────────────
// The shell-level overlays — Settings, Info, Governance, the portal
// directory, the toolbar search, and the log-in and sign-up dialogs — are
// addressed by a suffix on whatever page is showing, so they deep-link,
// survive a reload and answer the browser's back arrow:
//
//   /trending/pixelart+settings
//   /@primerz/comments+info-privacy
//   /portal-156480+governance-viability-vote
//   /hot/+portals
//   /created+search-eyJxIjoiY2F0In0            base64url of {"q":"cat"}
//   /trending/+signup
//   /@primerz+login
//
// The first "+" of the pathname starts the meta. Nothing in front of it can
// hold one (tags, account names and permlinks are [a-z0-9.-]), so the page
// part routes exactly as before: Index.js splits the suffix off, PAGE_ROUTES
// only ever sees the page part, and so does every page's `pathname` prop. It
// rides the pathname because the hash already belongs to the post drawer
// (#info, #replies, #nft) and to FeedPersonal (#focus=…). The landing page
// ("/") has no overlays; a meta on it is dropped — except a log-in or sign-up
// link aimed at it ("/+signup"), which enters the app at BROWSE_PATH with the
// overlay open (see entryMeta below).
//
// Grammar: "<kind>[-<arg>…]", one "-" per level (so no slug may contain one):
//   settings                          no argument
//   login                             no argument
//   signup                            no argument
//   portals                           no argument: the portal directory
//                                     (PortalsDialog); its search box is not
//                                     carried in the address
//   info-<tab>                        INFO_TABS
//   governance-<tab>[-<section>]      GOVERNANCE_TABS; a tab with sub-levels
//                                     (GOVERNANCE_SECTIONS) always names one,
//                                     except an accordion tab
//                                     (GOVERNANCE_ACCORDIONS): it names one only
//                                     while that section is open
//   search[-<payload>]                base64url(UTF-8 JSON {q, f, p}); that
//                                     alphabet has "-" in it, so everything
//                                     after "search-" is the payload
//
// parseMeta is lenient — any case, a missing or unknown tab falls back to the
// first one, anything unreadable is null — and always answers with the
// CANONICAL meta; formatMeta writes the canonical string. Index.js rewrites a
// non-canonical address in place, so the address bar only ever shows what
// formatMeta produced.

// Tab slugs, in tab order. AppInfoDialog's tab arrays are index-aligned with
// INFO_TABS; GovernanceDialog's TAB_CONFIG ids ARE the GOVERNANCE_TABS slugs.
// Like the portal ids above, this vocabulary lives here and nowhere else: a
// tab missing from these lists can't be linked to.
export const INFO_TABS = Object.freeze(["ip", "terms", "privacy", "team", "faq", "ethos"]);
export const GOVERNANCE_TABS = Object.freeze(["viability", "attributes", "methods", "metrics", "tower", "disruptions"]);

// Sub-levels of a governance tab, in the tab view's own order:
//   viability  GDViabilityManagement's rail — TAB_PROPOSALS, TAB_WITNESSES
//              ("vote": the witness election, the HowToVote tab), TAB_TOKENOMICS
//   metrics    GDMetrics' accordion sections
//   tower      GDControlTower's accordion sections (under the system state
//              banner)
// A tab listed here names one of its sections in the address — the first by
// default — unless it is an accordion (below); the tabs not listed never carry
// one. The views read their section ids from here.
export const GOVERNANCE_SECTIONS = Object.freeze({
    viability: Object.freeze(["proposals", "vote", "tokenomics"]),
    metrics: Object.freeze(["pulse", "activity", "controversy", "economy", "finance", "network", "artwork", "chain", "reports"]),
    tower: Object.freeze(["state", "steering", "witnesses", "attributes", "goals", "funds", "events", "reports"]),
});

// Tabs whose sections fold as an accordion: at most one open, and all may be
// closed, which is how the tab opens. Their address names a section only while
// one is open; a missing or unknown one reads as "all closed", not as the first.
export const GOVERNANCE_ACCORDIONS = Object.freeze(["metrics", "tower"]);

const META_SEPARATOR_REGEX = /\+|%2b/i; // a "+" some client percent-encoded is still one
const META_MAX_LENGTH = 2048;
const SEARCH_MAX_QUERY = 256;
const SEARCH_MAX_PAYLOAD = 2000;

// "/trending+info-privacy" → { path: "/trending", meta: "info-privacy" }.
// `meta` is the raw text after the separator ("" when there is none), minus
// any trailing slash; `path` is what PAGE_ROUTES and the pages get to see.
export function splitMetaPath(pathname) {
    const p = String(pathname || "");
    const m = META_SEPARATOR_REGEX.exec(p);
    if (!m) return { path: p || "/", meta: "" };
    return {
        path: p.slice(0, m.index) || "/",
        meta: p.slice(m.index + m[0].length).replace(/\/+$/, ""),
    };
}

// The landing page: the one route rendered without the app shell, hence
// without overlays.
export function isHomePath(path) {
    return path === "/" || path === "";
}

// The feed's default sort. The landing page's Browse button and the logged-in
// auto-enter open the feed on it (BROWSE_PATH below), and every tag link uses
// it until the reader picks another sort on the feed, which utils/feedSort.js
// then keeps for the rest of the visit.
export const DEFAULT_FEED_SORT = "trending";

// Where the landing page's Browse button enters the app. Logged out on a
// desktop, the sign-up follows thirty seconds later (Index.js, §9e).
export const BROWSE_PATH = "/" + DEFAULT_FEED_SORT + "/";

// The overlays a visitor can ARRIVE with from outside: a log-in or sign-up
// link may point at the landing page ("/+login", "/+signup"), which has no
// overlays of its own. Such an address routes to BROWSE_PATH instead, and the
// address follows: the Browse target first, the overlay one step above it —
// the same two entries the Browse button leaves (Index.js, §8 and §8b).
const ENTRY_META_KINDS = Object.freeze({ login: true, signup: true });

// The parsed entry overlay of a raw suffix ("signup", "LOGIN"…), or null.
export function entryMeta(raw) {
    const meta = parseMeta(raw);
    return meta && ENTRY_META_KINDS[meta.kind] ? meta : null;
}

export function parseMeta(raw) {
    const s = String(raw || "");
    if (!s || s.length > META_MAX_LENGTH) return null;
    const dash = s.indexOf("-");
    const kind = (dash < 0 ? s : s.slice(0, dash)).toLowerCase();
    const rest = dash < 0 ? "" : s.slice(dash + 1);
    switch (kind) {
        case "settings":
        case "login":
        case "signup":
        case "portals":
            return { kind };
        case "info": {
            const tab = rest.split("-")[0].toLowerCase();
            return { kind, tab: INFO_TABS.indexOf(tab) >= 0 ? tab : INFO_TABS[0] };
        }
        case "governance": {
            const [tabRaw, sectionRaw] = rest.toLowerCase().split("-");
            const known = GOVERNANCE_TABS.indexOf(tabRaw) >= 0;
            const tab = known ? tabRaw : GOVERNANCE_TABS[0];
            return { kind, tab, section: sectionFor(tab, known ? sectionRaw : null) };
        }
        case "search": {
            const { query, filters, panel } = decodeSearchPayload(rest);
            return { kind, query, filters, panel };
        }
        default:
            return null;
    }
}

// The canonical suffix for `meta`, without the "+"; "" when it isn't one.
// Governance: a section is taken only under an explicitly valid tab, and a
// tab with sections gets its first when none is named. Search: pass
// `filters: null` when no filter is active — the codec can't tell the search
// module's defaults from a choice, so whatever object it gets, it carries
// (components/search compactFilters() is the input it wants). Filters that
// would overflow the payload are dropped, the query kept. `panel` is the
// filter panel; an empty search (no query, no filter) is only ever open with
// its panel out, so it reads back with `panel: true`.
export function formatMeta(meta) {
    if (!meta || typeof meta !== "object") return "";
    switch (meta.kind) {
        case "settings":
        case "login":
        case "signup":
        case "portals":
            return meta.kind;
        case "info":
            return "info-" + (INFO_TABS.indexOf(meta.tab) >= 0 ? meta.tab : INFO_TABS[0]);
        case "governance": {
            const known = GOVERNANCE_TABS.indexOf(meta.tab) >= 0;
            const tab = known ? meta.tab : GOVERNANCE_TABS[0];
            const section = sectionFor(tab, known ? meta.section : null);
            return "governance-" + tab + (section ? "-" + section : "");
        }
        case "search": {
            const payload = encodeSearchPayload(meta.query, meta.filters, meta.panel);
            return payload ? "search-" + payload : "search";
        }
        default:
            return "";
    }
}

// `pathname` with `meta` as its overlay suffix, replacing any it had; an
// empty or invalid meta gives the bare page path. Search and hash are the
// caller's to append.
export function buildMetaPath(pathname, meta) {
    const { path } = splitMetaPath(pathname);
    const raw = formatMeta(meta);
    return raw ? path + "+" + raw : path;
}

// `wanted` when it is one of `tab`'s sections, else the tab's first — or null
// for an accordion tab (all closed) and for a tab without sections.
function sectionFor(tab, wanted) {
    const sections = GOVERNANCE_SECTIONS[tab];
    if (!sections) return null;
    if (sections.indexOf(wanted) >= 0) return wanted;
    return GOVERNANCE_ACCORDIONS.indexOf(tab) >= 0 ? null : sections[0];
}

// ── Search payload: base64url(UTF-8 JSON) ──
// { q: "<query>", f: {<filters>}, p: 1 }, each key left out when empty (p:
// the filter panel is out). The query can be any script, hence UTF-8 before
// btoa (which is Latin-1 only).
// The filters are URL input: the search module must run them through
// normalizeFilters before use. The codec only guarantees a plain object, and
// JSON.parse's own "__proto__"-style keys never survive it.
function isPlainObject(v) {
    return v !== null && typeof v === "object" && !Array.isArray(v);
}

function dropUnsafeKeys(key, value) {
    return key === "__proto__" || key === "constructor" || key === "prototype" ? undefined : value;
}

function clampQuery(q) {
    if (typeof q !== "string") return "";
    let s = q.length > SEARCH_MAX_QUERY ? q.slice(0, SEARCH_MAX_QUERY) : q;
    if (/[\uD800-\uDBFF]$/.test(s)) s = s.slice(0, -1); // never keep half a surrogate pair
    return s;
}

// A JSON round trip, so what gets encoded is exactly what decoding yields
// (undefined members and unsafe keys gone) and formatMeta stays canonical.
function jsonFilters(filters) {
    if (!isPlainObject(filters)) return null;
    let f = null;
    try { f = JSON.parse(JSON.stringify(filters), dropUnsafeKeys); } catch (e) { return null; }
    return isPlainObject(f) && Object.keys(f).length ? f : null;
}

function utf8ToBase64Url(text) {
    if (typeof btoa !== "function" || typeof TextEncoder !== "function") return "";
    try {
        const bytes = new TextEncoder().encode(text);
        let binary = "";
        for (let i = 0; i < bytes.length; i++) binary += String.fromCharCode(bytes[i]);
        return btoa(binary).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
    } catch (e) { return ""; }
}

function base64UrlToUtf8(b64) {
    if (!b64 || !/^[A-Za-z0-9_-]+$/.test(b64)) return null;
    if (typeof atob !== "function" || typeof TextDecoder !== "function") return null;
    let raw = b64.replace(/-/g, "+").replace(/_/g, "/");
    while (raw.length % 4) raw += "=";
    try {
        const binary = atob(raw);
        const bytes = new Uint8Array(binary.length);
        for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
        return new TextDecoder("utf-8", { fatal: true }).decode(bytes);
    } catch (e) { return null; }
}

function encodeSearchPayload(query, filters, panel) {
    const q = clampQuery(query);
    const f = jsonFilters(filters);
    if (!q && !f) return ""; // bare "search": the panel alone
    const encode = (body) => {
        const out = utf8ToBase64Url(JSON.stringify(panel ? { ...body, p: 1 } : body));
        return out.length <= SEARCH_MAX_PAYLOAD ? out : "";
    };
    if (f) {
        const withFilters = encode(q ? { q, f } : { f });
        if (withFilters) return withFilters;
    }
    return q ? encode({ q }) : "";
}

function decodeSearchPayload(payload) {
    const empty = { query: "", filters: null, panel: true };
    if (!payload || payload.length > SEARCH_MAX_PAYLOAD) return empty;
    const json = base64UrlToUtf8(payload);
    if (json === null) return empty;
    let body = null;
    try { body = JSON.parse(json, dropUnsafeKeys); } catch (e) { return empty; }
    if (!isPlainObject(body)) return empty;
    const query = clampQuery(body.q);
    const filters = isPlainObject(body.f) && Object.keys(body.f).length ? body.f : null;
    // An empty search is only ever open with its panel out.
    const panel = body.p === 1 || body.p === true || (!query && !filters);
    return { query, filters, panel };
}