/**
 * The hub: a page at its own address (HUB_DOMAIN, for example mcp.visin.ch) that lists the MCP
 * servers of this operator, each with its own address (MCP for Suunto at suunto.mcp.visin.ch;
 * MCP for iCloud at icloud.mcp.visin.ch, MCP for PADI at padi.mcp.visin.ch and MCP for Telegram
 * at telegram.mcp.visin.ch, separate projects listed in hub-servers.ts).
 *
 * It is served by this server only so that it needs no deployment of its own. It shares nothing
 * with the Suunto service but the stylesheet: no sign-in, no account, no cookie except the
 * language chosen in its language menu. Any other path answers "not found".
 */

import express, { type RequestHandler, type Router } from "express";
import { APP_CSS, APP_JS } from "./assets.js";
import { LOGO_SVG } from "./brand-assets.js";
import type { WebContext } from "./context.js";
import { html, layout, type SafeHtml } from "./html.js";
import { MCP_REGISTRY_AUTH, OTHER_SERVERS } from "./hub-servers.js";
import { LOCALES, t, type Locale } from "./i18n/index.js";
import { securityHeaders } from "./session.js";
import { securityTxt } from "./security-txt.js";

/** The hub's mark: the colors of the MCP for Suunto logo, with servers linked to a center. */
export const HUB_MARK_SVG = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 512 512">
<title>MCP servers</title>
<defs><linearGradient id="bg" x1="96" y1="0" x2="416" y2="512" gradientUnits="userSpaceOnUse"><stop offset="0" stop-color="#ffab45"/><stop offset=".5" stop-color="#f2602c"/><stop offset="1" stop-color="#b8243a"/></linearGradient></defs>
<rect width="512" height="512" rx="114" fill="url(#bg)"/>
<g stroke="#fff" stroke-width="28" stroke-linecap="round" fill="none"><path d="M256 256L256 132M256 256L148 318M256 256L364 318"/></g>
<g fill="#fff"><circle cx="256" cy="256" r="46"/><circle cx="256" cy="118" r="40"/><circle cx="136" cy="326" r="40"/><circle cx="376" cy="326" r="40"/></g>
</svg>
`;

const CACHE = "public, max-age=86400";

function sendAsset(type: string, body: string, cache = CACHE): RequestHandler {
  return (_req, res) => {
    res.setHeader("cache-control", cache);
    res.setHeader("x-content-type-options", "nosniff");
    if (type.startsWith("image/svg")) res.setHeader("content-security-policy", "default-src 'none'; style-src 'unsafe-inline'; sandbox");
    res.type(type).send(body);
  };
}

/** The hub's pages. `locale` is the same language middleware as the rest of the site. */
export function hubRoutes(ctx: WebContext, locale: RequestHandler): Router {
  const r = express.Router();
  const hub = ctx.sites.hub!;
  const suunto = ctx.sites.main;
  r.get("/healthz", (_req, res) => void res.json({ status: "ok" }));
  r.get("/favicon.svg", sendAsset("image/svg+xml", HUB_MARK_SVG));
  r.get("/suunto.svg", sendAsset("image/svg+xml", LOGO_SVG));
  for (const server of OTHER_SERVERS) r.get(`/${server.id}.svg`, sendAsset("image/svg+xml", server.logoSvg));
  r.get("/static/app.css", sendAsset("css", APP_CSS, "public, max-age=3600"));
  r.get("/static/app.js", sendAsset("js", APP_JS, "public, max-age=3600"));
  r.get("/.well-known/security.txt", sendAsset("text/plain; charset=utf-8", securityTxt(ctx.sites)));
  // The MCP Registry's proof that this domain may publish under ch.visin.mcp/* (see hub-servers.ts).
  r.get("/.well-known/mcp-registry-auth", sendAsset("text/plain; charset=utf-8", `${MCP_REGISTRY_AUTH}\n`, "public, max-age=300"));
  r.use(locale, securityHeaders());

  const languages = () => Object.fromEntries(LOCALES.map((l) => [l, `/?lang=${l}`])) as Record<Locale, string>;
  const send = (res: express.Response, status: number, title: string, body: SafeHtml, description?: string) =>
    res
      .status(status)
      .type("html")
      .send(layout({ title, hub: hub.hostname, languages: languages(), ...(description ? { description } : {}) }, body));

  r.get("/", (_req, res) => {
    send(
      res,
      200,
      t("hub.title"),
      html`<div class="page-title"><h1>${t("hub.heading")}</h1><p>${t("hub.intro")}</p></div>
        <div class="card hub-server">
          <div class="hub-server-head">
            <img src="/suunto.svg" width="64" height="64" alt="">
            <div><h2>${t("common.appName")}</h2><p class="muted">${t("common.footer.about")}</p></div>
          </div>
          <p class="hub-label">${t("hub.mcpAddress")}</p>
          <div class="copy"><code id="mcp-suunto">${suunto.mcpUrl.href}</code><button type="button" class="secondary small" data-copy="mcp-suunto">${t("common.copy")}</button></div>
          <div class="actions"><a class="button" href="${suunto.publicUrl.href}">${t("hub.open")}</a></div>
        </div>
        ${OTHER_SERVERS.map(
          (s) => html`<div class="card hub-server">
          <div class="hub-server-head">
            <img src="/${s.id}.svg" width="64" height="64" alt="">
            <div><h2>${s.name}</h2><p class="muted">${t(s.aboutKey)}</p></div>
          </div>
          <p class="hub-label">${t("hub.mcpAddress")}</p>
          <div class="copy"><code id="mcp-${s.id}">${s.mcpUrl.href}</code><button type="button" class="secondary small" data-copy="mcp-${s.id}">${t("common.copy")}</button></div>
          <div class="actions"><a class="button" href="${s.publicUrl.href}">${t("hub.open")}</a></div>
        </div>`,
        )}
        <p class="muted center">${t("hub.more")}</p>`,
      t("hub.description"),
    );
  });

  r.use((_req, res) => {
    send(
      res,
      404,
      t("common.error.notFoundTitle"),
      html`<div class="sheet"><div class="sheet-head"><h1>${t("common.error.notFoundTitle")}</h1><p>${t("common.error.notFoundText")}</p></div><div class="center"><a class="button" href="/">${t("hub.home")}</a></div></div>`,
    );
  });
  return r;
}
