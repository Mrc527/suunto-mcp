/**
 * src/mcp-transport.ts in front of the SDK's HTTP handler, the report of tool calls the SDK
 * refuses for their size, and the stdio process. Invented data only; Suunto is never contacted
 * (demo store, or a closed local port).
 */
import { spawn } from "node:child_process";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { PassThrough } from "node:stream";
import { serveStdio, StdioServerTransport } from "@modelcontextprotocol/server/stdio";
import { afterEach, describe, expect, it, vi } from "vitest";
import { loadConfig } from "../../src/config.js";
import { DemoActivityStore } from "../../src/demo/activity.js";
import { MAX_REQUEST_BODY_BYTES } from "../../src/http.js";
import type { McpServerFactory } from "@modelcontextprotocol/server";
import { countInputElements, createNodeMcpHandler, handleMcpPost, MAX_TOOL_INPUT_ELEMENTS, onRefusedToolCall, readBody, refusal, splitCancels } from "../../src/mcp-transport.js";
import { createMcpServer, createServices, type McpServerHooks } from "../../src/server.js";
import { connectClient, messagesOf } from "../helpers/mcp-client.js";

const INIT = { jsonrpc: "2.0", id: 1, method: "initialize", params: { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "t", version: "1" } } };
const META = { "io.modelcontextprotocol/protocolVersion": "2026-07-28", "io.modelcontextprotocol/clientInfo": { name: "t", version: "1" }, "io.modelcontextprotocol/clientCapabilities": {} };
// Invented test data only.
const ENV = {
  SUUNTO_CLIENT_ID: "client-invented",
  SUUNTO_CLIENT_SECRET: "secret-invented-value",
  SUUNTO_SUBSCRIPTION_KEY: "subkey-invented-value",
  SUUNTO_REFRESH_TOKEN: "rt-invented-value",
  SUUNTO_TIMEZONE: "Europe/Zurich",
};
const cancel = (requestId: unknown) => ({ jsonrpc: "2.0", method: "notifications/cancelled", params: { requestId } });
const tooMany = () => Array.from({ length: MAX_TOOL_INPUT_ELEMENTS + 1 }, () => "x");
const TOO_MANY_TEXT = (tool: string) => `Invalid arguments for tool ${tool}: arguments contain more than the maximum of 10000 elements`;

function demoFactory(extra: Record<string, string> = {}, log: (m: string) => void = () => {}, hooks: McpServerHooks = {}) {
  const config = loadConfig({ ...ENV, ...extra });
  const services = createServices(config, { demo: new DemoActivityStore() });
  return () => createMcpServer(config, services, log, hooks);
}

/** The SDK's stdio entry over in-memory streams: write lines, read the JSON lines it writes. */
function stdioSession(factory: McpServerFactory) {
  const input = new PassThrough();
  const output = new PassThrough();
  const lines: string[] = [];
  let buffered = "";
  output.on("data", (chunk: Buffer) => {
    buffered += chunk.toString("utf8");
    let nl: number;
    while ((nl = buffered.indexOf("\n")) >= 0) {
      lines.push(buffered.slice(0, nl));
      buffered = buffered.slice(nl + 1);
    }
  });
  const handle = serveStdio(factory, { transport: new StdioServerTransport(input, output) });
  return {
    send: (message: unknown) => input.write(`${typeof message === "string" ? message : JSON.stringify(message)}\n`),
    close: () => handle.close(),
    messages: () => lines.map((l) => JSON.parse(l) as Record<string, unknown>),
    /** Waits until n lines were written. */
    async waitFor(n: number) {
      for (let i = 0; i < 400 && lines.length < n; i++) await new Promise((r) => setTimeout(r, 5));
      expect(lines.length).toBeGreaterThanOrEqual(n);
    },
  };
}

describe("countInputElements", () => {
  it("counts array elements and object members at every depth", () => {
    expect(countInputElements(undefined, 100)).toBe(0);
    expect(countInputElements("text", 100)).toBe(0);
    expect(countInputElements({}, 100)).toBe(0);
    expect(countInputElements({ a: 1, b: "x" }, 100)).toBe(2);
    expect(countInputElements([1, 2, 3], 100)).toBe(3);
    // 2 members, the array's 2 elements, the inner object's 1 member.
    expect(countInputElements({ a: [1, { b: null }], c: true }, 100)).toBe(5);
  });

  it("stops counting once past the maximum", () => {
    expect(countInputElements(Array.from({ length: 1_000_000 }, () => 0), 10)).toBe(11);
    expect(countInputElements({ a: { b: { c: { d: [1, 2, 3] } } } }, 4)).toBe(5);
  });
});

describe("refusal", () => {
  it("answers Method not found to a listen request, nothing to a listen notification, and lets the rest through", () => {
    expect(refusal({ jsonrpc: "2.0", id: 4, method: "subscriptions/listen", params: {} })).toEqual({ jsonrpc: "2.0", id: 4, error: { code: -32601, message: "Method not found" } });
    expect(refusal({ jsonrpc: "2.0", method: "subscriptions/listen" })).toEqual([]);
    expect(refusal(INIT)).toBeUndefined();
    expect(refusal([{ jsonrpc: "2.0", id: 1, method: "ping" }])).toBeUndefined();
    expect(refusal("text")).toBeUndefined();
  });
});

describe("splitCancels", () => {
  it("takes notifications/cancelled out of a batch and leaves single messages alone", () => {
    const ping = { jsonrpc: "2.0", id: 3, method: "ping" };
    expect(splitCancels([ping, cancel(2), cancel("x")])).toEqual([ping]);
    expect(splitCancels(cancel(2))).toEqual(cancel(2));
    expect(splitCancels(ping)).toEqual(ping);
    // A request (with an id) that names the cancel method is not a cancel.
    const asRequest = { jsonrpc: "2.0", id: 5, method: "notifications/cancelled", params: { requestId: 2 } };
    expect(splitCancels([ping, asRequest])).toEqual([ping, asRequest]);
  });
});

describe("tool calls the SDK refuses for their size", () => {
  it("are told to the listener with the SDK's own text, and nothing else is", async () => {
    const told: Array<[string, string]> = [];
    const server = demoFactory()();
    onRefusedToolCall(server, (tool, message) => told.push([tool, message]));
    const client = await connectClient(server);
    const res = await client.callTool({ name: "suunto_list_workouts", arguments: { sport: tooMany() } });
    expect(res).toMatchObject({ isError: true, content: [{ text: TOO_MANY_TEXT("suunto_list_workouts") }] });
    // At the limit, and refusals for another reason: not told.
    await client.callTool({ name: "suunto_list_workouts", arguments: { sport: Array(MAX_TOOL_INPUT_ELEMENTS - 1).fill("x") } });
    await client.callTool({ name: "suunto_list_workouts", arguments: { typo: true } });
    expect(told).toEqual([["suunto_list_workouts", TOO_MANY_TEXT("suunto_list_workouts")]]);
    await client.close();
  });

  it("are counted and logged like any failed call, with the app's name, over stdio", async () => {
    const logs: string[] = [];
    const calls: Array<[string, boolean]> = [];
    const s = stdioSession(demoFactory({}, (m) => logs.push(m), { onToolCall: (tool, ok) => calls.push([tool, ok]), caller: () => "Claude" }));
    s.send(INIT);
    s.send({ jsonrpc: "2.0", id: 2, method: "tools/call", params: { name: "suunto_list_workouts", arguments: { sport: tooMany() } } });
    await s.waitFor(2);
    expect(s.messages()[1]).toMatchObject({ id: 2, result: { isError: true, content: [{ text: expect.stringMatching(/maximum of 10000 elements/) }] } });
    expect(calls).toEqual([["suunto_list_workouts", false]]);
    expect(logs).toEqual([`Tool suunto_list_workouts failed (app: Claude): ${TOO_MANY_TEXT("suunto_list_workouts")}`]);
    await s.close();
  });

  it("are counted over HTTP, each call of a batch and on the 2026-07-28 protocol, also for tools that open a view", async () => {
    const calls: Array<[string, boolean]> = [];
    const mcp = createNodeMcpHandler(demoFactory({}, () => {}, { onToolCall: (tool, ok) => calls.push([tool, ok]) }), () => {});
    const http = createServer(async (req, res) => mcp.post(req, res, JSON.parse((await readBody(req, MAX_REQUEST_BODY_BYTES))!)));
    await new Promise<void>((r) => http.listen(0, "127.0.0.1", () => r()));
    const url = `http://127.0.0.1:${(http.address() as AddressInfo).port}/mcp`;
    const post = (body: unknown, headers: Record<string, string> = {}) =>
      fetch(url, { method: "POST", headers: { "content-type": "application/json", accept: "application/json, text/event-stream", ...headers }, body: JSON.stringify(body) });
    try {
      const batch = await post(
        [
          { jsonrpc: "2.0", id: 1, method: "tools/call", params: { name: "suunto_list_workouts", arguments: { sport: tooMany() } } },
          { jsonrpc: "2.0", id: 2, method: "ping" },
          { jsonrpc: "2.0", id: 3, method: "tools/call", params: { name: "suunto_daily_activity", arguments: { list: tooMany() } } },
        ],
        { "mcp-protocol-version": "2025-06-18" },
      );
      expect(((await messagesOf(batch)).flat() as Array<{ id: number }>).map((m) => m.id).sort()).toEqual([1, 2, 3]);
      const modern = await post(
        { jsonrpc: "2.0", id: 4, method: "tools/call", params: { name: "suunto_sleep", arguments: { from: tooMany() }, _meta: META } },
        { "mcp-protocol-version": "2026-07-28", "mcp-method": "tools/call", "mcp-name": "suunto_sleep" },
      );
      expect(await messagesOf(modern)).toEqual([expect.objectContaining({ id: 4, result: expect.objectContaining({ isError: true }) })]);
      expect(calls).toEqual([
        ["suunto_list_workouts", false],
        ["suunto_daily_activity", false],
        ["suunto_sleep", false],
      ]);
    } finally {
      await new Promise<void>((r) => http.close(() => r()));
      await mcp.close();
    }
  });

  it("still reach the server when the listener fails", async () => {
    const server = demoFactory()();
    onRefusedToolCall(server, () => {
      throw new Error("activity log unavailable");
    });
    const client = await connectClient(server);
    const res = await client.callTool({ name: "suunto_list_workouts", arguments: { sport: tooMany() } });
    expect(res).toMatchObject({ isError: true, content: [{ text: expect.stringMatching(/maximum of 10000 elements/) }] });
    // The connection still works.
    expect((await client.listTools()).tools.map((t) => t.name)).toContain("suunto_list_workouts");
    await client.close();
  });

  it("deeply nested arguments over HTTP get a tool error and are counted, not a 500", async () => {
    const calls: Array<[string, boolean]> = [];
    const mcp = createNodeMcpHandler(demoFactory({}, () => {}, { onToolCall: (tool, ok) => calls.push([tool, ok]) }), () => {});
    const http = createServer(async (req, res) => mcp.post(req, res, JSON.parse((await readBody(req, MAX_REQUEST_BODY_BYTES))!)));
    await new Promise<void>((r) => http.listen(0, "127.0.0.1", () => r()));
    const url = `http://127.0.0.1:${(http.address() as AddressInfo).port}/mcp`;
    // Built as text: JSON.stringify cannot write it, which is what used to fail on the way to the SDK.
    const deep = `${'{"a":'.repeat(9000)}1${"}".repeat(9000)}`;
    try {
      const res = await fetch(url, {
        method: "POST",
        headers: { "content-type": "application/json", accept: "application/json, text/event-stream", "mcp-protocol-version": "2025-06-18" },
        body: `{"jsonrpc":"2.0","id":7,"method":"tools/call","params":{"name":"suunto_get_workout","arguments":{"workout_key":"0123456789abcdef01234567","deep":${deep}}}}`,
      });
      expect(res.status).toBe(200);
      expect(await messagesOf(res)).toEqual([expect.objectContaining({ id: 7, result: expect.objectContaining({ isError: true }) })]);
      expect(calls).toEqual([["suunto_get_workout", false]]);
    } finally {
      await new Promise<void>((r) => http.close(() => r()));
      await mcp.close();
    }
  });

  it("are counted once, as the SDK counts: without a __proto__ key at the top of the arguments", async () => {
    const logs: string[] = [];
    const calls: Array<[string, boolean]> = [];
    const s = stdioSession(demoFactory({}, (m) => logs.push(m), { onToolCall: (tool, ok) => calls.push([tool, ok]) }));
    const many = JSON.stringify(tooMany());
    s.send(INIT);
    // As JSON text: in an object literal, __proto__ would set the prototype instead of a key.
    s.send(`{"jsonrpc":"2.0","id":2,"method":"tools/call","params":{"name":"suunto_list_workouts","arguments":{"__proto__":${many},"limit":1}}}`);
    await s.waitFor(2);
    // zod drops the key, so the SDK counts 1 element and the tool runs.
    expect(s.messages()[1]).toMatchObject({ id: 2, result: { content: [{ type: "text" }] } });
    expect((s.messages()[1]!.result as { isError?: boolean }).isError).toBeFalsy();
    expect(calls).toEqual([["suunto_list_workouts", true]]);
    expect(logs).toEqual([]);
    // Deeper down the key stays, for the SDK too: refused, counted and logged once.
    s.send(`{"jsonrpc":"2.0","id":3,"method":"tools/call","params":{"name":"suunto_list_workouts","arguments":{"limit":1,"x":{"__proto__":${many}}}}}`);
    await s.waitFor(3);
    expect(s.messages()[2]).toMatchObject({ id: 3, result: { isError: true, content: [{ text: TOO_MANY_TEXT("suunto_list_workouts") }] } });
    expect(calls).toEqual([
      ["suunto_list_workouts", true],
      ["suunto_list_workouts", false],
    ]);
    expect(logs).toEqual([`Tool suunto_list_workouts failed: ${TOO_MANY_TEXT("suunto_list_workouts")}`]);
    await s.close();
  });

  it("are neither counted nor logged for a tool the server does not offer, or a name that is no text", async () => {
    const logs: string[] = [];
    const calls: Array<[string, boolean]> = [];
    // Read-only: suunto_import_route is hidden. A made-up name could be any length.
    const s = stdioSession(demoFactory({ SUUNTO_READ_ONLY: "true" }, (m) => logs.push(m), { onToolCall: (tool, ok) => calls.push([tool, ok]) }));
    s.send(INIT);
    s.send({ jsonrpc: "2.0", id: 2, method: "tools/call", params: { name: "suunto_import_route", arguments: { sports: tooMany() } } });
    s.send({ jsonrpc: "2.0", id: 3, method: "tools/call", params: { name: "x".repeat(200_000), arguments: { list: tooMany() } } });
    s.send({ jsonrpc: "2.0", id: 4, method: "tools/call", params: { name: ["suunto_list_workouts"], arguments: { list: tooMany() } } });
    s.send({ jsonrpc: "2.0", id: 5, method: "ping" });
    await s.waitFor(5);
    const byId = new Map(s.messages().map((m) => [m.id, m]));
    expect(byId.get(2)!.error).toMatchObject({ code: -32602, message: "Tool suunto_import_route not found" });
    expect(byId.get(3)!.error).toMatchObject({ code: -32602 });
    expect(byId.get(4)!.error).toMatchObject({ code: -32602 });
    expect(byId.get(5)!.result).toEqual({});
    expect(calls).toEqual([]);
    expect(logs).toEqual([]);
    await s.close();
  });
});

describe("the SDK handler behind the checks", () => {
  let http: Server | undefined;
  afterEach(async () => {
    await new Promise<void>((r) => (http ? http.close(() => r()) : r()));
    http = undefined;
  });

  /** A local server that parses the body like src/http.ts and hands it to createNodeMcpHandler. */
  const logs: string[] = [];
  async function serve(factory: McpServerFactory = demoFactory()): Promise<string> {
    const mcp = createNodeMcpHandler(factory, (m) => logs.push(m));
    http = createServer(async (req, res) => {
      const raw = await readBody(req, MAX_REQUEST_BODY_BYTES);
      if (raw === undefined) {
        res.writeHead(413).end();
        return;
      }
      await mcp.post(req, res, JSON.parse(raw));
    });
    http.on("close", () => void mcp.close());
    await new Promise<void>((r) => http!.listen(0, "127.0.0.1", () => r()));
    return `http://127.0.0.1:${(http.address() as AddressInfo).port}/mcp`;
  }

  const post = (url: string, body: unknown, headers: Record<string, string> = {}) =>
    fetch(url, {
      method: "POST",
      headers: { "content-type": "application/json", accept: "application/json, text/event-stream", ...headers },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(5000),
    });
  const modern = (method: string, name?: string) => ({
    "mcp-protocol-version": "2026-07-28",
    "mcp-method": method,
    ...(name ? { "mcp-name": name } : {}),
  });

  it("serves 2025-era clients (SSE answers) and 2026-07-28 requests (JSON answers)", async () => {
    const url = await serve();
    const init = await post(url, INIT);
    expect(init.headers.get("content-type")).toBe("text/event-stream");
    expect(await messagesOf(init)).toEqual([expect.objectContaining({ id: 1, result: expect.objectContaining({ protocolVersion: "2025-06-18" }) })]);
    const call = await post(
      url,
      { jsonrpc: "2.0", id: 2, method: "tools/call", params: { name: "suunto_list_workouts", arguments: { limit: 2 }, _meta: META } },
      modern("tools/call", "suunto_list_workouts"),
    );
    expect(call.headers.get("content-type")).toMatch(/^application\/json/);
    const [answer] = (await messagesOf(call)) as Array<{ id: number; result: { isError?: boolean; content: Array<{ text: string }> } }>;
    expect(answer!.id).toBe(2);
    expect(answer!.result.isError).toBeFalsy();
    expect(JSON.parse(answer!.result.content[0]!.text).workouts).toHaveLength(2);
  });

  it("refuses a tool call with more than 10000 argument elements before the arguments are validated", async () => {
    const url = await serve();
    const res = await post(
      url,
      { jsonrpc: "2.0", id: 3, method: "tools/call", params: { name: "suunto_get_workout", arguments: { list: Array(MAX_TOOL_INPUT_ELEMENTS + 1).fill("x") } } },
      { "mcp-protocol-version": "2025-06-18" },
    );
    expect(await messagesOf(res)).toEqual([
      expect.objectContaining({ id: 3, result: { isError: true, content: [{ type: "text", text: "Invalid arguments for tool suunto_get_workout: arguments contain more than the maximum of 10000 elements" }] } }),
    ]);
  });

  it("answers tool arguments nested thousands of levels deep with a tool error, not a 500", async () => {
    const url = await serve();
    // Built as text: JSON.stringify cannot write it, which is what used to fail on the way to the SDK.
    const deep = `${'{"a":'.repeat(9000)}1${"}".repeat(9000)}`;
    for (const [version, extra] of [["2025-06-18", {}], ["2026-07-28", { "mcp-method": "tools/call", "mcp-name": "suunto_get_workout" }]] as const) {
      const meta = version === "2026-07-28" ? `,"_meta":${JSON.stringify(META)}` : "";
      const res = await fetch(url, {
        method: "POST",
        headers: { "content-type": "application/json", accept: "application/json, text/event-stream", "mcp-protocol-version": version, ...extra },
        body: `{"jsonrpc":"2.0","id":8,"method":"tools/call","params":{"name":"suunto_get_workout","arguments":{"workout_key":"0123456789abcdef01234567","deep":${deep}}${meta}}}`,
      });
      expect(res.status, version).toBe(200);
      expect(await messagesOf(res), version).toEqual([expect.objectContaining({ id: 8, result: expect.objectContaining({ isError: true }) })]);
    }
  });

  it("answers a 2026-07-28 listen request at once instead of holding the connection open", async () => {
    const url = await serve();
    const res = await post(url, { jsonrpc: "2.0", id: 7, method: "subscriptions/listen", params: { notifications: { toolsListChanged: true }, _meta: META } }, modern("subscriptions/listen"));
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ jsonrpc: "2.0", id: 7, error: { code: -32601, message: "Method not found" } });
  });

  it("ends the answer to a batch that cancels one of its own requests", async () => {
    const url = await serve();
    const res = await post(url, [{ jsonrpc: "2.0", id: 2, method: "tools/list" }, { jsonrpc: "2.0", id: 3, method: "ping" }, cancel(2)], { "mcp-protocol-version": "2025-03-26" });
    expect(((await messagesOf(res)) as Array<{ id: number }>).map((m) => m.id).sort()).toEqual([2, 3]);
    // A batch of cancels only has nothing to answer.
    const only = await post(url, [cancel(9)]);
    expect(only.status).toBe(202);
    expect(await only.text()).toBe("");
  });

  it("logs a failure to build the server, without the secrets in it, and answers 500", async () => {
    logs.length = 0;
    const url = await serve(() => {
      throw new Error("could not build the server for diver.test@example.com with Bearer abc.def.ghi");
    });
    const res = await post(url, INIT);
    expect(res.status).toBe(500);
    expect(logs.length).toBeGreaterThan(0);
    expect(logs.join("\n")).toMatch(/^MCP request failed: could not build the server/);
    expect(logs.join("\n")).not.toContain("diver.test@example.com");
    expect(logs.join("\n")).not.toContain("abc.def.ghi");
  });

  it("answers an unknown tool with -32602", async () => {
    const url = await serve();
    const res = await post(url, { jsonrpc: "2.0", id: 4, method: "tools/call", params: { name: "nope", arguments: {} } }, { "mcp-protocol-version": "2025-06-18" });
    expect(await messagesOf(res)).toEqual([expect.objectContaining({ id: 4, error: expect.objectContaining({ code: -32602, message: "Tool nope not found" }) })]);
  });

  it("never hands an unparsed body to the SDK: 415 for other content types, 400 for empty JSON", async () => {
    const sdkFetch = vi.fn(async () => new Response(null, { status: 202 }));
    http = createServer((req, res) => void handleMcpPost({ fetch: sdkFetch }, req, res, undefined));
    await new Promise<void>((r) => http!.listen(0, "127.0.0.1", () => r()));
    const base = `http://127.0.0.1:${(http.address() as AddressInfo).port}`;
    const plain = await fetch(base, { method: "POST", headers: { "content-type": "text/plain", accept: "application/json, text/event-stream" }, body: "x".repeat(2 * 1024 * 1024) });
    expect(plain.status).toBe(415);
    expect(await plain.json()).toMatchObject({ jsonrpc: "2.0", id: null, error: { code: -32000, message: expect.stringMatching(/Content-Type must be application\/json/) } });
    const empty = await fetch(base, { method: "POST", headers: { "content-type": "application/json; charset=utf-8", accept: "application/json, text/event-stream" } });
    expect(empty.status).toBe(400);
    expect(await empty.json()).toMatchObject({ error: { code: -32700 } });
    expect(sdkFetch).not.toHaveBeenCalled();
  });

  it("reads bodies up to the limit and refuses larger ones", async () => {
    const url = await serve();
    expect((await post(url, { jsonrpc: "2.0", id: 1, method: "ping" })).status).toBe(200);
    const big = await fetch(url, { method: "POST", headers: { "content-type": "application/json", accept: "application/json, text/event-stream" }, body: JSON.stringify({ pad: "x".repeat(MAX_REQUEST_BODY_BYTES) }) });
    expect(big.status).toBe(413);
  });
});

describe("the stdio process", () => {
  /** Runs the server from source over stdio, sends the lines, closes stdin, returns stdout and the exit code. */
  async function runStdio(lines: unknown[]): Promise<{ code: number | null; out: Array<Record<string, unknown>>; raw: string }> {
    const child = spawn(process.execPath, ["--import", "tsx", "src/index.ts"], {
      cwd: new URL("../..", import.meta.url).pathname,
      // Invented credentials; Suunto points at a closed local port, so every call fails fast.
      env: { PATH: process.env.PATH ?? "", NODE_ENV: "test", ...ENV, SUUNTO_OAUTH_URL: "http://127.0.0.1:1/", SUUNTO_API_URL: "http://127.0.0.1:1/" },
      stdio: ["pipe", "pipe", "pipe"],
    });
    // Listen from the start: a process that exits early must fail the test, not hang it.
    const closed = new Promise<number | null>((resolve) => child.on("close", resolve));
    let raw = "";
    child.stdout.on("data", (c: Buffer) => (raw += c.toString("utf8")));
    const out: Array<Record<string, unknown>> = [];
    // Keep stdin open until every request with an id has its answer: in-flight requests are
    // dropped when stdin closes.
    const expected = lines.filter((l) => typeof (l as { id?: unknown }).id !== "undefined").length;
    for (const line of lines) child.stdin.write(`${JSON.stringify(line)}\n`);
    for (let i = 0; i < 400; i++) {
      const parsed = raw.split("\n").filter((l) => l !== "");
      if (parsed.length >= expected) break;
      await new Promise((r) => setTimeout(r, 25));
    }
    child.stdin.end();
    const code = await closed;
    for (const line of raw.split("\n").filter((l) => l !== "")) out.push(JSON.parse(line) as Record<string, unknown>);
    return { code, out, raw };
  }

  it("writes nothing but JSON-RPC answers to stdout and exits when stdin closes", async () => {
    const { code, out } = await runStdio([
      INIT,
      { jsonrpc: "2.0", method: "notifications/initialized" },
      { jsonrpc: "2.0", id: 2, method: "tools/list" },
      { jsonrpc: "2.0", id: 3, method: "tools/call", params: { name: "suunto_account_info", arguments: {} } },
      { jsonrpc: "2.0", id: 4, method: "prompts/list" },
      { jsonrpc: "2.0", id: 5, method: "tools/call", params: { name: "nope", arguments: {} } },
    ]);
    expect(code).toBe(0);
    expect(out.map((m) => m.id).sort()).toEqual([1, 2, 3, 4, 5]);
    for (const m of out) expect(m.jsonrpc).toBe("2.0");
    const byId = new Map(out.map((m) => [m.id, m]));
    expect((byId.get(1)!.result as { serverInfo: { name: string } }).serverInfo.name).toBe("suunto-mcp");
    expect((byId.get(3)!.result as { isError?: boolean }).isError).toBe(true);
    expect(byId.get(5)!.error).toMatchObject({ code: -32602 });
  });

  it("serves a 2026-07-28 client that sends no initialize", async () => {
    const { code, out } = await runStdio([{ jsonrpc: "2.0", id: 1, method: "tools/list", params: { _meta: META } }]);
    expect(code).toBe(0);
    expect(out).toHaveLength(1);
    expect((out[0]!.result as { tools: Array<{ name: string }> }).tools.map((t) => t.name)).toContain("suunto_account_info");
  });

  it("keeps serving a client that probes with server/discover and then falls back to initialize", async () => {
    // serveStdio closes the probe server it discards; that must not end the process.
    const { code, out } = await runStdio([
      { jsonrpc: "2.0", id: 1, method: "server/discover", params: { _meta: META } },
      { ...INIT, id: 2 },
      { jsonrpc: "2.0", method: "notifications/initialized" },
      { jsonrpc: "2.0", id: 3, method: "tools/list" },
    ]);
    expect(code).toBe(0);
    expect(out.map((m) => m.id).sort()).toEqual([1, 2, 3]);
    const byId = new Map(out.map((m) => [m.id, m]));
    expect((byId.get(2)!.result as { protocolVersion: string }).protocolVersion).toBe("2025-06-18");
    expect((byId.get(3)!.result as { tools: Array<{ name: string }> }).tools.map((t) => t.name)).toContain("suunto_account_info");
  });
});
