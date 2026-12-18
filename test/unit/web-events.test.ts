/**
 * MCP Events (webhook delivery): the events/* methods, the callback verification, Suunto's
 * notifications and the signed deliveries. Callbacks go to an injected sender; Suunto is the
 * in-process mock.
 */
import { createHmac, randomBytes } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import type { WireWorkout } from "../../src/activity/types.js";
import { hashPassword } from "../../src/web/crypto.js";
import { SECRET_GRACE_MS, type EventStore } from "../../src/web/event-store.js";
import { DAILY_ACTIVITY_CREATED, RECOVERY_CREATED, ROUTE_SAVED, SLEEP_CREATED } from "../../src/web/event-types.js";
import {
  canonicalJson,
  DEFAULT_TTL_MS,
  eventDialect,
  EVENTS_EXTENSION,
  MAX_CONCURRENT_VERIFICATIONS,
  MAX_QUEUED,
  MAX_SUBSCRIPTIONS_PER_USER,
  MAX_TTL_MS,
  MIN_TTL_MS,
  RETRY_DELAYS_MS,
  VERIFIED_FOR_MS,
  VERIFY_LIMIT,
  WORKOUT_CREATED,
} from "../../src/web/events.js";
import { CATALOGS, LOCALES } from "../../src/web/i18n/index.js";
import { createWebApp, webOptionsFromEnv, type WebApp } from "../../src/web/server.js";
import { SUUNTO_WEBHOOK_PATH, suuntoNotice, validSuuntoSignature } from "../../src/web/suunto-webhook.js";
import { messageId, statusProblem, WEBHOOK_TIMEOUT_MS, webhookSecretBytes, webhookSender, webhookSignature, WebhookError, type WebhookSender } from "../../src/web/webhooks.js";
import { messagesOf } from "../helpers/mcp-client.js";
import { startMockSuunto, type MockSuunto } from "../helpers/mock-suunto.js";
import { Browser, connectMcp, connectSuunto, setBase, TestOAuthClient } from "../helpers/web-client.js";

const PASSWORD = "correct horse battery";
const NOTIFICATION_SECRET = "suunto-notification-secret-4711";
const newSecret = () => `whsec_${randomBytes(32).toString("base64")}`;
const settle = (ms = 100) => new Promise((r) => setTimeout(r, ms));

// Suunto's own examples (apizone.suunto.com/webhooks).
const SLEEP_SAMPLE = {
  timestamp: "2025-01-05T23:29:00.000+02:00",
  entryData: {
    DeepSleepDuration: 2850,
    LightSleepDuration: 22470,
    REMSleepDuration: 5280,
    Duration: 32460,
    HRAvg: 45,
    HRMin: 42,
    SleepQualityScore: 81,
    SleepId: 1736112540,
    BedtimeStart: "2025-01-05T23:29:00.000+02:00",
    BedtimeEnd: "2025-01-06T08:30:00.000+02:00",
    MaxSpo2: 1,
    Altitude: 12,
    AvgHRV: 47,
    AvgHRVSampleCount: 107,
    IsNap: false,
    SleepOnsetLatencyDuration: 1200,
    WakeAfterSleepOnsetDuration: 630,
    WakeBeforeOffBedDuration: 30,
    DateTime: "2025-01-05T23:29:00.000+02:00",
  },
};
const RECOVERY_SAMPLE = { timestamp: "2025-01-05T23:29:00.000+02:00", entryData: { Balance: 0.93, StressState: 3 } };
const ACTIVITY_SAMPLES = [
  { timestamp: "2024-12-10T14:50:00.000+02:00", entryData: { HR: 71, StepCount: 169, EnergyConsumption: 29308 } },
  { timestamp: "2024-12-10T15:00:00.000+02:00", entryData: { HR: 75, StepCount: 200, EnergyConsumption: 31000 } },
];
const ROUTE = {
  id: "route123",
  description: "A scenic trail through the mountains.",
  visibility: "public",
  activityIds: [101, 102],
  startPoint: { altitude: 150.5, latitude: 60.192059, longitude: 24.945831 },
  centerPoint: { altitude: 200.0, latitude: 60.2, longitude: 24.95 },
  endPoint: { altitude: 100.0, latitude: 60.203038, longitude: 24.960817 },
  created: 1702215600000,
  averageSpeed: 5.8,
  totalDistance: 12345.67,
  modified: 1702302000000,
  watchEnabled: true,
  turnWaypointsEnabled: true,
};

async function until(check: () => boolean, ms = 3000): Promise<void> {
  const end = Date.now() + ms;
  while (!check()) {
    if (Date.now() > end) throw new Error("timed out");
    await settle(10);
  }
}

interface Call {
  url: string;
  headers: Record<string, string>;
  body: string;
}

/** The callback endpoints: records every POST, echoes verification challenges unless told otherwise. */
function callbacks() {
  const calls: Call[] = [];
  const echo = (call: Call) => {
    const body = JSON.parse(call.body) as { type?: string; challenge?: string };
    return body.type === "verification" ? { status: 200, body: JSON.stringify({ challenge: body.challenge }) } : { status: 200, body: "" };
  };
  type Answer = (call: Call) => { status: number; body: string } | Promise<{ status: number; body: string }>;
  let answer: Answer = echo;
  const send: WebhookSender = async (url, headers, body) => {
    const call = { url, headers, body };
    calls.push(call);
    return answer(call);
  };
  return {
    calls,
    send,
    answer(fn: Answer) {
      answer = fn;
    },
    reset() {
      calls.length = 0;
      answer = echo;
    },
    echo,
    /** The workout.created deliveries to a callback. */
    deliveries: (url: string) => calls.filter((c) => c.url === url && (JSON.parse(c.body) as { type?: string }).type === undefined),
    /** Control envelopes other than the verification (terminated). */
    notices: (url: string) => calls.filter((c) => c.url === url && !["verification", undefined].includes((JSON.parse(c.body) as { type?: string }).type)),
    verifications: (url: string) => calls.filter((c) => c.url === url && (JSON.parse(c.body) as { type?: string }).type === "verification"),
  };
}

/** Checked as a receiver would, by the Standard Webhooks rules, not with the server's code. */
function signedBy(secret: string, call: Call): boolean {
  const key = Buffer.from(secret.slice("whsec_".length), "base64");
  const mac = createHmac("sha256", key).update(`${call.headers["webhook-id"]}.${call.headers["webhook-timestamp"]}.${call.body}`).digest("base64");
  return call.headers["webhook-signature"]!.split(" ").includes(`v1,${mac}`);
}

let rpcId = 1;

/** One JSON-RPC request to /mcp, as an app sends events/* methods. */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
async function rpc(base: string, token: string, method: string, params?: unknown): Promise<any> {
  const res = await fetch(`${base}/mcp`, {
    method: "POST",
    headers: { authorization: `Bearer ${token}`, "content-type": "application/json", accept: "application/json, text/event-stream", "mcp-protocol-version": "2025-06-18" },
    body: JSON.stringify({ jsonrpc: "2.0", id: rpcId++, method, ...(params === undefined ? {} : { params }) }),
  });
  expect(res.status).toBe(200);
  return (await messagesOf(res))[0];
}

const initialize = { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "events-test", version: "1.0.0" } };

/** Suunto's notification, signed like Suunto signs it (hex HMAC-SHA256 of the raw body). */
async function notify(base: string, payload: unknown, signature?: string): Promise<Response> {
  const body = typeof payload === "string" ? payload : JSON.stringify(payload);
  return fetch(`${base}${SUUNTO_WEBHOOK_PATH}`, {
    method: "POST",
    headers: { "content-type": "application/json", "x-hmac-sha256-signature": signature ?? createHmac("sha256", NOTIFICATION_SECRET).update(body).digest("hex") },
    body,
  });
}

async function start(opts: { secret?: string; send: WebhookSender; retryDelaysMs?: number[]; verifyLimit?: number; rememberLimit?: number; dataDir?: string; server?: Server }) {
  const server = opts.server ?? createServer();
  if (!opts.server) await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  setBase(base);
  const mock: MockSuunto = await startMockSuunto({ redirectUris: [`${base}/suunto/callback`] });
  const logs: string[] = [];
  const web: WebApp = await createWebApp({
    publicUrl: new URL(base),
    host: "127.0.0.1",
    port: 0,
    dataDir: opts.dataDir ?? ":memory:",
    operator: mock.env(),
    callLimits: { perMinute: 0, perUserPerDay: 0 },
    ...(opts.secret !== undefined ? { suuntoWebhookSecret: opts.secret } : {}),
    sendWebhook: opts.send,
    eventRetryDelaysMs: opts.retryDelaysMs ?? [20, 20, 20],
    ...(opts.verifyLimit ? { eventVerifyLimit: opts.verifyLimit } : {}),
    ...(opts.rememberLimit ? { eventRememberLimit: opts.rememberLimit } : {}),
    log: (m) => void logs.push(m),
  });
  const handler = web.app;
  server.on("request", handler);
  return {
    base,
    web,
    mock,
    logs,
    server,
    async stop(keepServer = false) {
      server.off("request", handler);
      if (!keepServer) {
        await new Promise<void>((r) => server.close(() => r()));
        server.closeAllConnections();
      }
      await web.close();
      await mock.close();
    },
  };
}

/** A signed-in account with Suunto connected, and an access token for its AI app. */
async function account(base: string, email: string) {
  setBase(base);
  const browser = new Browser();
  expect((await browser.signup(email, PASSWORD)).status).toBe(303);
  expect((await connectSuunto(browser)).res.status).toBe(303);
  return { browser, token: await tokenFor(browser) };
}

async function tokenFor(browser: Browser): Promise<string> {
  const oauth = new TestOAuthClient(browser);
  const client = await connectMcp(oauth);
  await client.close();
  return oauth.savedTokens!.access_token;
}

describe("Standard Webhooks signatures", () => {
  it("signs like the Standard Webhooks example", () => {
    const secret = webhookSecretBytes("whsec_MfKQ9r8GKYqrTwjUPD8ILPZIo2LaLaSw")!;
    expect(webhookSignature([secret], "msg_p5jXN8AQM9LWM0D4loKWxJek", 1614265330, '{"test": 2432232314}')).toBe("v1,g0hM9SsE+OTPJTGt/tmIKtSyZlE3uFJELVlNIOLJ1OE=");
  });

  it("signs with each secret while a replaced one still counts", () => {
    const a = randomBytes(32);
    const b = randomBytes(32);
    const both = webhookSignature([a, b], "msg_x", 1, "{}").split(" ");
    expect(both).toEqual([webhookSignature([a], "msg_x", 1, "{}"), webhookSignature([b], "msg_x", 1, "{}")]);
  });

  it("takes only whsec_ secrets of 24 to 64 bytes in canonical base64", () => {
    for (const n of [24, 32, 64]) expect(webhookSecretBytes(`whsec_${randomBytes(n).toString("base64")}`)?.length).toBe(n);
    for (const bad of [
      `whsec_${randomBytes(23).toString("base64")}`,
      `whsec_${randomBytes(65).toString("base64")}`,
      randomBytes(32).toString("base64"),
      // Unused bits set (decodes, but is not canonical), and the URL-safe alphabet.
      `whsec_${"A".repeat(42)}B=`,
      `whsec_${"_".repeat(43)}=`,
      `whsec_${randomBytes(32).toString("base64")}\n`,
      "whsec_",
      42,
      undefined,
    ]) {
      expect(webhookSecretBytes(bad), String(bad)).toBeUndefined();
    }
  });

  it("makes message ids of the allowed characters", () => {
    expect(messageId()).toMatch(/^msg_[A-Za-z0-9_-]{24}$/);
    expect(messageId("verification")).toMatch(/^msg_verification_[A-Za-z0-9_-]{24}$/);
    expect(messageId()).not.toBe(messageId());
  });

  it("maps HTTP statuses to the extension's problems", () => {
    expect([200, 204, 299].map(statusProblem)).toEqual([undefined, undefined, undefined]);
    expect([301, 302, 400, 404, 410, 413].map(statusProblem)).toEqual(Array(6).fill("http_4xx"));
    expect([500, 503].map(statusProblem)).toEqual(["http_5xx", "http_5xx"]);
  });

  it("recognizes ChatGPT by where its sign-in returns, not by its name", () => {
    expect(eventDialect({ name: "ChatGPT", redirectUris: ["https://chatgpt.com/connector_platform_oauth_redirect"] })).toBe("chatgpt");
    expect(eventDialect({ redirectUris: ["https://chatgpt.com/connector/oauth/abc_123"] })).toBe("chatgpt");
    expect(eventDialect({ name: "ChatGPT", redirectUris: ["https://evil.example/cb"] })).toBe("spec");
    expect(eventDialect({ name: "ChatGPT", redirectUris: ["https://chatgpt.com/connector_platform_oauth_redirect", "https://evil.example/cb"] })).toBe("spec");
    expect(eventDialect({ name: "Claude", redirectUris: ["https://claude.ai/api/mcp/auth_callback"] })).toBe("spec");
    expect(eventDialect(undefined)).toBe("spec");
  });

  it("sorts object keys at every depth for subscription keys", () => {
    expect(canonicalJson({ b: 1, a: { d: [1, { z: 1, y: 2 }], c: null } })).toBe('{"a":{"c":null,"d":[1,{"y":2,"z":1}]},"b":1}');
    expect(canonicalJson({})).toBe("{}");
  });
});

describe("the webhook sender", () => {
  let server: Server;
  let url: string;
  const received: string[] = [];
  let reply: (res: import("node:http").ServerResponse) => void = (res) => res.end("ok");

  beforeAll(async () => {
    server = createServer((req, res) => {
      received.push(req.url ?? "");
      req.resume();
      reply(res);
    });
    await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
    url = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  });
  afterAll(async () => {
    server.closeAllConnections();
    await new Promise<void>((r) => server.close(() => r()));
  });
  beforeEach(() => {
    received.length = 0;
    reply = (res) => res.end("ok");
  });

  it("refuses plain http and private addresses before connecting", async () => {
    const send = webhookSender();
    const https = url.replace("http:", "https:");
    for (const target of [`${url}/a`, `${https}/b`, "https://[::1]:1/c", "https://10.0.0.1/d", "https://localhost/e"]) {
      await expect(send(target, {}, "{}"), target).rejects.toMatchObject({ problem: "connection_refused" });
    }
    expect(received).toEqual([]);
  });

  it("posts the body with the headers, and reads at most 4 KB of the answer", async () => {
    let got: { headers: Record<string, unknown>; body: string } | undefined;
    server.removeAllListeners("request");
    server.on("request", (req, res) => {
      const chunks: Buffer[] = [];
      req.on("data", (c: Buffer) => chunks.push(c));
      req.on("end", () => {
        got = { headers: req.headers, body: Buffer.concat(chunks).toString() };
        res.writeHead(202).end("x".repeat(100_000));
      });
    });
    const answer = await webhookSender({ allowPrivate: true })(`${url}/hook`, { "webhook-id": "msg_1" }, '{"a":1}');
    expect(answer.status).toBe(202);
    expect(answer.body.length).toBe(4096);
    expect(got).toMatchObject({ body: '{"a":1}', headers: { "webhook-id": "msg_1", "content-length": "7" } });
    server.removeAllListeners("request");
    server.on("request", (req, res) => {
      received.push(req.url ?? "");
      req.resume();
      reply(res);
    });
  });

  it("does not follow redirects", async () => {
    reply = (res) => res.writeHead(302, { location: `${url}/elsewhere` }).end();
    const answer = await webhookSender({ allowPrivate: true })(`${url}/hook`, {}, "{}");
    expect(answer.status).toBe(302);
    expect(received).toEqual(["/hook"]);
  });

  it("gives up on an endpoint that does not answer in time", async () => {
    reply = () => {};
    const started = Date.now();
    await expect(webhookSender({ allowPrivate: true, timeoutMs: 150 })(`${url}/slow`, {}, "{}")).rejects.toMatchObject({ problem: "timeout" });
    expect(Date.now() - started).toBeLessThan(2000);
    expect(WEBHOOK_TIMEOUT_MS).toBe(10_000);
  });

  it("reports a closed port as connection_refused", async () => {
    const closed = createServer();
    await new Promise<void>((r) => closed.listen(0, "127.0.0.1", r));
    const port = (closed.address() as AddressInfo).port;
    await new Promise<void>((r) => closed.close(() => r()));
    const error = await webhookSender({ allowPrivate: true })(`http://127.0.0.1:${port}/`, {}, "{}").catch((e: unknown) => e);
    expect(error).toBeInstanceOf(WebhookError);
    expect((error as WebhookError).problem).toBe("connection_refused");
  });
});

describe("Suunto's notifications", () => {
  const body = Buffer.from('{"type":"WORKOUT_CREATED"}');
  const mac = createHmac("sha256", "s3cret").update(body).digest();

  it("checks the HMAC of the raw body", () => {
    expect(validSuuntoSignature("s3cret", body, mac.toString("hex"))).toBe(true);
    expect(validSuuntoSignature("s3cret", body, mac.toString("hex").toUpperCase())).toBe(true);
    expect(validSuuntoSignature("s3cret", body, mac.toString("base64"))).toBe(true);
    expect(validSuuntoSignature("other", body, mac.toString("hex"))).toBe(false);
    expect(validSuuntoSignature("s3cret", Buffer.from(`${body} `), mac.toString("hex"))).toBe(false);
    expect(validSuuntoSignature("s3cret", body, mac.toString("hex").slice(2))).toBe(false);
    expect(validSuuntoSignature("s3cret", body, undefined)).toBe(false);
    expect(validSuuntoSignature("s3cret", body, "")).toBe(false);
  });

  it("reads new workouts in the current and the older form", () => {
    const key = "5e3be95baba83c5b178100AB";
    const workout = { workoutKey: key, activityId: 1, startTime: 1 } as unknown as WireWorkout;
    expect(suuntoNotice(Buffer.from(JSON.stringify({ type: "WORKOUT_CREATED", username: "ann", workout })))).toEqual({ kind: "workout", username: "ann", workoutKey: key.toLowerCase(), workout });
    expect(suuntoNotice(Buffer.from(JSON.stringify({ username: "ann", workoutid: key })))).toEqual({ kind: "workout", username: "ann", workoutKey: key.toLowerCase() });
    expect(suuntoNotice(Buffer.from(`username=ann&workoutid=${key}`))).toEqual({ kind: "workout", username: "ann", workoutKey: key.toLowerCase() });
    for (const other of [
      { type: "ROUTE_CREATED", username: "ann", workout },
      { type: "WORKOUT_CREATED", workout },
      { type: "WORKOUT_CREATED", username: "ann", workout: { workoutKey: "../../etc" } },
      { username: "ann", workoutid: `${key}0` },
      [{ username: "ann", workoutid: key }],
    ]) {
      expect(suuntoNotice(Buffer.from(JSON.stringify(other))), JSON.stringify(other)).toBeUndefined();
    }
  });

  it("reads sleep, recovery, 24/7 activity and routes, also a route without type as in Suunto's older example", () => {
    const read = (body: unknown) => suuntoNotice(Buffer.from(JSON.stringify(body)));
    expect(read({ type: "SUUNTO_247_SLEEP_CREATED", username: "ann", samples: [SLEEP_SAMPLE] })).toEqual({ kind: "sleep", username: "ann", samples: [SLEEP_SAMPLE] });
    expect(read({ type: "SUUNTO_247_RECOVERY_CREATED", username: "ann", samples: [RECOVERY_SAMPLE] })).toEqual({ kind: "recovery", username: "ann", samples: [RECOVERY_SAMPLE] });
    expect(read({ type: "SUUNTO_247_ACTIVITY_CREATED", username: "ann", samples: ACTIVITY_SAMPLES })).toEqual({ kind: "daily_activity", username: "ann", samples: ACTIVITY_SAMPLES });
    expect(read({ type: "ROUTE_CREATED", username: "ann", route: ROUTE })).toEqual({ kind: "route", username: "ann", route: ROUTE });
    expect(read({ username: "ann", route: ROUTE })).toEqual({ kind: "route", username: "ann", route: ROUTE });
    for (const other of [
      { type: "SUUNTO_247_SLEEP_CREATED", username: "ann" },
      { type: "SUUNTO_247_SLEEP_CREATED", username: "ann", samples: {} },
      { type: "SUUNTO_247_SLEEP_CREATED", samples: [SLEEP_SAMPLE] },
      { type: "ROUTE_CREATED", username: "ann" },
      { type: "SOMETHING_NEW", username: "ann", samples: [SLEEP_SAMPLE] },
    ]) {
      expect(read(other), JSON.stringify(other)).toBeUndefined();
    }
  });

  it("are configured with SUUNTO_WEBHOOK_SECRET or SUUNTO_WEBHOOK_SECRET_FILE", () => {
    expect(webOptionsFromEnv({ SUUNTO_WEBHOOK_SECRET: " abc " }, {}, () => {}).suuntoWebhookSecret).toBe("abc");
    expect(webOptionsFromEnv({}, {}, () => {}).suuntoWebhookSecret).toBeUndefined();
  });
});

describe("MCP Events", () => {
  const cb = callbacks();
  const LIMIT = 100;
  let app: Awaited<ReturnType<typeof start>>;
  let token: string;
  /** Another account's token (no Suunto connection). */
  let other: string;
  let userId: string;
  let run: WireWorkout;
  let dive: WireWorkout;
  let username: string;
  let host = 0;
  /** A callback on a host of its own: the verification limit counts per host. */
  const hook = () => `https://hooks${++host}.example.com/mcp-events`;

  const subscribe = (url: string, secret: string, extra: Record<string, unknown> = {}, as = token) =>
    rpc(app.base, as, "events/subscribe", { name: WORKOUT_CREATED, delivery: { mode: "webhook", url, secret }, ...extra });

  beforeAll(async () => {
    // This account verifies many callbacks; the limit test below runs into this one.
    app = await start({ secret: NOTIFICATION_SECRET, send: cb.send, verifyLimit: LIMIT });
    ({ token } = await account(app.base, "admin@example.com"));
    userId = app.web.ctx.store.getUserByEmail("admin@example.com")!.id;
    app.web.ctx.store.createUser("other@example.com", await hashPassword(PASSWORD), false);
    const browser = new Browser();
    expect((await browser.login("other@example.com", PASSWORD)).status).toBe(303);
    other = await tokenFor(browser);
    username = app.web.ctx.store.getSuuntoSettings(userId)!.username;
    run = app.mock.state.workouts.find((w) => w.activityId === 1)!;
    dive = app.mock.state.workouts.find((w) => w.activityId === 78)!;
  });
  afterAll(() => app.stop());
  beforeEach(() => {
    cb.reset();
    setBase(app.base);
  });

  it("advertises the extension, also as the top-level capability ChatGPT reads", async () => {
    const answer = await rpc(app.base, token, "initialize", initialize);
    expect(answer.result.capabilities.extensions).toEqual({ [EVENTS_EXTENSION]: {} });
    expect(answer.result.capabilities.events).toEqual({});
    expect(answer.result.capabilities.tools).toBeDefined();
  });

  it("lists its events with webhook delivery", async () => {
    const answer = await rpc(app.base, token, "events/list", {});
    expect(answer.result.resultType).toBe("complete");
    expect(answer.result.events.map((e: { name: string }) => e.name)).toEqual([WORKOUT_CREATED, SLEEP_CREATED, RECOVERY_CREATED, DAILY_ACTIVITY_CREATED, ROUTE_SAVED]);
    for (const event of answer.result.events) {
      expect(event, event.name).toMatchObject({ title: expect.any(String), description: expect.any(String), delivery: ["webhook"], inputSchema: { type: "object" }, payloadSchema: { type: "object" } });
    }
  });

  it("verifies the callback with a signed challenge before it subscribes", async () => {
    const url = hook();
    const secret = newSecret();
    const before = Date.now();
    const answer = await subscribe(url, secret);
    expect(answer.error).toBeUndefined();
    const { id, refreshBefore, cursor, resultType } = answer.result;
    expect(resultType).toBe("complete");
    expect(id).toMatch(/^sub_[0-9a-f]{32}$/);
    expect(cursor).toBeNull();
    const expires = Date.parse(refreshBefore);
    expect(expires).toBeGreaterThanOrEqual(before + DEFAULT_TTL_MS);
    expect(expires).toBeLessThanOrEqual(Date.now() + DEFAULT_TTL_MS);
    const [check] = cb.verifications(url);
    expect(cb.calls).toHaveLength(1);
    expect(check!.headers).toMatchObject({ "content-type": "application/json", "x-mcp-subscription-id": id });
    expect(check!.headers["webhook-id"]).toMatch(/^msg_verification_/);
    expect(Math.abs(Number(check!.headers["webhook-timestamp"]) - Date.now() / 1000)).toBeLessThan(5);
    expect(signedBy(secret, check!)).toBe(true);
    expect(JSON.parse(check!.body)).toEqual({ type: "verification", challenge: expect.stringMatching(/^[A-Za-z0-9_-]{32}$/) });
    expect(app.logs.some((l) => l.includes(new URL(url).host))).toBe(true);
    expect(app.logs.join("\n")).not.toContain(secret);
  });

  it("renews the same subscription without asking the callback again, and reports its deliveries", async () => {
    const url = hook();
    const first = await subscribe(url, newSecret(), { arguments: { sport: "run" } });
    cb.reset();
    const again = await subscribe(url, newSecret(), { arguments: { sport: "run" } });
    expect(again.result.id).toBe(first.result.id);
    expect(cb.calls).toEqual([]);
    expect(again.result.deliveryStatus).toEqual({ active: true, lastDeliveryAt: null, lastError: null });
    // Other arguments are another subscription; the callback was verified just now.
    const other = await subscribe(url, newSecret(), { arguments: { sport: "bike" } });
    expect(other.result.id).not.toBe(first.result.id);
    expect(cb.calls).toEqual([]);
  });

  it("refuses callbacks that do not pass the verification, and keeps nothing", async () => {
    const cases: [(call: Call) => { status: number; body: string }, string][] = [
      (() => ({ status: 200, body: JSON.stringify({ challenge: "wrong" }) })) as never,
      () => ({ status: 200, body: "not json" }),
      () => ({ status: 404, body: "" }),
      () => ({ status: 500, body: "" }),
      () => ({ status: 302, body: "" }),
    ].map((fn, i) => [fn, ["challenge_failed", "challenge_failed", "http_4xx", "http_5xx", "http_4xx"][i]!]);
    for (const [answer, reason] of cases) {
      cb.answer(answer);
      const result = await subscribe(hook(), newSecret());
      expect(result.error, reason).toMatchObject({ code: -32027, data: { reason } });
    }
    cb.answer(() => {
      throw new WebhookError("timeout");
    });
    expect((await subscribe(hook(), newSecret())).error).toMatchObject({ code: -32027, data: { reason: "timeout" } });
    const stored = app.web.ctx.store.db.prepare("SELECT url FROM mcp_subscriptions").all() as { url: string }[];
    expect(stored.filter((s) => cb.calls.some((c) => c.url === s.url))).toEqual([]);
  });

  it("answers wrong requests with the extension's errors", async () => {
    const url = hook();
    const secret = newSecret();
    const send = (params: unknown) => rpc(app.base, token, "events/subscribe", params);
    expect((await send({ name: "route.created", delivery: { url, secret } })).error).toMatchObject({ code: -32023, data: { kind: "event" } });
    expect((await send({ name: WORKOUT_CREATED, delivery: { mode: "push" } })).error).toMatchObject({ code: -32026, data: { feature: "deliveryMode", value: "push" } });
    for (const params of [
      { delivery: { url, secret } },
      { name: WORKOUT_CREATED },
      { name: WORKOUT_CREATED, delivery: { url, secret: "whsec_c2hvcnQ=" } },
      { name: WORKOUT_CREATED, delivery: { url, secret: secret.slice(6) } },
      { name: WORKOUT_CREATED, delivery: { url: url.replace("https:", "http:"), secret } },
      { name: WORKOUT_CREATED, delivery: { url: "https://user:pw@hooks.example.com/", secret } },
      { name: WORKOUT_CREATED, delivery: { url: "not a url", secret } },
      { name: WORKOUT_CREATED, delivery: { url, secret }, arguments: { sport: "quidditch" } },
      { name: WORKOUT_CREATED, delivery: { url, secret }, arguments: { sport: "run", since: "2026-01-01" } },
      { name: SLEEP_CREATED, delivery: { url, secret }, arguments: { sport: "run" } },
      { name: WORKOUT_CREATED, delivery: { url, secret }, arguments: [] },
      { name: WORKOUT_CREATED, delivery: { url, secret }, ttlMs: -1 },
      { name: WORKOUT_CREATED, delivery: { url, secret }, ttlMs: "1h" },
    ]) {
      expect((await send(params)).error, JSON.stringify(params)).toMatchObject({ code: -32602 });
    }
    expect(cb.calls).toEqual([]);
  });

  it("grants lifetimes between the minimum and the maximum", async () => {
    const url = hook();
    const expiry = async (ttlMs: unknown) => Date.parse((await subscribe(url, newSecret(), { ttlMs })).result.refreshBefore) - Date.now();
    expect(await expiry(1000)).toBeGreaterThan(MIN_TTL_MS - 2000);
    expect(await expiry(1000)).toBeLessThanOrEqual(MIN_TTL_MS);
    expect(await expiry(30 * 86_400_000)).toBeGreaterThan(MAX_TTL_MS - 2000);
    expect(await expiry(null)).toBeGreaterThan(MAX_TTL_MS - 2000);
    expect(await expiry(2 * 3600_000)).toBeGreaterThan(2 * 3600_000 - 2000);
  });

  it("limits the subscriptions of an account, but a renewal always works", async () => {
    app.web.ctx.store.db.prepare("DELETE FROM mcp_subscriptions").run();
    const urls = Array.from({ length: MAX_SUBSCRIPTIONS_PER_USER }, hook);
    for (const url of urls) expect((await subscribe(url, newSecret())).error).toBeUndefined();
    expect((await subscribe(hook(), newSecret())).error).toMatchObject({ code: -32025, data: { limit: "subscriptions", max: MAX_SUBSCRIPTIONS_PER_USER } });
    expect((await subscribe(urls[0]!, newSecret())).error).toBeUndefined();
    app.web.ctx.store.db.prepare("DELETE FROM mcp_subscriptions").run();
  });

  it("limits callback verifications per account, so one account cannot block a host for others", async () => {
    // Failed checks count too (each one was a POST).
    cb.answer((call) => (call.url.startsWith("https://busy.example.com/") ? { status: 404, body: "" } : cb.echo(call)));
    const answers = [];
    for (let i = 0; i <= LIMIT; i++) answers.push(await subscribe(`https://busy.example.com/hook/${i}`, newSecret(), {}, other));
    expect(answers.slice(0, LIMIT).map((a) => a.error.code)).toEqual(Array(LIMIT).fill(-32027));
    expect(answers[LIMIT].error).toMatchObject({ code: -32025, data: { limit: "verifications", max: LIMIT } });
    expect(cb.verifications(`https://busy.example.com/hook/${LIMIT}`)).toEqual([]);
    expect(VERIFY_LIMIT).toBe(10);
    // The same host, for another account; and no other host for the account that used up its checks.
    cb.answer(cb.echo);
    expect((await subscribe("https://busy.example.com/hook/mine", newSecret())).error).toBeUndefined();
    expect((await subscribe(hook(), newSecret(), {}, other)).error).toMatchObject({ code: -32025, data: { limit: "verifications" } });
    app.web.ctx.store.db.prepare("DELETE FROM mcp_subscriptions").run();
  });

  it("verifies only a few callbacks at the same time; the others wait their turn", async () => {
    const pending: (() => void)[] = [];
    let inFlight = 0;
    let most = 0;
    cb.answer(async (call) => {
      inFlight++;
      most = Math.max(most, inFlight);
      await new Promise<void>((resolve) => pending.push(resolve));
      inFlight--;
      return cb.echo(call);
    });
    const urls = Array.from({ length: MAX_CONCURRENT_VERIFICATIONS + 2 }, hook);
    const answers = Promise.all(urls.map((url) => subscribe(url, newSecret())));
    await until(() => pending.length === MAX_CONCURRENT_VERIFICATIONS);
    await settle();
    expect(pending).toHaveLength(MAX_CONCURRENT_VERIFICATIONS);
    while (cb.calls.length < urls.length || pending.length) {
      pending.shift()?.();
      await settle(10);
    }
    expect((await answers).map((a) => a.error)).toEqual(urls.map(() => undefined));
    expect(most).toBe(MAX_CONCURRENT_VERIFICATIONS);
    app.web.ctx.store.db.prepare("DELETE FROM mcp_subscriptions").run();
  });

  it("refuses a verification when too many wait, without counting it against the account", async () => {
    app.web.ctx.store.db.prepare("DELETE FROM mcp_subscriptions").run();
    app.web.ctx.store.createUser("third@example.com", await hashPassword(PASSWORD), false);
    setBase(app.base);
    const browser = new Browser();
    expect((await browser.login("third@example.com", PASSWORD)).status).toBe(303);
    const third = await tokenFor(browser);
    const pending: (() => void)[] = [];
    cb.answer(async (call) => {
      await new Promise<void>((resolve) => pending.push(resolve));
      return cb.echo(call);
    });
    // 4 running and 16 waiting (all of this account's 20 subscriptions).
    const held = Promise.all(Array.from({ length: MAX_SUBSCRIPTIONS_PER_USER }, () => subscribe(hook(), newSecret())));
    await until(() => pending.length === MAX_CONCURRENT_VERIFICATIONS);
    await settle();
    // Another account is refused for now, as often as it tries, and it loses none of its checks.
    for (let i = 0; i <= LIMIT; i++) {
      expect((await subscribe(hook(), newSecret(), {}, third)).error).toMatchObject({ code: -32025, data: { limit: "concurrentVerifications" } });
    }
    while (pending.length || cb.calls.length < MAX_SUBSCRIPTIONS_PER_USER) {
      pending.shift()?.();
      await settle(10);
    }
    expect((await held).map((a) => a.error)).toEqual(Array(MAX_SUBSCRIPTIONS_PER_USER).fill(undefined));
    cb.answer(cb.echo);
    expect((await subscribe(hook(), newSecret(), {}, third)).error).toBeUndefined();
    app.web.ctx.store.db.prepare("DELETE FROM mcp_subscriptions").run();
  });

  it("checks a callback again after a day, and a new subscription does not move that day", async () => {
    const url = hook();
    await subscribe(url, newSecret(), { arguments: { sport: "run" } });
    const dayAgo = Date.now() - VERIFIED_FOR_MS + 60_000;
    app.web.ctx.store.db.prepare("UPDATE mcp_subscriptions SET verified_at = ? WHERE url = ?").run(dayAgo, url);
    cb.reset();
    const second = await subscribe(url, newSecret(), { arguments: { sport: "bike" } });
    expect(cb.calls).toEqual([]);
    expect((app.web.ctx.store.db.prepare("SELECT verified_at FROM mcp_subscriptions WHERE id = ?").get(second.result.id) as { verified_at: number }).verified_at).toBe(dayAgo);
    app.web.ctx.store.db.prepare("UPDATE mcp_subscriptions SET verified_at = ? WHERE url = ?").run(dayAgo - 120_000, url);
    await subscribe(url, newSecret(), { arguments: { sport: "bike" } });
    expect(cb.verifications(url)).toHaveLength(1);
  });

  it("sends a signed workout.created when Suunto reports a new workout", async () => {
    const url = hook();
    const secret = newSecret();
    const { id } = (await subscribe(url, secret)).result;
    const suuntoCalls = app.mock.requests.length;
    const res = await notify(app.base, { type: "WORKOUT_CREATED", username, workout: run });
    expect(res.status).toBe(200);
    await until(() => cb.deliveries(url).length === 1);
    const [delivery] = cb.deliveries(url);
    expect(signedBy(secret, delivery!)).toBe(true);
    expect(delivery!.headers["x-mcp-subscription-id"]).toBe(id);
    expect(delivery!.headers["webhook-id"]).toMatch(/^msg_[A-Za-z0-9_-]+$/);
    const body = JSON.parse(delivery!.body);
    expect(body).toEqual({
      eventId: run.workoutKey,
      name: WORKOUT_CREATED,
      timestamp: expect.any(String),
      cursor: null,
      data: { workout_key: run.workoutKey, sport: "Running", activity_id: 1, start: expect.stringMatching(/^\d{4}-\d\d-\d\dT/), duration_s: Math.round(run.totalTime), distance_km: expect.any(Number) },
    });
    // Nothing the user typed (name, description) goes out, and Suunto was not asked.
    expect(delivery!.body).not.toContain(run.workoutName!);
    expect(app.mock.requests.length).toBe(suuntoCalls);
    // The renewal reports the delivery.
    const renewed = await subscribe(url, secret);
    expect(renewed.result.deliveryStatus).toMatchObject({ active: true, lastError: null, lastDeliveryAt: expect.any(String) });
  });

  it("refuses notifications without the right signature", async () => {
    const url = hook();
    await subscribe(url, newSecret());
    const payload = { type: "WORKOUT_CREATED", username, workout: run };
    expect((await notify(app.base, payload, "00".repeat(32))).status).toBe(401);
    expect((await notify(app.base, payload, "")).status).toBe(401);
    expect((await notify(app.base, payload, createHmac("sha256", "wrong").update(JSON.stringify(payload)).digest("hex"))).status).toBe(401);
    await settle();
    expect(cb.deliveries(url)).toEqual([]);
  });

  it("sends each workout once, only to matching sports and only for the right Suunto account", async () => {
    const all = hook();
    const dives = hook();
    await subscribe(all, newSecret());
    await subscribe(dives, newSecret(), { arguments: { sport: "dive" } });
    await notify(app.base, { type: "WORKOUT_CREATED", username, workout: dive });
    await notify(app.base, { type: "WORKOUT_CREATED", username, workout: dive });
    await notify(app.base, { type: "WORKOUT_CREATED", username: `${username}-other`, workout: run });
    await notify(app.base, { type: "WORKOUT_CREATED", username, workout: run });
    await until(() => cb.deliveries(all).length === 2 && cb.deliveries(dives).length === 1);
    await settle();
    expect(cb.deliveries(all).map((c) => JSON.parse(c.body).eventId).sort()).toEqual([dive.workoutKey, run.workoutKey].sort());
    expect(cb.deliveries(dives).map((c) => JSON.parse(c.body).data.sport)).toEqual(["Scuba diving"]);
  });

  it("sends sleep, recovery, 24/7 activity and routes from Suunto's notifications, without asking Suunto", async () => {
    const subscribed = async (name: string) => {
      const url = hook();
      expect((await rpc(app.base, token, "events/subscribe", { name, delivery: { mode: "webhook", url, secret: newSecret() } })).error).toBeUndefined();
      return url;
    };
    const sleepUrl = await subscribed(SLEEP_CREATED);
    const recoveryUrl = await subscribed(RECOVERY_CREATED);
    const activityUrl = await subscribed(DAILY_ACTIVITY_CREATED);
    const routeUrl = await subscribed(ROUTE_SAVED);
    const suuntoCalls = app.mock.requests.length;
    const sleepNotice = { type: "SUUNTO_247_SLEEP_CREATED", username, samples: [SLEEP_SAMPLE] };
    await notify(app.base, sleepNotice);
    await notify(app.base, sleepNotice);
    // Suunto repeats a notice it thinks failed: each event goes out once.
    for (let i = 0; i < 2; i++) {
      await notify(app.base, { type: "SUUNTO_247_RECOVERY_CREATED", username, samples: [RECOVERY_SAMPLE] });
      await notify(app.base, { type: "SUUNTO_247_ACTIVITY_CREATED", username, samples: ACTIVITY_SAMPLES.map((x) => ({ ...x, entryData: { ...x.entryData, Altitude: 4321 } })) });
      await notify(app.base, { type: "ROUTE_CREATED", username, route: ROUTE });
    }
    // Another Suunto account's data goes nowhere.
    await notify(app.base, { type: "SUUNTO_247_SLEEP_CREATED", username: `${username}-other`, samples: [{ ...SLEEP_SAMPLE, entryData: { ...SLEEP_SAMPLE.entryData, SleepId: 1 } }] });
    await until(() => [sleepUrl, recoveryUrl, activityUrl, routeUrl].every((u) => cb.deliveries(u).length === 1));
    await settle();
    const only = (url: string) => {
      expect(cb.deliveries(url), url).toHaveLength(1);
      return JSON.parse(cb.deliveries(url)[0]!.body);
    };
    const sleep = only(sleepUrl);
    expect(sleep).toMatchObject({ eventId: "sleep-1736112540-32460", name: SLEEP_CREATED, cursor: null, timestamp: expect.any(String) });
    expect(sleep.data).toMatchObject({ date: "2025-01-06", is_nap: false, duration_s: 32460, deep_s: 2850, light_s: 22470, rem_s: 5280, hr_avg: 45, hr_min: 42, hrv_avg_ms: 47, quality_score: 81 });
    expect(sleep.data.bedtime_start).toMatch(/^2025-01-05T21:29/);
    expect(cb.deliveries(sleepUrl)[0]!.body).not.toMatch(/altitude/i);
    const recovery = only(recoveryUrl);
    const at = Date.parse(RECOVERY_SAMPLE.timestamp);
    expect(recovery.eventId).toBe(`recovery-${at}-${at}`);
    expect(recovery.data).toEqual({ from: expect.any(String), to: expect.any(String), balance_pct: 93, stress_state: "passive", samples: [{ time: expect.any(String), balance_pct: 93, stress_state: "passive" }] });
    const activity = only(activityUrl);
    expect(activity.eventId).toBe(`activity-${Date.parse(ACTIVITY_SAMPLES[0]!.timestamp)}-${Date.parse(ACTIVITY_SAMPLES[1]!.timestamp)}`);
    expect(activity.data.hours.map((h: { steps: number }) => h.steps)).toEqual([169, 200]);
    expect(activity.data.hours[0]).toMatchObject({ hr_avg: 71, energy_kcal: 7, samples: 1 });
    // Not where the user was.
    expect(cb.deliveries(activityUrl)[0]!.body).not.toMatch(/altitude|4321/);
    const route = only(routeUrl);
    expect(route.eventId).toBe(`route-route123-${ROUTE.modified}`);
    expect(route.data).toEqual({ route_id: "route123", sports: ["Activity 101", "Activity 102"].map(() => expect.any(String)), distance_km: 12.35, created: expect.any(String), modified: expect.any(String), watch_enabled: true });
    // Nothing the user typed goes out, nor the route's positions; and Suunto was not asked.
    expect(cb.deliveries(routeUrl)[0]!.body).not.toContain("scenic");
    expect(cb.deliveries(routeUrl)[0]!.body).not.toContain("60.19");
    expect(app.mock.requests.length).toBe(suuntoCalls);
  });

  it("keeps the newest sleeps of a notification, and names a sleep without Suunto's id by its start", async () => {
    const url = hook();
    expect((await rpc(app.base, token, "events/subscribe", { name: SLEEP_CREATED, delivery: { mode: "webhook", url, secret: newSecret() } })).error).toBeUndefined();
    const night = (day: number, id?: number) => {
      const start = Date.UTC(2025, 1, day, 22);
      const entryData: Record<string, unknown> = { Duration: 28_800, BedtimeStart: new Date(start).toISOString(), BedtimeEnd: new Date(start + 28_800_000).toISOString() };
      if (id !== undefined) entryData.SleepId = id;
      return { start, sample: { timestamp: new Date(start).toISOString(), entryData } };
    };
    // 25 nights, newest first, with a broken sample among them: the 20 newest go out, oldest first.
    const nights = Array.from({ length: 25 }, (_, i) => night(i + 1, 100 + i));
    await notify(app.base, { type: "SUUNTO_247_SLEEP_CREATED", username, samples: [null, ...nights.map((n) => n.sample).reverse()] });
    await until(() => cb.deliveries(url).length === 20);
    expect(cb.deliveries(url).map((c) => JSON.parse(c.body).eventId)).toEqual(nights.slice(5).map((_, i) => `sleep-${105 + i}-28800`));
    // Without SleepId (or with 0): its start names it, also when Suunto repeats the notice.
    cb.reset();
    const plain = [night(26), night(27, 0), { ...night(28), sample: { ...night(28).sample, entryData: { ...night(28).sample.entryData, SleepId: "00" } } }];
    for (let i = 0; i < 2; i++) await notify(app.base, { type: "SUUNTO_247_SLEEP_CREATED", username, samples: plain.map((n) => n.sample) });
    await until(() => cb.deliveries(url).length === 3);
    await settle();
    expect(cb.deliveries(url).map((c) => JSON.parse(c.body).eventId)).toEqual(plain.map((n) => `sleep-${n.start}-28800`));
    // Suunto sends a sleep again as it grows: the last version in a notification goes out, and a
    // later, longer one too.
    cb.reset();
    const grown = (seconds: number) => ({ ...night(29, 900).sample, entryData: { ...night(29, 900).sample.entryData, Duration: seconds, BedtimeEnd: undefined } });
    await notify(app.base, { type: "SUUNTO_247_SLEEP_CREATED", username, samples: [grown(9_000), grown(20_000)] });
    await until(() => cb.deliveries(url).length === 1);
    await notify(app.base, { type: "SUUNTO_247_SLEEP_CREATED", username, samples: [grown(27_000)] });
    await until(() => cb.deliveries(url).length === 2);
    await settle();
    expect(cb.deliveries(url).map((c) => [JSON.parse(c.body).eventId, JSON.parse(c.body).data.duration_s])).toEqual([
      ["sleep-900-20000", 20_000],
      ["sleep-900-27000", 27_000],
    ]);
  });

  it("reads the workout from Suunto when the notification does not carry it", async () => {
    const url = hook();
    await subscribe(url, newSecret());
    const workout = app.mock.state.workouts.find((w) => w.activityId === 2)!;
    const before = app.mock.count("/v3/workouts");
    expect((await notify(app.base, `username=${username}&workoutid=${workout.workoutKey}`)).status).toBe(200);
    await until(() => cb.deliveries(url).length === 1);
    expect(JSON.parse(cb.deliveries(url)[0]!.body).data).toMatchObject({ workout_key: workout.workoutKey, sport: "Cycling" });
    expect(app.mock.count("/v3/workouts")).toBe(before + 1);
  });

  it("tries again with the same webhook-id, then gives up", async () => {
    const url = hook();
    await subscribe(url, newSecret());
    cb.answer((call) => (call.url === url ? { status: 503, body: "" } : cb.echo(call)));
    const workout = app.mock.state.workouts[2]!;
    await notify(app.base, { type: "WORKOUT_CREATED", username, workout });
    await until(() => cb.deliveries(url).length === RETRY_DELAYS_MS.length + 1);
    await settle();
    const attempts = cb.deliveries(url);
    expect(attempts).toHaveLength(RETRY_DELAYS_MS.length + 1);
    expect(new Set(attempts.map((c) => c.headers["webhook-id"])).size).toBe(1);
    expect(app.logs.some((l) => l.includes("gave up") && l.includes("HTTP 503"))).toBe(true);
    const row = app.web.ctx.store.db.prepare("SELECT last_error, failed_since FROM mcp_subscriptions WHERE url = ?").get(url) as { last_error: string; failed_since: number };
    expect(row.last_error).toBe("http_5xx");
    expect(row.failed_since).toBeGreaterThan(0);
  });

  it("does not try again after 410 Gone or 413 Content Too Large", async () => {
    for (const status of [410, 413]) {
      cb.reset();
      const url = hook();
      await subscribe(url, newSecret());
      cb.answer((call) => (call.url === url ? { status, body: "" } : cb.echo(call)));
      await notify(app.base, { type: "WORKOUT_CREATED", username, workout: app.mock.state.workouts[3]! });
      await until(() => cb.deliveries(url).length === 1);
      await settle();
      expect(cb.deliveries(url), String(status)).toHaveLength(1);
    }
  });

  it("sends nothing for a subscription that expired", async () => {
    const url = hook();
    await subscribe(url, newSecret());
    app.web.ctx.store.db.prepare("UPDATE mcp_subscriptions SET expires_at = ? WHERE url = ?").run(Date.now() - 1, url);
    await notify(app.base, { type: "WORKOUT_CREATED", username, workout: app.mock.state.workouts[7]! });
    await settle();
    expect(cb.deliveries(url)).toEqual([]);
  });

  it("signs with the old and the new secret after a renewal changed it", async () => {
    const url = hook();
    const oldSecret = newSecret();
    const secret = newSecret();
    await subscribe(url, oldSecret);
    await subscribe(url, secret);
    await notify(app.base, { type: "WORKOUT_CREATED", username, workout: app.mock.state.workouts[4]! });
    await until(() => cb.deliveries(url).length === 1);
    const [delivery] = cb.deliveries(url);
    expect(delivery!.headers["webhook-signature"]!.split(" ")).toHaveLength(2);
    expect(signedBy(secret, delivery!)).toBe(true);
    expect(signedBy(oldSecret, delivery!)).toBe(true);
  });

  it("stops signing with a replaced secret after the grace time, and forgets it", async () => {
    const url = hook();
    const oldSecret = newSecret();
    const secret = newSecret();
    await subscribe(url, oldSecret);
    await subscribe(url, secret);
    const row = () => app.web.ctx.store.db.prepare("SELECT old_secret_enc, old_secret_until FROM mcp_subscriptions WHERE url = ?").get(url) as { old_secret_enc: string | null; old_secret_until: number | null };
    expect(row().old_secret_until).toBeGreaterThan(Date.now() + SECRET_GRACE_MS - 5000);
    app.web.ctx.store.db.prepare("UPDATE mcp_subscriptions SET old_secret_until = ? WHERE url = ?").run(Date.now() - 1, url);
    await notify(app.base, { type: "WORKOUT_CREATED", username, workout: app.mock.state.workouts[0]! });
    await until(() => cb.deliveries(url).length === 1);
    const [delivery] = cb.deliveries(url);
    expect(delivery!.headers["webhook-signature"]!.split(" ")).toHaveLength(1);
    expect(signedBy(secret, delivery!)).toBe(true);
    // A renewal does not carry it forward, and the hourly cleanup removes it.
    await subscribe(url, secret);
    expect(row()).toEqual({ old_secret_enc: null, old_secret_until: null });
    await subscribe(url, oldSecret);
    app.web.ctx.store.db.prepare("UPDATE mcp_subscriptions SET old_secret_until = ? WHERE url = ?").run(Date.now() - 1, url);
    app.web.ctx.events!.cleanup();
    expect(row()).toEqual({ old_secret_enc: null, old_secret_until: null });
  });

  it("stops after events/unsubscribe, which can be repeated", async () => {
    const url = hook();
    const secret = newSecret();
    await subscribe(url, secret, { arguments: { sport: "run" } });
    const params = { name: WORKOUT_CREATED, arguments: { sport: "run" }, delivery: { url } };
    expect((await rpc(app.base, token, "events/unsubscribe", params)).result).toEqual({ resultType: "complete" });
    expect((await rpc(app.base, token, "events/unsubscribe", params)).result).toEqual({ resultType: "complete" });
    await notify(app.base, { type: "WORKOUT_CREATED", username, workout: app.mock.state.workouts[5]! });
    await settle();
    expect(cb.deliveries(url)).toEqual([]);
  });

  /** A new token of this account's app, made to look like ChatGPT's (recognized by its sign-in address). */
  async function chatGptToken(): Promise<string> {
    setBase(app.base);
    const browser = new Browser();
    expect((await browser.login("admin@example.com", PASSWORD)).status).toBe(303);
    const fresh = await tokenFor(browser);
    const store = app.web.ctx.store;
    store.saveClient({ client_id: "chatgpt-test", client_name: "ChatGPT", redirect_uris: ["https://chatgpt.com/connector_platform_oauth_redirect"] } as never, "dcr");
    store.db.prepare("UPDATE oauth_tokens SET client_id = 'chatgpt-test' WHERE token_hash = ?").run(store.getToken(fresh)!.tokenHash);
    return fresh;
  }

  it("ends the subscriptions of an app whose access was revoked, and tells it as the specification says", async () => {
    setBase(app.base);
    const browser = new Browser();
    expect((await browser.login("admin@example.com", PASSWORD)).status).toBe(303);
    const another = await tokenFor(browser);
    const url = hook();
    const secret = newSecret();
    const { id } = (await subscribe(url, secret, {}, another)).result;
    const family = (app.web.ctx.store.db.prepare("SELECT token_family FROM mcp_subscriptions WHERE id = ?").get(id) as { token_family: string }).token_family;
    app.web.ctx.store.revokeFamily(family);
    await notify(app.base, { type: "WORKOUT_CREATED", username, workout: app.mock.state.workouts[6]! });
    await until(() => cb.notices(url).length === 1);
    expect(app.web.ctx.store.db.prepare("SELECT 1 FROM mcp_subscriptions WHERE id = ?").get(id)).toBeUndefined();
    expect(cb.deliveries(url)).toEqual([]);
    const [notice] = cb.notices(url);
    expect(JSON.parse(notice!.body)).toEqual({ type: "terminated", error: { code: -32024, message: "Forbidden", data: { reason: "Access revoked" } } });
    expect(notice!.headers["webhook-id"]).toMatch(/^msg_terminated_[A-Za-z0-9_-]+$/);
    expect(notice!.headers["x-mcp-subscription-id"]).toBe(id);
    expect(signedBy(secret, notice!)).toBe(true);
  });

  it("finds revoked access in the hourly cleanup too, without a new workout", async () => {
    setBase(app.base);
    const browser = new Browser();
    expect((await browser.login("admin@example.com", PASSWORD)).status).toBe(303);
    const another = await tokenFor(browser);
    const url = hook();
    const { id } = (await subscribe(url, newSecret(), {}, another)).result;
    app.web.ctx.store.revokeFamily(app.web.ctx.store.getToken(another)!.family);
    app.web.ctx.events!.cleanup();
    await until(() => cb.notices(url).length === 1);
    expect(app.web.ctx.store.db.prepare("SELECT 1 FROM mcp_subscriptions WHERE id = ?").get(id)).toBeUndefined();
  });

  it("follows ChatGPT's draft for ChatGPT: webhook-id is the eventId, and no control envelopes", async () => {
    const chatgpt = await chatGptToken();
    const url = hook();
    const secret = newSecret();
    const { id } = (await subscribe(url, secret, {}, chatgpt)).result;
    expect((app.web.ctx.store.db.prepare("SELECT dialect FROM mcp_subscriptions WHERE id = ?").get(id) as { dialect: string }).dialect).toBe("chatgpt");
    const workout = app.mock.state.workouts[1]!;
    await notify(app.base, { type: "WORKOUT_CREATED", username, workout });
    await until(() => cb.deliveries(url).length === 1);
    const [delivery] = cb.deliveries(url);
    expect(delivery!.headers["webhook-id"]).toBe(workout.workoutKey);
    expect(JSON.parse(delivery!.body).eventId).toBe(workout.workoutKey);
    expect(signedBy(secret, delivery!)).toBe(true);
    // Every other app gets a webhook-id of the server's own.
    const specUrl = hook();
    await subscribe(specUrl, newSecret());
    await notify(app.base, { type: "WORKOUT_CREATED", username, workout: app.mock.state.workouts[2]! });
    await until(() => cb.deliveries(specUrl).length === 1);
    expect(cb.deliveries(specUrl)[0]!.headers["webhook-id"]).not.toBe(app.mock.state.workouts[2]!.workoutKey);
    // Revoked: the subscription ends without a notice.
    app.web.ctx.store.revokeFamily(app.web.ctx.store.getToken(chatgpt)!.family);
    app.web.ctx.events!.cleanup();
    await settle();
    expect(app.web.ctx.store.db.prepare("SELECT 1 FROM mcp_subscriptions WHERE id = ?").get(id)).toBeUndefined();
    expect(cb.notices(url)).toEqual([]);
  });

  it("records subscribe and unsubscribe in the activity log", () => {
    const tools = app.web.ctx.store.recentActivity(userId, 200).map((a) => a.tool);
    expect(tools).toContain("events/subscribe");
    expect(tools).toContain("events/unsubscribe");
  });

  it("states what it keeps in the privacy policy", async () => {
    const html = await (await fetch(`${app.base}/privacy`)).text();
    expect(html).toContain("<strong>Events.</strong>");
  });

  it("offers no events to demo accounts", async () => {
    setBase(app.base);
    app.web.ctx.store.createDemoUser("demo@example.com", await hashPassword(PASSWORD));
    const browser = new Browser();
    expect((await browser.login("demo@example.com", PASSWORD)).status).toBe(303);
    const demo = await tokenFor(browser);
    const answer = await rpc(app.base, demo, "initialize", initialize);
    expect(answer.result.capabilities.extensions).toBeUndefined();
    expect(answer.result.capabilities.events).toBeUndefined();
    expect((await rpc(app.base, demo, "events/list", {})).error).toMatchObject({ code: -32601 });
  });
});

describe("MCP Events without SUUNTO_WEBHOOK_SECRET", () => {
  it("are off", async () => {
    const cb = callbacks();
    const app = await start({ send: cb.send });
    try {
      const { token } = await account(app.base, "admin@example.com");
      const answer = await rpc(app.base, token, "initialize", initialize);
      expect(answer.result.capabilities.extensions).toBeUndefined();
      expect(answer.result.capabilities.events).toBeUndefined();
      expect((await rpc(app.base, token, "events/list", {})).error).toMatchObject({ code: -32601 });
      expect((await notify(app.base, { username: "x", workoutid: "5e3be95baba83c5b17810001" })).status).toBe(404);
      expect(await (await fetch(`${app.base}/privacy`)).text()).not.toContain("<strong>Events.</strong>");
    } finally {
      await app.stop();
    }
  });
});

describe("MCP Events' notices that a subscription ended", () => {
  it("are limited in number, apart from the events", async () => {
    const cb = callbacks();
    // Notices to a callback that never answers stay queued.
    cb.answer(() => new Promise(() => {}));
    const app = await start({ secret: NOTIFICATION_SECRET, send: cb.send });
    try {
      const { token } = await account(app.base, "admin@example.com");
      const userId = app.web.ctx.store.getUserByEmail("admin@example.com")!.id;
      const events = (app.web.ctx.events as unknown as { opts: { events: EventStore } }).opts.events;
      const now = Date.now();
      for (let i = 0; i <= MAX_QUEUED; i++) {
        // A token family that was never issued counts as revoked.
        events.upsert(
          { id: `sub_${i}`, userId, tokenFamily: "revoked", name: WORKOUT_CREATED, arguments: "{}", url: "https://hooks.example.com/hangs", secret: newSecret(), dialect: "spec", expiresAt: now + 3600_000, verifiedAt: now },
          now,
          Infinity,
        );
      }
      app.web.ctx.events!.cleanup();
      expect(app.logs.filter((l) => l.includes("a subscription ended (Access revoked)"))).toHaveLength(MAX_QUEUED + 1);
      expect(app.logs.filter((l) => l.includes("the notice that a subscription ended was dropped"))).toHaveLength(1);
      // A full queue of notices leaves room for events.
      events.upsert(
        { id: "sub_live", userId, tokenFamily: app.web.ctx.store.getToken(token)!.family, name: WORKOUT_CREATED, arguments: "{}", url: "https://hooks.example.com/live", secret: newSecret(), dialect: "spec", expiresAt: now + 3600_000, verifiedAt: now },
        now,
        Infinity,
      );
      const username = app.web.ctx.store.getSuuntoSettings(userId)!.username;
      const workout = app.mock.state.workouts[0]!;
      // So does a full queue of frequent 24/7 events.
      events.upsert(
        { id: "sub_activity", userId, tokenFamily: app.web.ctx.store.getToken(token)!.family, name: DAILY_ACTIVITY_CREATED, arguments: "{}", url: "https://hooks.example.com/live", secret: newSecret(), dialect: "spec", expiresAt: now + 3600_000, verifiedAt: now },
        now,
        Infinity,
      );
      for (let i = 0; i <= MAX_QUEUED; i++) {
        app.web.ctx.events!.dataSynced({ kind: "daily_activity", username, samples: [{ timestamp: new Date(now - i * 600_000).toISOString(), entryData: { HR: 60 } }] });
      }
      expect(app.logs.filter((l) => l.includes(`a new ${DAILY_ACTIVITY_CREATED} event was dropped`))).toHaveLength(1);
      expect(await app.web.ctx.events!.workoutSynced({ username, workoutKey: workout.workoutKey, workout })).toBe(1);
      expect(app.logs.some((l) => l.includes(`a new ${WORKOUT_CREATED} event was dropped`))).toBe(false);
    } finally {
      await app.stop();
    }
  });
});

describe("MCP Events' memory of what was sent", () => {
  it("is kept per event name, so frequent 24/7 events do not make a workout go out twice", async () => {
    const cb = callbacks();
    const app = await start({ secret: NOTIFICATION_SECRET, send: cb.send, rememberLimit: 3 });
    try {
      const { token } = await account(app.base, "admin@example.com");
      const username = app.web.ctx.store.getSuuntoSettings(app.web.ctx.store.getUserByEmail("admin@example.com")!.id)!.username;
      const subscribed = async (name: string, url: string) =>
        expect((await rpc(app.base, token, "events/subscribe", { name, delivery: { mode: "webhook", url, secret: newSecret() } })).error).toBeUndefined();
      await subscribed(WORKOUT_CREATED, "https://hooks.example.com/workouts");
      await subscribed(DAILY_ACTIVITY_CREATED, "https://hooks.example.com/activity");
      const workout = app.mock.state.workouts[0]!;
      await notify(app.base, { type: "WORKOUT_CREATED", username, workout });
      await until(() => cb.deliveries("https://hooks.example.com/workouts").length === 1);
      // More 24/7 events than the memory holds, then Suunto repeats the workout.
      for (let i = 0; i < 5; i++) {
        await notify(app.base, { type: "SUUNTO_247_ACTIVITY_CREATED", username, samples: [{ timestamp: new Date(Date.now() - i * 600_000).toISOString(), entryData: { HR: 60 } }] });
      }
      await until(() => cb.deliveries("https://hooks.example.com/activity").length === 5);
      await notify(app.base, { type: "WORKOUT_CREATED", username, workout });
      await settle();
      expect(cb.deliveries("https://hooks.example.com/workouts")).toHaveLength(1);
    } finally {
      await app.stop();
    }
  });
});

describe("MCP Events when the server stops", () => {
  it("waits only a moment for a delivery in flight, and writes nothing after", async () => {
    const cb = callbacks();
    let release: (() => void) | undefined;
    cb.answer((call) => (JSON.parse(call.body).type === "verification" ? cb.echo(call) : new Promise((resolve) => (release = () => resolve({ status: 200, body: "" })))));
    const app = await start({ secret: NOTIFICATION_SECRET, send: cb.send });
    const { token } = await account(app.base, "admin@example.com");
    const url = "https://hooks.example.com/stop";
    expect((await rpc(app.base, token, "events/subscribe", { name: WORKOUT_CREATED, delivery: { url, secret: newSecret() } })).error).toBeUndefined();
    const userId = app.web.ctx.store.getUserByEmail("admin@example.com")!.id;
    await notify(app.base, { type: "WORKOUT_CREATED", username: app.web.ctx.store.getSuuntoSettings(userId)!.username, workout: app.mock.state.workouts[0]! });
    await until(() => release !== undefined);
    const started = Date.now();
    await app.stop();
    expect(Date.now() - started).toBeLessThan(4000);
    expect(app.logs.some((l) => l.includes("1 event(s) were not delivered before the stop"))).toBe(true);
    // The answer comes after the database closed: nothing is recorded, nothing throws.
    const logged = app.logs.length;
    release!();
    await settle();
    expect(app.logs.length).toBe(logged);
  });
});

describe("MCP Events across a restart", () => {
  it("keeps the subscriptions", async () => {
    const dir = mkdtempSync(join(tmpdir(), "suunto-mcp-events-"));
    const cb = callbacks();
    try {
      const first = await start({ secret: NOTIFICATION_SECRET, send: cb.send, dataDir: dir });
      const { token } = await account(first.base, "admin@example.com");
      const url = "https://hooks.example.com/restart";
      const secret = newSecret();
      expect((await rpc(first.base, token, "events/subscribe", { name: WORKOUT_CREATED, delivery: { url, secret } })).error).toBeUndefined();
      const userId = first.web.ctx.store.getUserByEmail("admin@example.com")!.id;
      const username = first.web.ctx.store.getSuuntoSettings(userId)!.username;
      const workout = first.mock.state.workouts[0]!;
      await first.stop(true);

      const second = await start({ secret: NOTIFICATION_SECRET, send: cb.send, dataDir: dir, server: first.server });
      try {
        await notify(second.base, { type: "WORKOUT_CREATED", username, workout });
        await until(() => cb.deliveries(url).length === 1);
        expect(signedBy(secret, cb.deliveries(url)[0]!)).toBe(true);
      } finally {
        await second.stop();
      }
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe("the privacy policy's events paragraph", () => {
  it("states the limits of the code in every language", () => {
    // Every attempt may take the whole timeout; the last one ends within the stated 15 minutes.
    const worstCase = RETRY_DELAYS_MS.reduce((a, b) => a + b, 0) + (RETRY_DELAYS_MS.length + 1) * WEBHOOK_TIMEOUT_MS;
    expect(worstCase).toBeLessThanOrEqual(15 * 60_000);
    for (const lang of LOCALES) {
      // "24/7" is a name, not a limit: it must not stand in for the 7 days.
      const numbers = new Set(CATALOGS[lang]["legal.privacy.content.events"]!.replaceAll("24/7", "").match(/\d+/g));
      expect(numbers.has("15"), lang).toBe(true);
      expect(numbers.has(String(MAX_TTL_MS / 86_400_000)), lang).toBe(true);
    }
  });
});
