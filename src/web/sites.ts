/**
 * The addresses this server answers on.
 *
 * - The main address (PUBLIC_URL): every page, and the address shown everywhere (the connect
 *   instructions, e-mails, the admin page). People sign in here.
 * - Other addresses (ALIAS_DOMAINS), for example an older address that AI apps, directory
 *   listings and the MCP Registry still use. The MCP endpoint and OAuth work there on that
 *   address's own terms: its discovery documents, its issuer, and tokens bound to its MCP URL, so
 *   connections made through it keep working. Pages redirect to the main address, so sign-in
 *   cookies only ever live there.
 * - The hub (HUB_DOMAIN): a page that lists the MCP servers of this operator (src/web/hub.ts).
 *
 * The site of a request is chosen from the host name it was sent to (Host, or X-Forwarded-Host
 * behind a trusted proxy), and only ever among the configured addresses: a host name that is not
 * configured counts as the main address, so no URL is ever built from what a client sent.
 */

import type { Request } from "express";

export interface Site {
  /** The site's base URL, ending with "/". */
  publicUrl: URL;
  /** Its MCP endpoint. */
  mcpUrl: URL;
  /** Its OAuth issuer: the base URL without the trailing slash (RFC 8414). */
  issuer: string;
  main: boolean;
}

/** A host name as accepted in ALIAS_DOMAINS and HUB_DOMAIN. */
const HOST_NAME = /^(?=.{1,253}$)([a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?)(\.[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?)*$/;

/** Host names from a list separated by commas or spaces ("a.example, b.example"). */
export function parseHostList(value: string | undefined): string[] {
  return (value ?? "")
    .split(/[\s,;]+/)
    .map((h) => h.trim().toLowerCase().replace(/^https?:\/\//, "").replace(/\/.*$/, "").replace(/\.$/, ""))
    .filter(Boolean);
}

function site(publicUrl: URL, main: boolean): Site {
  const base = new URL(publicUrl.href.replace(/\/+$/, "") + "/");
  return { publicUrl: base, mcpUrl: new URL("mcp", base), issuer: base.href.replace(/\/+$/, ""), main };
}

/** The same URL on another host name (scheme, port and path stay). */
function onHost(url: URL, hostname: string): URL {
  const copy = new URL(url.href);
  copy.hostname = hostname;
  return copy;
}

export class Sites {
  readonly main: Site;
  readonly aliases: Site[];
  /** The hub's base URL, when there is a hub. */
  readonly hub: URL | undefined;
  /**
   * Entries that were left out (not a host name, or the same name twice, for example the main
   * address also listed as another address while an address is being moved). The server logs
   * them and keeps running: a typo here must not take the service down.
   */
  readonly warnings: string[] = [];

  constructor(publicUrl: URL, aliasHosts: string[] = [], hubHost?: string) {
    this.main = site(publicUrl, true);
    const seen = new Set([this.main.publicUrl.hostname.toLowerCase()]);
    const keep = (host: string, what: string): boolean => {
      if (!HOST_NAME.test(host)) {
        this.warnings.push(`${what} "${host}" is not a host name; ignored`);
        return false;
      }
      if (seen.has(host)) {
        this.warnings.push(`${what} ${host} is already the main address or listed before; ignored`);
        return false;
      }
      seen.add(host);
      return true;
    };
    this.aliases = aliasHosts.filter((h) => keep(h, "ALIAS_DOMAINS:")).map((h) => site(onHost(this.main.publicUrl, h), false));
    this.hub = hubHost && keep(hubHost, "HUB_DOMAIN:") ? new URL("/", onHost(this.main.publicUrl, hubHost)) : undefined;
  }

  /** Whether a request's host name is one of the configured addresses or the hub. */
  isKnown(req: Request): boolean {
    return this.isKnownHost(this.hostOf(req));
  }

  /** Whether a host name is one of the configured addresses or the hub. */
  isKnownHost(host: string): boolean {
    return host === this.main.publicUrl.hostname || this.aliases.some((s) => s.publicUrl.hostname === host) || host === this.hub?.hostname;
  }

  /** The main site and the other addresses. */
  all(): Site[] {
    return [this.main, ...this.aliases];
  }

  private hostOf(req: Request): string {
    return (req.hostname ?? "").toLowerCase().replace(/\.$/, "");
  }

  /** The site a request was sent to (the main one for any host name that is not configured). */
  forRequest(req: Request): Site {
    const host = this.hostOf(req);
    return this.aliases.find((s) => s.publicUrl.hostname === host) ?? this.main;
  }

  /** Whether a request was sent to the hub's host name. */
  isHub(req: Request): boolean {
    return !!this.hub && this.hostOf(req) === this.hub.hostname;
  }

  /** The site whose MCP URL (or origin, which some clients send) is `resource`. */
  forResource(resource: string): Site | undefined {
    const norm = (s: string) => s.replace(/\/+$/, "");
    return this.all().find((s) => norm(resource) === norm(s.mcpUrl.href) || norm(resource) === norm(s.mcpUrl.origin));
  }
}

/**
 * Paths that other addresses serve themselves: what AI apps call (the MCP endpoint, OAuth and its
 * discovery documents) and the icons they show (VS Code only takes icons from the MCP address's
 * own host). Everything else redirects to the main address.
 */
export const ALIAS_PATHS =
  /^\/(?:mcp|register|token|revoke|authorize|healthz|favicon\.(?:ico|svg)|icon(?:-\d+)?\.(?:png|svg)|apple-touch-icon(?:-precomposed)?\.png|site\.webmanifest|\.well-known\/[^/]+(?:\/mcp)?)\/?$/i;
