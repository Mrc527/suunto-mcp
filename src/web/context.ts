import type { Request, Response } from "express";
import type { DemoRegistry } from "../demo/index.js";
import type { SuuntoEndpoints } from "../suunto/endpoints.js";
import type { SuuntoAppKeys } from "../suunto/oauth.js";
import type { ServicePool } from "./accounts.js";
import { allowTracker, matomoUserId } from "./analytics.js";
import { layout, type LayoutOptions, type SafeHtml } from "./html.js";
import { LOCALES, t, type Locale, type MessageKey } from "./i18n/index.js";
import type { ActivityHub } from "./live.js";
import type { McpEvents } from "./events.js";
import type { McpAnalytics } from "./mcp-analytics.js";
import type { OAuthProvider } from "./oauth.js";
import type { RequestNotices } from "./request-notices.js";
import type { Sites } from "./sites.js";
import { locals, safeNext, setCookie, type Cookies } from "./session.js";
import type { Store } from "./store.js";

export interface WebContext {
  store: Store;
  provider: OAuthProvider;
  pool: ServicePool;
  /** Matomo events of the MCP endpoint (none unless MATOMO_TRACK_MCP is on). */
  mcpAnalytics?: McpAnalytics;
  /** MCP Events (none unless SUUNTO_WEBHOOK_SECRET is set). */
  events?: McpEvents;
  /** The in-memory stores of the demo accounts and their daily reset. */
  demo: DemoRegistry;
  /** E-mails to administrators about new access requests. */
  notices: RequestNotices;
  live: ActivityHub;
  cookies: Cookies;
  /** The main address (sites.main): where pages live and what is shown everywhere. */
  publicUrl: URL;
  mcpUrl: URL;
  /** Every address this server answers on, and the hub (sites.ts). */
  sites: Sites;
  /** The operator's Suunto host overrides (SUUNTO_OAUTH_URL, SUUNTO_API_URL; tests only). Never secrets. */
  operator: Record<string, string>;
  /** The operator's Suunto app keys. Not set: nobody can connect Suunto yet (demo accounts work). */
  suuntoKeys?: SuuntoAppKeys;
  /** Where Suunto sends the browser back after "Connect Suunto" (registered in the Suunto API Zone). */
  suuntoRedirectUri: string;
  /** The Suunto hosts (the operator's overrides applied). */
  suuntoEndpoints: SuuntoEndpoints;
  /** fetch for every request to Suunto (tests pass a mock; default: the global fetch). */
  suuntoFetch?: typeof fetch;
  version: string;
  platform: NodeJS.Platform;
  log: (m: string) => void;
}

/** Messages shown after redirects, referenced by a short code (no user-controlled text in URLs). */
export const FLASH: Record<string, { kind: "ok" | "error" | "info"; key: MessageKey }> = {
  saved: { kind: "ok", key: "common.flash.saved" },
  removed: { kind: "ok", key: "common.flash.removed" },
  revoked: { kind: "ok", key: "common.flash.revoked" },
  password: { kind: "ok", key: "common.flash.password" },
  passwordreset: { kind: "ok", key: "common.flash.passwordreset" },
  sessions: { kind: "ok", key: "common.flash.sessions" },
  settings: { kind: "ok", key: "common.flash.settings" },
  user: { kind: "ok", key: "common.flash.user" },
  rejected: { kind: "ok", key: "common.flash.rejected" },
  deleted: { kind: "ok", key: "common.flash.deleted" },
  welcome: { kind: "info", key: "common.flash.welcome" },
  // The user chose "Don't Allow" on the consent page of an AI app.
  appdenied: { kind: "info", key: "common.flash.denied" },
  csrf: { kind: "error", key: "common.flash.csrf" },
  lastadmin: { kind: "error", key: "common.flash.lastadmin" },
  demoreset: { kind: "ok", key: "admin.demo.flash.reset" },
  // "Connect Suunto" (the callback from Suunto's sign-in page).
  connected: { kind: "ok", key: "account.flash.connected" },
  checkfailed: { kind: "error", key: "account.flash.checkFailed" },
  denied: { kind: "info", key: "account.flash.denied" },
  connectfailed: { kind: "error", key: "account.flash.connectFailed" },
  stateexpired: { kind: "error", key: "account.flash.stateExpired" },
  notconfigured: { kind: "error", key: "account.flash.notConfigured" },
};

/** The redirect code of sign-out and account deletion with MATOMO_USER_ID on; it shows no message. */
export const SIGNED_OUT = "signedout";

/** `raw` when it is a pending consent page on this site (the only place to return to), else undefined. */
export function consentReturn(raw: string | undefined): string | undefined {
  return raw && /^\/oauth\/consent\?request=[A-Za-z0-9_-]+$/.test(raw) ? raw : undefined;
}

/** Where to go after connecting Suunto: only back to a pending consent page. */
export function returnTo(req: Request): string | undefined {
  return consentReturn((typeof req.body?.next === "string" ? req.body.next : undefined) ?? (typeof req.query.next === "string" ? req.query.next : undefined));
}

/**
 * The page a GET request asked for, as a path on this site and its query. The path never starts
 * with two slashes (or a slash and a backslash), which a browser would read as another site.
 */
function samePage(originalUrl: string): { path: string; query: URLSearchParams } {
  try {
    // "//host/x" would be read as an address on another host: collapse the leading slashes first.
    const target = new URL(originalUrl.replace(/^[/\\]+/, "/"), "http://x");
    // Dot segments ("/.//x") can still leave two slashes at the start.
    return { path: target.pathname.replace(/^[/\\]+/, "/"), query: target.searchParams };
  } catch {
    return { path: "/", query: new URLSearchParams() };
  }
}

/** The page a form's answer belongs to, keeping where the visitor goes next (sign-in for an AI app). */
function formPage(req: Request): { path: string; query: URLSearchParams } {
  const query = new URLSearchParams();
  const section = req.path.split("/")[1] ?? "";
  if (section === "login" || section === "signup") {
    // The same choice as the form's hidden field.
    const next = safeNext(req.query.next ?? req.body?.next);
    if (next !== "/account") query.set("next", next);
    return { path: `/${section}`, query };
  }
  if (section === "oauth" && req.path === "/oauth/consent") {
    // The consent page shown again (Allow without the box ticked): the same request.
    const request = typeof req.body?.request === "string" ? req.body.request : "";
    if (/^[A-Za-z0-9_-]{1,200}$/.test(request)) {
      query.set("request", request);
      return { path: "/oauth/consent", query };
    }
    return { path: "/", query };
  }
  if (section === "forgot-password") return { path: "/forgot-password", query };
  if (section === "reset-password") {
    // The token stays with the page in another language (it is a hidden form field).
    const token = typeof req.body?.token === "string" ? req.body.token : "";
    if (/^[A-Za-z0-9_-]{1,200}$/.test(token)) query.set("token", token);
    return { path: "/reset-password", query };
  }
  if (section === "account") {
    if (/^\/account\/(password|sessions|delete)\/?$/.test(req.path)) return { path: "/account/security", query };
    const back = returnTo(req);
    if (back) query.set("next", back);
    return { path: "/account", query };
  }
  return { path: section === "admin" ? "/admin" : "/", query };
}

/**
 * Where the language menu sends the visitor: the same page in the other language. Pages shown
 * after a form was sent (POST) link to the page the form is on.
 */
export function languageLinks(req: Request): Record<Locale, string> {
  const out = {} as Record<Locale, string>;
  const { path, query } = req.method === "GET" ? samePage(req.originalUrl) : formPage(req);
  // A message from the last redirect is not shown again.
  query.delete("m");
  for (const lang of LOCALES) {
    query.set("lang", lang);
    out[lang] = `${path}?${query}`;
  }
  return out;
}

export function page(
  req: Request,
  res: Response,
  opts: Omit<LayoutOptions, "user" | "csrf" | "flash" | "languages" | "analytics"> & {
    flash?: LayoutOptions["flash"];
    /**
     * Count this page in the web analytics under this fixed path (never the requested address).
     * Leave out for pages that show a code, token or password, or approve access.
     */
    track?: string;
  },
  body: SafeHtml,
  status = 200,
): void {
  const s = locals(res).session;
  const code = typeof req.query.m === "string" ? req.query.m : undefined;
  const coded = code && Object.hasOwn(FLASH, code) ? FLASH[code] : undefined;
  const flash = opts.flash ?? (coded ? { kind: coded.kind, text: t(coded.key) } : undefined);
  // Only the plain page: the answer to a form can show a new password or invite code, or echo input.
  const analytics = opts.track && req.method === "GET" && status === 200 ? locals(res).analytics : undefined;
  if (analytics) allowTracker(res, analytics.matomo);
  const userId = analytics?.matomo.userId && s ? matomoUserId(s.user) : undefined;
  // Only a page the browser shows: the live stream's EventSource also follows a redirect to the sign-in page.
  const shown = /\btext\/html\b/.test(req.get("accept") ?? "");
  const newVisit = analytics?.matomo.userId && !s && shown && (code === SIGNED_OUT || locals(res).sessionEnded);
  const clearEnded = locals(res).clearEnded;
  if (newVisit && clearEnded) setCookie(res, clearEnded);
  res
    .status(status)
    .type("html")
    .send(
      layout(
        {
          ...opts,
          ...(s
            ? {
                user: {
                  email: s.user.email,
                  isAdmin: s.user.isAdmin,
                  ...(locals(res).accessRequests ? { accessRequests: locals(res).accessRequests } : {}),
                },
                csrf: s.csrf,
              }
            : {}),
          ...(flash ? { flash } : {}),
          languages: languageLinks(req),
          ...(analytics
            ? {
                analytics: {
                  matomo: analytics.matomo,
                  pageUrl: `${analytics.siteUrl}${opts.track}`,
                  ...(userId ? { userId } : {}),
                  ...(newVisit ? { newVisit: true as const } : {}),
                },
              }
            : {}),
        },
        body,
      ),
    );
}

export function str(value: unknown, max = 2000): string {
  return typeof value === "string" ? value.slice(0, max) : "";
}

export function bool(value: unknown): boolean {
  return value === "on" || value === "true" || value === "1";
}
