/**
 * MCP Events (extension io.modelcontextprotocol/events), webhook delivery: AI apps subscribe to
 * `workout.created` and the events of event-types.ts, Suunto tells this server about new data
 * (suunto-webhook.ts), and each matching subscription gets a signed POST at the address the app gave.
 */

import { createHmac, hkdfSync, randomBytes, timingSafeEqual } from "node:crypto";
import { ProtocolError, type McpServer, type ServerCapabilities } from "@modelcontextprotocol/server";
import { z } from "zod";
import { toWorkoutSummary } from "../activity/format.js";
import type { WireWorkout, WorkoutSummary } from "../activity/types.js";
import { activityIdsFor } from "../suunto/activities.js";
import { redactForLog } from "../util/errors.js";
import type { ServicePool } from "./accounts.js";
import type { EventDialect, EventStore, EventSubscription } from "./event-store.js";
import { DATA_EVENTS, eventNameOf, type BuiltEvent, type DataNotice } from "./event-types.js";
import { identifyApp } from "./known-apps.js";
import type { Store, SuuntoAccountSettings, User } from "./store.js";
import { messageId, statusProblem, webhookHeaders, webhookSecretBytes, webhookSender, WebhookError, type DeliveryProblem, type WebhookSender } from "./webhooks.js";

export const EVENTS_EXTENSION = "io.modelcontextprotocol/events";
export const WORKOUT_CREATED = "workout.created";

/** A subscription lives this long when the app does not suggest a time, and at most MAX_TTL_MS. */
export const DEFAULT_TTL_MS = 86_400_000;
export const MAX_TTL_MS = 7 * 86_400_000;
/** Shorter suggestions are raised to this, so apps cannot make the server busy with renewals. */
export const MIN_TTL_MS = 5 * 60_000;
export const MAX_SUBSCRIPTIONS_PER_USER = 20;
/** A verified callback is not asked again for this long (per user and address). */
export const VERIFIED_FOR_MS = 86_400_000;
/** At most this many verification requests per account in VERIFY_WINDOW_MS. */
export const VERIFY_LIMIT = 10;
const VERIFY_WINDOW_MS = 10 * 60_000;
/** Verifications run at the same time (each one resolves a name the app chose); a few more wait. */
export const MAX_CONCURRENT_VERIFICATIONS = 4;
const MAX_WAITING_VERIFICATIONS = 16;
/** Waits before the 2nd, 3rd and 4th attempt; then the event is given up (about 12 minutes in all). */
export const RETRY_DELAYS_MS: readonly number[] = [30_000, 120_000, 600_000];
const DELIVERY_BATCH = 5;
/** Events of one name waiting in memory at most, and as many notices that a subscription ended; more are dropped. */
export const MAX_QUEUED = 1000;
/** An event reported again within this time is not sent again (Suunto repeats a notice it thinks failed). */
export const DEDUPE_MS = 86_400_000;
/** Event ids remembered per event name at most. */
const MAX_REMEMBERED = 10_000;
/** The delivery name of the notice that a subscription ended. */
const TERMINATED = "terminated";
/** close() waits this long for deliveries in flight. */
const CLOSE_WAIT_MS = 2_000;

// Error codes of the Events extension.
const INVALID_PARAMS = -32602;
const NOT_FOUND = -32023;
const FORBIDDEN = -32024;
const RESOURCE_EXHAUSTED = -32025;
const UNSUPPORTED = -32026;
const CALLBACK_ENDPOINT_ERROR = -32027;

const SPORT_DOC =
  "Only workouts of this sport: an activity name (for example Running, Trail running, Cycling, Scuba diving) or a word such as run, bike, swim, ski, hike or dive. Leave it out for every workout.";

/** The workout event (events/list); the others are in event-types.ts. */
export const WORKOUT_CREATED_EVENT = {
  name: WORKOUT_CREATED,
  title: "New workout",
  description:
    "A new workout of the user reached the Suunto App (the watch synced). Sent once per workout. The data is a short summary: read the whole workout with suunto_get_workout and its workout_key.",
  delivery: ["webhook"],
  inputSchema: {
    type: "object",
    properties: { sport: { type: "string", description: SPORT_DOC } },
    additionalProperties: false,
  },
  payloadSchema: {
    type: "object",
    properties: {
      workout_key: { type: "string", description: "The key for suunto_get_workout and the other workout tools." },
      sport: { type: "string", description: "The activity name, for example Running or Scuba diving." },
      activity_id: { type: ["integer", "null"], description: "Suunto's activity id." },
      start: { type: "string", format: "date-time", description: "The local start time, with its offset from UTC." },
      duration_s: { type: "number", description: "The duration in seconds." },
      distance_km: { type: "number", description: "The distance in km, when the workout has one." },
    },
    required: ["workout_key", "sport", "activity_id", "start", "duration_s"],
    additionalProperties: false,
  },
};

/** A new workout Suunto told this server about. */
export interface WorkoutNotice {
  /** The Suunto App username it belongs to. */
  username: string;
  workoutKey: string;
  /** The workout itself, when Suunto sent it along. */
  workout?: WireWorkout;
}

export interface McpEventsOptions {
  store: Store;
  events: EventStore;
  pool: ServicePool;
  masterKey: Buffer;
  log: (m: string) => void;
  /** How POSTs to callbacks are sent (tests; default: https to public addresses only). */
  send?: WebhookSender;
  /** Accept http callbacks on private addresses (tests only). */
  allowPrivateCallbacks?: boolean;
  /** Waits between delivery attempts (tests use short ones). */
  retryDelaysMs?: readonly number[];
  /** Verifications per account in 10 minutes (tests; default VERIFY_LIMIT). */
  verifyLimit?: number;
  /** Event ids remembered per event name (tests; default MAX_REMEMBERED). */
  rememberLimit?: number;
  now?: () => number;
}

/** One event for one subscription, waiting in memory: workout data is never written to the database. */
interface Delivery {
  subscriptionId: string;
  /** The event's name, for the log. */
  name: string;
  webhookId: string;
  body: string;
  attempts: number;
  dueAt: number;
  sending: boolean;
  /** For a notice about a subscription that no longer exists: where it goes and how it is signed. */
  ended?: { url: string; secrets: string[] };
}

/**
 * ChatGPT follows the draft that preceded the specification: there `webhook-id` is the event's
 * eventId, and there are no control envelopes. Recognized by where the app's sign-in returns,
 * never by the name it gives itself.
 */
export function eventDialect(app: { name?: string; redirectUris: string[] } | undefined): EventDialect {
  return app && identifyApp(app).known === "ChatGPT" ? "chatgpt" : "spec";
}

/** A host for the log: callback hosts are chosen by apps and can be long. */
function hostOf(url: string): string {
  return new URL(url).host.slice(0, 100);
}

/** Called after each events/subscribe and events/unsubscribe, for the activity log. */
export type EventCallListener = (method: string, ok: boolean, durationMs: number) => void;

function protocolError(code: number, message: string, data?: Record<string, unknown>): ProtocolError {
  return new ProtocolError(code, message, data);
}

function invalid(message: string): ProtocolError {
  return protocolError(INVALID_PARAMS, message);
}

function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** JSON with object keys sorted at every depth: equal arguments give equal text. */
export function canonicalJson(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(canonicalJson).join(",")}]`;
  if (isObject(value)) {
    return `{${Object.keys(value)
      .sort()
      .map((k) => `${JSON.stringify(k)}:${canonicalJson(value[k])}`)
      .join(",")}}`;
  }
  return JSON.stringify(value) ?? "null";
}

/** The subscription arguments of an event, checked against its inputSchema. */
function readArguments(name: string, raw: unknown): Record<string, unknown> {
  if (raw === undefined || raw === null) return {};
  if (!isObject(raw)) throw invalid("arguments must be an object");
  const allowed = name === WORKOUT_CREATED ? ["sport"] : [];
  for (const key of Object.keys(raw)) {
    if (!allowed.includes(key)) throw invalid(`Unknown argument: ${JSON.stringify(key.slice(0, 40))}. ${name} takes ${allowed.length ? "only sport" : "no arguments"}.`);
  }
  if (raw.sport !== undefined) {
    if (typeof raw.sport !== "string" || !raw.sport.trim() || raw.sport.length > 100) throw invalid("sport must be a sport name");
    if (!activityIdsFor(raw.sport).length) throw invalid(`Unknown sport ${JSON.stringify(raw.sport)}. ${SPORT_DOC}`);
  }
  return raw;
}

/** Whether a workout of `activityId` matches a subscription's sport filter. */
function matchesSport(args: Record<string, unknown>, activityId: number | null): boolean {
  if (typeof args.sport !== "string") return true;
  return activityId !== null && activityIdsFor(args.sport).includes(activityId);
}

/** The lifetime granted for a suggested ttlMs: absent = default, null (no expiry) = the longest. */
function grantedTtl(raw: unknown): number {
  if (raw === undefined) return DEFAULT_TTL_MS;
  if (raw === null) return MAX_TTL_MS;
  if (typeof raw !== "number" || !Number.isFinite(raw) || raw < 0) throw invalid("ttlMs must be a number of milliseconds or null");
  return Math.min(MAX_TTL_MS, Math.max(MIN_TTL_MS, Math.round(raw)));
}

function sameText(a: string, b: string): boolean {
  const x = Buffer.from(a);
  const y = Buffer.from(b);
  return x.length === y.length && timingSafeEqual(x, y);
}

/** What a delivery carries: a few fields of the summary, nothing the user typed (no workout name or description). */
function payloadOf(s: WorkoutSummary): Record<string, unknown> {
  return {
    workout_key: s.workout_key,
    sport: s.sport,
    activity_id: s.activity_id,
    start: s.start,
    duration_s: s.duration_s,
    ...(s.distance !== undefined ? { distance_km: s.distance } : {}),
  };
}

export class McpEvents {
  private readonly idKey: Buffer;
  private readonly send: WebhookSender;
  private readonly retryDelays: readonly number[];
  private readonly verifyLimit: number;
  private readonly rememberLimit: number;
  private readonly now: () => number;
  /** Verification requests per account, for the rate limit. */
  private readonly verifications = new Map<string, number[]>();
  private verifying = 0;
  private readonly verifyWaiters: (() => void)[] = [];
  private readonly queue: Delivery[] = [];
  /** Per event name (frequent 24/7 events must not push out workouts): `subscription id + eventId` → when it was queued, oldest first. */
  private readonly seen = new Map<string, Map<string, number>>();
  private timer: NodeJS.Timeout | undefined;
  private draining: Promise<void> | undefined;
  private again = false;
  private closed = false;

  constructor(private readonly opts: McpEventsOptions) {
    this.idKey = Buffer.from(hkdfSync("sha256", opts.masterKey, Buffer.alloc(0), Buffer.from("suunto-mcp event subscription id v1"), 32));
    this.send = opts.send ?? webhookSender({ allowPrivate: !!opts.allowPrivateCallbacks });
    this.retryDelays = opts.retryDelaysMs ?? RETRY_DELAYS_MS;
    this.verifyLimit = opts.verifyLimit ?? VERIFY_LIMIT;
    this.rememberLimit = opts.rememberLimit ?? MAX_REMEMBERED;
    this.now = opts.now ?? Date.now;
  }

  /** Adds the capability and the events/* methods to the MCP server of one request. */
  install(server: McpServer, user: User, app: { tokenFamily: string; clientId?: string }, onCall?: EventCallListener): void {
    // `extensions` per the extension's specification; `events` for ChatGPT, which follows the earlier draft.
    server.server.registerCapabilities({ extensions: { [EVENTS_EXTENSION]: {} }, events: {} } as ServerCapabilities);
    const params = z.looseObject({});
    const events = [WORKOUT_CREATED_EVENT, ...[...DATA_EVENTS.values()].map((t) => t.definition)];
    server.server.setRequestHandler("events/list", { params: params.optional() }, async () => ({ resultType: "complete", events }));
    server.server.setRequestHandler("events/subscribe", { params }, (p) => this.timed("events/subscribe", onCall, () => this.subscribe(user, app, p)));
    server.server.setRequestHandler("events/unsubscribe", { params }, (p) => this.timed("events/unsubscribe", onCall, () => this.unsubscribe(user, p)));
  }

  private async timed<T>(method: string, onCall: EventCallListener | undefined, run: () => Promise<T>): Promise<T> {
    const started = this.now();
    let ok = false;
    try {
      const result = await run();
      ok = true;
      return result;
    } finally {
      try {
        onCall?.(method, ok, this.now() - started);
      } catch {
        // The activity log must never break the answer.
      }
    }
  }

  /** The id of a subscription: the same for the same user, callback, event and arguments, also after a restart. */
  subscriptionId(userId: string, url: string, name: string, canonicalArgs: string): string {
    return `sub_${createHmac("sha256", this.idKey).update(JSON.stringify([userId, url, name, canonicalArgs])).digest("hex").slice(0, 32)}`;
  }

  /** The callback address of `delivery`, normalized; https only (http too for tests with private callbacks). */
  private readCallback(delivery: unknown): string {
    if (!isObject(delivery)) throw invalid("delivery must be an object with url and secret");
    if (delivery.mode !== undefined && delivery.mode !== "webhook") {
      throw protocolError(UNSUPPORTED, "Only webhook delivery is offered", { feature: "deliveryMode", value: String(delivery.mode).slice(0, 40) });
    }
    if (typeof delivery.url !== "string" || delivery.url.length > 2048) throw invalid("delivery.url must be an https URL");
    let url: URL;
    try {
      url = new URL(delivery.url);
    } catch {
      throw invalid("delivery.url must be an https URL");
    }
    const httpOk = this.opts.allowPrivateCallbacks && url.protocol === "http:";
    if ((url.protocol !== "https:" && !httpOk) || url.username || url.password) throw invalid("delivery.url must be an https URL without user name or password");
    return url.href;
  }

  private async subscribe(user: User, app: { tokenFamily: string; clientId?: string }, raw: Record<string, unknown>): Promise<Record<string, unknown>> {
    if (typeof raw.name !== "string") throw invalid("name must be a string");
    if (raw.name !== WORKOUT_CREATED && !DATA_EVENTS.has(raw.name)) throw protocolError(NOT_FOUND, `Unknown event ${JSON.stringify(raw.name.slice(0, 80))}`, { kind: "event" });
    const name = raw.name;
    const args = readArguments(name, raw.arguments);
    const url = this.readCallback(raw.delivery);
    const secret = (raw.delivery as Record<string, unknown>).secret;
    const secretBytes = webhookSecretBytes(secret);
    if (!secretBytes) throw invalid("delivery.secret must be whsec_ followed by the base64 of 24 to 64 random bytes");
    const ttl = grantedTtl(raw.ttlMs);
    const canonicalArgs = canonicalJson(args);
    const id = this.subscriptionId(user.id, url, name, canonicalArgs);
    const start = this.now();
    const existing = this.opts.events.get(id, start);
    const live = existing !== undefined && existing.expiresAt > start;
    if (!live && this.opts.events.countLive(user.id, start) >= MAX_SUBSCRIPTIONS_PER_USER) {
      throw protocolError(RESOURCE_EXHAUSTED, "Too many event subscriptions for this account", { limit: "subscriptions", max: MAX_SUBSCRIPTIONS_PER_USER });
    }
    // A new subscription keeps the time of the check that made its own unnecessary: a callback is checked again within VERIFIED_FOR_MS.
    let verifiedAt = this.opts.events.lastVerified(user.id, url, start - VERIFIED_FOR_MS, start);
    if (verifiedAt === undefined) {
      await this.verify(user.id, id, url, secretBytes);
      verifiedAt = this.now();
    }
    const now = this.now();
    const expiresAt = now + ttl;
    const dialect = app.clientId ? eventDialect(this.opts.store.clientInfo([app.clientId]).get(app.clientId)) : "spec";
    const outcome = this.opts.events.upsert(
      { id, userId: user.id, tokenFamily: app.tokenFamily, name, arguments: canonicalArgs, url, secret: secret as string, dialect, expiresAt, verifiedAt },
      now,
      MAX_SUBSCRIPTIONS_PER_USER,
    );
    if (outcome === "full") throw protocolError(RESOURCE_EXHAUSTED, "Too many event subscriptions for this account", { limit: "subscriptions", max: MAX_SUBSCRIPTIONS_PER_USER });
    if (outcome === "created") this.opts.log(`MCP events: new subscription to ${name}, delivered to ${hostOf(url)}`);
    return {
      resultType: "complete",
      id,
      refreshBefore: new Date(expiresAt).toISOString(),
      // No replay: the events are not kept, so there is no position to resume from.
      cursor: null,
      truncated: false,
      ...(live ? { deliveryStatus: deliveryStatus(existing) } : {}),
    };
  }

  private async unsubscribe(user: User, raw: Record<string, unknown>): Promise<Record<string, unknown>> {
    if (typeof raw.name !== "string") throw invalid("name must be a string");
    const args = raw.arguments ?? {};
    if (!isObject(args)) throw invalid("arguments must be an object");
    const url = this.readCallback(raw.delivery);
    // Ending one that does not exist (any more) is not an error: apps repeat it.
    if (this.opts.events.delete(this.subscriptionId(user.id, url, raw.name, canonicalJson(args)))) {
      this.opts.log(`MCP events: a subscription to ${raw.name.slice(0, 80)} was ended by the app`);
    }
    return { resultType: "complete" };
  }

  /**
   * The verification handshake: the callback must echo a fresh challenge, signed with the app's
   * secret. Limited per account (an account cannot use up another's checks) and in parallel.
   */
  private async verify(userId: string, id: string, url: string, secret: Buffer): Promise<void> {
    const host = hostOf(url);
    const now = this.now();
    for (const [key, times] of this.verifications) if (times.every((t) => t <= now - VERIFY_WINDOW_MS)) this.verifications.delete(key);
    const recent = (this.verifications.get(userId) ?? []).filter((t) => t > now - VERIFY_WINDOW_MS);
    if (recent.length >= this.verifyLimit) throw protocolError(RESOURCE_EXHAUSTED, "Too many callback verifications for this account; try again later", { limit: "verifications", max: this.verifyLimit });
    recent.push(now);
    this.verifications.set(userId, recent);
    try {
      await this.verificationSlot();
    } catch (error) {
      // Refused before any POST: the attempt does not count.
      const current = this.verifications.get(userId);
      const i = current ? current.lastIndexOf(now) : -1;
      if (i >= 0) current!.splice(i, 1);
      throw error;
    }
    try {
      await this.challenge(host, id, url, secret);
    } finally {
      const next = this.verifyWaiters.shift();
      if (next) next();
      else this.verifying--;
    }
  }

  private async verificationSlot(): Promise<void> {
    if (this.verifying < MAX_CONCURRENT_VERIFICATIONS) {
      this.verifying++;
      return;
    }
    if (this.verifyWaiters.length >= MAX_WAITING_VERIFICATIONS) {
      throw protocolError(RESOURCE_EXHAUSTED, "Too many callbacks are being verified right now; try again later", { limit: "concurrentVerifications", max: MAX_CONCURRENT_VERIFICATIONS });
    }
    // The slot is handed over by the one that ends.
    await new Promise<void>((resolve) => this.verifyWaiters.push(resolve));
  }

  private async challenge(host: string, id: string, url: string, secret: Buffer): Promise<void> {
    const challenge = randomBytes(24).toString("base64url");
    const body = JSON.stringify({ type: "verification", challenge });
    const fail = (reason: DeliveryProblem): ProtocolError => {
      this.opts.log(`MCP events: the callback at ${host} failed verification (${reason})`);
      return protocolError(CALLBACK_ENDPOINT_ERROR, "The callback endpoint failed verification", { reason });
    };
    let answer: { status: number; body: string };
    try {
      answer = await this.send(url, webhookHeaders([secret], messageId("verification"), id, body, this.now()), body);
    } catch (error) {
      throw fail(error instanceof WebhookError ? error.problem : "connection_refused");
    }
    const problem = statusProblem(answer.status);
    if (problem) throw fail(problem);
    let echoed: unknown;
    try {
      echoed = (JSON.parse(answer.body) as { challenge?: unknown } | null)?.challenge;
    } catch {
      // Not JSON: not an echo.
    }
    if (typeof echoed !== "string" || !sameText(echoed, challenge)) throw fail("challenge_failed");
  }

  /** Queues a new workout for every matching subscription of the accounts connected to `username`. Returns how many. */
  async workoutSynced(notice: WorkoutNotice): Promise<number> {
    let queued = 0;
    for (const userId of this.opts.events.subscribedUsers(this.now())) {
      if (this.closed) return queued;
      const user = this.opts.store.getUser(userId);
      if (!user || user.disabled || user.demo) continue;
      const settings = this.opts.store.getSuuntoSettings(userId);
      if (!settings || settings.username !== notice.username) continue;
      const subscriptions = this.opts.events.live(userId, WORKOUT_CREATED, this.now());
      if (!subscriptions.length) continue;
      let summary: WorkoutSummary;
      try {
        summary = await this.summaryOf(user, settings, notice);
      } catch (error) {
        this.opts.log(`MCP events: a new workout could not be read from Suunto: ${redactForLog((error as Error).message, [])}`);
        continue;
      }
      if (this.closed) return queued;
      const now = this.now();
      // eventId is Suunto's workout key: the same workout is one event, however often Suunto reports it.
      const body = JSON.stringify({ eventId: notice.workoutKey, name: WORKOUT_CREATED, timestamp: new Date(now).toISOString(), data: payloadOf(summary), cursor: null });
      for (const sub of subscriptions) {
        if (matchesSport(sub.arguments, summary.activity_id) && this.enqueue(sub, WORKOUT_CREATED, notice.workoutKey, body, now)) queued++;
      }
    }
    if (queued) this.wake();
    return queued;
  }

  /** Queues the events of a sleep, recovery, 24/7 or route notification for every matching subscription. Returns how many. */
  dataSynced(notice: DataNotice): number {
    const name = eventNameOf(notice.kind);
    const type = DATA_EVENTS.get(name)!;
    let queued = 0;
    for (const userId of this.opts.events.subscribedUsers(this.now())) {
      if (this.closed) return queued;
      const subscriptions = this.opts.events.live(userId, name, this.now());
      if (!subscriptions.length) continue;
      const user = this.opts.store.getUser(userId);
      if (!user || user.disabled || user.demo) continue;
      const settings = this.opts.store.getSuuntoSettings(userId);
      if (!settings || settings.username !== notice.username) continue;
      const built: BuiltEvent[] = type.build(notice, settings.timeZone ?? this.opts.store.getSettings().defaultTimeZone);
      const now = this.now();
      for (const event of built) {
        const body = JSON.stringify({ eventId: event.eventId, name, timestamp: new Date(now).toISOString(), data: event.data, cursor: null });
        for (const sub of subscriptions) if (this.enqueue(sub, name, event.eventId, body, now)) queued++;
      }
    }
    if (queued) this.wake();
    return queued;
  }

  /** The workout as Suunto sent it, or else as Suunto's API has it (one request). */
  private async summaryOf(user: User, settings: SuuntoAccountSettings, notice: WorkoutNotice): Promise<WorkoutSummary> {
    const timeZone = settings.timeZone ?? this.opts.store.getSettings().defaultTimeZone;
    const w = notice.workout;
    if (w && typeof w.activityId === "number" && typeof w.startTime === "number") return toWorkoutSummary({ ...w, workoutKey: notice.workoutKey }, "metric", timeZone);
    const activity = this.opts.pool.get(user)?.services.activity;
    if (!activity) throw new Error("Suunto is not connected for this account");
    // Counted as running: a shutdown waits for it, so a refreshed Suunto token is saved.
    const end = this.opts.pool.begin();
    try {
      return await activity.getWorkout({ workout_key: notice.workoutKey, units: "metric" });
    } finally {
      end();
    }
  }

  /** Queues one event; false when it was queued for this subscription recently, or the queue is full. */
  private enqueue(sub: EventSubscription, name: string, eventId: string, body: string, now: number): boolean {
    let seen = this.seen.get(name);
    if (!seen) this.seen.set(name, (seen = new Map()));
    for (const [key, at] of seen) {
      if (at > now - DEDUPE_MS && seen.size <= this.rememberLimit) break;
      seen.delete(key);
    }
    const key = `${sub.id}\n${eventId}`;
    if (seen.has(key)) return false;
    if (this.queued(name) >= MAX_QUEUED) {
      this.opts.log(`MCP events: the delivery queue is full; a new ${name} event was dropped`);
      return false;
    }
    seen.set(key, now);
    // The specification wants a webhook-id of the server's own (several subscriptions can share a receiver); ChatGPT wants the eventId.
    const webhookId = sub.dialect === "chatgpt" ? eventId : messageId();
    this.queue.push({ subscriptionId: sub.id, name, webhookId, body, attempts: 0, dueAt: now, sending: false });
    return true;
  }

  /**
   * Ends a subscription the app may no longer have. Under the specification the app is told with a
   * signed `terminated` envelope; ChatGPT does not take control envelopes.
   */
  private terminate(sub: EventSubscription, reason: string): void {
    // Only the first to end it sends the notice.
    if (!this.opts.events.delete(sub.id)) return;
    this.opts.log(`MCP events: a subscription ended (${reason})`);
    if (sub.dialect !== "spec" || this.closed) return;
    // Counted apart from events, so neither crowds out the other (subscriptions can be made and ended again and again).
    if (this.queued(TERMINATED) >= MAX_QUEUED) {
      this.opts.log("MCP events: the delivery queue is full; the notice that a subscription ended was dropped");
      return;
    }
    const body = JSON.stringify({ type: "terminated", error: { code: FORBIDDEN, message: "Forbidden", data: { reason } } });
    this.queue.push({ subscriptionId: sub.id, name: TERMINATED, webhookId: messageId("terminated"), body, attempts: 0, dueAt: this.now(), sending: false, ended: { url: sub.url, secrets: sub.secrets } });
    this.wake();
  }

  /** Sends what is due now, then waits for the next one. */
  wake(): void {
    if (this.closed) return;
    if (this.draining) {
      this.again = true;
      return;
    }
    clearTimeout(this.timer);
    this.timer = undefined;
    this.draining = this.drain().finally(() => {
      this.draining = undefined;
      if (this.again) {
        this.again = false;
        this.wake();
      } else {
        this.schedule();
      }
    });
  }

  /** Deliveries of one event name (or of the notices that a subscription ended) waiting. */
  private queued(name: string): number {
    let n = 0;
    for (const d of this.queue) if (d.name === name) n++;
    return n;
  }

  private schedule(): void {
    if (this.closed || !this.queue.length) return;
    let next = Infinity;
    for (const d of this.queue) next = Math.min(next, d.dueAt);
    this.timer = setTimeout(() => this.wake(), Math.max(0, next - this.now()));
    this.timer.unref();
  }

  private async drain(): Promise<void> {
    while (!this.closed) {
      const now = this.now();
      const batch = this.queue.filter((d) => !d.sending && d.dueAt <= now).slice(0, DELIVERY_BATCH);
      if (!batch.length) return;
      for (const d of batch) d.sending = true;
      await Promise.all(batch.map((d) => this.deliver(d)));
    }
  }

  private drop(d: Delivery): void {
    const i = this.queue.indexOf(d);
    if (i >= 0) this.queue.splice(i, 1);
  }

  /** Why the subscription may no longer get events (the account is not active, or the app's access was revoked); undefined when it may. */
  private refusal(sub: EventSubscription): string | undefined {
    const user = this.opts.store.getUser(sub.userId);
    if (!user || user.disabled || user.demo) return "Account not active";
    return this.opts.store.familyActive(sub.tokenFamily) ? undefined : "Access revoked";
  }

  /** One attempt. Every path drops the delivery or moves its next attempt, so drain() cannot loop on it. */
  private async deliver(d: Delivery): Promise<void> {
    try {
      let target: { url: string; secrets: string[]; sub?: EventSubscription };
      if (d.ended) {
        target = d.ended;
      } else {
        const sub = this.opts.events.get(d.subscriptionId, this.now());
        if (!sub || sub.expiresAt <= this.now()) {
          this.drop(d);
          return;
        }
        const refused = this.refusal(sub);
        if (refused) {
          this.drop(d);
          this.terminate(sub, refused);
          return;
        }
        target = { url: sub.url, secrets: sub.secrets, sub };
      }
      const host = hostOf(target.url);
      const what = d.ended ? "the end of a subscription" : d.name;
      const secrets = target.secrets.map(webhookSecretBytes).filter((s): s is Buffer => !!s);
      let status: number | undefined;
      let problem: DeliveryProblem | undefined;
      try {
        const answer = await this.send(target.url, webhookHeaders(secrets, d.webhookId, d.subscriptionId, d.body, this.now()), d.body);
        status = answer.status;
        problem = statusProblem(status);
      } catch (error) {
        problem = error instanceof WebhookError ? error.problem : "connection_refused";
      }
      if (this.closed) return;
      const at = this.now();
      if (target.sub) this.opts.events.recordAttempt(target.sub.id, problem, at);
      if (!problem) {
        this.drop(d);
        this.opts.log(`MCP events: delivered ${what} to ${host}`);
        return;
      }
      d.attempts++;
      const delay = this.retryDelays[d.attempts - 1];
      // 410: the receiver does not want it; 413: it will never fit. Neither is tried again.
      if (status === 410 || status === 413 || delay === undefined) {
        this.drop(d);
        this.opts.log(`MCP events: gave up delivering ${what} to ${host} after ${d.attempts} attempt(s) (${problem}${status ? `, HTTP ${status}` : ""})`);
        return;
      }
      d.dueAt = at + delay;
      d.sending = false;
    } catch (error) {
      this.drop(d);
      if (!this.closed) this.opts.log(`MCP events: a delivery failed: ${redactForLog((error as Error).message, [])}`);
    }
  }

  /** Hourly, with the store's cleanup: ends subscriptions whose access was revoked meanwhile, and removes expired ones. */
  cleanup(): void {
    for (const sub of this.opts.events.allLive(this.now())) {
      const refused = this.refusal(sub);
      if (refused) this.terminate(sub, refused);
    }
    this.opts.events.cleanup(this.now());
  }

  /** Stops sending; waits a moment for deliveries in flight. Unsent ones are lost (they are only in memory). */
  async close(): Promise<void> {
    this.closed = true;
    clearTimeout(this.timer);
    if (this.draining) {
      let limit: NodeJS.Timeout | undefined;
      await Promise.race([this.draining, new Promise<void>((resolve) => (limit = setTimeout(resolve, CLOSE_WAIT_MS)))]);
      clearTimeout(limit);
    }
    if (this.queue.length) this.opts.log(`MCP events: ${this.queue.length} event(s) were not delivered before the stop`);
    this.queue.length = 0;
  }
}

/** What a renewal reports about the deliveries so far. */
function deliveryStatus(sub: EventSubscription): Record<string, unknown> {
  return {
    active: true,
    lastDeliveryAt: sub.lastDeliveryAt === undefined ? null : new Date(sub.lastDeliveryAt).toISOString(),
    lastError: sub.lastError ?? null,
    ...(sub.failedSince !== undefined ? { failedSince: new Date(sub.failedSince).toISOString() } : {}),
  };
}
