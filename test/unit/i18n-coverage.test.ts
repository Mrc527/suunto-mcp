/**
 * Every text a person sees comes from the translation catalogs.
 *
 * Italian is replaced by a marked copy of English (every message wrapped in ⟦ ⟧). All pages are
 * rendered in that "language" and their visible text and text attributes are checked: anything
 * outside the marks is a text that would stay English in every language.
 */
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { clearStatsCache } from "../../src/web/admin-stats.js";
import { CATALOGS, type MessageKey } from "../../src/web/i18n/index.js";
import { en } from "../../src/web/i18n/en/index.js";
import { createWebApp, type WebApp } from "../../src/web/server.js";
import { MOCK_USERNAME, startMockSuunto, type MockSuunto } from "../helpers/mock-suunto.js";
import { Browser, connectSuunto, requestAs, setBase } from "../helpers/web-client.js";

let web: WebApp;
let server: Server;
let mock: MockSuunto;
let base = "";
const PASSWORD = "correct horse battery";
const admin = new Browser();
const saved = CATALOGS.it;
/** Closed local ports: a server set up with these never reaches real Suunto. */
const NO_SUUNTO = { SUUNTO_OAUTH_URL: "http://127.0.0.1:1", SUUNTO_API_URL: "http://127.0.0.1:1" };

/** A web app on its own local port. */
async function startWeb(operator: Record<string, string>): Promise<{ web: WebApp; server: Server; base: string }> {
  const server = createServer();
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  const web = await createWebApp({ publicUrl: new URL(base), host: "127.0.0.1", port: 0, dataDir: ":memory:", operator, log: () => {} });
  server.on("request", web.app);
  return { web, server, base };
}

async function stopWeb(app: { web: WebApp; server: Server }): Promise<void> {
  await new Promise<void>((r) => app.server.close(() => r()));
  await app.web.close();
}

beforeAll(async () => {
  const marked: Partial<Record<MessageKey, string>> = {};
  for (const [key, text] of Object.entries(en)) marked[key as MessageKey] = `⟦${text}⟧`;
  CATALOGS.it = marked;
  // Listen first: the mock accepts only the redirect URI of this server, as Suunto does.
  server = createServer();
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  setBase(base);
  mock = await startMockSuunto({ redirectUris: [`${base}/suunto/callback`] });
  web = await createWebApp({
    publicUrl: new URL(base),
    host: "127.0.0.1",
    port: 0,
    dataDir: ":memory:",
    hubDomain: "hub.example",
    // The mock Suunto (its hosts and app keys): nothing is ever sent to Suunto.
    operator: mock.env(),
    log: () => {},
  });
  server.on("request", web.app);
  admin.jar.set("sum_lang", "it");
  expect((await admin.signup("admin@example.com", PASSWORD)).status).toBe(303);
});

afterAll(async () => {
  CATALOGS.it = saved;
  await new Promise<void>((r) => server.close(() => r()));
  await web.close();
  await mock.close();
});

/** Texts that are the same in every language. */
const ALLOWED = [
  /^[\s\d.,:;!?()[\]{}<>/\\|+*=#%&@'"`~^_·\u2013-]*$/, // numbers and punctuation (· in page titles, – for "no value")
  // Product and brand names, and technical names
  /^\s*(MCP for Suunto|MCP for iCloud|MCP for PADI|MCP for Telegram|Suunto|Suunto App|Suunto API|Suunto Cloud API|Suunto API Zone|MCP|OAuth|FIT|GPX|HTTP|JSON|YAML|SMTP|UTC|ms|ok)\s*$/,
  /^\s*(English|Italiano|Deutsch|Français|Español|简体中文)\s*$/, // the language menu names each language in itself
  // Names of AI apps (not translated)
  /^\s*(Claude|Claude Code|ChatGPT|Gemini|Gemini CLI|Google Antigravity|Le Chat \(Mistral\)|Perplexity|Codex|Cursor|VS Code|VS Code Insiders|Visual Studio|GitHub Copilot CLI|Windsurf \(Devin Desktop\)|Zed|Kiro|Cline|Warp|Raycast|LM Studio|Goose|Jan|Msty Studio|Open WebUI|LibreChat|n8n|JetBrains IDEs)\s*$/,
  /^\s*[\w ]+:\s*~?\/[\w./-]+\s*$/, // "Junie: ~/.junie/mcp/mcp.json"
  /^\s*chat\.mistral\.ai\s*$/,
  /^\s*[\w.+-]+@[\w.-]+\s*$/, // e-mail addresses
  /^\s*[\w-]+(\.[\w-]+)+(\s+[\w-]+(\.[\w-]+)+)*\s*$/, // domain names (example.com, "claude.ai claude.com")
  /^\s*·\s*[\w-]+(\.[\w-]+)+\s*$/, // the hub's host name after its page titles ("· hub.example")
  /^\s*(linux|darwin|win32|freebsd)\s*$/, // the server's platform on the admin page
  /^\s*[A-Z?]{1,2}\s*$/, // initials in the avatar
  /^\s*https?:\/\/\S+\s*$/, // addresses
  /^\s*\d{4}-\d\d-\d\d \d\d:\d\d( UTC)?\s*$/, // dates
  /^\s*[A-Z][A-Za-z_]+(\/[A-Za-z0-9_+-]+)+\s*$/, // time zones (Europe/Rome)
  /^\s*(UTC|GMT)\s*$/,
  new RegExp(`^\\s*${MOCK_USERNAME}\\s*$`), // the Suunto username from the (mock) Suunto: data, not a text
];

/** Visible text runs and text attributes that are not inside ⟦ ⟧. */
function unmarked(html: string): string[] {
  const body = html
    .replace(/<script[\s\S]*?<\/script>/gi, " ")
    .replace(/<style[\s\S]*?<\/style>/gi, " ")
    // Commands, snippets and addresses are shown as they are.
    .replace(/<code[\s\S]*?<\/code>/gi, " ")
    .replace(/<pre[\s\S]*?<\/pre>/gi, " ")
    .replace(/<textarea[\s\S]*?<\/textarea>/gi, " ")
    // The brand name in the top bar.
    .replace(/<span class="brand-name">[\s\S]*?<\/span>/gi, " ")
    // Relative dates come from Intl in the page's language (their title is still checked).
    .replace(/(<time class="date"[^>]*>)[^<]*<\/time>/g, "$1</time>")
    // A line-break hint inside a word (the e-mail address in the profile header).
    .replace(/<wbr>/gi, "");
  const problems: string[] = [];
  // Text attributes.
  for (const m of body.matchAll(/\s(title|aria-label|placeholder|alt|data-confirm)="([^"]*)"/g)) {
    const value = m[2]!.replace(/&[a-z#0-9]+;/gi, "'");
    if (value && !value.includes("⟦") && !ALLOWED.some((re) => re.test(value))) problems.push(`${m[1]}="${value}"`);
  }
  // Text between tags, with marked spans (which may contain tags, and other marked spans: a
  // button name inside a sentence) removed from the inside out.
  let unwrapped = body;
  for (let previous = ""; previous !== unwrapped; ) {
    previous = unwrapped;
    unwrapped = unwrapped.replace(/⟦[^⟦⟧]*⟧/g, " ");
  }
  const text = unwrapped
    .replace(/<[^>]*>/g, "\n")
    .replace(/&[a-z#0-9]+;/gi, " ");
  for (const run of text.split("\n")) {
    const trimmed = run.trim();
    if (trimmed && !ALLOWED.some((re) => re.test(trimmed))) problems.push(trimmed);
  }
  return [...new Set(problems)];
}

async function check(browser: Browser, path: string): Promise<string[]> {
  const res = await browser.fetch(path, { headers: { accept: "text/html" } });
  const html = await res.text();
  expect(html, path).toContain('<html lang="it">');
  return unmarked(html);
}

const adminId = () => web.ctx.store.getUserByEmail("admin@example.com")!.id;

describe("every visible text is translated", () => {
  it("start, sign-in, sign-up, forgot password and error pages", async () => {
    const visitor = new Browser();
    visitor.jar.set("sum_lang", "it");
    for (const path of ["/", "/login", "/signup", "/forgot-password", "/does-not-exist"]) expect(await check(visitor, path), path).toEqual([]);
  });

  it("the password reset pages, live and invalid", async () => {
    const visitor = new Browser();
    visitor.jar.set("sum_lang", "it");
    const id = web.ctx.store.getUserByEmail("admin@example.com")!.id;
    const token = web.ctx.store.createPasswordReset(id, 60 * 60_000);
    expect(await check(visitor, `/reset-password?token=${token}`), "reset form").toEqual([]);
    expect(await check(visitor, "/reset-password?token=not-a-real-token"), "reset invalid").toEqual([]);
  });

  it("privacy policy and terms of use", async () => {
    const visitor = new Browser();
    visitor.jar.set("sum_lang", "it");
    for (const path of ["/privacy", "/terms"]) {
      expect(await check(visitor, path), path).toEqual([]);
      // Signed in, the page also has the menu.
      expect(await check(admin, path), `${path} (signed in)`).toEqual([]);
    }
  });

  it("account pages", async () => {
    // Not connected yet: the "Connect Suunto" button.
    expect(await check(admin, "/account")).toEqual([]);
    // A form error (an expired form).
    const expired = await admin.post("/account/suunto/connect", { _csrf: "expired-form", timeZone: "" });
    expect(expired.status).toBe(400);
    expect(unmarked(await expired.text())).toEqual([]);
    // Connected with "Connect Suunto" (more of the page is shown: the username, the workout
    // count, settings, reconnect), and every message after Suunto sends the browser back.
    expect((await connectSuunto(admin)).res.headers.get("location")).toBe("/account?m=connected");
    for (const path of [
      "/account",
      "/account?m=connected",
      "/account?m=checkfailed",
      "/account?m=denied",
      "/account?m=connectfailed",
      "/account?m=stateexpired",
      "/account?m=notconfigured",
      "/account?m=saved",
      "/account?m=removed",
      "/account/connections",
      "/account/security",
    ]) {
      expect(await check(admin, path), path).toEqual([]);
    }
    // Suunto refused the saved connection: "connect again".
    web.ctx.store.setSuuntoNeedsReconnect(adminId(), true);
    expect(await check(admin, "/account")).toEqual([]);
    web.ctx.store.setSuuntoNeedsReconnect(adminId(), false);
  });

  it("account page after a failed test request", async () => {
    mock.failNext("/v3/workouts", 403, { statusCode: 403, message: "Access denied" });
    expect((await connectSuunto(admin)).res.headers.get("location")).toBe("/account?m=checkfailed");
    const reason = web.ctx.store.getSuuntoSettings(adminId())?.lastCheck?.error;
    expect(reason).toBeTruthy();
    // The reason itself comes from the Suunto client, in English like the errors AI apps get.
    const words = (s: string) => s.replace(/&[a-z#0-9]+;|[^\p{L}\p{N}]+/giu, " ").trim();
    const others = (await check(admin, "/account")).filter((text) => !words(reason!).includes(words(text)));
    expect(others).toEqual([]);
    // Connect again: the test request works this time.
    expect((await connectSuunto(admin)).res.headers.get("location")).toBe("/account?m=connected");
  });

  it("hub page and its not-found page", async () => {
    for (const path of ["/", "/nothing-here"]) {
      const res = await requestAs("hub.example", path, { headers: { accept: "text/html", cookie: "sum_lang=it" } });
      expect(res.text, path).toContain('<html lang="it">');
      expect(unmarked(res.text), path).toEqual([]);
    }
  });

  it("admin page", async () => {
    expect(await check(admin, "/admin")).toEqual([]);
  });

  it("usage statistics", async () => {
    // No calls yet, then some (per hour for 24 hours, per day otherwise). Dates, times and
    // numbers come from Intl in the page's language; tool names are code.
    const words = (s: string) => s.replace(/[\d\s.,:\u2013]+/g, "");
    const intl = new Set<string>();
    const add = (ms: number, o: Intl.DateTimeFormatOptions) => intl.add(words(new Intl.DateTimeFormat("it", { timeZone: "UTC", ...o }).format(ms)));
    expect(await check(admin, "/admin/stats")).toEqual([]);
    const id = adminId();
    web.ctx.store.logActivity(id, "suunto_list_workouts", true, 120);
    web.ctx.store.logActivity(id, "suunto_sleep", false, 2400, "no-such-client");
    clearStatsCache(web.ctx.store);
    for (let d = 0; d < 32; d++) {
      const ms = Date.now() - d * 86_400_000;
      add(ms, { day: "numeric", month: "short" });
      add(ms, { weekday: "short", day: "numeric", month: "short", year: "numeric" });
      for (let h = 0; h < 24; h++) add(ms - h * 3_600_000, { weekday: "short", hour: "2-digit", minute: "2-digit" });
    }
    for (const path of ["/admin/stats?days=1", "/admin/stats?days=30", `/admin/stats?days=7&user=${id}`]) {
      expect((await check(admin, path)).filter((text) => !intl.has(words(text))), path).toEqual([]);
    }
  });

  it("demo account: admin page, account page and consent page", async () => {
    const { csrf } = await admin.page("/admin");
    const created = await admin.post("/admin/demo", { _csrf: csrf, email: "reviewer@example.com" });
    const html = await created.text();
    expect(unmarked(html)).toEqual([]);
    const password = html.match(/<code id="secret">([^<]+)<\/code>/)![1]!;
    // The list of demo accounts (with and without data in memory) and the users table.
    expect(await check(admin, "/admin")).toEqual([]);
    const reviewer = new Browser();
    reviewer.jar.set("sum_lang", "it");
    expect((await reviewer.login("reviewer@example.com", password)).status).toBe(303);
    for (const path of ["/account", "/account?m=saved"]) expect(await check(reviewer, path), path).toEqual([]);
    const id = web.ctx.store.getUserByEmail("reviewer@example.com")!.id;
    web.ctx.pool.get(web.ctx.store.getUser(id)!);
    expect(await check(admin, "/admin?m=demoreset")).toEqual([]);
    const reg = await fetch(`${base}/register`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ client_name: "app.example", redirect_uris: ["https://claude.ai/api/mcp/auth_callback"], token_endpoint_auth_method: "none", grant_types: ["authorization_code", "refresh_token"], response_types: ["code"] }),
    });
    const { client_id } = (await reg.json()) as { client_id: string };
    const query = new URLSearchParams({ client_id, redirect_uri: "https://claude.ai/api/mcp/auth_callback", response_type: "code", code_challenge: "x".repeat(43), code_challenge_method: "S256", resource: `${base}/mcp` });
    const consent = (await reviewer.fetch(`/authorize?${query}`)).headers.get("location")!;
    expect(await check(reviewer, consent)).toEqual([]);
    // A demo account's attempt to connect Suunto (the account page with an error).
    const page = await reviewer.page("/account");
    const refused = await reviewer.post("/account/suunto/connect", { _csrf: page.csrf, timeZone: "" });
    expect(refused.status).toBe(403);
    expect(unmarked(await refused.text())).toEqual([]);
    web.ctx.demo.forget(id);
  });

  it("page where an AI app asks for access", async () => {
    const reg = await fetch(`${base}/register`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      // A name the check allows (a domain), so only our own texts are checked.
      body: JSON.stringify({ client_name: "app.example", redirect_uris: ["https://claude.ai/api/mcp/auth_callback"], token_endpoint_auth_method: "none", grant_types: ["authorization_code", "refresh_token"], response_types: ["code"] }),
    });
    expect(reg.status).toBe(201);
    const { client_id } = (await reg.json()) as { client_id: string };
    const query = new URLSearchParams({ client_id, redirect_uri: "https://claude.ai/api/mcp/auth_callback", response_type: "code", code_challenge: "x".repeat(43), code_challenge_method: "S256", state: "s", resource: `${base}/mcp` });
    const res = await admin.fetch(`/authorize?${query}`);
    const consent = res.headers.get("location")!;
    expect(consent).toMatch(/^\/oauth\/consent\?request=/);
    expect(await check(admin, consent)).toEqual([]);

    // Without a Suunto connection, the page offers to connect it first.
    const connection = web.ctx.store.getSuuntoSettings(adminId());
    expect(connection).toBeDefined();
    web.ctx.store.saveSuuntoSettings(adminId(), undefined);
    try {
      expect(await check(admin, consent)).toEqual([]);
    } finally {
      web.ctx.store.saveSuuntoSettings(adminId(), connection);
    }

    // An unknown app that uses a well-known name (warning and box), and an app on this device.
    for (const redirect of ["https://app.example.org/cb", "http://127.0.0.1:8765/callback"]) {
      const other = await fetch(`${base}/register`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ client_name: "Claude", redirect_uris: [redirect], token_endpoint_auth_method: "none", grant_types: ["authorization_code", "refresh_token"], response_types: ["code"] }),
      });
      const { client_id: otherId } = (await other.json()) as { client_id: string };
      const q = new URLSearchParams({ client_id: otherId, redirect_uri: redirect, response_type: "code", code_challenge: "x".repeat(43), code_challenge_method: "S256", resource: `${base}/mcp` });
      const page = (await admin.fetch(`/authorize?${q}`)).headers.get("location")!;
      expect(await check(admin, page), redirect).toEqual([]);
      if (redirect.startsWith("https:")) {
        // Allow without the box: the page again, with an error.
        const { csrf, html } = await admin.page(page);
        const request = html.match(/name="request" value="([^"]+)"/)![1]!;
        const refused = await admin.post("/oauth/consent", { _csrf: csrf, request, decision: "allow" });
        expect(refused.status).toBe(400);
        expect(unmarked(await refused.text())).toEqual([]);
      }
    }
  });

  it("form errors", async () => {
    const visitor = new Browser();
    visitor.jar.set("sum_lang", "it");
    const { csrf } = await visitor.page("/login");
    const res = await visitor.post("/login", { _csrf: csrf, email: "nobody@example.com", password: "wrong password!!" });
    expect(unmarked(await res.text())).toEqual([]);
  });

  it("a server without Suunto app keys: account page and admin page", async () => {
    const bare = await startWeb(NO_SUUNTO);
    setBase(bare.base);
    try {
      const owner = new Browser();
      owner.jar.set("sum_lang", "it");
      expect((await owner.signup("owner@example.com", PASSWORD)).status).toBe(303);
      for (const path of ["/account", "/account?m=notconfigured", "/admin"]) expect(await check(owner, path), path).toEqual([]);
    } finally {
      setBase(base);
      await stopWeb(bare);
    }
  });
});
