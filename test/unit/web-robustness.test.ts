/**
 * Rare but real situations: an app's client metadata document that cannot be fetched after a
 * restart, request bodies the parsers refuse, an error after a response has started, and a mail
 * server that accepts connections but never answers. None of them may end in a 500, a JSON
 * answer on a page, a response that stays open, a page that waits for a minute, or a send that
 * is reported as not sent although the mail server took it.
 */
import { mkdtempSync, rmSync } from "node:fs";
import { createServer, type Server } from "node:http";
import { createServer as createTcpServer, type AddressInfo, type Socket } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Response as ExpressResponse } from "express";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createWebApp, type WebApp } from "../../src/web/server.js";
import { Browser, connectMcp, setBase, TestOAuthClient } from "../helpers/web-client.js";

const PASSWORD = "correct horse battery";
const NO_SUUNTO = { SUUNTO_OAUTH_URL: "http://127.0.0.1:1", SUUNTO_API_URL: "http://127.0.0.1:1" };

/** A server that accepts connections and never answers (what a mail server did when it hung). */
async function silentServer(): Promise<{ port: number; close: () => Promise<void> }> {
  const sockets = new Set<Socket>();
  const server = createTcpServer((socket) => {
    sockets.add(socket);
    socket.on("error", () => {});
    socket.on("close", () => sockets.delete(socket));
  });
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  return {
    port: (server.address() as AddressInfo).port,
    close: async () => {
      for (const socket of sockets) socket.destroy();
      await new Promise<void>((r) => server.close(() => r()));
    },
  };
}

describe("consent page after a restart", () => {
  let dir = "";
  let server: Server;
  let metadata: Server;
  let web: WebApp;
  let base = "";
  let clientId = "";
  const logs: string[] = [];
  const user = new Browser();
  const redirect = "https://app.example.org/cb";

  const start = () =>
    createWebApp({ publicUrl: new URL(base), host: "127.0.0.1", port: 0, dataDir: dir, allowPrivateClientMetadata: true, operator: NO_SUUNTO, log: (m) => logs.push(m) });

  beforeAll(async () => {
    dir = mkdtempSync(join(tmpdir(), "suunto-mcp-restart-"));
    // The app's client metadata document (its client_id is this address).
    metadata = createServer((_req, res) => {
      res.setHeader("content-type", "application/json");
      res.end(JSON.stringify({ client_id: clientId, client_name: "Helper", redirect_uris: [redirect], token_endpoint_auth_method: "none" }));
    });
    await new Promise<void>((r) => metadata.listen(0, "127.0.0.1", r));
    clientId = `http://127.0.0.1:${(metadata.address() as AddressInfo).port}/client.json`;
    // The address stays the same across the restart; only the app behind it changes.
    server = createServer((req, res) => web.app(req, res));
    await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
    base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    setBase(base);
    web = await start();
    expect((await user.signup("owner@example.com", PASSWORD)).status).toBe(303);
  });

  afterAll(async () => {
    server.closeAllConnections();
    await new Promise<void>((r) => server.close(() => r()));
    if (metadata.listening) await new Promise<void>((r) => metadata.close(() => r()));
    await web.close();
    rmSync(dir, { recursive: true, force: true });
  });

  it("is shown, and Allow works only with the box ticked, when the app's document cannot be fetched", async () => {
    setBase(base);
    const query = new URLSearchParams({ client_id: clientId, redirect_uri: redirect, response_type: "code", code_challenge: "x".repeat(43), code_challenge_method: "S256", state: "s", resource: `${base}/mcp` });
    const first = await user.fetch(`/authorize?${query}`);
    expect(first.status).toBe(302);
    const link = first.headers.get("location")!;
    expect(link).toMatch(/^\/oauth\/consent\?request=/);

    // A deploy restarts the server while the app's host is down: the document is only in memory
    // until someone approves the app, so the new process cannot get it.
    metadata.closeAllConnections();
    await new Promise<void>((r) => metadata.close(() => r()));
    await web.close();
    web = await start();
    const before = logs.length;

    const page = await user.page(link);
    expect(page.res.status).toBe(200);
    // Without the app's own name, the page names where the answer goes and warns about it.
    expect(page.html).toContain("<bdi>app.example.org</bdi>");
    expect(page.html).toContain("We don&#39;t recognize this app");
    const request = page.html.match(/name="request" value="([^"]+)"/)![1]!;

    const refused = await user.post("/oauth/consent", { _csrf: page.csrf, request, decision: "allow" });
    expect(refused.status).toBe(400);
    expect(await refused.text()).toContain("To allow this app, first tick the box to confirm that you trust it.");

    const allowed = await user.post("/oauth/consent", { _csrf: page.csrf, request, decision: "allow", trust: "1" });
    expect(allowed.status).toBe(303);
    expect(allowed.headers.get("location")).toMatch(/^https:\/\/app\.example\.org\/cb\?code=/);
    expect(logs.slice(before).filter((l) => /Unhandled error/.test(l))).toEqual([]);
  });
});

describe("pages and endpoints", () => {
  let web: WebApp;
  let server: Server;
  let base = "";
  const logs: string[] = [];
  const admin = new Browser();

  beforeAll(async () => {
    server = createServer();
    await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
    base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    setBase(base);
    web = await createWebApp({
      publicUrl: new URL(base),
      host: "127.0.0.1",
      port: 0,
      dataDir: ":memory:",
      // Suunto's services, all on a server that cannot be reached.
      operator: NO_SUUNTO,
      checkTimeoutMs: 300,
      log: (m) => logs.push(m),
    });
    server.on("request", web.app);
    expect((await admin.signup("admin@example.com", PASSWORD)).status).toBe(303);
  });

  afterAll(async () => {
    server.closeAllConnections();
    await new Promise<void>((r) => server.close(() => r()));
    await web.close();
  });

  const FORM = { "content-type": "application/x-www-form-urlencoded" };
  /** Bodies the form parser refuses, and the status each one gets. */
  const BAD_FORMS: [string, RequestInit, number][] = [
    ["a form over the size limit", { headers: FORM, body: `_csrf=x&email=${"x".repeat(70_000)}` }, 413],
    ["a charset the parser cannot read", { headers: { "content-type": "application/x-www-form-urlencoded; charset=utf-16" }, body: "_csrf=x" }, 415],
    ["a body that is not the gzip it claims to be", { headers: { ...FORM, "content-encoding": "gzip" }, body: "_csrf=x" }, 400],
  ];

  it("answers a form the parser refuses with a page, not with JSON or the parser's words", async () => {
    setBase(base);
    for (const path of ["/login", "/signup", "/account/suunto/settings", "/oauth/consent", "/admin/settings"]) {
      for (const [label, init, status] of BAD_FORMS) {
        const res = await admin.fetch(path, { method: "POST", ...init, headers: { ...(init.headers as Record<string, string>), accept: "text/html" } });
        const what = `${path} with ${label}`;
        expect(res.status, what).toBe(status);
        expect(res.headers.get("content-type"), what).toMatch(/^text\/html/);
        expect(res.headers.get("content-security-policy"), what).toContain("default-src 'self'");
        const text = await res.text();
        expect(text, what).toContain("This request could not be read");
        expect(text, what).toContain(status === 413 ? "What you sent is too large." : "Your browser sent something this server cannot read.");
        expect(text, what).not.toMatch(/invalid_request|entity too large|UTF-16|incorrect header check/i);
      }
    }
    // In the visitor's language.
    const german = await new Browser().fetch("/login", { method: "POST", headers: { ...FORM, "accept-language": "de" }, body: `email=${"x".repeat(70_000)}` });
    expect(german.status).toBe(413);
    expect(await german.text()).toContain("Was du gesendet hast, ist zu groß.");
    expect(logs.filter((l) => /Unhandled error/.test(l))).toEqual([]);
  });

  it("answers a body /mcp cannot read with a JSON-RPC error that does not repeat it", async () => {
    setBase(base);
    const oauth = new TestOAuthClient(admin);
    await (await connectMcp(oauth)).close();
    const token = oauth.savedTokens!.access_token;
    const cases: [string, string, Record<string, string>, number, number][] = [
      ["broken JSON", '{"jsonrpc":"2.0","id":1,"method":SECRET_VALUE}', {}, 400, -32700],
      ["null", "null", {}, 400, -32700],
      ["a number", "1", {}, 400, -32700],
      ["a string", '"SECRET_VALUE"', {}, 400, -32700],
      ["a body over 8 MB", JSON.stringify({ jsonrpc: "2.0", id: 1, method: "x", params: { x: "y".repeat(8_500_000) } }), {}, 413, -32600],
      ["a charset other than UTF-8", '{"jsonrpc":"2.0","id":1,"method":"ping"}', { "content-type": "application/json; charset=latin1" }, 415, -32600],
      ["a body that is not the gzip it claims to be", '{"jsonrpc":"2.0","id":1,"method":"ping"}', { "content-encoding": "gzip" }, 400, -32600],
    ];
    for (const [label, body, headers, status, code] of cases) {
      const res = await fetch(`${base}/mcp`, {
        method: "POST",
        headers: { authorization: `Bearer ${token}`, accept: "application/json, text/event-stream", "content-type": "application/json", ...headers },
        body,
      });
      expect(res.status, label).toBe(status);
      expect(res.headers.get("content-type"), label).toMatch(/^application\/json/);
      const json = (await res.json()) as { jsonrpc: string; error: { code: number; message: string }; id: unknown };
      expect(json, label).toEqual({ jsonrpc: "2.0", error: { code, message: expect.any(String) }, id: null });
      expect(json.error.message, label).not.toMatch(/SECRET|position|latin1|incorrect header/i);
    }
  });

  it("keeps the OAuth endpoints' JSON errors, without repeating the body", async () => {
    const register = await fetch(`${base}/register`, { method: "POST", headers: { "content-type": "application/json" }, body: '{"client_name": SECRET_VALUE}' });
    expect(register.status).toBe(400);
    const registerBody = (await register.json()) as { error: string; error_description: string };
    expect(registerBody.error).toBe("invalid_request");
    expect(registerBody.error_description).not.toContain("SECRET");
    const token = await fetch(`${base}/token`, { method: "POST", headers: FORM, body: `grant_type=authorization_code&code=${"x".repeat(200_000)}` });
    expect(token.status).toBe(413);
    expect(((await token.json()) as { error: string }).error).toBe("invalid_request");
    const revoke = await fetch(`${base}/revoke`, { method: "POST", headers: { "content-type": "application/x-www-form-urlencoded; charset=utf-16" }, body: "token=x" });
    expect(revoke.status).toBe(415);
    expect(((await revoke.json()) as { error: string }).error).toBe("invalid_request");
  });

  it("ends a response that fails after it started, instead of leaving it open", async () => {
    setBase(base);
    const live = web.ctx.live;
    const open = live.open;
    // A route that has sent its headers and then fails.
    live.open = ((_user: string, _hash: string, res: ExpressResponse) => {
      res.status(200).setHeader("content-type", "text/event-stream");
      res.flushHeaders();
      throw new Error("database is locked");
    }) as typeof live.open;
    try {
      const res = await admin.fetch("/account/activity/stream");
      expect(res.status).toBe(200);
      const outcome = await Promise.race([
        res.text().then(
          () => "ended",
          () => "closed",
        ),
        new Promise<string>((r) => setTimeout(() => r("still open"), 3000)),
      ]);
      expect(outcome).toBe("closed");
    } finally {
      live.open = open;
    }
    expect(logs).toContain("Unhandled error: database is locked");
  });

  it("starts no activity stream when its replay fails, and keeps no subscriber for it", async () => {
    setBase(base);
    const store = web.ctx.store;
    const since = store.activitySince;
    store.activitySince = () => {
      throw new Error("database is locked");
    };
    try {
      const res = await admin.fetch("/account/activity/stream", { headers: { accept: "text/event-stream" } });
      expect(res.status).toBe(500);
      await res.text();
      expect(web.ctx.live.size).toBe(0);
    } finally {
      store.activitySince = since;
    }
  });
});

describe("a mail server that accepts connections but never answers", () => {
  let web: WebApp;
  let server: Server;
  let base = "";
  let silent: Awaited<ReturnType<typeof silentServer>>;
  const logs: string[] = [];
  const admin = new Browser();

  beforeAll(async () => {
    silent = await silentServer();
    server = createServer();
    await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
    base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    setBase(base);
    web = await createWebApp({
      publicUrl: new URL(base),
      host: "127.0.0.1",
      port: 0,
      dataDir: ":memory:",
      operator: NO_SUUNTO,
      // The mail server accepts the connection and then never answers.
      smtpUrl: `smtp://notices@example.com:password@127.0.0.1:${silent.port}?requireTLS=false`,
      notifyFrom: "notices@example.com",
      checkTimeoutMs: 300,
      log: (m) => logs.push(m),
    });
    server.on("request", web.app);
    expect((await admin.signup("admin@example.com", PASSWORD)).status).toBe(303);
  });

  afterAll(async () => {
    // The sends the pages stopped waiting for end once the silent server goes away.
    await silent.close();
    server.closeAllConnections();
    await new Promise<void>((r) => server.close(() => r()));
    await web.close();
  });

  it("answers the test e-mail in time when the mail server never answers", { timeout: 20_000 }, async () => {
    setBase(base);
    const { csrf, html } = await admin.page("/admin");
    expect(html).toContain('formaction="/admin/notices/test"');
    const started = Date.now();
    const res = await admin.post("/admin/notices/test", { _csrf: csrf });
    expect(Date.now() - started).toBeLessThan(3000);
    expect(res.status).toBe(200);
    expect(await res.text()).toContain("The test e-mail could not be sent: the mail server did not answer (try again later).");
  });

  it("approves a request in time when the mail server never answers", { timeout: 20_000 }, async () => {
    setBase(base);
    const person = web.ctx.store.createUser("waiting@example.com", "x", false, { note: "" });
    const { csrf } = await admin.page("/admin");
    const started = Date.now();
    const res = await admin.post("/admin/requests/action", { _csrf: csrf, id: person.id, action: "approve" });
    expect(Date.now() - started).toBeLessThan(3000);
    expect(res.status).toBe(200);
    expect(await res.text()).toContain("Request approved, but no welcome e-mail could be sent: the mail server did not answer (try again later).");
    expect(web.ctx.store.getUser(person.id)!.pending).toBe(false);
  });
});
