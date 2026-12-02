/**
 * Arguments as AI apps really send them: null for a field they leave out (clients that make
 * every field required and nullable), numbers and booleans as text, a single value or a text list
 * where the schema wants an array, enum values in another letter case, and the whole arguments
 * object as null or as JSON text. Everything runs on demo data or a local probe tool: nothing
 * reaches the network.
 */
import { createServer, type Server } from "node:http";
import net, { type AddressInfo } from "node:net";
import { PassThrough } from "node:stream";
import { McpServer } from "@modelcontextprotocol/server";
import { serveStdio, StdioServerTransport } from "@modelcontextprotocol/server/stdio";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { z } from "zod";
import { loadConfig } from "../../src/config.js";
import { DemoActivityStore } from "../../src/demo/activity.js";
import { MAX_TOOL_INPUT_ELEMENTS } from "../../src/mcp-transport.js";
import { createMcpServer, createServices, type McpServerHooks } from "../../src/server.js";
import { registerTool, type ToolContext } from "../../src/tooling.js";
import { addDays, todayInZone } from "../../src/util/dates.js";
import { hashPassword } from "../../src/web/crypto.js";
import { callerName } from "../../src/web/mcp-endpoint.js";
import { createWebApp, type WebApp } from "../../src/web/server.js";
import { connectClient, connectModernClient, messagesOf } from "../helpers/mcp-client.js";
import { Browser, connectMcp, setBase, TestOAuthClient } from "../helpers/web-client.js";

const PASSWORD = "correct horse battery";
// Invented test data only.
const ENV = {
  SUUNTO_CLIENT_ID: "client-invented",
  SUUNTO_CLIENT_SECRET: "secret-invented-value",
  SUUNTO_SUBSCRIPTION_KEY: "subkey-invented-value",
  SUUNTO_REFRESH_TOKEN: "rt-invented-value",
  SUUNTO_TIMEZONE: "Europe/Zurich",
};
const GPX = '<gpx><rte><name>Ridge</name><rtept lat="46.1" lon="7.1"/><rtept lat="46.2" lon="7.2"/></rte></gpx>';
type ToolResult = { isError?: boolean; content: { type: string; text?: string }[] };

const text = (res: unknown) => (res as ToolResult).content.map((c) => c.text ?? "").join("\n");

// Only connections to this file's own web server are allowed.
let ownPort = 0;
const blocked: string[] = [];
beforeAll(() => {
  const connect = net.Socket.prototype.connect;
  vi.spyOn(net.Socket.prototype, "connect").mockImplementation(function (this: net.Socket, ...args: unknown[]) {
    const first = Array.isArray(args[0]) ? (args[0] as unknown[])[0] : args[0];
    const opts = (typeof first === "object" && first ? first : { port: first }) as { port?: unknown };
    if (!ownPort || Number(opts.port) !== ownPort) {
      blocked.push(`connect ${String(opts.port)}`);
      throw new Error("Network blocked by the test");
    }
    return (connect as (...a: unknown[]) => net.Socket).apply(this, args);
  });
});
afterAll(() => {
  vi.restoreAllMocks();
  expect(blocked).toEqual([]);
});

/**
 * Calls a tool over the SDK's stdio entry, as an AI app that runs the server locally does: the
 * arguments go as JSON text, so a test can send what JSON.stringify cannot write.
 */
function stdioCaller(build: () => McpServer) {
  const input = new PassThrough();
  const output = new PassThrough();
  const waiting = new Map<number, (message: { result?: ToolResult; error?: unknown }) => void>();
  let buffered = "";
  output.on("data", (chunk: Buffer) => {
    buffered += chunk.toString("utf8");
    let nl: number;
    while ((nl = buffered.indexOf("\n")) >= 0) {
      const message = JSON.parse(buffered.slice(0, nl)) as { id: number; result?: ToolResult; error?: unknown };
      buffered = buffered.slice(nl + 1);
      waiting.get(message.id)?.(message);
    }
  });
  serveStdio(build, { transport: new StdioServerTransport(input, output) });
  let id = 0;
  /** args: the arguments, or their JSON text. */
  return (name: string, args: Record<string, unknown> | string) =>
    new Promise<{ result?: ToolResult; error?: unknown }>((resolve) => {
      waiting.set(++id, resolve);
      const json = typeof args === "string" ? args : JSON.stringify(args);
      input.write(`{"jsonrpc":"2.0","id":${id},"method":"tools/call","params":{"name":${JSON.stringify(name)},"arguments":${json}}}\n`);
    });
}

/**
 * Tools that answer with the arguments they received, with the same kinds of fields as the real
 * tools (and generic kinds the real tools may get, such as a list of numbers): so a test sees
 * exactly what reached the tool's code.
 */
async function probe(hooks: Pick<ToolContext, "onToolCall" | "beforeToolCall"> = {}, logs: string[] = [], handler: (args: unknown) => Promise<unknown> = async (args) => args) {
  const build = () => {
    const server = new McpServer({ name: "probe", version: "1.0.0" }, { capabilities: { tools: {} }, maxToolInputElements: MAX_TOOL_INPUT_ELEMENTS });
    const ctx: ToolContext = { server, config: { secrets: [], readOnly: false } as never, log: (m) => logs.push(m), ...hooks };
    registerProbe(ctx, handler);
    return server;
  };
  const client = await connectClient(build());
  const overStdio = stdioCaller(build);
  return {
    client,
    /** The arguments the tool received. */
    echo: async (args: Record<string, unknown>, name = "probe") => {
      const res = (await client.callTool({ name, arguments: args })) as ToolResult;
      if (res.isError) throw new Error(text(res));
      return JSON.parse(text(res)) as Record<string, unknown>;
    },
    /** The error text of a call that must fail. */
    refused: async (args: Record<string, unknown>, name = "probe") => {
      const res = (await client.callTool({ name, arguments: args })) as ToolResult;
      expect(res.isError).toBe(true);
      return text(res);
    },
    /** The error text of a call over stdio that the SDK refuses before the arguments check runs. */
    refusedOverStdio: async (args: Record<string, unknown> | string) => {
      const { result } = await overStdio("probe", args);
      expect(result?.isError).toBe(true);
      expect(text(result)).toMatch(/^Invalid arguments for tool probe: /);
      return text(result);
    },
  };
}

function registerProbe(ctx: ToolContext, handler: (args: unknown) => Promise<unknown>): void {
  registerTool(
    ctx,
    {
      name: "probe",
      title: "Probe",
      description: "Echo the arguments",
      kind: "read",
      inputSchema: {
        limit: z.number().int().min(1).max(100).optional(),
        offset: z.number().int().min(0).optional(),
        latitude: z.number().min(-90).max(90).optional(),
        ids: z.array(z.number().int().positive()).min(1).max(500).optional(),
        minutes: z.array(z.number().min(0)).optional(),
        samples: z.array(z.enum(["heart_rate", "altitude", "speed"])).optional(),
        sports: z.array(z.string().trim().min(1).max(60)).max(10).optional(),
        tags: z.array(z.string()).optional(),
        check: z.boolean().optional(),
        confirm: z.literal(true).optional(),
        units: z.enum(["metric", "imperial"]).optional(),
        name: z.string().optional(),
        points: z.array(z.object({ name: z.string().optional(), at: z.object({ lat: z.number(), lon: z.number().optional() }).optional() })).optional(),
      },
    },
    handler,
  );
  registerTool(
    ctx,
    { name: "probe_required", title: "Probe with a required list", description: "Echo the arguments", kind: "read", inputSchema: { items: z.array(z.number()) } },
    async (args) => args,
  );
}

describe("null means not given", () => {
  it("drops null fields at every depth, but not null items of a list", async () => {
    const calls: [string, boolean][] = [];
    const p = await probe({ onToolCall: (tool, ok) => calls.push([tool, ok]) });
    expect(await p.echo({ limit: null, offset: null, sports: null, units: null, name: "Hi" })).toEqual({ name: "Hi" });
    expect(await p.echo({ points: [{ name: null, at: { lat: 46.5, lon: null } }] })).toEqual({ points: [{ at: { lat: 46.5 } }] });
    // A list item is a value, not a field left out: null there is still wrong.
    expect(await p.refused({ minutes: [15, null] })).toMatch(/expected number, received null at minutes\[1\]/);
    expect(calls).toEqual([
      ["probe", true],
      ["probe", true],
      ["probe", false],
    ]);
  });
});

describe("common type slips", () => {
  it("reads numbers and booleans sent as text", async () => {
    const p = await probe();
    expect(await p.echo({ limit: " 10 ", offset: "0", latitude: "-46.5", check: "TRUE", confirm: "true" })).toEqual({ limit: 10, offset: 0, latitude: -46.5, check: true, confirm: true });
    expect(await p.echo({ check: "False" })).toEqual({ check: false });
  });

  it("turns a single value, a JSON array text or a text list into a list", async () => {
    const p = await probe();
    expect(await p.echo({ ids: 14 })).toEqual({ ids: [14] });
    expect(await p.echo({ ids: "14" })).toEqual({ ids: [14] });
    expect(await p.echo({ ids: "13, 14;15" })).toEqual({ ids: [13, 14, 15] });
    expect(await p.echo({ ids: "[13,14]" })).toEqual({ ids: [13, 14] });
    expect(await p.echo({ ids: ["13", 14] })).toEqual({ ids: [13, 14] });
    expect(await p.echo({ minutes: "15, 1440" })).toEqual({ minutes: [15, 1440] });
    expect(await p.echo({ samples: "heart_rate" })).toEqual({ samples: ["heart_rate"] });
    expect(await p.echo({ samples: "Heart_Rate; ALTITUDE" })).toEqual({ samples: ["heart_rate", "altitude"] });
    expect(await p.echo({ samples: '["altitude", "speed"]' })).toEqual({ samples: ["altitude", "speed"] });
    expect(await p.echo({ sports: "Hiking" })).toEqual({ sports: ["Hiking"] });
    // A Python-style list: single quotes read as double quotes.
    expect(await p.echo({ sports: "['Hiking', 'Trail running']" })).toEqual({ sports: ["Hiking", "Trail running"] });
  });

  it("never splits names: a name can have a comma or a semicolon", async () => {
    const p = await probe();
    expect(await p.echo({ sports: "Trail running, Hiking" })).toEqual({ sports: ["Trail running, Hiking"] });
    expect(await p.echo({ sports: "Running; Cycling" })).toEqual({ sports: ["Running; Cycling"] });
    // An enum list is split only when every part is one of its values.
    expect(await p.refused({ samples: "heart_rate, power" })).toMatch(/expected array, received string at samples/);
  });

  it("reads a decimal text as a number only when its fraction does not end in 0", async () => {
    const p = await probe();
    expect(await p.refused({ minutes: "1.50" })).toMatch(/at minutes/);
    // "11.000" is how some languages write 11000, and "13.0" is no whole number an app writes:
    // reading them as 11 or 13 would ask for something else, so they stay refused.
    for (const limit of ["11.000", "13.0", "1.", "+13.00"]) expect(await p.refused({ limit }), limit).toMatch(/at limit/);
    expect(await p.refused({ ids: "11.000" })).toMatch(/at ids/);
    expect(await p.refused({ latitude: "46.50" })).toMatch(/at latitude/);
    expect(await p.echo({ minutes: "1.5, 0.25" })).toEqual({ minutes: [1.5, 0.25] });
    expect(await p.echo({ limit: "13", ids: "13, 14" })).toEqual({ limit: 13, ids: [13, 14] });
  });

  it("never splits a number written with thousands commas into a list", async () => {
    const p = await probe();
    // "3,013" is how English writes 3013: read as 3 and 13 it would ask for something else.
    for (const ids of ["3,013", "1,015", "12,345,678", "1,440.5"]) expect(await p.refused({ ids }), ids).toMatch(/at ids/);
    expect(await p.refused({ minutes: "1,440" })).toMatch(/at minutes/);
    expect(await p.echo({ ids: "13,14" })).toEqual({ ids: [13, 14] });
    expect(await p.echo({ ids: "13, 140" })).toEqual({ ids: [13, 140] });
    expect(await p.echo({ ids: "13;140" })).toEqual({ ids: [13, 140] });
    expect(await p.echo({ ids: "1,2,3" })).toEqual({ ids: [1, 2, 3] });
  });

  it("an empty text for a list means an empty list, or the list left out where an empty one is not allowed", async () => {
    const p = await probe();
    expect(await p.echo({ samples: "", name: "Hi" })).toEqual({ samples: [], name: "Hi" });
    expect(await p.echo({ sports: "  ", minutes: " \t", tags: "" })).toEqual({ sports: [], minutes: [], tags: [] });
    // ids needs at least one: an empty text cannot be an empty list, so it is left out.
    expect(await p.echo({ ids: "" })).toEqual({});
  });

  it("refuses an empty text for a required list, and reads an explicit empty one", async () => {
    const p = await probe();
    for (const items of ["", " ", "\n"]) expect(await p.refused({ items }, "probe_required"), JSON.stringify(items)).toMatch(/expected array, received string at items/);
    expect(await p.echo({ items: "[]" }, "probe_required")).toEqual({ items: [] });
    expect(await p.echo({ items: "1, 2" }, "probe_required")).toEqual({ items: [1, 2] });
  });

  it("does not turn list syntax that is not JSON into broken items", async () => {
    const p = await probe();
    expect(await p.refused({ ids: "[13, 14" })).toMatch(/expected array, received string at ids/);
    expect(await p.refused({ sports: "[Hiking, Running]" })).toMatch(/expected array, received string at sports/);
    expect(await p.refused({ samples: "[heart_rate]" })).toMatch(/expected array, received string at samples/);
  });

  it("accepts an enum value in another letter case", async () => {
    const p = await probe();
    expect(await p.echo({ units: "Imperial" })).toEqual({ units: "imperial" });
    expect(await p.echo({ units: "METRIC" })).toEqual({ units: "metric" });
  });

  it("never changes a value that is already valid", async () => {
    const p = await probe();
    expect(await p.echo({ name: "42", sports: ["Trail running, Hiking"], tags: ["a, b"] })).toEqual({ name: "42", sports: ["Trail running, Hiking"], tags: ["a, b"] });
    // A JSON text is a valid name.
    expect(await p.echo({ name: "[1,2]" })).toEqual({ name: "[1,2]" });
  });

  it("reports what the app sent when the call still fails", async () => {
    const logs: string[] = [];
    const calls: [string, boolean][] = [];
    const p = await probe({ onToolCall: (tool, ok) => calls.push([tool, ok]) }, logs);
    // limit alone could be read, offset cannot: the error is about the values as sent.
    const both = await p.refused({ limit: "14", offset: "ten" });
    expect(both).toMatch(/expected number, received string at limit/);
    expect(both).toMatch(/expected number, received string at offset/);
    // 500 is a number but too big: the error still names the text that was sent.
    expect(await p.refused({ limit: "500" })).toMatch(/expected number, received string at limit/);
    expect(await p.refused({ ids: "0,1" })).toMatch(/expected array, received string at ids/);
    expect(await p.refused({ units: "kelvin" })).toMatch(/at units/);
    expect(await p.refused({ check: "yes" })).toMatch(/expected boolean, received string at check/);
    // Unknown names are still refused.
    expect(await p.refused({ nmae: "x" })).toMatch(/Unrecognized key: "nmae"/);
    expect(calls.every(([, ok]) => !ok)).toBe(true);
    expect(logs).toHaveLength(calls.length);
    expect(logs[0]).toMatch(/^Tool probe failed: .*at limit/);
  });

  it("stays fast and safe on deeply nested or huge arguments", async () => {
    const p = await probe();
    // 100000 lists deep, as JSON text: too deep for JSON.stringify, not for an app that writes it.
    const deep = `{"name":${"[".repeat(100_000)}"x"${"]".repeat(100_000)}}`;
    const started = Date.now();
    expect(await p.refusedOverStdio(deep)).toMatch(/more than the maximum of 10000 elements/);
    expect(await p.refused({ ids: Array.from({ length: 20_000 }, (_, i) => String(i + 1)).join(",") })).toMatch(/at ids/);
    expect(Date.now() - started).toBeLessThan(2_000);
  });

  it("refuses more than 10000 elements before any repair, and counts and logs the refusal", async () => {
    const calls: [string, boolean][] = [];
    const logs: string[] = [];
    const p = await probe({ onToolCall: (tool, ok) => calls.push([tool, ok]) }, logs);
    // The SDK refuses it before the arguments check, without running the tool.
    expect(await p.refusedOverStdio({ tags: Array.from({ length: 10_001 }, () => "x") })).toBe(
      "Invalid arguments for tool probe: arguments contain more than the maximum of 10000 elements",
    );
    // 9502 elements as sent, 10502 once the text list of 1000 numbers is a list: the limit holds
    // for the repaired arguments too, and the error is about what the app sent.
    const minutes = Array.from({ length: 1000 }, (_, i) => String(i)).join(";");
    expect(await p.refused({ minutes, tags: Array.from({ length: 9500 }, () => "x") })).toMatch(/expected array, received string at minutes/);
    expect(await p.echo({ minutes, tags: Array.from({ length: 8000 }, () => "x") })).toMatchObject({ minutes: expect.arrayContaining([999]) });
    expect(calls).toEqual([
      ["probe", false],
      ["probe", false],
      ["probe", true],
    ]);
    expect(logs).toHaveLength(2);
    expect(logs[0]).toBe("Tool probe failed: Invalid arguments for tool probe: arguments contain more than the maximum of 10000 elements");
  });

  it("does no repair work on arguments near the 4 MB body limit", async () => {
    const p = await probe();
    // Each one is close to 4 MB as JSON. Built before the clock starts. Calls with too many
    // elements are refused by the SDK (maxToolInputElements); they go over stdio as JSON text.
    const tooMany = (args: Record<string, unknown>) => JSON.stringify(args);
    const huge: [Record<string, unknown> | string, RegExp][] = [
      [tooMany({ points: Array.from({ length: 1_300_000 }, () => ({})) }), /more than the maximum of 10000 elements/],
      [tooMany({ ids: Array.from({ length: 1_300_000 }, () => "1") }), /more than the maximum of 10000 elements/],
      [tooMany({ name: "Hi", limit: null, list: Array.from({ length: 1_000_000 }, () => null) }), /more than the maximum of 10000 elements/],
      [{ sports: "ab,".repeat(1_300_000) }, /expected array, received string at sports/],
      [{ samples: "heart_rate;".repeat(350_000) }, /expected array, received string at samples/],
      [{ sports: JSON.stringify(Array.from({ length: 900_000 }, () => "a")) }, /expected array, received string at sports/],
      [{ ids: "1,".repeat(2_000_000) }, /expected array, received string at ids/],
      [{ limit: "9".repeat(4_000_000) }, /expected number, received string at limit/],
      [{ units: "x".repeat(4_000_000) }, /at units/],
    ];
    const times: number[] = [];
    for (const [args, error] of huge) {
      const started = performance.now();
      expect(await (typeof args === "string" ? p.refusedOverStdio(args) : p.refused(args))).toMatch(error);
      times.push(Math.round(performance.now() - started));
    }
    // Before, the repair copied and parsed all of it: 150 to 300 ms each.
    expect(times.reduce((a, b) => a + b, 0), `times: ${times.join(", ")} ms`).toBeLessThan(400);
  });
});

describe("the hooks around a call", () => {
  it("end a call that ran once it is over, and are not started for a refused one", async () => {
    const events: string[] = [];
    let release!: () => void;
    const held = new Promise<void>((r) => (release = r));
    const p = await probe(
      {
        beforeToolCall: (tool) => {
          events.push(`begin ${tool}`);
          return () => events.push(`end ${tool}`);
        },
        onToolCall: (tool, ok) => events.push(`${ok ? "ok" : "failed"} ${tool}`),
      },
      [],
      async (args) => {
        await held;
        return args;
      },
    );
    const running = p.echo({ limit: 2 });
    await vi.waitFor(() => expect(events).toEqual(["begin probe"]));
    // A call refused while another one runs does not end it.
    await p.refused({ limit: "ten" });
    await p.refusedOverStdio({ tags: Array.from({ length: 10_001 }, () => "x") });
    expect(events).toEqual(["begin probe", "failed probe", "failed probe"]);
    release();
    expect(await running).toEqual({ limit: 2 });
    expect(events).toEqual(["begin probe", "failed probe", "failed probe", "ok probe", "end probe"]);
  });
});

describe("real tools on demo data", () => {
  const config = loadConfig(ENV);
  const tz = config.timeZone;

  async function demo(hooks: McpServerHooks = {}) {
    const services = createServices(config, { demo: new DemoActivityStore() });
    const client = await connectClient(createMcpServer(config, services, () => {}, hooks));
    const call = async (name: string, args: Record<string, unknown>) => {
      const res = (await client.callTool({ name, arguments: args })) as ToolResult;
      if (res.isError) throw new Error(`${name}: ${text(res)}`);
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      return JSON.parse(text(res)) as any;
    };
    return { client, call };
  }

  it("workout tools (they open views) with nulls and type slips", async () => {
    const { call } = await demo();
    const listed = await call("suunto_list_workouts", { from: null, to: null, sport: null, limit: "3", offset: null, units: "Imperial" });
    expect(listed.count).toBe(3);
    expect(listed.units.distance).toBe("mi");
    const key = listed.workouts[0].workout_key as string;
    const workout = await call("suunto_get_workout", { workout_key: key, samples: "heart_rate, ALTITUDE", max_points: "50", units: null });
    expect(workout.workout_key).toBe(key);
    expect(Object.keys(workout.samples).sort()).toEqual(["altitude", "heart_rate"]);
    expect(workout.samples.heart_rate.points.length).toBeLessThanOrEqual(50);
    // An empty text for samples: no streams, as when samples is left out.
    expect(await call("suunto_get_workout", { workout_key: key, samples: "" })).not.toHaveProperty("samples");
    const stats = await call("suunto_workout_stats", { group_by: "Month", sport: null });
    expect(stats.group_by).toBe("month");
    expect(stats.groups.length).toBeGreaterThan(0);
    const today = todayInZone(tz);
    const sleep = await call("suunto_sleep", { from: addDays(today, -7), to: today });
    expect(sleep).toBeTruthy();
    const samples = await call("suunto_activity_samples", { from: addDays(today, -1), to: today, resolution: "Hour", units: null });
    expect(samples.resolution).toBe("hour");
  });

  it("write tools with type slips, and sport names that are never split", async () => {
    const { client, call } = await demo();
    const poi = await call("suunto_create_poi", { name: "Spring", latitude: "46.5", longitude: "7.9", altitude: null, type: null, sport: null });
    expect(poi).toMatchObject({ added: true });
    expect(JSON.stringify(poi.poi)).toContain("Spring");
    const route = await call("suunto_import_route", { gpx: GPX, sports: "['Hiking', 'Trail running']" });
    expect(route).toMatchObject({ added: true });
    const routes = await call("suunto_list_routes", { limit: "5" });
    expect(routes.routes.find((r: { name?: string }) => r.name === "Ridge").sports).toEqual(["Hiking", "Trail running"]);
    expect(await call("suunto_import_route", { gpx: GPX, sports: "Hiking" })).toMatchObject({ added: true });
    // Two sports in one text are read as one name, which here is no sport: refused, nothing added.
    const res = (await client.callTool({ name: "suunto_import_route", arguments: { gpx: GPX, sports: "Trail running, Hiking" } })) as ToolResult;
    expect(res.isError).toBe(true);
    expect(text(res)).toMatch(/Unknown sport "Trail running, Hiking"/);
    expect((await call("suunto_list_routes", {})).routes.filter((r: { name?: string }) => r.name === "Ridge")).toHaveLength(2);
  });

  it("suunto_account_info reads check sent as text", async () => {
    const { call } = await demo();
    const info = await call("suunto_account_info", { check: "true" });
    expect(info.check.ok).toBe(true);
  });

  it("a required field sent as null is reported as missing", async () => {
    const { client } = await demo();
    const res = (await client.callTool({ name: "suunto_get_workout", arguments: { workout_key: null } })) as ToolResult;
    expect(res.isError).toBe(true);
    expect(text(res)).toMatch(/at workout_key/);
  });

  it("are repaired on the 2026-07-28 protocol too", async () => {
    const services = createServices(config, { demo: new DemoActivityStore() });
    const { client, close } = await connectModernClient(() => createMcpServer(config, services, () => {}));
    try {
      const res = (await client.callTool({ name: "suunto_list_workouts", arguments: { limit: "2", units: null } })) as ToolResult;
      expect(res.isError, text(res)).toBeFalsy();
      expect(JSON.parse(text(res)).workouts).toHaveLength(2);
    } finally {
      await close();
    }
  });
});

describe("over HTTP", () => {
  let web: WebApp;
  let server: Server;
  let base = "";
  const logs: string[] = [];

  beforeAll(async () => {
    server = createServer();
    await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
    ownPort = (server.address() as AddressInfo).port;
    base = `http://127.0.0.1:${ownPort}`;
    setBase(base);
    web = await createWebApp({ publicUrl: new URL(base), host: "127.0.0.1", port: 0, dataDir: ":memory:", operator: {}, log: (m) => logs.push(m) });
    server.on("request", web.app);
  });
  afterAll(async () => {
    await new Promise<void>((r) => server.close(() => r()));
    server.closeAllConnections();
    await web.close();
  });

  /** A signed-in app on a new demo account. */
  async function connected(email: string) {
    const user = web.ctx.store.createDemoUser(email, await hashPassword(PASSWORD));
    const browser = new Browser();
    expect((await browser.login(email, PASSWORD)).status).toBe(303);
    const oauth = new TestOAuthClient(browser);
    const client = await connectMcp(oauth);
    return { user, client, token: oauth.savedTokens!.access_token, clientId: oauth.info!.client_id };
  }

  /** A raw JSON-RPC request, as an app that builds its own messages sends it. */
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  async function rpc(token: string, body: unknown): Promise<any> {
    const res = await fetch(`${base}/mcp`, {
      method: "POST",
      headers: { authorization: `Bearer ${token}`, "content-type": "application/json", accept: "application/json, text/event-stream", "mcp-protocol-version": "2025-06-18" },
      body: JSON.stringify(body),
    });
    expect(res.status).toBe(200);
    // The answer is an SSE stream: a batch's answers may come as one event or one each.
    const messages = await messagesOf(res);
    return Array.isArray(body) ? messages.flat() : messages[0];
  }

  it("reads tools/call arguments sent as null or as JSON text", async () => {
    const { user, client, token } = await connected("demo-args@example.com");
    const nul = await rpc(token, { jsonrpc: "2.0", id: 1, method: "tools/call", params: { name: "suunto_account_info", arguments: null } });
    expect(nul.error).toBeUndefined();
    expect(nul.result.isError).toBeFalsy();
    expect(JSON.parse(nul.result.content[0].text)).toMatchObject({ demo: true });
    const json = await rpc(token, { jsonrpc: "2.0", id: 2, method: "tools/call", params: { name: "suunto_list_workouts", arguments: '{"limit": 2}' } });
    expect(JSON.parse(json.result.content[0].text).count).toBe(2);
    // Batches too, each message on its own.
    const batch = await rpc(token, [
      { jsonrpc: "2.0", id: 3, method: "tools/call", params: { name: "suunto_account_info", arguments: null } },
      { jsonrpc: "2.0", id: 4, method: "tools/call", params: { name: "suunto_list_workouts", arguments: '{"limit": 1}' } },
    ]);
    expect(batch.map((m: { id: number }) => m.id).sort()).toEqual([3, 4]);
    expect(batch.every((m: { result?: { isError?: boolean } }) => m.result && !m.result.isError)).toBe(true);
    expect(web.ctx.store.recentActivity(user.id, 10).filter((a) => a.ok)).toHaveLength(4);
    // A text that is not a JSON object is left to the SDK, as before.
    const list = await rpc(token, { jsonrpc: "2.0", id: 5, method: "tools/call", params: { name: "suunto_list_workouts", arguments: "[1]" } });
    expect(list.error).toBeDefined();
    await client.close();
  });

  it("counts calls refused for their arguments or their size, and logs them with the app's name", async () => {
    const { user, client, token } = await connected("demo-refused@example.com");
    const publish = vi.spyOn(web.ctx.live, "publish");
    const res = (await client.callTool({ name: "suunto_list_workouts", arguments: { limit: "ten" } })) as ToolResult;
    expect(res.isError).toBe(true);
    expect(text(res)).toMatch(/at limit/);
    const big = await rpc(token, { jsonrpc: "2.0", id: 6, method: "tools/call", params: { name: "suunto_list_workouts", arguments: { sport: Array(MAX_TOOL_INPUT_ELEMENTS + 1).fill("x") } } });
    expect(big.result).toMatchObject({ isError: true, content: [{ text: expect.stringMatching(/maximum of 10000 elements/) }] });
    expect(web.ctx.store.recentActivity(user.id, 5)).toEqual([
      expect.objectContaining({ tool: "suunto_list_workouts", ok: false }),
      expect.objectContaining({ tool: "suunto_list_workouts", ok: false }),
    ]);
    expect(publish).toHaveBeenCalledTimes(2);
    const failed = logs.filter((l) => l.startsWith("Tool suunto_list_workouts failed"));
    expect(failed).toEqual([
      expect.stringMatching(/^Tool suunto_list_workouts failed \(app: Claude\): Input validation error: .*at limit$/),
      "Tool suunto_list_workouts failed (app: Claude): Invalid arguments for tool suunto_list_workouts: arguments contain more than the maximum of 10000 elements",
    ]);
    publish.mockRestore();
    await client.close();
  });

  it("names the app in failure lines: a recognized app, else its own name marked as not verified, else its host", () => {
    const store = web.ctx.store;
    const client = (id: string, redirect: string, name?: string) =>
      store.saveClient({ client_id: id, ...(name === undefined ? {} : { client_name: name }), redirect_uris: [redirect], client_id_issued_at: Math.floor(Date.now() / 1000) } as never, "dcr");
    client("c-claude", "https://claude.ai/api/mcp/auth_callback", "Claude");
    client("c-named", "https://agent.example/cb", "My Agent");
    client("c-claims", "https://agent.example/cb", "Claude");
    client("c-long", "https://agent.example/cb", `Evil", not verified): fake ${"y".repeat(80)}`);
    client("c-host", "https://host.example/cb");
    client("c-long-host", `https://${"a.".repeat(40)}example/cb`);
    client("c-300-host", `https://${"a.".repeat(150)}example/cb`);
    expect(callerName(store, "c-claude")).toBe("Claude");
    expect(callerName(store, "c-named")).toBe('"My Agent", not verified');
    expect(callerName(store, "c-claims")).toBe('"Claude", not verified');
    // Quotes in the name are escaped, and it is cut after 60 characters.
    expect(callerName(store, "c-long")).toBe(`${JSON.stringify(`Evil", not verified): fake ${"y".repeat(80)}`.slice(0, 60))}, not verified`);
    expect(callerName(store, "c-host")).toBe("host.example");
    // The host is not cut while it is a DNS host; a longer one is, with the end marked.
    expect(callerName(store, "c-long-host")).toBe("a.".repeat(40) + "example");
    const host300 = "a.".repeat(150) + "example";
    expect(callerName(store, "c-300-host")).toBe(host300.slice(0, 253) + "...");
    expect(callerName(store, "c-unknown")).toBeUndefined();
    expect(callerName(store, undefined)).toBeUndefined();
  });

  it("cuts a very long app host in the failure line, looked up once per request", async () => {
    const { client, clientId, token } = await connected("other.app@example.com");
    // What the client registered, changed in place: the access token stays valid.
    const row = () => web.ctx.store.db.prepare("SELECT data FROM oauth_clients WHERE client_id = ?").get(clientId) as { data: string };
    const change = (data: Record<string, unknown>) =>
      web.ctx.store.db.prepare("UPDATE oauth_clients SET data = ? WHERE client_id = ?").run(JSON.stringify({ ...JSON.parse(row().data), ...data }), clientId);
    const bad = (id: number) => ({ jsonrpc: "2.0", id, method: "tools/call", params: { name: "suunto_list_workouts", arguments: { limit: "ten" } } });
    // No name: the host it returns to, which a client metadata document can make any length.
    change({ client_name: undefined, redirect_uris: [`https://${"a.".repeat(30_000)}example/cb`] });
    const lookups = vi.spyOn(web.ctx.store, "clientInfo");
    const before = logs.length;
    await rpc(token, [bad(1), bad(2)]);
    const lines = logs.slice(before).filter((l) => l.startsWith("Tool suunto_list_workouts failed"));
    expect(lines).toHaveLength(2);
    for (const line of lines) {
      expect(line).toMatch(/^Tool suunto_list_workouts failed \(app: (a\.)+a?\.\.\.\): Input validation error: /);
      expect(line.length).toBeLessThan(1_500);
    }
    expect(lookups).toHaveBeenCalledTimes(1);
    lookups.mockRestore();
    await client.close();
  });

  it("starts the shutdown wait only for calls that run, and ends each once", async () => {
    const { token } = await connected("demo-pool@example.com");
    let active = 0;
    let begun = 0;
    const begin = web.ctx.pool.begin.bind(web.ctx.pool);
    const spy = vi.spyOn(web.ctx.pool, "begin").mockImplementation(() => {
      const end = begin();
      begun++;
      active++;
      let ended = false;
      return () => {
        if (!ended) active--;
        ended = true;
        end();
      };
    });
    try {
      const batch = await rpc(token, [
        { jsonrpc: "2.0", id: 1, method: "tools/call", params: { name: "suunto_list_workouts", arguments: { limit: 1 } } },
        { jsonrpc: "2.0", id: 2, method: "tools/call", params: { name: "suunto_list_workouts", arguments: { limit: "ten" } } },
        { jsonrpc: "2.0", id: 3, method: "tools/call", params: { name: "suunto_list_workouts", arguments: { sport: Array(MAX_TOOL_INPUT_ELEMENTS + 1).fill("x") } } },
      ]);
      expect(batch.map((m: { id: number }) => m.id).sort()).toEqual([1, 2, 3]);
      expect(begun).toBe(1);
      expect(active).toBe(0);
    } finally {
      spy.mockRestore();
    }
  });
});
