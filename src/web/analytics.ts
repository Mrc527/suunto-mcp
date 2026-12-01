/**
 * Optional Matomo web analytics on the website pages. Off unless MATOMO_SITE_ID is set. The MCP
 * endpoint is counted separately (mcp-analytics.ts).
 *
 * Tracking is opt-in per page (`track` of page()): only pages that name a fixed path get the
 * script and the wider content security policy.
 */

import { createHash } from "node:crypto";
import type { Response } from "express";
import { envValue } from "../config.js";
import { ConfigError } from "../util/errors.js";
import { parseBool } from "../util/text.js";

export interface MatomoSettings {
  /** The tracker base URL, ending in a slash. */
  url: string;
  siteId: string;
  /** The tracker script and the endpoint of the hits, as file names under `url`. */
  js: string;
  php: string;
  /** MATOMO_TRACK_MCP: the server also reports the use of the MCP endpoint. */
  trackMcp?: true;
  /** MATOMO_TOKEN, a secret: only with it do the MCP events carry the caller's IP address. */
  token?: string;
  /** MATOMO_USER_ID: signed-in page views and MCP events carry the account's e-mail address as Matomo User ID. */
  userId?: true;
}

/** Matomo stores the User ID in a VARCHAR(200) and cuts it silently: cutting here keeps what is sent equal to what is stored. */
export const MAX_USER_ID_LENGTH = 200;

/**
 * The Matomo User ID of an account: its sign-in e-mail address, cut like Matomo's mb_substr. None
 * for a demo account, whose address everyone who tries the demo shares.
 */
export function matomoUserId(user: { email: string; demo: boolean }): string | undefined {
  if (user.demo) return undefined;
  return [...user.email].slice(0, MAX_USER_ID_LENGTH).join("") || undefined;
}

function fileName(env: Record<string, string | undefined>, name: string, fallback: string): string {
  const value = envValue(env, name) ?? fallback;
  if (!/^[A-Za-z0-9_][A-Za-z0-9._-]*$/.test(value)) {
    throw new ConfigError(`${name} must be a plain file name such as ${fallback}, got "${value}"`);
  }
  return value;
}

function boolFromEnv(env: Record<string, string | undefined>, name: "MATOMO_TRACK_MCP" | "MATOMO_USER_ID"): boolean {
  try {
    return parseBool(env[name], false);
  } catch {
    throw new ConfigError(`${name} must be true or false, got "${envValue(env, name)}"`);
  }
}

function mcpToken(token: string | undefined): string | undefined {
  // The value itself is not repeated: it is a secret.
  if (token && !/^[0-9a-f]{32}$/i.test(token)) throw new ConfigError("MATOMO_TOKEN must be a Matomo token_auth: 32 hexadecimal characters");
  return token;
}

/**
 * MATOMO_SITE_ID, MATOMO_URL, MATOMO_JS, MATOMO_PHP, MATOMO_TRACK_MCP, MATOMO_TOKEN and
 * MATOMO_USER_ID; undefined (all tracking off) without a site id.
 */
export function matomoFromEnv(env: Record<string, string | undefined>, readToken: () => string | undefined = () => envValue(env, "MATOMO_TOKEN")): MatomoSettings | undefined {
  const trackMcp = boolFromEnv(env, "MATOMO_TRACK_MCP");
  const userId = boolFromEnv(env, "MATOMO_USER_ID");
  const siteId = envValue(env, "MATOMO_SITE_ID");
  if (!siteId) return undefined;
  if (!/^[1-9]\d*$/.test(siteId)) throw new ConfigError(`MATOMO_SITE_ID must be a positive whole number, got "${siteId}"`);
  const raw = envValue(env, "MATOMO_URL");
  if (!raw) throw new ConfigError("MATOMO_SITE_ID needs MATOMO_URL, the https address of your Matomo");
  let url: URL | undefined;
  try {
    url = new URL(raw);
  } catch {
    url = undefined;
  }
  // The host goes into the content security policy, where ";" or a space would add directives.
  if (!url || url.protocol !== "https:" || !/^[a-z0-9.-]+$/.test(url.hostname) || url.username || url.password || /[?#]/.test(raw)) {
    // The value itself is not repeated: it could hold a password.
    throw new ConfigError("MATOMO_URL must be an https URL with a host name, without user name, query or fragment");
  }
  const token = trackMcp ? mcpToken(readToken()) : undefined;
  return {
    url: `${url.origin}${url.pathname.replace(/\/*$/, "/")}`,
    siteId,
    js: fileName(env, "MATOMO_JS", "matomo.js"),
    php: fileName(env, "MATOMO_PHP", "matomo.php"),
    ...(trackMcp ? { trackMcp } : {}),
    ...(token ? { token } : {}),
    ...(userId ? { userId } : {}),
  };
}

/** /static/analytics.js: a file, because the content security policy allows no inline script. */
export const ANALYTICS_JS = `(function () {
  var data = document.currentScript.dataset;
  var _paq = window._paq = window._paq || [];
  // Never the address bar or the full referrer: they can hold codes, states and ids.
  var referrer = "";
  try {
    var from = new URL(document.referrer);
    if (/^https?:$/.test(from.protocol) && from.origin !== location.origin) referrer = from.origin + from.pathname;
  } catch (e) {}
  _paq.push(["setCustomUrl", data.page]);
  _paq.push(["setReferrerUrl", referrer]);
  if (data.uid) _paq.push(["setUserId", data.uid]);
  // After sign-out Matomo would match this page to the signed-in visit by IP and browser.
  if (data.newVisit) {
    _paq.push(["resetUserId"]);
    _paq.push(["appendToTrackingUrl", "new_visit=1"]);
  }
  _paq.push(["trackPageView"]);
  if (data.newVisit) _paq.push(["appendToTrackingUrl", ""]);
  _paq.push(["enableLinkTracking"]);
  (function () {
    var u = data.tracker;
    _paq.push(["setTrackerUrl", u + data.php]);
    _paq.push(["setSiteId", data.site]);
    var d = document, g = d.createElement("script"), s = d.getElementsByTagName("script")[0];
    g.async = true; g.src = u + data.js; s.parentNode.insertBefore(g, s);
  })();
})();
`;

export const ANALYTICS_VERSION = createHash("sha256").update(ANALYTICS_JS).digest("hex").slice(0, 10);

/** What one tracked page needs: the settings and the address Matomo is told. */
export interface PageAnalytics {
  matomo: MatomoSettings;
  pageUrl: string;
  /** The signed-in account's Matomo User ID (MATOMO_USER_ID only). */
  userId?: string;
  /** The first page after a sign-out (MATOMO_USER_ID only): it starts a new Matomo visit. */
  newVisit?: true;
}

/** Add the tracker to the policy already set for this page: its script and its hits. */
export function allowTracker(res: Response, matomo: MatomoSettings): void {
  const origin = new URL(matomo.url).origin;
  const policy = String(res.getHeader("content-security-policy"));
  res.setHeader("content-security-policy", policy.replace(/(?<=^|; )(script-src|connect-src|img-src) [^;]*/g, `$& ${origin}`));
}
