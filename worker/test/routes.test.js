import test from "node:test";
import assert from "node:assert/strict";
import { matchRoute, splitMeta, looksLikeFile } from "../src/routes.js";

test("pages", () => {
    assert.equal(matchRoute("/").type, "home");
    assert.deepEqual(matchRoute("/trending/"), { type: "feed", sort: "trending", tag: "", canonical: "/trending/" });
    assert.deepEqual(matchRoute("/trending"), { type: "feed", sort: "trending", tag: "", canonical: "/trending/" });
    assert.deepEqual(matchRoute("/hot/3d"), { type: "feed", sort: "hot", tag: "3d", canonical: "/hot/3d" });
    assert.equal(matchRoute("/feed").type, "feedpersonal");
    assert.equal(matchRoute("/feed/@alice.b").type, "feedpersonal");
});

test("profiles keep one canonical address for every tab", () => {
    const r = matchRoute("/@top.witness/followers/wallet/power");
    assert.equal(r.type, "profile");
    assert.equal(r.account, "top.witness");
    assert.equal(r.canonical, "/@top.witness");
    assert.equal(matchRoute("/@alice").tab, "");
    assert.equal(matchRoute("/@alice/comments").tab, "comments");
    // but for the NFTs a person created: a page of its own (not the wallet's tab)
    for (const path of ["/@alice/nfts", "/@alice/nfts/", "/@alice/nfts+settings"]) {
        assert.deepEqual(matchRoute(path), { type: "profile", account: "alice", tab: "nfts", canonical: "/@alice/nfts" }, path);
    }
    assert.equal(matchRoute("/@alice/wallet/nfts").canonical, "/@alice");
});

test("posts and portals", () => {
    assert.deepEqual(matchRoute("/pixelart/@eddiespino/mi-barba-ya-crecio-af3df666"),
        { type: "post", tag: "pixelart", author: "eddiespino", permlink: "mi-barba-ya-crecio-af3df666", canonical: null });
    const blog = matchRoute("/portal-130922/@rex/pixa-hardfork-update-by--1796670971104");
    assert.equal(blog.type, "post");
    assert.equal(blog.tag, "portal-130922");
    const portal = matchRoute("/portal-130922/created/editor");
    assert.deepEqual(portal, { type: "community", name: "portal-130922", sort: "created", editor: true, canonical: "/portal-130922" });
    assert.equal(matchRoute("/portal-130922").sort, "");
});

test("the +meta overlay suffix does not change the page", () => {
    assert.deepEqual(splitMeta("/trending/pixelart+settings"), { path: "/trending/pixelart", meta: "settings" });
    assert.deepEqual(splitMeta("/@primerz%2Blogin"), { path: "/@primerz", meta: "login" });
    assert.equal(matchRoute("/+signup").type, "home");
    assert.equal(matchRoute("/portal-156480+governance-viability-vote").type, "community");
    assert.equal(matchRoute("/pixelart/@a/b+info-privacy").type, "post");
});

test("anything else is unknown", () => {
    for (const p of ["/some/unknown/route", "/_art/@a/b.webp", "/Trending/", "/client/chunk_1.min.js", "/@", "/a/@b"]) {
        assert.equal(matchRoute(p).type, "unknown", p);
    }
    assert.equal(looksLikeFile("/client/chunk_9.min.js"), true);
    assert.equal(looksLikeFile("/some/unknown/route"), false);
});
