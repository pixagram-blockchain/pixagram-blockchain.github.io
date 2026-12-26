// Structured data (schema.org, JSON-LD): the pieces every page is described
// with. The nodes of a page name each other by "@id", so a search engine
// reads one connected description: this page, of this site, is mainly about
// this post, by this person, and this is its picture.
//
// The Organization node itself is in the app's index.html, on every page.

export const ORG_ID = "https://pixagram.com/#organization";

const siteId = (site) => site.origin + "/#website";

export const website = (site) => ({
    "@type": "WebSite",
    "@id": siteId(site),
    url: site.origin + "/",
    name: "Pixagram",
    publisher: { "@id": ORG_ID },
});

/** An account. The "@id" is the one its profile page describes in full. */
export const person = (site, account, name = "") => ({
    "@type": "Person",
    "@id": `${site.origin}/@${account}#person`,
    name: name || account,
    alternateName: "@" + account,
    url: `${site.origin}/@${account}`,
});

export const counter = (action, count) => ({
    "@type": "InteractionCounter",
    interactionType: "https://schema.org/" + action,
    userInteractionCount: count,
});

/**
 * The page itself.
 *
 * `image` is the "@id" or the address of the picture that stands for the
 * page: the clean one. Google takes a page's thumbnail from here or from
 * og:image, and asks for a picture without text or logo; og:image is the
 * branded card made for social networks (og/), which says "noindex" when
 * there is a clean picture to use instead.
 */
export const webPage = (site, { type = "WebPage", url, name, description, language, image, main, crumbs, published, modified, ...more }) => ({
    "@type": type,
    "@id": url,
    url,
    name,
    description,
    ...(language ? { inLanguage: language } : {}),
    ...(published ? { datePublished: published } : {}),
    ...(modified ? { dateModified: modified } : {}),
    isPartOf: { "@id": siteId(site) },
    ...(image ? { primaryImageOfPage: image } : {}),
    ...(crumbs ? { breadcrumb: { "@id": url + "#breadcrumb" } } : {}),
    ...(main ? { mainEntity: main } : {}),
    ...more,
});

/** @param {Array<[string, string]>} trail  [name, path], from the site down to the page itself */
export const breadcrumbs = (site, url, trail) => ({
    "@type": "BreadcrumbList",
    "@id": url + "#breadcrumb",
    itemListElement: trail.map(([name, path], i) => ({ "@type": "ListItem", position: i + 1, name, item: site.origin + path })),
});

export const graph = (...nodes) => ({ "@context": "https://schema.org", "@graph": nodes.filter(Boolean) });
