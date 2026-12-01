/**
 * The MCP endpoint's Matomo events (MATOMO_TRACK_MCP). No network: the sender is injected, and
 * Suunto is the in-process mock.
 */
import { createHash, randomBytes } from "node:crypto";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { loadConfig } from "../../src/config.js";
import { createMcpServer, createServices } from "../../src/server.js";
import { matomoFromEnv, type MatomoSettings } from "../../src/web/analytics.js";
import { hashPassword } from "../../src/web/crypto.js";
import { CATALOGS, LOCALES } from "../../src/web/i18n/index.js";
import { cleanClientName, connectingClient, MAX_QUEUED_HITS, McpAnalytics, postHit, type HitSender, type McpAnalyticsOptions } from "../../src/web/mcp-analytics.js";
import { createWebApp, webOptionsFromEnv, type WebApp } from "../../src/web/server.js";
import { connectClient } from "../helpers/mcp-client.js";
import { MOCK_USERNAME, startMockSuunto, type MockSuunto } from "../helpers/mock-suunto.js";
import { Browser, connectMcp, connectSuunto, setBase, TestOAuthClient } from "../helpers/web-client.js";

const ENV = { MATOMO_SITE_ID: "7", MATOMO_URL: "https://stats.example.org/m", MATOMO_PHP: "m.php" };
const TRACKING = matomoFromEnv({ ...ENV, MATOMO_TRACK_MCP: "true" })!;
const TOKEN = "c0ffee0123456789c0ffee0123456789";
const WITH_TOKEN = matomoFromEnv({ ...ENV, MATOMO_TRACK_MCP: "true", MATOMO_TOKEN: TOKEN })!;
const CANARY = "canarysecret4711";
const PASSWORD = "correct horse battery";
const COMMON_KEYS = ["_id", "apiv", "cid", "e_a", "e_c", "idsite", "rand", "rec", "send_image", "url"];

async function start(matomo: MatomoSettings | undefined, send: HitSender, trustProxy?: string) {
  const server: Server = createServer();
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  setBase(base);
  const mock: MockSuunto = await startMockSuunto({ redirectUris: [`${base}/suunto/callback`] });
  const logs: string[] = [];
  const web: WebApp = await createWebApp({
    publicUrl: new URL(base),
    host: "127.0.0.1",
    port: 0,
    dataDir: ":memory:",
    operator: mock.env(),
    callLimits: { perMinute: 0, perUserPerDay: 0 },
    ...(matomo ? { matomo } : {}),
    ...(trustProxy ? { trustProxy } : {}),
    sendMatomoHit: send,
    log: (m) => void logs.push(m),
  });
  server.on("request", web.app);
  const browser = new Browser();
  expect((await browser.signup("admin@example.com", PASSWORD)).status).toBe(303);
  const userId = web.ctx.store.getUserByEmail("admin@example.com")!.id;
  return {
    base,
    web,
    mock,
    logs,
    browser,
    userId,
    async stop() {
      await new Promise<void>((r) => server.close(() => r()));
      server.closeAllConnections();
      await web.close();
      await mock.close();
    },
  };
}

function recorder() {
  const hits: { endpoint: string; body: string }[] = [];
  const send: HitSender = async (endpoint, body) => void hits.push({ endpoint, body });
  const events = () => hits.map((h) => Object.fromEntries(new URLSearchParams(h.body)));
  return { hits, send, events };
}

const settle = () => new Promise((r) => setTimeout(r, 50));

/** One raw JSON-RPC request to /mcp, with headers and fields that must never reach Matomo. */
async function rpc(base: string, token: string, body: unknown, headers: Record<string, string> = {}) {
  const res = await fetch(`${base}/mcp`, {
    method: "POST",
    headers: {
      authorization: `Bearer ${token}`,
      "content-type": "application/json",
      accept: "application/json, text/event-stream",
      "user-agent": `agent-${CANARY}`,
      "x-forwarded-for": "203.0.113.77",
      referer: `https://${CANARY}.example/`,
      ...headers,
    },
    body: JSON.stringify(body),
  });
  await res.text();
  return res.status;
}

const initialize = (name: string) => ({
  jsonrpc: "2.0",
  id: 1,
  method: "initialize",
  params: { protocolVersion: "2025-06-18", capabilities: { experimental: { [CANARY]: {} } }, clientInfo: { name, version: `9.9.9-${CANARY}`, title: CANARY } },
});

describe("MATOMO_TRACK_MCP", () => {
  it("is off by default, also with web analytics on", () => {
    expect(matomoFromEnv(ENV)!.trackMcp).toBeUndefined();
    for (const value of ["", "false", "0"]) expect(matomoFromEnv({ ...ENV, MATOMO_TRACK_MCP: value })!.trackMcp, value).toBeUndefined();
    expect(webOptionsFromEnv({ ...ENV, MATOMO_TRACK_MCP: "true" }, {}, () => {}).matomo!.trackMcp).toBe(true);
  });

  it("has no effect without a site id, and a bad value stops the server", () => {
    expect(matomoFromEnv({ MATOMO_TRACK_MCP: "true" })).toBeUndefined();
    expect(() => matomoFromEnv({ MATOMO_TRACK_MCP: "maybe" })).toThrow(/MATOMO_TRACK_MCP/);
    expect(() => webOptionsFromEnv({ ...ENV, MATOMO_TRACK_MCP: "ture" }, {}, () => {})).toThrow(/MATOMO_TRACK_MCP/);
  });
});

describe("MATOMO_TOKEN", () => {
  const on = { ...ENV, MATOMO_TRACK_MCP: "true" };

  it("is read, also from a file, only with MCP tracking on", () => {
    const dir = mkdtempSync(join(tmpdir(), "matomo-token-"));
    try {
      const file = join(dir, "token");
      writeFileSync(file, `${TOKEN}\n`);
      expect(webOptionsFromEnv({ ...on, MATOMO_TOKEN_FILE: file }, {}, () => {}).matomo!.token).toBe(TOKEN);
      expect(webOptionsFromEnv({ ...on, MATOMO_TOKEN: TOKEN }, {}, () => {}).matomo!.token).toBe(TOKEN);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
    expect(matomoFromEnv(on)!.token).toBeUndefined();
    expect(matomoFromEnv({ ...ENV, MATOMO_TOKEN: TOKEN })!.token).toBeUndefined();
    expect(matomoFromEnv({ MATOMO_TRACK_MCP: "true", MATOMO_TOKEN: TOKEN })).toBeUndefined();
  });

  it("stops the server when it is not a token_auth, without repeating it", () => {
    for (const bad of [`${TOKEN}0`, TOKEN.slice(1), `${TOKEN.slice(0, 31)}z`, "secret-value-canary"]) {
      let message = "";
      try {
        webOptionsFromEnv({ ...on, MATOMO_TOKEN: bad }, {}, () => {});
      } catch (error) {
        message = (error as Error).message;
      }
      expect(message, bad).toContain("MATOMO_TOKEN");
      expect(message, bad).not.toContain(bad);
    }
  });
});

describe("the caller's IP address", () => {
  /** One initialize and one tool call with a forged X-Forwarded-For; the hits they make. */
  async function hitsFor(matomo: MatomoSettings, trustProxy: string | undefined, forwarded: string) {
    const out = recorder();
    const app = await start(matomo, out.send, trustProxy);
    try {
      const oauth = new TestOAuthClient(app.browser);
      const client = await connectMcp(oauth);
      await client.close();
      await settle();
      out.hits.length = 0;
      const token = oauth.savedTokens!.access_token;
      await rpc(app.base, token, initialize("claude-ai"), { "x-forwarded-for": forwarded });
      await rpc(app.base, token, { jsonrpc: "2.0", id: 2, method: "tools/call", params: { name: "suunto_account_info", arguments: {} } }, { "x-forwarded-for": forwarded });
      await settle();
      expect(out.events().map((e) => e.e_c)).toEqual(["MCP connect", "MCP tool"]);
      expect(app.logs.join("\n")).not.toContain(TOKEN);
      return out;
    } finally {
      await app.stop();
    }
  }

  it("is not sent, and neither is a token, without MATOMO_TOKEN", async () => {
    const out = await hitsFor(TRACKING, "1", "198.51.100.9");
    for (const event of out.events()) {
      expect(event).not.toHaveProperty("cip");
      expect(event).not.toHaveProperty("token_auth");
    }
    expect(JSON.stringify(out.hits)).not.toContain("198.51.100.9");
  });

  it("ignores X-Forwarded-For without a trusted proxy, and sends the token only in the body", async () => {
    const out = await hitsFor(WITH_TOKEN, undefined, "198.51.100.9");
    for (const event of out.events()) expect(event).toMatchObject({ cip: "127.0.0.1", token_auth: TOKEN });
    for (const hit of out.hits) expect(hit.endpoint).toBe("https://stats.example.org/m/m.php");
    expect(JSON.stringify(out.hits)).not.toContain("198.51.100.9");
  });

  it("is the address the trusted proxy saw, not what the client put in front of it", async () => {
    const out = await hitsFor(WITH_TOKEN, "1", "203.0.113.200, 198.51.100.9");
    for (const event of out.events()) expect(event.cip).toBe("198.51.100.9");
    expect(JSON.stringify(out.hits)).not.toContain("203.0.113.200");
  });

  it("is left out, with the token, when it is not an IP address", async () => {
    const out = await hitsFor(WITH_TOKEN, "1", CANARY);
    for (const event of out.events()) {
      expect(event).not.toHaveProperty("cip");
      expect(event).not.toHaveProperty("token_auth");
    }
    expect(JSON.stringify(out.hits)).not.toContain(CANARY);
  });

  it("is written plainly, and a failing delivery never logs the token", async () => {
    const bodies: string[] = [];
    const logs: string[] = [];
    const analytics = new McpAnalytics({
      matomo: WITH_TOKEN,
      mcpUrl: "https://mcp.example.org/mcp",
      masterKey: randomBytes(32),
      log: (m) => logs.push(m),
      send: async (_endpoint, body) => {
        bodies.push(body);
        throw new Error(`refused: ${body}`);
      },
    });
    for (const ip of ["::ffff:192.0.2.4", "fe80::1%en0", "2001:db8::7"]) analytics.toolCall({ id: "u", email: "u@example.com", demo: false }, "a", true, 1, ip);
    await settle();
    await analytics.close();
    expect(bodies.map((b) => new URLSearchParams(b).get("cip"))).toEqual(["192.0.2.4", "fe80::1", "2001:db8::7"]);
    expect(logs.length).toBeGreaterThan(0);
    expect(logs.join()).not.toContain(TOKEN);
  });
});

describe("client names", () => {
  it("are short, without versions, ids or addresses", () => {
    expect(cleanClientName("claude-ai")).toBe("claude-ai");
    expect(cleanClientName("Visual Studio Code")).toBe("Visual Studio Code");
    expect(cleanClientName("cursor-vscode 1.2.3")).toBe("cursor-vscode");
    expect(cleanClientName("codex-mcp-client/0.31.0-alpha.2")).toBe("codex-mcp-client");
    expect(cleanClientName("Claude Desktop (via mcp-remote 0.1.29)")).toBe("Claude Desktop (via mcp-remote)");
    expect(cleanClientName("app 3f2b9c1d-8e4a-4b7f-9c21-5d6e7f8a9b0c")).toBe("app");
    expect(cleanClientName("host 192.168.1.20")).toBe("host");
    expect(cleanClientName("x".repeat(500))).toHaveLength(40);
    expect(cleanClientName("a<script>\n&b=1")).toBe("a script b 1");
    for (const bad of ["someone@example.com", "", "   ", "1.0.0", 7, undefined, { name: "x" }]) expect(cleanClientName(bad), String(bad)).toBe("unknown");
  });

  it("are not read from an initialize that the SDK would refuse", () => {
    const { params, ...rest } = initialize("a");
    for (const missing of ["protocolVersion", "capabilities", "clientInfo"] as const) {
      expect(connectingClient({ ...rest, params: { ...params, [missing]: undefined } }), missing).toBeUndefined();
    }
    for (const clientInfo of [{ name: "a" }, { version: "1" }]) expect(connectingClient({ ...rest, params: { ...params, clientInfo } })).toBeUndefined();
  });

  it("are read from initialize and server/discover requests only", () => {
    expect(connectingClient(initialize("a"))).toEqual({ name: "a" });
    expect(connectingClient([initialize("a"), initialize("b")])).toEqual({ name: "a" });
    expect(connectingClient({ jsonrpc: "2.0", id: 1, method: "server/discover", params: { _meta: { "io.modelcontextprotocol/clientInfo": { name: "m" } } } })).toEqual({ name: "m" });
    for (const body of [{ id: 1, method: "tools/list" }, { method: "initialize" }, { method: "notifications/initialized" }, null, "x", []]) {
      expect(connectingClient(body)).toBeUndefined();
    }
  });
});

describe("the MCP endpoint with tracking on", () => {
  const out = recorder();
  let app: Awaited<ReturnType<typeof start>>;
  let oauth: TestOAuthClient;
  let client: Awaited<ReturnType<typeof connectMcp>>;

  beforeAll(async () => {
    app = await start(TRACKING, out.send);
    expect((await connectSuunto(app.browser)).res.status).toBe(303);
    oauth = new TestOAuthClient(app.browser);
    client = await connectMcp(oauth);
    await settle();
  });
  afterAll(async () => {
    await client.close();
    await app.stop();
  });

  const expectNothingPrivate = () => {
    const sent = out.hits.map((h) => decodeURIComponent(h.body.replace(/\+/g, " "))).join("\n");
    const forbidden = [CANARY, "admin@example.com", app.userId, MOCK_USERNAME, oauth.savedTokens!.access_token, oauth.savedTokens!.refresh_token!, oauth.info!.client_id, "203.0.113.77", "9.9.9", "agent-"];
    for (const value of forbidden) expect(sent).not.toContain(value);
  };

  it("sends one connect event for initialize, with exactly these parameters", async () => {
    out.hits.length = 0;
    expect(await rpc(app.base, oauth.savedTokens!.access_token, initialize("claude-ai 2.1.0"))).toBe(200);
    await settle();
    expect(out.hits).toHaveLength(1);
    expect(out.hits[0]!.endpoint).toBe("https://stats.example.org/m/m.php");
    const [event] = out.events();
    expect(Object.keys(event!).sort()).toEqual(COMMON_KEYS);
    expect(event).toMatchObject({ idsite: "7", rec: "1", apiv: "1", send_image: "0", url: `${app.base}/mcp`, e_c: "MCP connect", e_a: "claude-ai" });
    expect(event!._id).toMatch(/^[0-9a-f]{16}$/);
    expect(event!.cid).toBe(event!._id);
    expectNothingPrivate();
  });

  it("sends one event per tool call, ok or error, and nothing of arguments or results", async () => {
    out.hits.length = 0;
    const ok = await client.callTool({ name: "suunto_account_info", arguments: {} });
    expect(JSON.stringify(ok.content)).toContain(MOCK_USERNAME);
    const failed = await client.callTool({ name: "suunto_list_workouts", arguments: { from: CANARY } });
    expect(failed.isError).toBe(true);
    expect(JSON.stringify(failed.content)).toContain(CANARY);
    await settle();
    const events = out.events();
    expect(events).toHaveLength(2);
    for (const event of events) {
      expect(Object.keys(event).sort()).toEqual([...COMMON_KEYS, "e_n", "e_v"].sort());
      expect(event).toMatchObject({ idsite: "7", url: `${app.base}/mcp`, e_c: "MCP tool" });
      expect(event.e_v).toMatch(/^\d+$/);
    }
    expect(events.map((e) => [e.e_a, e.e_n])).toEqual([["suunto_account_info", "ok"], ["suunto_list_workouts", "error"]]);
    expect(events[0]!._id).toBe(events[1]!._id);
    expect(events[0]!.rand).not.toBe(events[1]!.rand);
    expectNothingPrivate();
    // The activity log that the same hook feeds still has both.
    expect(app.web.ctx.store.recentActivity(app.userId, 2)).toHaveLength(2);
  });

  it("sends an error event for calls refused for their arguments or their size, and nothing of the arguments", async () => {
    out.hits.length = 0;
    const before = app.web.ctx.store.recentActivity(app.userId, 50).length;
    const wrong = await client.callTool({ name: "suunto_list_workouts", arguments: { limit: CANARY } });
    expect(wrong.isError).toBe(true);
    const token = oauth.savedTokens!.access_token;
    const big = { jsonrpc: "2.0", id: 9, method: "tools/call", params: { name: "suunto_get_workout", arguments: { samples: Array.from({ length: 10_001 }, () => CANARY) } } };
    expect(await rpc(app.base, token, big, { "mcp-protocol-version": "2025-06-18" })).toBe(200);
    await settle();
    expect(out.events().map((e) => [e.e_c, e.e_a, e.e_n])).toEqual([
      ["MCP tool", "suunto_list_workouts", "error"],
      ["MCP tool", "suunto_get_workout", "error"],
    ]);
    expectNothingPrivate();
    expect(app.web.ctx.store.recentActivity(app.userId, 50).length).toBe(before + 2);
  });

  it("counts a 2026-07-28 client's server/discover, and nothing for other requests or refused ones", async () => {
    out.hits.length = 0;
    const token = oauth.savedTokens!.access_token;
    await rpc(app.base, token, { jsonrpc: "2.0", id: 2, method: "tools/list", params: {} });
    await rpc(app.base, "wrong-token", initialize("intruder"));
    await settle();
    expect(out.hits).toHaveLength(0);
    const meta = { "io.modelcontextprotocol/protocolVersion": "2026-07-28", "io.modelcontextprotocol/clientInfo": { name: "modern-app", version: "9.9.9" }, "io.modelcontextprotocol/clientCapabilities": {} };
    const status = await rpc(app.base, token, { jsonrpc: "2.0", id: 3, method: "server/discover", params: { _meta: meta } }, { "mcp-protocol-version": "2026-07-28", "mcp-method": "server/discover" });
    expect(status).toBe(200);
    await settle();
    expect(out.events().map((e) => [e.e_c, e.e_a])).toEqual([["MCP connect", "modern-app"]]);
  });

  it("counts the calls of a user without a Suunto connection too, and never a demo account", async () => {
    out.hits.length = 0;
    const user = app.web.ctx.store.getUser(app.userId)!;
    const analytics = app.web.ctx.mcpAnalytics!;
    analytics.toolCall({ ...user, demo: true }, "suunto_list_workouts", true, 1);
    analytics.connect({ ...user, demo: true }, "claude-ai");
    await settle();
    expect(out.hits).toHaveLength(0);

    const other = new Browser();
    setBase(app.base);
    app.web.ctx.store.createUser("second@example.com", await hashPassword(PASSWORD), false);
    expect((await other.login("second@example.com", PASSWORD)).status).toBe(303);
    const secondOauth = new TestOAuthClient(other);
    const second = await connectMcp(secondOauth);
    await settle();
    const mine = analytics.visitorId(app.userId);
    out.hits.length = 0;
    expect((await second.callTool({ name: "suunto_account_info", arguments: {} })).isError).toBe(true);
    await settle();
    expect(out.events().map((e) => [e.e_a, e.e_n])).toEqual([["suunto_account_info", "error"]]);
    expect(out.events()[0]!._id).not.toBe(mine);
    await second.close();
  });
});

describe("the MCP endpoint with MATOMO_TRACK_MCP off", () => {
  it("sends nothing, with and without web analytics", async () => {
    for (const matomo of [undefined, matomoFromEnv(ENV)]) {
      const out = recorder();
      const app = await start(matomo, out.send);
      try {
        const oauth = new TestOAuthClient(app.browser);
        const client = await connectMcp(oauth);
        await client.callTool({ name: "suunto_account_info", arguments: {} });
        await rpc(app.base, oauth.savedTokens!.access_token, initialize("claude-ai"));
        await settle();
        expect(app.web.ctx.mcpAnalytics).toBeUndefined();
        expect(out.hits).toHaveLength(0);
        await client.close();
      } finally {
        await app.stop();
      }
    }
  });
});

describe("without the web server (stdio)", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.unstubAllEnvs();
  });

  it("sends nothing, whatever the environment says", async () => {
    const fetched: string[] = [];
    vi.stubGlobal("fetch", async (input: unknown) => {
      fetched.push(String(input));
      throw new Error("no network in this test");
    });
    for (const [name, value] of Object.entries({ ...ENV, MATOMO_TRACK_MCP: "true" })) vi.stubEnv(name, value);
    const config = loadConfig({ ...process.env, SUUNTO_CLIENT_ID: "test-client", SUUNTO_CLIENT_SECRET: "test-secret", SUUNTO_SUBSCRIPTION_KEY: "test-key", SUUNTO_REFRESH_TOKEN: "rt-invented" });
    const client = await connectClient(createMcpServer(config, createServices(config), () => {}));
    await client.callTool({ name: "suunto_account_info", arguments: {} });
    await settle();
    await client.close();
    expect(fetched.filter((url) => url.includes("stats.example.org"))).toEqual([]);
  });
});

describe("delivery", () => {
  const user = { id: "user-1", email: "user-1@example.com", demo: false };
  const masterKey = randomBytes(32);
  const make = (send: HitSender, extra: Partial<McpAnalyticsOptions> = {}) => {
    const logs: string[] = [];
    const analytics = new McpAnalytics({ matomo: TRACKING, mcpUrl: "https://mcp.example.org/mcp", masterKey, log: (m) => logs.push(m), send, ...extra });
    return { analytics, logs };
  };
  const never: HitSender = () => new Promise<void>(() => {});

  it("gives an account a stable id that needs the key", () => {
    const a = make(never).analytics;
    expect(a.visitorId("user-1")).toMatch(/^[0-9a-f]{16}$/);
    expect(make(never).analytics.visitorId("user-1")).toBe(a.visitorId("user-1"));
    expect(a.visitorId("user-2")).not.toBe(a.visitorId("user-1"));
    expect(make(never, { masterKey: randomBytes(32) }).analytics.visitorId("user-1")).not.toBe(a.visitorId("user-1"));
    expect(createHash("sha256").update("user-1").digest("hex")).not.toContain(a.visitorId("user-1"));
  });

  it("bounds the queue, drops the oldest, counts the drops and warns once", async () => {
    const sent: string[] = [];
    let release!: () => void;
    const gate = new Promise<void>((r) => (release = r));
    const { analytics, logs } = make(async (_endpoint, body) => {
      await gate;
      sent.push(new URLSearchParams(body).get("e_a")!);
    });
    for (let i = 0; i < MAX_QUEUED_HITS + 5; i++) analytics.toolCall(user, `tool-${i}`, true, 1);
    expect(logs).toHaveLength(1);
    expect(logs[0]).toContain("1 dropped from the full queue");
    release();
    await analytics.close(5_000);
    expect(sent).toHaveLength(MAX_QUEUED_HITS);
    expect(sent[0]).toBe("tool-5");
    expect(sent.at(-1)).toBe(`tool-${MAX_QUEUED_HITS + 4}`);
    // The other four drops are reported at the end.
    expect(logs).toHaveLength(2);
    expect(logs[1]).toContain("0 not delivered, 4 dropped");
  });

  it("tries each hit once, and writes one line per burst, without the hit or the error text", async () => {
    let tries = 0;
    let clock = 0;
    const { analytics, logs } = make(
      () => {
        tries++;
        const error = new Error(`connect failed for https://stats.example.org/m/m.php?e_a=${CANARY}`);
        // A sender may also throw before it returns a promise.
        if (tries % 2) throw error;
        return Promise.reject(error);
      },
      { now: () => clock },
    );
    for (let i = 0; i < 10; i++) analytics.toolCall(user, CANARY, false, 1);
    await settle();
    expect(tries).toBe(10);
    expect(logs).toEqual(["warning: Matomo events of the MCP endpoint were lost: 1 not delivered (network), 0 dropped from the full queue"]);
    clock += 11 * 60_000;
    analytics.toolCall(user, CANARY, false, 1);
    await settle();
    expect(logs).toHaveLength(2);
    expect(logs[1]).toContain("10 not delivered (network)");
    expect(logs.join()).not.toMatch(new RegExp(`${CANARY}|stats\\.example\\.org`));
    await analytics.close();
  });

  it("gives a hit a time limit, also when the sender ignores its signal", async () => {
    const signals: AbortSignal[] = [];
    const { analytics, logs } = make(
      (_endpoint, _body, signal) => {
        signals.push(signal);
        return new Promise<void>(() => {});
      },
      { timeoutMs: 20 },
    );
    analytics.toolCall(user, "a", true, 1);
    analytics.toolCall(user, "b", true, 1);
    await new Promise((r) => setTimeout(r, 150));
    expect(signals).toHaveLength(2);
    expect(signals.every((s) => s.aborted)).toBe(true);
    expect(logs[0]).toContain("(timeout)");
    await analytics.close();
  });

  it("waits only a bounded time at shutdown, then gives up and records nothing more", async () => {
    let signal: AbortSignal | undefined;
    let tries = 0;
    const { analytics, logs } = make((_endpoint, _body, s) => {
      tries++;
      signal = s;
      return new Promise<void>(() => {});
    });
    for (let i = 0; i < 3; i++) analytics.toolCall(user, "a", true, 1);
    const started = Date.now();
    await analytics.close(50);
    expect(Date.now() - started).toBeLessThan(1_000);
    expect(signal!.aborted).toBe(true);
    expect(logs).toEqual(["warning: Matomo events of the MCP endpoint were lost: 3 not delivered (stopping), 0 dropped from the full queue"]);
    analytics.toolCall(user, "late", true, 1);
    await settle();
    expect(tries).toBe(1);
    expect(logs).toHaveLength(1);
  });

  it("does not delay or fail an MCP answer when the tracker hangs or fails", async () => {
    const failing: HitSender = () => {
      throw new Error("broken");
    };
    for (const send of [never, failing]) {
      const app = await start(TRACKING, send);
      try {
        const client = await connectMcp(new TestOAuthClient(app.browser));
        const started = Date.now();
        for (let i = 0; i < 3; i++) {
          const result = await client.callTool({ name: "suunto_account_info", arguments: {} });
          expect(JSON.stringify(result.content)).toContain("not connected");
        }
        // Far under the 5 s that one hit may take.
        expect(Date.now() - started).toBeLessThan(2_000);
        await client.close();
      } finally {
        const stopping = Date.now();
        await app.stop();
        expect(Date.now() - stopping).toBeLessThan(4_000);
      }
    }
  });

  it("posts the data in the body, follows no redirect and rejects other answers", async () => {
    const seen: { method?: string; url?: string; agent?: string; type?: string; body: string }[] = [];
    let status = 204;
    const server = createServer((req, res) => {
      let body = "";
      req.on("data", (chunk) => (body += chunk));
      req.on("end", () => {
        seen.push({ method: req.method!, url: req.url!, agent: req.headers["user-agent"]!, type: req.headers["content-type"]!, body });
        res.writeHead(status, status === 302 ? { location: "/elsewhere" } : {}).end();
      });
    });
    await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
    const endpoint = `http://127.0.0.1:${(server.address() as AddressInfo).port}/m.php`;
    const signal = AbortSignal.timeout(2_000);
    await postHit(endpoint, "idsite=7&rec=1", signal);
    expect(seen).toEqual([{ method: "POST", url: "/m.php", agent: "suunto-mcp", type: "application/x-www-form-urlencoded", body: "idsite=7&rec=1" }]);
    status = 500;
    await expect(postHit(endpoint, "a=1", signal)).rejects.toThrow("HTTP 500");
    status = 302;
    await expect(postHit(endpoint, "a=1", signal)).rejects.toThrow();
    expect(seen.map((s) => s.url)).not.toContain("/elsewhere");
    await new Promise<void>((r) => server.close(() => r()));
  });
});

describe("the privacy page and the home page", () => {
  const text = async (path: string) => (await new Browser().fetch(path, { headers: { accept: "text/html" } })).text();
  const escaped = (s: string) => s.replace(/&/g, "&amp;").replace(/'/g, "&#39;").replace(/"/g, "&quot;");
  /** The start of a text, up to its first placeholder, tag or character that is escaped. */
  const opening = (message: string) => message.replace(/^<strong>/, "").split(/[<{'"&]/)[0]!;

  it("say that the IP address is sent only when a token is set, in every language", async () => {
    for (const token of [true, false]) {
      const app = await start(token ? WITH_TOKEN : TRACKING, recorder().send);
      try {
        for (const lang of LOCALES) {
          const page = await text(`/privacy?lang=${lang}`);
          const catalog = CATALOGS[lang];
          expect(page.includes(opening(catalog["legal.privacy.analytics.mcpIp"]!)), `${lang} ${token}`).toBe(token);
          expect(page.includes(opening(catalog["legal.privacy.analytics.mcpNoIp"]!)), `${lang} ${token}`).toBe(!token);
          const added = catalog["legal.privacy.data.ipMcp"]!.slice(catalog["legal.privacy.data.ip"]!.length).trim();
          expect(page.includes(opening(added)), `${lang} ${token}`).toBe(token);
          expect(page).not.toContain(TOKEN);
        }
        const page = await text("/privacy?lang=en");
        expect(page.includes("the IP address it sees is this server")).toBe(!token);
        expect(page.includes("it is your IP address")).toBe(token);
      } finally {
        await app.stop();
      }
    }
  });

  it("describe the events in every language, only when the MCP endpoint is tracked", async () => {
    for (const on of [true, false]) {
      const app = await start(on ? TRACKING : matomoFromEnv(ENV), recorder().send);
      try {
        for (const lang of LOCALES) {
          const privacy = await text(`/privacy?lang=${lang}`);
          const home = await text(`/?lang=${lang}`);
          const catalog = CATALOGS[lang];
          const paragraph = catalog["legal.privacy.analytics.mcp"]!;
          expect(privacy.includes(opening(paragraph)), `${lang} ${on}`).toBe(on);
          expect(home.includes(opening(catalog["home.faq.data.aAnalyticsMcp"]!)), `${lang} ${on}`).toBe(on);
          for (const key of ["legal.privacy.analytics.textMcp", "legal.privacy.bases.analyticsMcp", "home.faq.data.aAnalyticsMcp"] as const) {
            expect(catalog[key], `${lang} ${key}`).toBeTruthy();
          }
          expect(catalog["legal.privacy.analytics.textMcp"]).not.toBe(catalog["legal.privacy.analytics.text"]);
        }
        const privacy = await text("/privacy?lang=en");
        const home = await text("/?lang=en");
        const catalog = CATALOGS.en;
        const old = "It is not used when you approve an AI app";
        expect(privacy.includes(old)).toBe(!on);
        expect(privacy.includes("The page where you approve an AI app and pages that answer a form are not counted.")).toBe(on);
        expect(privacy.includes(escaped("the service through AI apps are used"))).toBe(on);
        expect(privacy.includes("the IP address it sees is this server")).toBe(on);
        expect(home.includes("about use through AI apps")).toBe(on);
        expect(home.includes("Apart from visit statistics of its website pages")).toBe(!on);
        expect(catalog["legal.privacy.analytics.mcp"]).toContain("whether it worked, how long it took and the time");
      } finally {
        await app.stop();
      }
    }
  });
});
