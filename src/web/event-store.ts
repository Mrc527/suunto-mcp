/**
 * The MCP Events table: webhook subscriptions of AI apps. Deliveries are not stored (events.ts).
 */

import type { SecretBox } from "./crypto.js";
import { transaction, type Db } from "./db.js";

type Row = Record<string, unknown>;

/** How long a replaced signing secret still signs deliveries (with the new one), so in-flight retries verify. */
export const SECRET_GRACE_MS = 15 * 60_000;

/** Which rules a subscription's deliveries follow: the specification, or the draft ChatGPT implements. */
export type EventDialect = "spec" | "chatgpt";

export interface EventSubscription {
  id: string;
  dialect: EventDialect;
  userId: string;
  tokenFamily: string;
  name: string;
  arguments: Record<string, unknown>;
  url: string;
  /** The current secret, then the replaced one while it still signs. */
  secrets: string[];
  createdAt: number;
  verifiedAt: number;
  expiresAt: number;
  lastDeliveryAt?: number;
  lastError?: string;
  failedSince?: number;
}

export interface SubscriptionInput {
  id: string;
  userId: string;
  tokenFamily: string;
  name: string;
  /** Canonical JSON. */
  arguments: string;
  url: string;
  secret: string;
  dialect: EventDialect;
  expiresAt: number;
  /** When the callback was last verified (now, or the earlier check that made a new one unnecessary). */
  verifiedAt: number;
}

export class EventStore {
  constructor(
    private readonly db: Db,
    private readonly box: SecretBox,
  ) {}

  /** A subscription, also an expired one; undefined when unknown or its secret cannot be read. */
  get(id: string, now: number): EventSubscription | undefined {
    const r = this.db.prepare("SELECT * FROM mcp_subscriptions WHERE id = ?").get(id) as Row | undefined;
    return r ? this.fromRow(r, now) : undefined;
  }

  /** Subscriptions of a user to an event that have not expired. */
  live(userId: string, name: string, now: number): EventSubscription[] {
    const rows = this.db.prepare("SELECT * FROM mcp_subscriptions WHERE user_id = ? AND name = ? AND expires_at > ? ORDER BY created_at").all(userId, name, now) as Row[];
    return rows.map((r) => this.fromRow(r, now)).filter((s): s is EventSubscription => !!s);
  }

  countLive(userId: string, now: number): number {
    return Number((this.db.prepare("SELECT COUNT(*) AS n FROM mcp_subscriptions WHERE user_id = ? AND expires_at > ?").get(userId, now) as Row).n);
  }

  /** The users with at least one subscription that has not expired. */
  subscribedUsers(now: number): string[] {
    return (this.db.prepare("SELECT DISTINCT user_id FROM mcp_subscriptions WHERE expires_at > ?").all(now) as Row[]).map((r) => String(r.user_id));
  }

  /** When the user's live subscriptions to this callback were last verified, if at or after `since`. */
  lastVerified(userId: string, url: string, since: number, now: number): number | undefined {
    const r = this.db.prepare("SELECT MAX(verified_at) AS t FROM mcp_subscriptions WHERE user_id = ? AND url = ? AND expires_at > ?").get(userId, url, now) as Row;
    return r.t != null && Number(r.t) >= since ? Number(r.t) : undefined;
  }

  /** Every subscription that has not expired (for the check of access that was revoked meanwhile). */
  allLive(now: number): EventSubscription[] {
    const rows = this.db.prepare("SELECT * FROM mcp_subscriptions WHERE expires_at > ?").all(now) as Row[];
    return rows.map((r) => this.fromRow(r, now)).filter((s): s is EventSubscription => !!s);
  }

  /**
   * Create a subscription or renew it (same id): a new secret, token family and expiry. A replaced
   * secret keeps signing for SECRET_GRACE_MS. "full" when a new one would pass `max` live
   * subscriptions of the user.
   */
  upsert(s: SubscriptionInput, now: number, max: number): "created" | "renewed" | "full" {
    return transaction(this.db, () => {
      const existing = this.db.prepare("SELECT secret_enc, old_secret_enc, old_secret_until, expires_at FROM mcp_subscriptions WHERE id = ?").get(s.id) as Row | undefined;
      const sealed = this.box.seal(s.secret, s.id);
      if (!existing) {
        if (this.countLive(s.userId, now) >= max) return "full";
        this.db
          .prepare(
            `INSERT INTO mcp_subscriptions (id, user_id, token_family, name, arguments, url, dialect, secret_enc, created_at, verified_at, expires_at)
             VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
          )
          .run(s.id, s.userId, s.tokenFamily, s.name, s.arguments, s.url, s.dialect, sealed, now, s.verifiedAt, s.expiresAt);
        return "created";
      }
      // An expired subscription that comes back counts like a new one.
      if (Number(existing.expires_at) <= now && this.countLive(s.userId, now) >= max) return "full";
      // A replaced secret is kept only while it still signs.
      let oldSecret = existing.old_secret_enc != null && Number(existing.old_secret_until) > now ? String(existing.old_secret_enc) : null;
      let oldUntil = oldSecret === null ? null : Number(existing.old_secret_until);
      if (this.openSecret(String(existing.secret_enc), s.id) !== s.secret) {
        oldSecret = String(existing.secret_enc);
        oldUntil = now + SECRET_GRACE_MS;
      }
      this.db
        .prepare(
          `UPDATE mcp_subscriptions SET token_family = ?, dialect = ?, secret_enc = ?, old_secret_enc = ?, old_secret_until = ?, expires_at = ?,
             verified_at = MAX(verified_at, ?) WHERE id = ?`,
        )
        .run(s.tokenFamily, s.dialect, sealed, oldSecret, oldUntil, s.expiresAt, s.verifiedAt, s.id);
      return "renewed";
    });
  }

  /** Ends a subscription; deliveries still queued for it are dropped when they come up. */
  delete(id: string): boolean {
    return Number(this.db.prepare("DELETE FROM mcp_subscriptions WHERE id = ?").run(id).changes) > 0;
  }

  /** The outcome of an attempt, for the delivery status a renewal reports. */
  recordAttempt(subscriptionId: string, problem: string | undefined, now: number): void {
    if (problem === undefined) {
      this.db.prepare("UPDATE mcp_subscriptions SET last_delivery_at = ?, last_error = NULL, failed_since = NULL WHERE id = ?").run(now, subscriptionId);
    } else {
      this.db.prepare("UPDATE mcp_subscriptions SET last_error = ?, failed_since = COALESCE(failed_since, ?) WHERE id = ?").run(problem, now, subscriptionId);
    }
  }

  /** Expired subscriptions, and replaced secrets that no longer sign. */
  cleanup(now: number): void {
    this.db.prepare("DELETE FROM mcp_subscriptions WHERE expires_at <= ?").run(now);
    this.db.prepare("UPDATE mcp_subscriptions SET old_secret_enc = NULL, old_secret_until = NULL WHERE old_secret_until <= ?").run(now);
  }

  private openSecret(enc: string, id: string): string | undefined {
    try {
      return this.box.open(enc, id);
    } catch {
      return undefined;
    }
  }

  private fromRow(r: Row, now: number): EventSubscription | undefined {
    const id = String(r.id);
    const secret = this.openSecret(String(r.secret_enc), id);
    // Unreadable after a master key change: the app must subscribe again.
    if (secret === undefined) return undefined;
    const secrets = [secret];
    if (r.old_secret_enc != null && Number(r.old_secret_until) > now) {
      const old = this.openSecret(String(r.old_secret_enc), id);
      if (old !== undefined && old !== secret) secrets.push(old);
    }
    return {
      id,
      dialect: r.dialect === "chatgpt" ? "chatgpt" : "spec",
      userId: String(r.user_id),
      tokenFamily: String(r.token_family),
      name: String(r.name),
      arguments: JSON.parse(String(r.arguments)) as Record<string, unknown>,
      url: String(r.url),
      secrets,
      createdAt: Number(r.created_at),
      verifiedAt: Number(r.verified_at),
      expiresAt: Number(r.expires_at),
      ...(r.last_delivery_at != null ? { lastDeliveryAt: Number(r.last_delivery_at) } : {}),
      ...(r.last_error != null ? { lastError: String(r.last_error) } : {}),
      ...(r.failed_since != null ? { failedSince: Number(r.failed_since) } : {}),
    };
  }
}
