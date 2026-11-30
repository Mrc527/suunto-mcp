/**
 * Optional Matomo web analytics on the website pages. Off unless MATOMO_SITE_ID is set.
 *
 * Tracking is opt-in per page (`track` of page()): only pages that name a fixed path get the
 * script and the wider content security policy.
 */

import { createHash } from "node:crypto";
import type { Response } from "express";
import { envValue } from "../config.js";
import { ConfigError } from "../util/errors.js";

export interface MatomoSettings {
  /** The tracker base URL, ending in a slash. */
  url: string;
  siteId: string;
  /** The tracker script and the endpoint of the hits, as file names under `url`. */
  js: string;
  php: string;
}

function fileName(env: Record<string, string | undefined>, name: string, fallback: string): string {
  const value = envValue(env, name) ?? fallback;
  if (!/^[A-Za-z0-9_][A-Za-z0-9._-]*$/.test(value)) {
    throw new ConfigError(`${name} must be a plain file name such as ${fallback}, got "${value}"`);
  }
  return value;
}

/** MATOMO_SITE_ID, MATOMO_URL, MATOMO_JS and MATOMO_PHP; undefined (tracking off) without a site id. */
export function matomoFromEnv(env: Record<string, string | undefined>): MatomoSettings | undefined {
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
  return {
    url: `${url.origin}${url.pathname.replace(/\/*$/, "/")}`,
    siteId,
    js: fileName(env, "MATOMO_JS", "matomo.js"),
    php: fileName(env, "MATOMO_PHP", "matomo.php"),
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
  _paq.push(["trackPageView"]);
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
}

/** Add the tracker to the policy already set for this page: its script and its hits. */
export function allowTracker(res: Response, matomo: MatomoSettings): void {
  const origin = new URL(matomo.url).origin;
  const policy = String(res.getHeader("content-security-policy"));
  res.setHeader("content-security-policy", policy.replace(/(?<=^|; )(script-src|connect-src|img-src) [^;]*/g, `$& ${origin}`));
}
