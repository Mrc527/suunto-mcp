/**
 * The authenticated MCP endpoint. Each request runs with the Suunto connection of the user the
 * access token belongs to.
 */

import express, { type NextFunction, type Request, type Response, type Router } from "express";
import { requireBearerAuth } from "@modelcontextprotocol/express";
import type { AuthInfo, Icon, McpServer } from "@modelcontextprotocol/server";
import { DEMO_NOTICE, DemoActivityStore } from "../demo/index.js";
import { createNodeMcpHandler } from "../mcp-transport.js";
import { createMcpServer, createServices } from "../server.js";
import { redactForLog, UserFacingError } from "../util/errors.js";
import { buildSetupConfig } from "./accounts.js";
import { mcpIcons } from "./brand.js";
import { connectingClient } from "./mcp-analytics.js";
import type { WebContext } from "./context.js";
import { identifyApp } from "./known-apps.js";
import { rateLimit } from "express-rate-limit";
import { SCOPE } from "./oauth.js";
import { issuerOf } from "./routes-oauth.js";
import type { Site } from "./sites.js";
import type { Store, User } from "./store.js";

/**
 * A placeholder demo store for the setup server (never read: every call is stopped first). Built
 * on first use, because building sample data takes a moment.
 */
let setupStore: DemoActivityStore | undefined;

/** Why a user's tool calls cannot reach Suunto. */
type SetupProblem = { kind: "not_connected" } | { kind: "not_configured" } | { kind: "unusable"; detail: string };

/** The answer of every tool call while the problem lasts. */
export function setupMessage(ctx: WebContext, user: User, problem: SetupProblem): string {
  const accountUrl = `${issuerOf(ctx.publicUrl)}/account`;
  switch (problem.kind) {
    case "not_configured":
      return "The administrator of this server has not set up the Suunto connection yet, so Suunto data cannot be read. Try again later, or ask the administrator of this server.";
    case "unusable":
      return `The Suunto connection saved for ${user.email} cannot be used: ${problem.detail} Connect Suunto again at ${accountUrl}.`;
    default:
      return `Suunto is not connected yet for ${user.email}. Connect your Suunto account first at ${accountUrl}, then try again.`;
  }
}

/** Told to the AI app of a user whose time zone and units are not known yet. */
export function notKnownYet(timeZone: string): string {
  return `The user's time zone and units are not known until Suunto is connected: ${timeZone} and metric units above are only this server's defaults, so do not rely on them.`;
}

/**
 * Server for users who cannot use Suunto yet: not connected, the operator's app keys are missing,
 * or the stored connection cannot be read. It offers the same tools as a connected account,
 * because AI apps cache the tool list, but every call answers with what to do. It uses the
 * user's saved time zone and units when they can be read; otherwise the AI app is told that they
 * are not known yet (never a made-up value).
 */
function setupServer(ctx: WebContext, site: Site, user: User, clientIp: unknown, caller: () => string | undefined, problem: SetupProblem): McpServer {
  const message = setupMessage(ctx, user, problem);
  const stored = problem.kind === "unusable" ? undefined : ctx.store.getSuuntoSettings(user.id);
  // Nothing is ever read from the placeholder store: the guard below stops every call before it runs.
  const config = buildSetupConfig(ctx.store.getSettings(), stored);
  setupStore ??= new DemoActivityStore();
  const services = createServices(config, { demo: setupStore });
  return createMcpServer(config, services, ctx.log, {
    ...branding(site),
    beforeToolCall: () => {
      throw new UserFacingError(message);
    },
    onToolCall: (tool, ok, ms) => ctx.mcpAnalytics?.toolCall(user, tool, ok, ms, clientIp),
    caller,
    extraInstructions: stored ? message : `${message}\n${notKnownYet(config.timeZone)}`,
  });
}

/**
 * The app behind a connection, for log lines about failed calls: a recognized app by name, else
 * the name it gave itself (quoted, marked as not verified, cut after 60 characters), else its
 * host, cut after 253: a client metadata document can give a host of any length, and the log
 * is slow on those.
 */
export function callerName(store: Pick<Store, "clientInfo">, clientId: string | undefined): string | undefined {
  if (!clientId) return undefined;
  const info = store.clientInfo([clientId]).get(clientId);
  if (!info) return undefined;
  const app = identifyApp(info);
  const short = (text: string) => [...text].slice(0, 60).join("");
  if (app.known) return app.known;
  if (app.name) return `${JSON.stringify(short(app.name))}, not verified`;
  // A DNS host has at most 253 characters; a client metadata document can give a longer one.
  return app.host && app.host.length > 253 ? `${app.host.slice(0, 253)}...` : app.host;
}

/** Icons from the host the app called (VS Code only takes icons from the MCP address's own host). */
function branding(site: Site): { icons: Icon[]; websiteUrl: string } {
  return { icons: mcpIcons(site.issuer), websiteUrl: `${site.issuer}/` };
}

function cors(req: Request, res: Response, next: () => void): void {
  // Bearer tokens (no cookies) authenticate this endpoint, so any origin may call it.
  res.setHeader("access-control-allow-origin", "*");
  res.setHeader("access-control-allow-methods", "POST, GET, DELETE, OPTIONS");
  // 2026-07-28 requests mirror their method and name into Mcp-Method and Mcp-Name.
  res.setHeader("access-control-allow-headers", "authorization, content-type, mcp-protocol-version, mcp-method, mcp-name, mcp-session-id, last-event-id");
  res.setHeader("access-control-expose-headers", "www-authenticate, mcp-session-id");
  if (req.method === "OPTIONS") {
    res.status(204).end();
    return;
  }
  next();
}

/** The request the SDK hands the factory, as far as the site of the request is concerned. */
type RequestInfo = { headers: { get(name: string): string | null } };

/** The address the request was sent to, from the request the SDK hands the factory. */
function siteOf(ctx: WebContext, requestInfo: RequestInfo | undefined): Site {
  const host = (requestInfo?.headers.get("host") ?? "").toLowerCase().replace(/:\d{1,5}$/, "").replace(/\.$/, "");
  return ctx.sites.forRequest({ hostname: host } as Request);
}

/** The MCP server for the account an access token belongs to, with that account's settings. */
function serverFor(ctx: WebContext, auth: AuthInfo | undefined, requestInfo: RequestInfo | undefined): McpServer {
  const site = siteOf(ctx, requestInfo);
  const user = auth ? ctx.store.getUser(String(auth.extra?.userId ?? "")) : undefined;
  // The route answered 401 for these already; the account was disabled in between.
  if (!auth || !user || user.disabled) throw new Error("Account not active");
  // The app is looked up once per request: identifyApp reads every address the client returns to.
  let app: { name: string | undefined } | undefined;
  const caller = () => (app ??= { name: callerName(ctx.store, auth.clientId) }).name;
  try {
    // "Needs reconnect" does not block tool calls: Suunto has refused refresh tokens by mistake
    // during outages. The user's Suunto session decides (it tries again after a cool-down) and
    // answers "Your Suunto connection expired. Connect Suunto again at <url>/account."
    const userCtx = ctx.pool.get(user);
    if (!userCtx) return withEvents(ctx, setupServer(ctx, site, user, auth.extra?.clientIp, caller, ctx.suuntoKeys ? { kind: "not_connected" } : { kind: "not_configured" }), user, auth);
    const accountUrl = `${issuerOf(ctx.publicUrl)}/account`;
    const server = createMcpServer(userCtx.config, userCtx.services, ctx.log, {
      ...branding(site),
      // A shutdown waits a moment for running tool calls (a token refresh saves its tokens).
      beforeToolCall: () => ctx.pool.begin(),
      caller,
      onToolCall: (tool, ok, ms) => {
        try {
          ctx.live.publish(user.id, ctx.store.logActivity(user.id, tool, ok, ms, auth.clientId));
        } catch {
          // Activity logging must never break a tool call.
        }
        ctx.mcpAnalytics?.toolCall(user, tool, ok, ms, auth.extra?.clientIp);
      },
      extraInstructions: user.demo
        ? `${DEMO_NOTICE}\nAccount settings (read-only switch) are managed at ${accountUrl}.`
        : `Account settings (Suunto connection, units, time zone, read-only) are managed at ${accountUrl}.` +
          (user.suuntoNeedsReconnect ? `\nSuunto refused the stored sign-in of this account: if tool calls fail, ask the user to connect Suunto again at ${accountUrl}.` : ""),
      ...(user.demo ? { accountInfo: { demo_account: DEMO_NOTICE } } : {}),
    });
    return withEvents(ctx, server, user, auth);
  } catch (error) {
    return withEvents(ctx, setupServer(ctx, site, user, auth.extra?.clientIp, caller, { kind: "unusable", detail: (error as Error).message }), user, auth);
  }
}

/**
 * MCP Events, when the operator turned them on, for real accounts (demo accounts have no Suunto
 * to tell them about new workouts). Also while Suunto is not connected: AI apps keep the
 * capabilities they saw, and events start once it is.
 */
function withEvents(ctx: WebContext, server: McpServer, user: User, auth: AuthInfo): McpServer {
  const family = auth.extra?.tokenFamily;
  if (!ctx.events || user.demo || typeof family !== "string") return server;
  ctx.events.install(server, user, { tokenFamily: family, ...(auth.clientId ? { clientId: auth.clientId } : {}) }, (method, ok, ms) => {
    try {
      ctx.live.publish(user.id, ctx.store.logActivity(user.id, method, ok, ms, auth.clientId));
    } catch {
      // Activity logging must never break an answer.
    }
  });
  return server;
}

/** JSON-RPC messages accepted in one batch. */
const MAX_BATCH = 20;

/**
 * Some apps send a tools/call with "arguments": null, or with the arguments as JSON text. The SDK
 * refuses both before any tool runs, with a protocol error (-32602) that is neither counted nor
 * logged. null means no arguments, and a JSON text that holds an object is read as that object.
 * Everything else is left to the SDK.
 */
function readToolArguments(body: unknown): void {
  for (const message of Array.isArray(body) ? body : [body]) {
    if (!message || typeof message !== "object" || (message as { method?: unknown }).method !== "tools/call") continue;
    const params = (message as { params?: unknown }).params;
    if (!params || typeof params !== "object") continue;
    const call = params as { arguments?: unknown };
    if (call.arguments === null) {
      delete call.arguments;
    } else if (typeof call.arguments === "string") {
      try {
        const parsed: unknown = JSON.parse(call.arguments);
        if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) call.arguments = parsed;
      } catch {
        // Not JSON: the SDK answers.
      }
    }
  }
}

export function mcpRoutes(ctx: WebContext): Router {
  const r = express.Router();
  // One check per address: a token is accepted only on the address it was issued for (RFC 8707),
  // and the 401 points to that address's own discovery document.
  const bearers = new Map(
    ctx.sites.all().map((site) => [
      site,
      requireBearerAuth({
        verifier: ctx.provider,
        resourceMetadataUrl: `${site.issuer}/.well-known/oauth-protected-resource/mcp`,
        expectedResource: site.mcpUrl,
        requiredScopes: [SCOPE],
      }),
    ]),
  );
  const bearer = (req: Request, res: Response, next: NextFunction) => bearers.get(ctx.sites.forRequest(req))!(req, res, next);
  // Claude calls from a few shared IP ranges, so limit per user rather than per IP.
  const perUser = rateLimit({
    windowMs: 60_000,
    limit: 300,
    standardHeaders: true,
    legacyHeaders: false,
    keyGenerator: (req: Request & { auth?: AuthInfo }) => `user:${String(req.auth?.extra?.userId ?? "")}`,
    message: { jsonrpc: "2.0", error: { code: -32000, message: "Too many requests, slow down" }, id: null },
  });

  r.use("/mcp", cors);
  // The SDK builds a server per request, for the account of the token that requireBearerAuth checked.
  const mcp = createNodeMcpHandler(({ authInfo, requestInfo }) => serverFor(ctx, authInfo, requestInfo), ctx.log);

  // Parsing here lets the batch size be checked. 8 MB: a GPX file of up to 5 MB (suunto_import_route)
  // must fit after JSON escaping.
  const json = express.json({ limit: "8mb" });

  r.post("/mcp", bearer, perUser, json, async (req: Request & { auth?: AuthInfo }, res: Response) => {
    // The rate limit counts requests; a JSON-RPC batch could hide many tool calls in one.
    // MCP clients send single messages (current protocol versions have no batches).
    if (Array.isArray(req.body) && req.body.length > MAX_BATCH) {
      res.status(400).json({ jsonrpc: "2.0", error: { code: -32600, message: `At most ${MAX_BATCH} messages per request` }, id: null });
      return;
    }
    // The server factory gets only the token's data: hand it the address as TRUST_PROXY reads it.
    if (ctx.mcpAnalytics) req.auth = { ...req.auth!, extra: { ...req.auth!.extra, clientIp: req.ip } };
    const auth = req.auth!;
    const userId = String(auth.extra?.userId ?? "");
    const user = ctx.store.getUser(userId);
    if (!user || user.disabled) {
      res.status(401).json({ jsonrpc: "2.0", error: { code: -32001, message: "Account not active" }, id: null });
      return;
    }
    readToolArguments(req.body);
    try {
      await mcp.post(req, res, req.body);
      const client = res.statusCode < 400 ? connectingClient(req.body) : undefined;
      if (client) ctx.mcpAnalytics?.connect(user, client.name, req.ip);
    } catch (error) {
      ctx.log(`MCP request failed: ${redactForLog((error as Error).message, [])}`);
      if (!res.headersSent) res.status(500).json({ jsonrpc: "2.0", error: { code: -32603, message: "Internal error" }, id: null });
    }
  });

  // Stateless server: no SSE stream to open and no session to delete. Unauthenticated requests
  // still get the 401 with discovery information.
  const notAllowed = (_req: Request, res: Response) => {
    res.setHeader("allow", "POST");
    res.status(405).json({ jsonrpc: "2.0", error: { code: -32000, message: "Method not allowed" }, id: null });
  };
  r.get("/mcp", bearer, notAllowed);
  r.delete("/mcp", bearer, notAllowed);
  return r;
}
