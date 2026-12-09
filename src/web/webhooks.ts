/**
 * Outbound webhooks of the MCP Events extension: Standard Webhooks signatures, and POSTs to
 * callback addresses that AI apps choose, only to public IP addresses.
 */

import { createHmac, randomBytes } from "node:crypto";
import { request as httpRequest } from "node:http";
import { request as httpsRequest } from "node:https";
import { AddressRefused, pinnedLookup, publicAddress } from "./net-guard.js";

/** Why a POST to a callback address failed: the categories of the Events extension, never the endpoint's own words. */
export type DeliveryProblem = "connection_refused" | "timeout" | "tls_error" | "http_4xx" | "http_5xx" | "challenge_failed";

export class WebhookError extends Error {
  constructor(readonly problem: DeliveryProblem) {
    super(problem);
  }
}

/** Sends one POST; resolves with any HTTP answer, rejects with a WebhookError when there was none. */
export type WebhookSender = (url: string, headers: Record<string, string>, body: string) => Promise<{ status: number; body: string }>;

/** A callback that answers within this time counts; others are a timeout. */
export const WEBHOOK_TIMEOUT_MS = 10_000;
/** Of an answer only this much is read (the verification echo is short). */
const MAX_ANSWER_BYTES = 4096;

/** The bytes of a Standard Webhooks secret (`whsec_` and base64 of 24 to 64 bytes), or undefined. */
export function webhookSecretBytes(value: unknown): Buffer | undefined {
  if (typeof value !== "string") return undefined;
  const match = /^whsec_([A-Za-z0-9+/]+={0,2})$/.exec(value);
  if (!match) return undefined;
  const bytes = Buffer.from(match[1]!, "base64");
  // Only canonical base64: Node skips characters it cannot decode.
  if (bytes.toString("base64") !== match[1]) return undefined;
  return bytes.length >= 24 && bytes.length <= 64 ? bytes : undefined;
}

/** A message id: ASCII letters, digits, `_` and `-` only, as Standard Webhooks wants. */
export function messageId(kind?: string): string {
  return `msg_${kind ? `${kind}_` : ""}${randomBytes(18).toString("base64url")}`;
}

/** `webhook-signature`: one `v1,` HMAC per secret (two while a replaced secret is still honoured). */
export function webhookSignature(secrets: Buffer[], id: string, timestamp: number, body: string): string {
  return secrets.map((secret) => `v1,${createHmac("sha256", secret).update(`${id}.${timestamp}.${body}`).digest("base64")}`).join(" ");
}

/** The headers of one delivery attempt; each attempt signs again with a fresh timestamp. */
export function webhookHeaders(secrets: Buffer[], id: string, subscriptionId: string, body: string, nowMs: number): Record<string, string> {
  const timestamp = Math.floor(nowMs / 1000);
  return {
    "content-type": "application/json",
    "webhook-id": id,
    "webhook-timestamp": String(timestamp),
    "webhook-signature": webhookSignature(secrets, id, timestamp, body),
    "x-mcp-subscription-id": subscriptionId,
  };
}

/** The problem an HTTP status stands for; undefined for 2xx. Redirects are not followed, so they fail like a 4xx. */
export function statusProblem(status: number): DeliveryProblem | undefined {
  if (status >= 200 && status < 300) return undefined;
  return status >= 500 ? "http_5xx" : "http_4xx";
}

function errorProblem(error: unknown): DeliveryProblem {
  if (error instanceof WebhookError) return error.problem;
  const code = String((error as { code?: unknown })?.code ?? "");
  if (code === "ETIMEDOUT") return "timeout";
  if (/CERT|SSL|TLS|EPROTO|SELF_SIGNED|UNABLE_TO_VERIFY|ALTNAME/.test(code)) return "tls_error";
  return "connection_refused";
}

/**
 * POSTs over https to the address the URL's host has now, refused when it is private (no
 * redirects, no DNS rebinding). `allowPrivate` also allows plain http: tests only.
 */
export function webhookSender(opts: { allowPrivate?: boolean; timeoutMs?: number } = {}): WebhookSender {
  const timeoutMs = opts.timeoutMs ?? WEBHOOK_TIMEOUT_MS;
  return async (target, headers, body) => {
    const url = new URL(target);
    if (url.protocol !== "https:" && !(opts.allowPrivate && url.protocol === "http:")) throw new WebhookError("connection_refused");
    const started = Date.now();
    let pinned: { address: string; family: number };
    // The time limit covers the name lookup too: a name server that does not answer is a timeout.
    let lookupLimit: NodeJS.Timeout | undefined;
    try {
      pinned = await Promise.race([
        publicAddress(url, !!opts.allowPrivate),
        new Promise<never>((_, reject) => (lookupLimit = setTimeout(() => reject(new WebhookError("timeout")), timeoutMs))),
      ]);
    } catch (error) {
      if (error instanceof AddressRefused) throw new WebhookError("connection_refused");
      throw error;
    } finally {
      clearTimeout(lookupLimit);
    }
    const remaining = timeoutMs - (Date.now() - started);
    if (remaining <= 0) throw new WebhookError("timeout");
    const send = url.protocol === "https:" ? httpsRequest : httpRequest;
    const payload = Buffer.from(body, "utf8");
    return new Promise((resolve, reject) => {
      let settled = false;
      const fail = (error: unknown) => {
        if (settled) return;
        settled = true;
        req.destroy();
        reject(new WebhookError(errorProblem(error)));
      };
      const req = send(
        url,
        {
          method: "POST",
          headers: { ...headers, "content-length": String(payload.length), "user-agent": "suunto-mcp" },
          lookup: pinnedLookup(pinned.address, pinned.family),
        },
        (res) => {
          const chunks: Buffer[] = [];
          let size = 0;
          const done = () => {
            if (settled) return;
            settled = true;
            clearTimeout(deadline);
            req.destroy();
            resolve({ status: res.statusCode ?? 0, body: Buffer.concat(chunks).toString("utf8") });
          };
          res.on("data", (chunk: Buffer) => {
            if (size < MAX_ANSWER_BYTES) chunks.push(chunk.subarray(0, MAX_ANSWER_BYTES - size));
            size += chunk.length;
            if (size >= MAX_ANSWER_BYTES) done();
          });
          res.on("end", done);
          res.on("error", fail);
        },
      );
      // One limit for the whole exchange, also for an endpoint that answers byte by byte.
      const deadline = setTimeout(() => fail(new WebhookError("timeout")), remaining);
      req.on("close", () => clearTimeout(deadline));
      req.on("error", fail);
      req.end(payload);
    });
  };
}
