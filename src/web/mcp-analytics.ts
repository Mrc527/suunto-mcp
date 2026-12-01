/**
 * Optional server-side Matomo events for the MCP endpoint (MATOMO_TRACK_MCP): AI apps run no
 * tracker script. Delivery is in the background and never changes an MCP answer.
 */

import { createHmac, hkdfSync, randomBytes } from "node:crypto";
import { isIP } from "node:net";
import { matomoUserId, type MatomoSettings } from "./analytics.js";

/** Hits waiting to be sent; when full, the oldest is dropped. */
export const MAX_QUEUED_HITS = 200;
/** How long one hit may take. */
export const HIT_TIMEOUT_MS = 5_000;
/** How long a shutdown waits for the queued hits. */
export const FLUSH_WAIT_MS = 2_000;
/** At most one warning about lost hits in this time. */
export const WARNING_INTERVAL_MS = 10 * 60_000;
const MAX_NAME_LENGTH = 40;

/** Sends one hit, a form-encoded body, to the tracking endpoint; rejects when it was not taken. */
export type HitSender = (endpoint: string, body: string, signal: AbortSignal) => Promise<void>;

/** A failure whose text is safe to log. */
class HitError extends Error {}

/**
 * POST keeps the data out of the access logs on the way. No `ua` is sent and the header is fixed:
 * Matomo drops hits whose user agent it takes for a bot, as some AI apps' names would be.
 */
export const postHit: HitSender = async (endpoint, body, signal) => {
  const res = await fetch(endpoint, {
    method: "POST",
    headers: { "content-type": "application/x-www-form-urlencoded", "user-agent": "suunto-mcp" },
    body,
    redirect: "error",
    signal,
  });
  await res.body?.cancel().catch(() => undefined);
  if (!res.ok) throw new HitError(`HTTP ${res.status}`);
};

/**
 * The name an AI app declares, made short and safe: no version, ids or other unusual characters.
 * "unknown" when nothing is left, or for anything that looks like an e-mail address.
 */
export function cleanClientName(raw: unknown): string {
  if (typeof raw !== "string") return "unknown";
  const text = raw.slice(0, 200).normalize("NFKC");
  if (text.includes("@")) return "unknown";
  const name = text
    // Versions ("1.2.3", "v2.0-beta"), which also covers IPv4 addresses.
    .replace(/\bv?\d+(?:\.\d+)+(?:[-+][0-9a-z.-]+)?/gi, " ")
    .replace(/[^\p{L}\p{N} ._()-]+/gu, " ")
    // UUIDs, hashes and long numbers.
    .replace(/\b(?=[a-f-]*\d)[0-9a-f-]{8,}\b|\d{5,}/gi, " ")
    .replace(/\(\s*\)/g, " ")
    .replace(/\s+/g, " ")
    .replace(/ \)/g, ")")
    .slice(0, MAX_NAME_LENGTH)
    .replace(/^[ ._-]+|[ ._(-]+$/g, "");
  return name || "unknown";
}

function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/**
 * The client name of a request that starts an AI app's use of the endpoint: `initialize`, or
 * `server/discover` of protocol 2026-07-28, which has no initialize. Undefined for other bodies.
 */
export function connectingClient(body: unknown): { name: unknown } | undefined {
  for (const message of Array.isArray(body) ? body : [body]) {
    if (!isObject(message) || message.id === undefined) continue;
    const params = isObject(message.params) ? message.params : {};
    let info: unknown;
    if (message.method === "initialize") {
      info = params.clientInfo;
      // The SDK answers an incomplete initialize with an error inside a 200: no app connected.
      if (typeof params.protocolVersion !== "string" || !isObject(params.capabilities) || !isObject(info) || typeof info.name !== "string" || typeof info.version !== "string") continue;
    } else if (message.method === "server/discover") info = isObject(params._meta) ? params._meta["io.modelcontextprotocol/clientInfo"] : undefined;
    else continue;
    return { name: isObject(info) ? info.name : undefined };
  }
  return undefined;
}

/** A plain IP address, or undefined: behind a trusted proxy it comes from a header. */
function ipAddress(value: unknown): string | undefined {
  if (typeof value !== "string") return undefined;
  const ip = value.replace(/%.*$/, "").replace(/^::ffff:(?=\d+\.)/i, "");
  return isIP(ip) ? ip : undefined;
}

/** Who a hit is about. Demo accounts are not counted: they are not real use. */
type Account = { id: string; email: string; demo: boolean };

export interface McpAnalyticsOptions {
  matomo: MatomoSettings;
  /** The fixed address every event carries: the public MCP endpoint, never anything of a request. */
  mcpUrl: string;
  masterKey: Buffer;
  log: (m: string) => void;
  send?: HitSender;
  timeoutMs?: number;
  now?: () => number;
}

export class McpAnalytics {
  private readonly key: Buffer;
  private readonly endpoint: string;
  private readonly send: HitSender;
  private readonly queue: string[] = [];
  private pumping: Promise<void> | undefined;
  private inFlight: AbortController | undefined;
  private closed = false;
  /** Lost since the last warning. */
  private failed = 0;
  private dropped = 0;
  private lastWarning = -Infinity;
  private lastProblem = "";

  constructor(private readonly opts: McpAnalyticsOptions) {
    this.key = Buffer.from(hkdfSync("sha256", opts.masterKey, Buffer.alloc(0), Buffer.from("suunto-mcp matomo visitor id v1"), 32));
    this.endpoint = `${opts.matomo.url}${opts.matomo.php}`;
    this.send = opts.send ?? postHit;
  }

  /** 16 hex characters: the same for an account across restarts, not traceable to it without the master key. */
  visitorId(userId: string): string {
    return createHmac("sha256", this.key).update(userId).digest("hex").slice(0, 16);
  }

  toolCall(user: Account, tool: string, ok: boolean, durationMs: number, clientIp?: unknown): void {
    this.add(user, { e_c: "MCP tool", e_a: tool, e_n: ok ? "ok" : "error", e_v: String(Math.max(0, Math.round(durationMs))) }, clientIp);
  }

  /** An AI app started to use the endpoint; `clientName` is the name it declares, as it came. */
  connect(user: Account, clientName: unknown, clientIp?: unknown): void {
    this.add(user, { e_c: "MCP connect", e_a: cleanClientName(clientName) }, clientIp);
  }

  /** Never throws: the callers are on the way of an MCP answer. */
  private add(user: Account, event: Record<string, string>, clientIp: unknown): void {
    if (this.closed || user.demo) return;
    const id = this.visitorId(user.id);
    const { token } = this.opts.matomo;
    const ip = token ? ipAddress(clientIp) : undefined;
    const uid = this.opts.matomo.userId ? matomoUserId(user) : undefined;
    const hit = new URLSearchParams({
      idsite: this.opts.matomo.siteId,
      rec: "1",
      apiv: "1",
      send_image: "0",
      rand: randomBytes(8).toString("hex"),
      url: this.opts.mcpUrl,
      _id: id,
      // Without cid Matomo may join visitors with the same IP and user agent, here all of them.
      cid: id,
      // With enable_userid_overwrites_visitorid (Matomo's default) uid replaces _id and cid; they stay for instances without it.
      ...(uid ? { uid } : {}),
      ...event,
      // Matomo takes cip only with a token; both travel in the body, never in the address.
      ...(token && ip ? { cip: ip, token_auth: token } : {}),
    });
    if (this.queue.length >= MAX_QUEUED_HITS) {
      this.queue.shift();
      this.dropped++;
      this.warn();
    }
    this.queue.push(hit.toString());
    this.schedule();
  }

  /** One hit at a time, so Matomo gets them in order. */
  private schedule(): void {
    this.pumping ??= this.pump().finally(() => {
      this.pumping = undefined;
      if (this.queue.length) this.schedule();
    });
  }

  private async pump(): Promise<void> {
    // Sending starts after the code that recorded the hit went on.
    await new Promise<void>((resolve) => setImmediate(resolve));
    for (let hit = this.queue.shift(); hit !== undefined; hit = this.queue.shift()) {
      try {
        await this.deliver(hit);
      } catch (error) {
        // close() reports what it gives up itself.
        if (this.closed) return;
        this.failed++;
        // Never the error's own text: it can hold the address.
        this.lastProblem = error instanceof HitError ? error.message : "network";
        this.warn();
      }
    }
  }

  /** No retry. The time limit holds also for a sender that ignores its signal. */
  private async deliver(body: string): Promise<void> {
    const abort = new AbortController();
    this.inFlight = abort;
    const timer = setTimeout(() => abort.abort(new HitError("timeout")), this.opts.timeoutMs ?? HIT_TIMEOUT_MS);
    timer.unref();
    try {
      const aborted = new Promise<never>((_resolve, reject) => abort.signal.addEventListener("abort", () => reject(abort.signal.reason), { once: true }));
      await Promise.race([aborted, this.send(this.endpoint, body, abort.signal)]);
    } finally {
      clearTimeout(timer);
      this.inFlight = undefined;
    }
  }

  private warn(): void {
    const now = (this.opts.now ?? Date.now)();
    if (now - this.lastWarning < WARNING_INTERVAL_MS) return;
    this.lastWarning = now;
    this.report();
  }

  private report(): void {
    this.opts.log(
      `warning: Matomo events of the MCP endpoint were lost: ${this.failed} not delivered${this.failed ? ` (${this.lastProblem})` : ""}, ${this.dropped} dropped from the full queue`,
    );
    this.failed = 0;
    this.dropped = 0;
  }

  /** At shutdown: wait (at most `maxMs`) for the queued hits, then give them up. */
  async close(maxMs = FLUSH_WAIT_MS): Promise<void> {
    if (this.pumping) {
      let limit: NodeJS.Timeout | undefined;
      const drained = async () => {
        while (this.pumping) await this.pumping;
      };
      await Promise.race([drained(), new Promise<void>((resolve) => (limit = setTimeout(resolve, maxMs)))]);
      clearTimeout(limit);
    }
    this.closed = true;
    this.failed += this.queue.length + (this.inFlight ? 1 : 0);
    if (this.queue.length || this.inFlight) this.lastProblem = "stopping";
    this.queue.length = 0;
    this.inFlight?.abort(new HitError("stopping"));
    if (this.failed || this.dropped) this.report();
  }
}
