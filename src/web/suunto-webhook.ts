/**
 * Suunto's notifications about new workouts (the notification URL of the app in the Suunto API
 * Zone): checked against the notification secret, answered at once, then handed to MCP Events.
 */

import { createHmac, timingSafeEqual } from "node:crypto";
import express, { type Router } from "express";
import { WORKOUT_KEY } from "../activity/service.js";
import type { WireWorkout } from "../activity/types.js";
import { redactForLog } from "../util/errors.js";
import type { McpEvents, WorkoutNotice } from "./events.js";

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

/**
 * A new workout from a notification body: JSON with `type` WORKOUT_CREATED, `username` and the
 * `workout` (with its workoutKey), or the older form with `username` and `workoutid` (JSON or a
 * form). Undefined for other notification types and anything unreadable.
 */
export function workoutNotice(body: Buffer): WorkoutNotice | undefined {
  const text = body.toString("utf8");
  let fields: Record<string, unknown>;
  try {
    const parsed: unknown = JSON.parse(text);
    if (!isObject(parsed)) return undefined;
    fields = parsed;
  } catch {
    fields = Object.fromEntries(new URLSearchParams(text));
  }
  if (fields.type !== undefined && fields.type !== "WORKOUT_CREATED") return undefined;
  const username = fields.username;
  if (typeof username !== "string" || !username || username.length > 200) return undefined;
  const workout = isObject(fields.workout) ? (fields.workout as WireWorkout) : undefined;
  const key = workout?.workoutKey ?? fields.workoutKey ?? fields.workoutid ?? fields.workoutId;
  if (typeof key !== "string" || !WORKOUT_KEY.test(key)) return undefined;
  return { username, workoutKey: key.toLowerCase(), ...(workout ? { workout } : {}) };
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
    const notice = workoutNotice(body);
    if (!notice) return;
    events.workoutSynced(notice).catch((error: Error) => log(`MCP events: a Suunto notification could not be handled: ${redactForLog(error.message, [])}`));
  });
  return r;
}
