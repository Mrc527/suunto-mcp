/**
 * The MCP Events made from Suunto's notifications about sleep, recovery, 24/7 activity and routes.
 * Their data comes with the notification: making them asks Suunto nothing (the API's weekly call
 * budget is shared by every user).
 */

import { epochMs, isObject, sleepTimes, STRESS_STATES, timedSamples, toRecoveryPoints, toRouteSummary, toSamplePoints, toSleepNight } from "../activity/format.js";
import type { WireActivityEntry, WireRecoveryEntry, WireRoute, WireSample, WireSleepEntry } from "../activity/types.js";
import { formatInZone } from "../util/dates.js";

export const SLEEP_CREATED = "sleep.created";
export const RECOVERY_CREATED = "recovery.created";
export const DAILY_ACTIVITY_CREATED = "daily_activity.created";
export const ROUTE_SAVED = "route.saved";

/** A Suunto notification whose data makes the events by itself. */
export type DataNotice =
  | { kind: "sleep"; username: string; samples: WireSample<WireSleepEntry>[] }
  | { kind: "recovery"; username: string; samples: WireSample<WireRecoveryEntry>[] }
  | { kind: "daily_activity"; username: string; samples: WireSample<WireActivityEntry>[] }
  | { kind: "route"; username: string; route: WireRoute };

export interface BuiltEvent {
  /** The same for each repetition of the event (Suunto repeats notifications it thinks failed). */
  eventId: string;
  data: Record<string, unknown>;
}

/** Recovery samples in one event at most: a day of 10-minute samples. */
export const MAX_RECOVERY_SAMPLES = 144;
/** Hours of 24/7 activity in one event at most. */
export const MAX_ACTIVITY_HOURS = 48;
/** Sleeps taken from one notification at most. */
const MAX_SLEEPS = 20;
const ID = /^[A-Za-z0-9_-]{1,64}$/;

const NO_ARGUMENTS = { type: "object", properties: {}, additionalProperties: false };
const LOCAL_TIME = { type: "string", format: "date-time", description: "Local time, with its offset from UTC." };
const num = (description: string) => ({ type: "number", description });
const hMm = (description: string) => ({ type: "string", description: `${description} (h:mm).` });

function defined(o: Record<string, unknown>): Record<string, unknown> {
  return Object.fromEntries(Object.entries(o).filter(([, v]) => v !== undefined));
}

interface DataEventType {
  kind: DataNotice["kind"];
  definition: { name: string; title: string; description: string; delivery: string[]; inputSchema: unknown; payloadSchema: unknown };
  build(notice: DataNotice, tz: string): BuiltEvent[];
}

const sleep: DataEventType = {
  kind: "sleep",
  definition: {
    name: SLEEP_CREATED,
    title: "New sleep",
    description:
      "A sleep of the user (a night or a nap) reached the Suunto App (the watch synced). Sent once per sleep, with its times, sleep phases, heart rate, HRV and quality score. Read more nights with suunto_sleep.",
    delivery: ["webhook"],
    inputSchema: NO_ARGUMENTS,
    payloadSchema: {
      type: "object",
      properties: {
        date: { type: "string", format: "date", description: "The local date of waking up." },
        is_nap: { type: "boolean" },
        bedtime_start: LOCAL_TIME,
        bedtime_end: LOCAL_TIME,
        duration: hMm("Time asleep"),
        duration_s: num("Time asleep in seconds."),
        deep: hMm("Deep sleep"),
        deep_s: num("Deep sleep in seconds."),
        light: hMm("Light sleep"),
        light_s: num("Light sleep in seconds."),
        rem: hMm("REM sleep"),
        rem_s: num("REM sleep in seconds."),
        hr_avg: num("Average heart rate (bpm)."),
        hr_min: num("Lowest heart rate (bpm)."),
        hrv_avg_ms: num("Average heart rate variability (ms)."),
        spo2_max_pct: num("Highest blood oxygen (%)."),
        quality_score: num("Suunto's sleep quality score (0 to 100)."),
        feeling: num("How the user felt, as entered in the Suunto App."),
        sleep_onset_latency_s: num("Time to fall asleep in seconds."),
        awake_after_sleep_onset_s: num("Time awake after falling asleep in seconds."),
      },
      required: ["date", "is_nap"],
      additionalProperties: false,
    },
  },
  build(notice, tz) {
    if (notice.kind !== "sleep") return [];
    // Suunto sends a sleep again under the same SleepId each time it grows, oldest first: within a
    // notification only the last counts, and its duration in the event id lets a later one out.
    const latest = new Map<string, { sample: WireSample<WireSleepEntry>; startMs?: number; endMs?: number }>();
    for (const sample of notice.samples) {
      if (!isObject(sample) || !isObject(sample.entryData)) continue;
      const { startMs, endMs } = sleepTimes(sample);
      if (startMs === undefined && endMs === undefined) continue;
      const given = sample.entryData.SleepId;
      const id = (typeof given === "number" && Number.isSafeInteger(given) && given > 0) || (typeof given === "string" && ID.test(given) && !/^0+$/.test(given)) ? String(given) : String(startMs ?? endMs);
      latest.set(id, { sample, startMs, endMs });
    }
    const sleeps = [...latest]
      .sort(([, a], [, b]) => (a.startMs ?? a.endMs!) - (b.startMs ?? b.endMs!))
      // The newest, as for recovery and 24/7 activity.
      .slice(-MAX_SLEEPS);
    const out: BuiltEvent[] = [];
    for (const [id, { sample }] of sleeps) {
      const night = toSleepNight(sample, tz);
      if (!night) continue;
      out.push({ eventId: night.duration_s === undefined ? `sleep-${id}` : `sleep-${id}-${night.duration_s}`, data: { ...night } });
    }
    return out;
  },
};

const recovery: DataEventType = {
  kind: "recovery",
  definition: {
    name: RECOVERY_CREATED,
    title: "New recovery data",
    description: `New recovery samples of the user reached the Suunto App (the watch synced): the recovery balance and the stress state, up to ${MAX_RECOVERY_SAMPLES} of the newest samples. Read more with suunto_recovery.`,
    delivery: ["webhook"],
    inputSchema: NO_ARGUMENTS,
    payloadSchema: {
      type: "object",
      properties: {
        from: { ...LOCAL_TIME, description: "The first sample of this sync (local time, with its offset from UTC)." },
        to: { ...LOCAL_TIME, description: "The last sample of this sync (local time, with its offset from UTC)." },
        balance_pct: num("The newest recovery balance (0 to 100 %)."),
        stress_state: { type: "string", description: "The newest stress state: relaxing, active, passive or stressful." },
        samples: {
          type: "array",
          items: {
            type: "object",
            properties: { time: LOCAL_TIME, balance_pct: num("Recovery balance (0 to 100 %)."), stress_state: { type: "string" } },
            required: ["time"],
            additionalProperties: false,
          },
        },
      },
      required: ["from", "to", "samples"],
      additionalProperties: false,
    },
  },
  build(notice, tz) {
    if (notice.kind !== "recovery") return [];
    const timed = timedSamples(notice.samples);
    const points = toRecoveryPoints(notice.samples, { tz, resolution: "raw" });
    if (!timed.length || !points.length) return [];
    const state = (v: number | undefined) => (v === undefined ? undefined : (STRESS_STATES[v] ?? String(v)));
    const samples = points.slice(-MAX_RECOVERY_SAMPLES).map((p) => defined({ time: p.start, balance_pct: p.balance_pct_avg, stress_state: state(p.stress_state) }));
    const latest = points[points.length - 1]!;
    return [
      {
        eventId: `recovery-${timed[0]!.ms}-${timed[timed.length - 1]!.ms}`,
        data: defined({ from: points[0]!.start, to: latest.start, balance_pct: latest.balance_pct_avg, stress_state: state(latest.stress_state), samples }),
      },
    ];
  },
};

const dailyActivity: DataEventType = {
  kind: "daily_activity",
  definition: {
    name: DAILY_ACTIVITY_CREATED,
    title: "New 24/7 activity",
    description: `New 24/7 samples of the user reached the Suunto App (the watch synced): heart rate, steps and energy per hour, for the last ${MAX_ACTIVITY_HOURS} hours of the sync at most. Only the samples of this sync, not whole days: read a day's totals with suunto_daily_activity.`,
    delivery: ["webhook"],
    inputSchema: NO_ARGUMENTS,
    payloadSchema: {
      type: "object",
      properties: {
        from: { ...LOCAL_TIME, description: "The first sample of this sync (local time, with its offset from UTC)." },
        to: { ...LOCAL_TIME, description: "The last sample of this sync (local time, with its offset from UTC)." },
        hours: {
          type: "array",
          items: {
            type: "object",
            properties: {
              start: LOCAL_TIME,
              end: LOCAL_TIME,
              hr_avg: num("Average heart rate (bpm)."),
              hr_min: num("Lowest heart rate (bpm)."),
              hr_max: num("Highest heart rate (bpm)."),
              steps: num("Steps in the samples of this hour."),
              energy_kcal: num("Energy in the samples of this hour (kcal)."),
              spo2_pct: num("Average blood oxygen (%)."),
              hrv_ms: num("Average heart rate variability (ms)."),
              samples: num("How many samples the hour has."),
            },
            required: ["start", "samples"],
            additionalProperties: false,
          },
        },
      },
      required: ["from", "to", "hours"],
      additionalProperties: false,
    },
  },
  build(notice, tz) {
    if (notice.kind !== "daily_activity") return [];
    const timed = timedSamples(notice.samples);
    if (!timed.length) return [];
    const first = timed[0]!.ms;
    const last = timed[timed.length - 1]!.ms;
    const hours = toSamplePoints(notice.samples, { tz, units: "metric", resolution: "hour" })
      .slice(-MAX_ACTIVITY_HOURS)
      // Not the altitude: it says where the user was.
      .map(({ altitude: _, ...p }) => defined(p));
    return [{ eventId: `activity-${first}-${last}`, data: { from: formatInZone(new Date(first), tz), to: formatInZone(new Date(last), tz), hours } }];
  },
};

const route: DataEventType = {
  kind: "route",
  definition: {
    name: ROUTE_SAVED,
    title: "Route saved",
    description:
      "A route of the user was created or changed in the Suunto App (also one an AI app added with suunto_import_route). The data has no name or description: read the route with suunto_get_route and its route_id.",
    delivery: ["webhook"],
    inputSchema: NO_ARGUMENTS,
    payloadSchema: {
      type: "object",
      properties: {
        route_id: { type: "string", description: "The id for suunto_get_route." },
        sports: { type: "array", items: { type: "string" }, description: "The activity names the route is for." },
        distance_km: num("The length in km."),
        created: LOCAL_TIME,
        modified: LOCAL_TIME,
        watch_enabled: { type: "boolean", description: "Whether the route is on the watch." },
      },
      required: ["route_id", "sports"],
      additionalProperties: false,
    },
  },
  build(notice, tz) {
    if (notice.kind !== "route") return [];
    const r = notice.route;
    const id = typeof r.id === "number" || typeof r.id === "string" ? String(r.id) : "";
    if (!ID.test(id)) return [];
    // Not the name or description: nothing the user typed goes out.
    const s = toRouteSummary({ ...r, id }, "metric", tz);
    const version = epochMs(r.modified) ?? epochMs(r.created) ?? 0;
    return [
      {
        eventId: `route-${id}-${version}`,
        data: defined({ route_id: id, sports: s.sports, distance_km: s.distance, created: s.created, modified: s.modified, watch_enabled: s.watch_enabled }),
      },
    ];
  },
};

/** The event types made from notification data, by event name. */
export const DATA_EVENTS: ReadonlyMap<string, DataEventType> = new Map([sleep, recovery, dailyActivity, route].map((t) => [t.definition.name, t]));

/** The event name a notification of this kind makes. */
export function eventNameOf(kind: DataNotice["kind"]): string {
  for (const t of DATA_EVENTS.values()) if (t.kind === kind) return t.definition.name;
  throw new Error(`No event for ${kind}`);
}
