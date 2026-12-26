// Which node is asked, and in which order (chain.js).
import test from "node:test";
import assert from "node:assert/strict";
import { rpc, isMissing, RpcError, UpstreamError } from "../src/chain.js";

async function withNodes(answer, fn) {
    const real = globalThis.fetch;
    const asked = [];
    globalThis.fetch = async (node, init) => {
        const { method } = JSON.parse(init.body);
        asked.push(String(node).replace("https://", ""));
        return answer(String(node), method);
    };
    try { await fn(asked); } finally { globalThis.fetch = real; }
}
const ok = (result) => Response.json({ jsonrpc: "2.0", id: 1, result });

test("a node that fails is asked last for a while, for that API only", async () => {
    const env = { API_NODES: "https://one.test,https://two.test" };
    // the social index of the first node is up, its blockchain node is down
    await withNodes((node, method) => (node.includes("one") && !method.startsWith("bridge.") ? new Response("bad gateway", { status: 502 }) : ok(node)), async (asked) => {
        assert.equal(await rpc(env, "condenser_api.get_accounts", [["a"]]), "https://two.test");
        assert.equal(await rpc(env, "condenser_api.get_accounts", [["b"]]), "https://two.test");
        assert.equal(await rpc(env, "bridge.get_post", {}), "https://one.test");
        assert.deepEqual(asked, ["one.test", "two.test", "two.test", "one.test"]);
    });
});

test("when every node fails each is still tried, and an answer brings a node back", async () => {
    const env = { API_NODES: "https://three.test,https://four.test" };
    let down = true;
    await withNodes((node) => (down ? new Response("", { status: 503 }) : ok(node)), async (asked) => {
        await assert.rejects(rpc(env, "bridge.a", {}), /HTTP 503/);
        await assert.rejects(rpc(env, "bridge.a", {}), /HTTP 503/);
        assert.equal(asked.length, 4);
        down = false;
        assert.equal(await rpc(env, "bridge.a", {}), "https://three.test");
        assert.equal(await rpc(env, "bridge.a", {}), "https://three.test");
    });
});

test("what the chain itself refuses is final, and is no failure of the node", async () => {
    const env = { API_NODES: "https://five.test,https://six.test" };
    await withNodes(() => Response.json({ error: { code: -32602, message: "account does not exist" } }), async (asked) => {
        await assert.rejects(rpc(env, "bridge.get_profile", {}), (error) => error instanceof RpcError && error.notFound);
        await assert.rejects(rpc(env, "bridge.get_profile", {}), RpcError);
        assert.deepEqual(asked, ["five.test", "five.test"]);
    });
});

test("a node that is starting up has not given an answer: the next one is asked", async () => {
    // As api.pixagram.com said it on 26 December 2026, with status 200.
    const starting = { code: -32002, message: "Assert Exception:api_itr != data._registered_apis.end(): Could not find API condenser_api" };
    const env = { API_NODES: "https://seven.test,https://eight.test" };
    await withNodes((node) => (node.includes("seven") ? Response.json({ error: starting }) : ok(node)), async (asked) => {
        assert.equal(await rpc(env, "condenser_api.get_accounts", [["a"]]), "https://eight.test");
        assert.equal(await rpc(env, "condenser_api.get_accounts", [["a"]]), "https://eight.test");
        assert.deepEqual(asked, ["seven.test", "eight.test", "eight.test"]);
    });
    // No node has an answer: that is not "there is no such thing".
    for (const error of [starting, { code: -32603, message: "Internal Error" }]) {
        await withNodes(() => Response.json({ error }), async () => {
            await assert.rejects(rpc({ API_NODES: "https://nine.test" }, "bridge.get_post", {}), (e) => e instanceof UpstreamError && !isMissing(e));
        });
    }
});
