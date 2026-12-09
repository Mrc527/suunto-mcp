/**
 * Suunto's notifications about new workouts, sleep, recovery, 24/7 activity and routes (the
 * notification URLs of the app in the Suunto API Zone): checked against the notification secret,
 * answered at once, then handed to MCP Events.
 */

import { createHmac, timingSafeEqual } from "node:crypto";
import express, { type Router } from "express";
import { WORKOUT_KEY } from "../activity/service.js";
import type { WireRoute, WireSample, WireWorkout } from "../activity/types.js";
import { redactForLog } from "../util/errors.js";
import type { McpEvents, WorkoutNotice } from "./events.js";
import type { DataNotice } from "./event-types.js";

export const SUUNTO_WEBHOOK_PATH = "/suunto/webhook";

/**
 * Whether `header` is the HMAC-SHA256 of the raw body with the notification secret, as hex (the
 * form Suunto sends) or base64.
 */
export function validSuuntoSignature(secret: string, body: Buffer, header: string | undefined): boolean {
  const value = header?.trim();
  if (!value) return false;
  const mac = createHmac("sha256", secret).update(body).digest();
  const given = /^[0-9a-f]{64}$/i.test(value) ? Buffer.from(value, "hex") : Buffer.from(value, "base64");
  return given.length === mac.length && timingSafeEqual(given, mac);
}

function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

export type SuuntoNotice = ({ kind: "workout" } & WorkoutNotice) | DataNotice;

/** Samples taken from one notification at most (a day of 10-minute samples is 144). */
const MAX_SAMPLES = 5000;

const SAMPLE_KINDS: Readonly<Record<string, "sleep" | "recovery" | "daily_activity">> = {
  SUUNTO_247_SLEEP_CREATED: "sleep",
  SUUNTO_247_RECOVERY_CREATED: "recovery",
  SUUNTO_247_ACTIVITY_CREATED: "daily_activity",
};

/**
 * What a notification body reports, or undefined for unknown types and anything unreadable:
 * - a workout: JSON with `type` WORKOUT_CREATED, `username` and the `workout` (with its
 *   workoutKey), or the older form with `username` and `workoutid` (JSON or a form);
 * - 24/7 sleep, recovery or activity: `type` SUUNTO_247_*_CREATED, `username` and `samples`;
 * - a route: `type` ROUTE_CREATED (missing in Suunto's older example), `username` and `route`.
 */
export function suuntoNotice(body: Buffer): SuuntoNotice | undefined {
  const text = body.toString("utf8");
  let fields: Record<string, unknown>;
  try {
    const parsed: unknown = JSON.parse(text);
    if (!isObject(parsed)) return undefined;
    fields = parsed;
  } catch {
    fields = Object.fromEntries(new URLSearchParams(text));
  }
  const username = fields.username;
  if (typeof username !== "string" || !username || username.length > 200) return undefined;
  const sampleKind = typeof fields.type === "string" && Object.hasOwn(SAMPLE_KINDS, fields.type) ? SAMPLE_KINDS[fields.type] : undefined;
  if (sampleKind) {
    if (!Array.isArray(fields.samples)) return undefined;
    const samples = fields.samples.slice(0, MAX_SAMPLES) as WireSample<never>[];
    return { kind: sampleKind, username, samples };
  }
  if (fields.type === "ROUTE_CREATED" || (fields.type === undefined && isObject(fields.route))) {
    return isObject(fields.route) ? { kind: "route", username, route: fields.route as WireRoute } : undefined;
  }
  if (fields.type !== undefined && fields.type !== "WORKOUT_CREATED") return undefined;
  const workout = isObject(fields.workout) ? (fields.workout as WireWorkout) : undefined;
  const key = workout?.workoutKey ?? fields.workoutKey ?? fields.workoutid ?? fields.workoutId;
  if (typeof key !== "string" || !WORKOUT_KEY.test(key)) return undefined;
  return { kind: "workout", username, workoutKey: key.toLowerCase(), ...(workout ? { workout } : {}) };
}

export function suuntoWebhookRoutes(events: McpEvents, secret: string, log: (m: string) => void): Router {
  const r = express.Router();
  // The raw body: the signature covers the bytes as sent.
  r.post(SUUNTO_WEBHOOK_PATH, express.raw({ type: () => true, limit: "1mb" }), (req, res) => {
    const body = Buffer.isBuffer(req.body) ? req.body : Buffer.alloc(0);
    if (!validSuuntoSignature(secret, body, req.get("x-hmac-sha256-signature"))) {
      res.status(401).type("text").send("Invalid signature");
      return;
    }
    // Suunto waits 2 seconds at most: answer first, work after.
    res.status(200).json({ status: "accepted" });
    const notice = suuntoNotice(body);
    if (!notice) return;
    const failed = (error: Error) => log(`MCP events: a Suunto notification could not be handled: ${redactForLog(error.message, [])}`);
    if (notice.kind === "workout") {
      const { kind: _, ...workout } = notice;
      events.workoutSynced(workout).catch(failed);
      return;
    }
    // Synchronous work: after the answer has gone out.
    setImmediate(() => {
      try {
        events.dataSynced(notice);
      } catch (error) {
        failed(error as Error);
      }
    });
  });
  return r;
}
