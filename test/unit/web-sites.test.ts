/**
 * Several addresses (sites.ts): a main address with every page, an older address that keeps the
 * MCP endpoint and OAuth working on its own terms, and a hub page at its own address (hub.ts).
 */
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createWebApp, webOptionsFromEnv, type WebApp } from "../../src/web/server.js";
import { parseHostList, Sites } from "../../src/web/sites.js";
import { messagesOf } from "../helpers/mcp-client.js";
import { Browser, requestAs, setBase } from "../helpers/web-client.js";

/** Closed local ports: a server set up with these never reaches real Suunto. */
const OPERATOR: Record<string, string> = { SUUNTO_OAUTH_URL: "http://127.0.0.1:1", SUUNTO_API_URL: "http://127.0.0.1:1" };

describe("addresses", () => {
  it("reads host names from a list", () => {
    expect(parseHostList(" Old.Example, https://other.example/x  ")).toEqual(["old.example", "other.example"]);
    expect(parseHostList(undefined)).toEqual([]);
  });

  it("builds each address from the main one and refuses mistakes", () => {
    const sites = new Sites(new URL("https://new.example"), ["old.example"], "hub.example");
    expect(sites.main.mcpUrl.href).toBe("https://new.example/mcp");
    expect(sites.aliases.map((s) => [s.issuer, s.mcpUrl.href])).toEqual([["https://old.example", "https://old.example/mcp"]]);
    expect(sites.hub!.href).toBe("https://hub.example/");
    expect(sites.forResource("https://old.example/mcp")?.main).toBe(false);
    expect(sites.forResource("https://old.example")?.main).toBe(false);
    expect(sites.forResource("https://new.example/mcp/")?.main).toBe(true);
    expect(sites.forResource("https://evil.example/mcp")).toBeUndefined();
    // Mistakes are left out with a warning: the service keeps running.
    const same = new Sites(new URL("https://new.example"), ["new.example"]);
    expect(same.aliases).toEqual([]);
    expect(same.warnings[0]).toMatch(/new\.example is already the main address/);
    const twice = new Sites(new URL("https://new.example"), ["a.example"], "a.example");
    expect(twice.aliases).toHaveLength(1);
    expect(twice.hub).toBeUndefined();
    expect(new Sites(new URL("https://new.example"), ["bad host"]).warnings[0]).toMatch(/not a host name/);
  });

  it("reads ALIAS_DOMAINS and HUB_DOMAIN from the environment", () => {
    const opts = webOptionsFromEnv({ PUBLIC_URL: "https://new.example", ALIAS_DOMAINS: "old.example", HUB_DOMAIN: "hub.example" }, {}, () => {});
    expect(opts.aliasDomains).toEqual(["old.example"]);
    expect(opts.hubDomain).toBe("hub.example");
    expect(webOptionsFromEnv({ PUBLIC_URL: "https://new.example" }, {}, () => {}).aliasDomains).toBeUndefined();
  });
});

describe("a server with an older address and a hub", () => {
  let web: WebApp;
  let server: Server;
  let base = "";
  let port = "";
  const user = new Browser();
  const OLD = "old.example";
  const HUB = "hub.example";
  const old = () => `http://${OLD}:${port}`;

  beforeAll(async () => {
    server = createServer();
    await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
    port = String((server.address() as AddressInfo).port);
    base = `http://127.0.0.1:${port}`;
    setBase(base);
    web = await createWebApp({ publicUrl: new URL(base), aliasDomains: [OLD], hubDomain: HUB, host: "127.0.0.1", port: 0, dataDir: ":memory:", operator: OPERATOR, log: () => {} });
    server.on("request", web.app);
    // The first person who signs up becomes the administrator.
    expect((await user.signup("owner@example.com", "correct horse battery")).status).toBe(303);
  });

  afterAll(async () => {
    await new Promise<void>((r) => server.close(() => r()));
    await web.close();
  });

  it("sends pages on the older address to the main one", async () => {
    for (const path of ["/", "/login?next=%2Faccount", "/account", "/admin", "/oauth/consent?request=x"]) {
      const res = await requestAs(OLD, path);
      // Temporary and not cached, so the move can be undone.
      expect(res.status, path).toBe(307);
      expect(res.headers["cache-control"], path).toBe("no-store");
      expect(res.headers.location, path).toBe(`${base}${path}`);
    }
    // A path that starts with two slashes stays on the main address.
    expect((await requestAs(OLD, "//evil.example/x")).headers.location).toBe(`${base}//evil.example/x`);
  });

  it("answers discovery on the older address with that address", async () => {
    const prm = (await requestAs(OLD, "/.well-known/oauth-protected-resource/mcp")).json();
    expect(prm.resource).toBe(`${old()}/mcp`);
    expect(prm.authorization_servers).toEqual([old()]);
    const as = (await requestAs(OLD, "/.well-known/oauth-authorization-server")).json();
    expect(as.issuer).toBe(old());
    expect(as.token_endpoint).toBe(`${old()}/token`);
    expect(as.authorization_endpoint).toBe(`${old()}/authorize`);
    // The main address is unchanged.
    const main = (await requestAs("127.0.0.1", "/.well-known/oauth-protected-resource/mcp")).json();
    expect(main.resource).toBe(`${base}/mcp`);
    // A 401 on the older address points to its own discovery document.
    const unauth = await requestAs(OLD, "/mcp", { method: "POST", headers: { "content-type": "application/json", accept: "application/json, text/event-stream" }, body: "{}" });
    expect(unauth.status).toBe(401);
    expect(String(unauth.headers["www-authenticate"])).toContain(`resource_metadata="${old()}/.well-known/oauth-protected-resource/mcp"`);
    // The MCP endpoint answers there with a trailing slash or in capitals too, like on the main address.
    for (const path of ["/mcp/", "/MCP"]) {
      const res = await requestAs(OLD, path, { method: "POST", headers: { "content-type": "application/json", accept: "application/json, text/event-stream" }, body: "{}" });
      expect(res.status, path).toBe(401);
    }
    // Icons are there too (VS Code only shows icons from the MCP address's own host).
    expect((await requestAs(OLD, "/icon-48.png")).status).toBe(200);
  });

  it("connects an app through the older address, with tokens that only work there", async () => {
    const reg = await requestAs(OLD, "/register", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ client_name: "Claude", redirect_uris: ["https://claude.ai/api/mcp/auth_callback"], token_endpoint_auth_method: "none" }),
    });
    expect(reg.status).toBe(201);
    const clientId = reg.json().client_id as string;
    const verifier = "v".repeat(64);
    const challenge = Buffer.from(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(verifier))).toString("base64url");
    const query = new URLSearchParams({ client_id: clientId, redirect_uri: "https://claude.ai/api/mcp/auth_callback", response_type: "code", code_challenge: challenge, code_challenge_method: "S256", state: "st", resource: `${old()}/mcp` });
    const authorize = await requestAs(OLD, `/authorize?${query}`);
    expect(authorize.status).toBe(302);
    // People answer on the main address, where they are signed in.
    const consent = String(authorize.headers.location);
    expect(consent).toMatch(new RegExp(`^${base.replace(/[.]/g, "\\.")}/oauth/consent\\?request=`));
    const page = await user.page(consent);
    const request = page.html.match(/name="request" value="([^"]+)"/)![1]!;
    const allowed = await user.post("/oauth/consent", { _csrf: page.csrf, request, decision: "allow" });
    const answer = new URL(allowed.headers.get("location")!);
    // The answer names the issuer the app knows: the older address (RFC 9207).
    expect(answer.searchParams.get("iss")).toBe(old());
    const token = await requestAs(OLD, "/token", {
      method: "POST",
      headers: { "content-type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({ grant_type: "authorization_code", code: answer.searchParams.get("code")!, code_verifier: verifier, client_id: clientId, redirect_uri: "https://claude.ai/api/mcp/auth_callback", resource: `${old()}/mcp` }).toString(),
    });
    expect(token.status).toBe(200);
    const access = token.json().access_token as string;
    const init = JSON.stringify({ jsonrpc: "2.0", id: 1, method: "initialize", params: { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "t", version: "1" } } });
    const headers = { authorization: `Bearer ${access}`, "content-type": "application/json", accept: "application/json, text/event-stream" };
    const ok = await requestAs(OLD, "/mcp", { method: "POST", headers, body: init });
    expect(ok.status).toBe(200);
    // The answer is an SSE stream.
    const [initialized] = (await messagesOf(new Response(ok.text, { headers: { "content-type": String(ok.headers["content-type"]) } }))) as Array<{ result: { serverInfo: { websiteUrl: string; icons: { src: string }[] } } }>;
    const info = initialized!.result.serverInfo;
    expect(info.websiteUrl).toBe(`${old()}/`);
    expect(info.icons[0].src).toBe(`${old()}/icon-48.png`);
    // The same token on the main address: refused (it was issued for the older address).
    const wrong = await requestAs("127.0.0.1", "/mcp", { method: "POST", headers, body: init });
    expect(wrong.status).toBe(401);
  });

  it("uses the address of the request when the app sends no resource", async () => {
    const reg = await requestAs(OLD, "/register", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ client_name: "Claude", redirect_uris: ["https://claude.ai/api/mcp/auth_callback"], token_endpoint_auth_method: "none" }),
    });
    const query = new URLSearchParams({ client_id: reg.json().client_id, redirect_uri: "https://claude.ai/api/mcp/auth_callback", response_type: "code", code_challenge: "x".repeat(43), code_challenge_method: "S256" });
    const consent = String((await requestAs(OLD, `/authorize?${query}`)).headers.location);
    const page = await user.page(consent);
    const request = page.html.match(/name="request" value="([^"]+)"/)![1]!;
    const answer = new URL((await user.post("/oauth/consent", { _csrf: page.csrf, request, decision: "allow" })).headers.get("location")!);
    expect(answer.searchParams.get("iss")).toBe(old());
  });

  it("names the issuer of the address the app called, whichever resource it asks for", async () => {
    const register = async (host: string) =>
      (
        await requestAs(host, "/register", {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ client_name: "Claude", redirect_uris: ["https://claude.ai/api/mcp/auth_callback"], token_endpoint_auth_method: "none" }),
        })
      ).json().client_id as string;
    const answer = async (host: string, resource: string) => {
      const query = new URLSearchParams({ client_id: await register(host), redirect_uri: "https://claude.ai/api/mcp/auth_callback", response_type: "code", code_challenge: "x".repeat(43), code_challenge_method: "S256", resource });
      const location = String((await requestAs(host, `/authorize?${query}`)).headers.location);
      const page = await user.page(location.startsWith("http") ? location : `${base}${location}`);
      const request = page.html.match(/name="request" value="([^"]+)"/)![1]!;
      return new URL((await user.post("/oauth/consent", { _csrf: page.csrf, request, decision: "allow" })).headers.get("location")!).searchParams.get("iss");
    };
    expect(await answer(OLD, `${base}/mcp`)).toBe(old());
    expect(await answer("127.0.0.1", `${old()}/mcp`)).toBe(base);
  });

  it("lists every address in security.txt and on the admin page", async () => {
    const txt = (await requestAs(OLD, "/.well-known/security.txt")).text;
    expect(txt).toContain(`Canonical: ${base}/.well-known/security.txt`);
    expect(txt).toContain(`Canonical: ${old()}/.well-known/security.txt`);
    expect(txt).toContain(`Canonical: http://${HUB}:${port}/.well-known/security.txt`);
    const admin = (await user.page("/admin")).html;
    expect(admin).toContain(`<code>${old()}/mcp</code>`);
    expect(admin).toContain(`href="http://${HUB}:${port}/"`);
  });

  it("shows the hub page at its own address, with nothing of the service behind it", async () => {
    const page = await requestAs(HUB, "/", { headers: { accept: "text/html" } });
    expect(page.status).toBe(200);
    expect(page.text).toContain("<h1>MCP servers</h1>");
    // MCP for Suunto, this service, first: the main address.
    expect(page.text).toContain(`<code id="mcp-suunto">${base}/mcp</code>`);
    expect(page.text).toContain(`<a class="button" href="${base}/">Learn more and connect</a>`);
    expect(page.text).toContain('<img src="/suunto.svg"');
    expect(page.text).toContain("to your Suunto workouts, sleep, recovery and routes");
    // MCP for iCloud, a separate project with its own address, after it.
    expect(page.text).toContain("<h2>MCP for iCloud</h2>");
    expect(page.text).toContain('<code id="mcp-icloud">https://icloud.mcp.visin.ch/mcp</code>');
    expect(page.text).toContain('data-copy="mcp-icloud"');
    expect(page.text).toContain('<a class="button" href="https://icloud.mcp.visin.ch/">Learn more and connect</a>');
    expect(page.text).toContain('<img src="/icloud.svg"');
    expect(page.text).toContain("to your iCloud Mail and Calendar");
    expect(page.text.indexOf('id="mcp-suunto"')).toBeLessThan(page.text.indexOf('id="mcp-icloud"'));
    // MCP for PADI, after MCP for iCloud.
    expect(page.text).toContain("<h2>MCP for PADI</h2>");
    expect(page.text).toContain('<code id="mcp-padi">https://padi.mcp.visin.ch/mcp</code>');
    expect(page.text).toContain('data-copy="mcp-padi"');
    expect(page.text).toContain('<a class="button" href="https://padi.mcp.visin.ch/">Learn more and connect</a>');
    expect(page.text).toContain('<img src="/padi.svg"');
    expect(page.text).toContain("not affiliated with PADI");
    expect(page.text.indexOf('id="mcp-icloud"')).toBeLessThan(page.text.indexOf('id="mcp-padi"'));
    // MCP for Telegram, the newest, after MCP for PADI.
    expect(page.text).toContain("<h2>MCP for Telegram</h2>");
    expect(page.text).toContain('<code id="mcp-telegram">https://telegram.mcp.visin.ch/mcp</code>');
    expect(page.text).toContain('data-copy="mcp-telegram"');
    expect(page.text).toContain('<a class="button" href="https://telegram.mcp.visin.ch/">Learn more and connect</a>');
    expect(page.text).toContain('<img src="/telegram.svg"');
    expect(page.text).toContain("not made by Telegram");
    expect(page.text.indexOf('id="mcp-padi"')).toBeLessThan(page.text.indexOf('id="mcp-telegram"'));
    expect(page.text).toContain(`<span class="brand-name"><b>hub</b>.example</span>`);
    expect(page.text).toMatch(/<title>MCP servers by Marco Visin · hub\.example<\/title>/);
    expect(page.text).toContain('<meta property="og:site_name" content="hub.example">');
    expect(page.text).not.toContain('href="/login"');
    expect(page.text).not.toContain('href="/privacy"');
    expect(page.headers["content-security-policy"]).toContain("default-src 'self'");
    expect(page.headers["set-cookie"]).toBeUndefined();
    // In another language, with only the language cookie.
    const it = await requestAs(HUB, "/?lang=it", { headers: { accept: "text/html" } });
    expect(it.text).toContain('<html lang="it">');
    expect(String(it.headers["set-cookie"])).toMatch(/^sum_lang=it;/);
    // Its own mark, the logos of the other servers, the stylesheet; nothing else.
    expect((await requestAs(HUB, "/favicon.svg")).text).toContain("<title>MCP servers</title>");
    expect((await requestAs(HUB, "/suunto.svg")).text).toContain("<title>MCP for Suunto</title>");
    const icloudLogo = await requestAs(HUB, "/icloud.svg");
    expect(icloudLogo.text).toContain("<title>MCP for iCloud</title>");
    expect(icloudLogo.headers["content-type"]).toMatch(/^image\/svg\+xml/);
    expect(icloudLogo.headers["content-security-policy"]).toContain("sandbox");
    const padiLogo = await requestAs(HUB, "/padi.svg");
    expect(padiLogo.text).toContain("<title>MCP for PADI</title>");
    expect(padiLogo.headers["content-type"]).toMatch(/^image\/svg\+xml/);
    expect(padiLogo.headers["content-security-policy"]).toContain("sandbox");
    const telegramLogo = await requestAs(HUB, "/telegram.svg");
    expect(telegramLogo.text).toContain("<title>MCP for Telegram</title>");
    expect(telegramLogo.headers["content-type"]).toMatch(/^image\/svg\+xml/);
    expect(telegramLogo.headers["content-security-policy"]).toContain("sandbox");
    // The MCP Registry's proof for the namespace ch.visin.mcp/*: plain text, only on the hub.
    const proof = await requestAs(HUB, "/.well-known/mcp-registry-auth");
    expect(proof.status).toBe(200);
    expect(proof.headers["content-type"]).toMatch(/^text\/plain/);
    expect(proof.text).toMatch(/^v=MCPv1; k=ed25519; p=[A-Za-z0-9+/]{43}=\n$/);
    expect((await requestAs("padi.mcp.visin.ch", "/.well-known/mcp-registry-auth")).text).not.toContain("v=MCPv1");
    // The PADI service lives elsewhere: the hub does not answer its pages.
    expect((await requestAs("padi.mcp.visin.ch", "/padi.svg")).text).not.toContain("<title>MCP for PADI</title>");
    expect((await requestAs(HUB, "/static/app.css")).status).toBe(200);
    for (const path of ["/login", "/account", "/mcp", "/.well-known/oauth-authorization-server", "/register", "/admin"]) {
      expect((await requestAs(HUB, path)).status, path).toBe(404);
    }
  });
});

describe("a server with one address", () => {
  it("starts with a warning when the main address is also listed as another address", async () => {
    const logs: string[] = [];
    const app = await createWebApp({ publicUrl: new URL("https://new.example"), aliasDomains: ["new.example"], host: "127.0.0.1", port: 0, dataDir: ":memory:", operator: OPERATOR, log: (m) => logs.push(m) });
    expect(app.ctx.sites.aliases).toEqual([]);
    expect(logs.some((m) => m.startsWith("warning: ALIAS_DOMAINS: new.example"))).toBe(true);
    await app.close();
  });
});
