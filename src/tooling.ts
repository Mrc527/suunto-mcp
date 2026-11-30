/**
 * Helpers for registering MCP tools with consistent error handling, read-only gating and
 * JSON output.
 */

import { registerAppTool } from "@modelcontextprotocol/ext-apps/server";
import type { CallToolResult, McpServer, StandardSchemaWithJSON, ToolAnnotations } from "@modelcontextprotocol/server";
import { z } from "zod";
import type { AppConfig } from "./config.js";
import { countInputElements, MAX_TOOL_INPUT_ELEMENTS, onRefusedToolCall } from "./mcp-transport.js";
import { TOOL_CALL_MAX_WAIT_MS, withWaitBudget } from "./suunto/limiter.js";
import { describeError, redact, redactForLog, UserFacingError } from "./util/errors.js";

export type ZodShape = Record<string, z.ZodType>;

export interface ToolContext {
  server: McpServer;
  config: AppConfig;
  log: (message: string) => void;
  /**
   * Called after every tool call (used for the per-user activity log in web mode), also for calls
   * refused for their arguments, which never reach beforeToolCall.
   */
  onToolCall?: (tool: string, ok: boolean, durationMs: number) => void;
  /**
   * Called before the code of every tool call runs; throwing turns the call into a tool error (for
   * example "connect Suunto first"). The function it returns is called once the call has ended.
   */
  beforeToolCall?: (tool: string) => (() => void) | undefined;
  /** The AI app that makes the calls, for log lines about failures (asked only when one fails). */
  caller?: () => string | undefined;
}

/** The longest error text in a log line: messages can repeat what the app sent (an argument's name). */
const MAX_LOGGED_ERROR = 1000;

/**
 * Text for one log line: every kind of line break (with the spaces around it) becomes "; ", and
 * other control characters (CR, ESC, tab: they could fake or hide lines in a terminal) a space,
 * as do the marks that reverse the direction of text (they can make a line read differently).
 * Linear time: it runs on text an AI app or a stranger chose.
 */
export function oneLine(text: string): string {
  return text
    .split(/\r\n|[\n\r\u0085\u2028\u2029]/)
    .map((part) => part.trim())
    .filter(Boolean)
    .join("; ")
    .replace(/[\p{Cc}\u202a-\u202e\u2066-\u2069]/gu, " ");
}

/** "Tool suunto_get_workout failed (app: Claude): ..." on one line, the error cut after MAX_LOGGED_ERROR characters. */
export function failureLine(ctx: Pick<ToolContext, "caller" | "config">, tool: string, message: string): string {
  let app: string | undefined;
  try {
    app = ctx.caller?.();
  } catch {
    // Without the app's name: the failed call is still logged and counted.
  }
  // Redacting takes quadratic time on some texts an app can choose ("a.a.a..."), so only what is
  // logged is redacted. A word the cut splits goes too: it may be part of a secret or an address.
  let end = message.length;
  if (end > MAX_LOGGED_ERROR) {
    end = MAX_LOGGED_ERROR;
    if (/\S/.test(message[end]!)) while (end > 0 && /\S/.test(message[end - 1]!)) end--;
  }
  const text = redactForLog(message.slice(0, end), ctx.config.secrets);
  return oneLine(`Tool ${tool} failed${app ? ` (app: ${app})` : ""}: ${end < message.length ? `${text}...` : text}`);
}

/** Deeper than any tool's arguments go: below this, values are passed on as they are. */
const MAX_ARGUMENT_DEPTH = 32;

/** More list items than any tool takes: longer lists are not repaired (the work stays small). */
const MAX_REPAIRED_ITEMS = 1000;

/** Longer texts are never repaired: no number, option or list of options is this long. */
const MAX_REPAIRED_TEXT = 64 * 1024;

/**
 * Some AI apps send null for every field they leave out (they make each field required and
 * nullable). No tool schema accepts null, so it can only mean "not given": such fields are removed,
 * at every depth. A null item of a list is a value, not a field left out, so it stays (and fails).
 */
function withoutNulls(value: unknown, depth = 0): unknown {
  if (value === null || typeof value !== "object" || depth > MAX_ARGUMENT_DEPTH) return value;
  if (Array.isArray(value)) return value.map((item) => withoutNulls(item, depth + 1));
  return Object.fromEntries(
    Object.entries(value)
      .filter(([, v]) => v !== null)
      .map(([k, v]) => [k, withoutNulls(v, depth + 1)]),
  );
}

/** The schema inside .optional(), where an array or enum is found. */
function innerSchema(schema: z.ZodType): z.ZodType {
  return schema instanceof z.ZodOptional ? (schema.unwrap() as z.ZodType) : schema;
}

/** What a text could have meant: a number ("10"), true or false (any case), an enum value in its own case. */
function scalarCandidates(value: unknown, schema: z.ZodType): unknown[] {
  if (typeof value !== "string" || value.length > MAX_REPAIRED_TEXT) return [];
  const text = value.trim();
  const out: unknown[] = [];
  // A fraction must end in a digit other than 0: "11.000" or "13.0" is how some languages write
  // 11000 or 13,0, so reading it as 11 or 13 could ask for something else. Such a text stays
  // refused; "1.5" is read as 1.5.
  if (/^[+-]?\d+(\.\d*[1-9])?$/.test(text)) out.push(Number(text));
  if (/^(true|false)$/i.test(text)) out.push(text.toLowerCase() === "true");
  const base = innerSchema(schema);
  if (base instanceof z.ZodEnum) {
    const lower = text.toLowerCase();
    const option = base.options.find((o) => typeof o === "string" && o.toLowerCase() === lower);
    if (option !== undefined) out.push(option);
  }
  return out;
}

/** A list item as it is when the item schema accepts it, else the first reading of it that it accepts. */
function coerceItem(value: unknown, item: z.ZodType): unknown {
  if (item.safeParse(value).success) return value;
  return scalarCandidates(value, item).find((c) => item.safeParse(c).success) ?? value;
}

/**
 * What a value could have meant where a list is expected, each item read like a field ("14" as
 * 14). A text that starts with "[" is read only as a JSON array (or a Python-style one with single
 * quotes): anything else there is broken list syntax, and its parts would be broken items. Other
 * texts are split on commas or semicolons only when the parts cannot be anything else: numbers or
 * enum values ("heart_rate, altitude"). Names, such as sport names, are never split, as a name can
 * hold a comma. Otherwise the value becomes a list of one. Long texts and long lists are not
 * repaired, so the work stays small.
 */
function listCandidates(value: unknown, item: z.ZodType): unknown[] {
  const coerce = (items: unknown[]) => (items.length <= MAX_REPAIRED_ITEMS ? [items.map((v) => coerceItem(v, item))] : []);
  if (Array.isArray(value)) return coerce(value);
  if (typeof value !== "string") return [[coerceItem(value, item)]];
  if (value.length > MAX_REPAIRED_TEXT) return [];
  const text = value.trim();
  if (!text) return [];
  if (text.startsWith("[")) {
    for (const json of text.includes("'") ? [text, text.replace(/'/g, '"')] : [text]) {
      try {
        const parsed: unknown = JSON.parse(json);
        if (Array.isArray(parsed)) return coerce(parsed);
      } catch {
        // Not JSON: the next reading, or none.
      }
    }
    return [];
  }
  const out: unknown[] = [];
  // At most one part more than the cap, so a long list is never cut into all its parts.
  const split = text.split(/[,;]/, MAX_REPAIRED_ITEMS + 1);
  // "3,013" or "1,440" (groups of three digits, no spaces) is how English writes 3013 or 1440:
  // read as the numbers 3 and 13 it would ask for something else. Like "11.000", it stays refused.
  const grouped = /^[+-]?\d{1,3}(,\d{3})+(\.\d+)?$/.test(text);
  if (split.length > 1 && split.length <= MAX_REPAIRED_ITEMS && !grouped) {
    const parts = split.map((p) => p.trim()).filter(Boolean);
    const items = parts.map((p) => coerceItem(p, item));
    const bounded = items.every((i) => typeof i === "number") || innerSchema(item) instanceof z.ZodEnum;
    if (parts.length > 0 && bounded && items.every((i) => item.safeParse(i).success)) out.push(items);
  }
  out.push([coerceItem(text, item)]);
  return out;
}

/**
 * AI apps often send a value in a slightly wrong type: "10" for 10, "true" for true, one value
 * where a list is expected, "Imperial" for "imperial". Each top-level field whose value fails its
 * schema gets the first reading of it that the schema accepts; a valid value is never changed. An
 * empty text where a list may be left out means it was left out, as null does. Returns the same
 * object when nothing could be repaired.
 */
function coerceFields(schema: z.ZodObject, args: unknown): unknown {
  if (!args || typeof args !== "object" || Array.isArray(args)) return args;
  const shape = schema.shape as Record<string, z.ZodType>;
  const out: Record<string, unknown> = { ...args };
  let changed = false;
  for (const [key, value] of Object.entries(args)) {
    const field = Object.hasOwn(shape, key) ? shape[key] : undefined;
    if (!(field instanceof z.ZodType) || field.safeParse(value).success) continue;
    const base = innerSchema(field);
    if (base instanceof z.ZodArray && typeof value === "string" && value.length <= MAX_REPAIRED_TEXT && !value.trim()) {
      // An empty text means "left out", as null does: a required list stays refused, an optional
      // one becomes an empty list where one is allowed (no samples), and is left out where not.
      if (!field.safeParse(undefined).success) continue;
      if (field.safeParse([]).success) out[key] = [];
      else delete out[key];
      changed = true;
      continue;
    }
    const candidates = base instanceof z.ZodArray ? listCandidates(value, base.element as z.ZodType) : scalarCandidates(value, field);
    const fixed = candidates.find((c) => field.safeParse(c).success);
    if (fixed === undefined) continue;
    out[key] = fixed;
    changed = true;
  }
  return changed ? out : args;
}

/** A zod path as the MCP SDK v1 wrote it: "samples[0]". */
function dotPath(path: readonly PropertyKey[]): string {
  return path.reduce<string>((acc, seg, i) => (i === 0 ? String(seg) : typeof seg === "number" ? `${acc}[${seg}]` : `${acc}.${String(seg)}`), "");
}

/** The problems with arguments as AI apps have always read them: "... at limit", one per line. */
function issuesText(issues: z.ZodError["issues"]): string {
  return issues.map((i) => (i.path.length ? `${i.message} at ${dotPath(i.path)}` : i.message)).join("\n");
}

/**
 * The arguments check of a tool. The SDK checks the arguments of a call against the tool's schema
 * before the tool's own code runs, and answers a mismatch itself ("Input validation error: ...").
 * This schema does that check, for two reasons. Such a call would be neither in the activity log
 * nor in the server log, so failures of AI apps that send wrong arguments would be invisible: they
 * are counted and logged like any other failed call. And common slips (null for a field left out,
 * a value in a slightly wrong type) cost the app a retry although their meaning is clear: they are
 * repaired first. When the repaired arguments still fail, the error is the one about the arguments
 * as the app sent them (without the nulls), so the app is told what was wrong with its own values.
 * The JSON Schema in tools/list is the zod schema's own.
 */
function argumentsSchema(ctx: ToolContext, name: string, schema: z.ZodObject): StandardSchemaWithJSON {
  const refuse = (text: string) => {
    ctx.log(failureLine(ctx, name, `Input validation error: Invalid arguments for tool ${name}: ${text}`));
    ctx.onToolCall?.(name, false, 0);
    // One issue without a path: the SDK shows its message as it is.
    return { issues: [{ message: text }] };
  };
  return {
    "~standard": {
      version: 1,
      vendor: "suunto-mcp",
      jsonSchema: schema["~standard"].jsonSchema,
      validate: async (args: unknown) => {
        // Arguments over the size limit never get here: the SDK refuses them first (maxToolInputElements).
        const given = withoutNulls(args);
        const parsed = await schema.safeParseAsync(given);
        if (parsed.success) return { value: parsed.data };
        const fixed = coerceFields(schema, given);
        // A repair can add elements (a text list becomes a list): the limit holds for it too.
        if (fixed !== given && countInputElements(fixed, MAX_TOOL_INPUT_ELEMENTS) <= MAX_TOOL_INPUT_ELEMENTS) {
          const repaired = await schema.safeParseAsync(fixed);
          if (repaired.success) return { value: repaired.data };
        }
        return refuse(issuesText(parsed.error.issues));
      },
    },
  };
}

export interface ToolSpec<Shape extends ZodShape> {
  name: string;
  title: string;
  description: string;
  inputSchema: Shape;
  /** Mutating tools are not registered when the server runs in read-only mode. */
  kind: "read" | "write" | "destructive";
  idempotent?: boolean;
  /** Tool reaches a third party (for example, it sends data to someone other than the user's own account). */
  openWorld?: boolean;
  /** The ui:// resource of the view that shows the answer (src/views.ts), in AI apps that show views. */
  view?: string;
}

type Output<Shape extends ZodShape> = { [K in keyof Shape]: z.output<Shape[K]> };

export type ToolHandler<Shape extends ZodShape> = (args: Output<Shape>) => Promise<unknown>;

export function jsonResult(data: unknown): CallToolResult {
  if (isCallToolResult(data)) return data;
  const text = typeof data === "string" ? data : JSON.stringify(data, jsonReplacer, 2);
  return { content: [{ type: "text", text }] };
}

function isCallToolResult(data: unknown): data is CallToolResult {
  return (
    typeof data === "object" &&
    data !== null &&
    Array.isArray((data as { content?: unknown }).content) &&
    (data as { __raw?: boolean }).__raw === true
  );
}

/** Mark a value as an already-built tool result (e.g. with image or resource content). */
export function rawResult(result: CallToolResult): CallToolResult {
  return Object.assign(result, { __raw: true });
}

function jsonReplacer(_key: string, value: unknown): unknown {
  if (typeof value === "bigint") return value.toString();
  if (value instanceof Set) return [...value];
  if (value instanceof Map) return Object.fromEntries(value);
  if (value === undefined) return undefined;
  return value;
}

export function errorResult(error: unknown, secrets: readonly string[]): CallToolResult {
  const message = error instanceof UserFacingError ? error.message : `Error: ${describeError(error)}`;
  return { isError: true, content: [{ type: "text", text: redact(message, secrets) }] };
}

/** The tools registerTool registered on each server, with the context of each. */
const registeredTools = new WeakMap<McpServer, Map<string, ToolContext>>();

/**
 * The SDK refuses a call with too many argument elements before argumentsSchema runs: such calls
 * are counted and logged here like any failed call. Only calls to tools the server offers: a
 * made-up name is any text, of any length.
 */
function toolsOf(server: McpServer): Map<string, ToolContext> {
  const known = registeredTools.get(server);
  if (known) return known;
  const tools = new Map<string, ToolContext>();
  registeredTools.set(server, tools);
  onRefusedToolCall(server, (tool, text) => {
    const ctx = tools.get(tool);
    if (!ctx) return;
    ctx.log(failureLine(ctx, tool, text));
    ctx.onToolCall?.(tool, false, 0);
  });
  return tools;
}

export function registerTool<Shape extends ZodShape>(
  ctx: ToolContext,
  spec: ToolSpec<Shape>,
  handler: ToolHandler<Shape>,
): void {
  if (ctx.config.readOnly && spec.kind !== "read") return;
  toolsOf(ctx.server).set(spec.name, ctx);
  const annotations: ToolAnnotations = {
    title: spec.title,
    readOnlyHint: spec.kind === "read",
    destructiveHint: spec.kind === "destructive",
    idempotentHint: spec.idempotent ?? spec.kind === "read",
    openWorldHint: spec.openWorld ?? false,
  };
  const config = {
    title: spec.title,
    description: spec.description,
    // Strict: a mistyped argument name (e.g. "occurence") is an error instead of being ignored,
    // which could otherwise fall back to a more destructive default.
    inputSchema: argumentsSchema(ctx, spec.name, z.strictObject(spec.inputSchema)),
    annotations,
  };
  // registerAppTool adds the view's _meta (also in the older flat "ui/resourceUri" form).
  const register = spec.view
    ? (cb: never) => registerAppTool(ctx.server, spec.name, { ...config, _meta: { ui: { resourceUri: spec.view } } }, cb)
    : (cb: never) => ctx.server.registerTool(spec.name, config, cb);
  register(
    // The SDK infers argument types from the schema; the handler is re-typed to keep call sites simple.
    (async (args: Output<Shape>) => {
      const started = Date.now();
      let end: (() => void) | undefined;
      try {
        end = ctx.beforeToolCall?.(spec.name);
        // All Suunto requests of one call wait for the call limiter at most 45 s together, so a
        // tool call does not run past the 60 s an AI app waits for it.
        const result = await withWaitBudget(TOOL_CALL_MAX_WAIT_MS, () => handler(args));
        const out = jsonResult(result);
        delete (out as { __raw?: boolean }).__raw;
        ctx.onToolCall?.(spec.name, true, Date.now() - started);
        return out;
      } catch (error) {
        ctx.log(failureLine(ctx, spec.name, describeError(error)));
        ctx.onToolCall?.(spec.name, false, Date.now() - started);
        return errorResult(error, ctx.config.secrets);
      } finally {
        end?.();
      }
    }) as never,
  );
}
