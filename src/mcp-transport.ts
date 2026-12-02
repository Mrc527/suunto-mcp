/**
 * Serving MCP over Node HTTP with the SDK's handler, behind the checks the SDK does not make; and
 * the tool argument size limit, with a report of the calls the SDK refuses for it.
 */

import type { IncomingMessage, ServerResponse } from "node:http";
import { toNodeHandler } from "@modelcontextprotocol/node";
import { createMcpHandler, type AuthInfo, type McpHttpHandler, type McpServer, type McpServerFactory } from "@modelcontextprotocol/server";
import { redactForLog } from "./util/errors.js";

/** Largest number of array elements plus object members in one tool call's arguments. */
export const MAX_TOOL_INPUT_ELEMENTS = 10_000;

/** Why arguments over that limit are refused (the SDK's words). */
export const TOO_MANY_ELEMENTS = `arguments contain more than the maximum of ${MAX_TOOL_INPUT_ELEMENTS} elements`;

/** Told the tool name and the refusal text of each tool call the SDK refuses for its size. */
export type RefusalListener = (tool: string, message: string) => void;

type JsonObject = Record<string, unknown>;

function isObject(value: unknown): value is JsonObject {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isRequestId(value: unknown): value is string | number {
  return typeof value === "string" || typeof value === "number";
}

/** Array elements plus object members in a value, at any depth, as the SDK counts them; stops once past max. */
export function countInputElements(value: unknown, max: number): number {
  let count = 0;
  const stack: unknown[] = [value];
  while (stack.length > 0) {
    const node = stack.pop();
    if (node === null || typeof node !== "object") continue;
    if (Array.isArray(node)) {
      for (const child of node) {
        if (++count > max) return count;
        if (child !== null && typeof child === "object") stack.push(child);
      }
      continue;
    }
    // for...in, not Object.values: no list of all the fields is built before the count stops.
    for (const key in node) {
      if (!Object.hasOwn(node, key)) continue;
      if (++count > max) return count;
      const child = (node as JsonObject)[key];
      if (child !== null && typeof child === "object") stack.push(child);
    }
  }
  return count;
}

/** The tool a tools/call request names when its arguments are over the limit, or undefined. */
function oversizedToolCall(message: unknown): string | undefined {
  if (!isObject(message) || message.method !== "tools/call" || !isRequestId(message.id) || !isObject(message.params)) return undefined;
  const { name, arguments: args } = message.params;
  // The SDK refuses any other name or arguments for their form, before it counts.
  if (typeof name !== "string" || !isObject(args)) return undefined;
  // The SDK counts the arguments as zod parsed them, which drops a top-level "__proto__" member.
  // A list of the other values counts the same as the object without it.
  const counted = Object.hasOwn(args, "__proto__") ? Object.keys(args).flatMap((key) => (key === "__proto__" ? [] : [args[key]])) : args;
  return countInputElements(counted, MAX_TOOL_INPUT_ELEMENTS) > MAX_TOOL_INPUT_ELEMENTS ? name : undefined;
}

/**
 * Tells listener about each tool call to this server with more than MAX_TOOL_INPUT_ELEMENTS
 * argument elements (the server's maxToolInputElements). The SDK refuses those before the tool's
 * arguments check runs, so the server would never see them. Every transport the SDK connects a
 * server to (stdio, HTTP, in memory) hands its messages to onmessage, which is watched here.
 */
export function onRefusedToolCall(server: McpServer, listener: RefusalListener): void {
  const connect = server.connect.bind(server);
  server.connect = async (transport) => {
    await connect(transport);
    const deliver = transport.onmessage;
    transport.onmessage = (message, extra) => {
      try {
        const tool = oversizedToolCall(message);
        if (tool !== undefined) listener(tool, `Invalid arguments for tool ${tool}: ${TOO_MANY_ELEMENTS}`);
      } catch {
        // A failing listener (the activity log, say) must not keep the message from the server.
      }
      deliver?.(message, extra);
    };
  };
}

export interface NodeMcpHandler {
  /** Serves one POST whose JSON body was already parsed. */
  post(req: IncomingMessage, res: ServerResponse, body: unknown): Promise<void>;
  /** Aborts the exchanges in flight. */
  close(): Promise<void>;
}

/** The SDK handler for a server factory (a fresh server per request), mounted on Node. */
export function createNodeMcpHandler(factory: McpServerFactory, log: (message: string) => void): NodeMcpHandler {
  // The SDK answers a failure with 500 and nothing else; the log says why (without secrets).
  const onerror = (error: Error) => log(`MCP request failed: ${redactForLog(error.message, [])}`);
  // JSON where the SDK allows it (2026-07-28 requests); 2025-era requests are answered as SSE.
  const handler = createMcpHandler(factory, { responseMode: "json", onerror });
  return {
    post: (req, res, body) => handleMcpPost(handler, req, res, body, onerror),
    close: () => handler.close(),
  };
}

/**
 * The answer to a body that must not reach the SDK, or undefined when it may; [] means "answer
 * nothing". subscriptions/listen is refused: its stream would stay open for good and this server
 * sends no notifications.
 */
export function refusal(body: unknown): unknown {
  if (isObject(body) && body.method === "subscriptions/listen") {
    return isRequestId(body.id) ? { jsonrpc: "2.0", id: body.id, error: { code: -32601, message: "Method not found" } } : [];
  }
  return undefined;
}

/**
 * A batch without its notifications/cancelled. The SDK drops the answer to a request cancelled
 * within its own batch and then holds the batch's stream open waiting for it.
 */
export function splitCancels(body: unknown): unknown {
  if (!Array.isArray(body)) return body;
  // With an id it is a request (answered Method not found), not a cancel.
  return body.filter((m) => !isObject(m) || m.method !== "notifications/cancelled" || m.id !== undefined);
}

/** Hands one parsed JSON-RPC body to the SDK handler, after the checks above. */
export async function handleMcpPost(
  handler: Pick<McpHttpHandler, "fetch">,
  req: IncomingMessage & { auth?: AuthInfo },
  res: ServerResponse,
  body: unknown,
  onerror?: (error: Error) => void,
): Promise<void> {
  // An unparsed body (another Content-Type, or empty) would let the SDK read the stream past every
  // check here.
  if (body === undefined) {
    const json = /^application\/json\b/i.test(req.headers["content-type"] ?? "");
    res.writeHead(json ? 400 : 415, { "content-type": "application/json" });
    res.end(
      JSON.stringify({
        jsonrpc: "2.0",
        id: null,
        error: json ? { code: -32700, message: "Parse error: Invalid JSON" } : { code: -32000, message: "Unsupported Media Type: Content-Type must be application/json" },
      }),
    );
    return;
  }
  const refused = refusal(body);
  const forwarded = refused === undefined ? splitCancels(body) : undefined;
  const nothingLeft = Array.isArray(body) && body.length > 0 && Array.isArray(forwarded) && forwarded.length === 0;
  if ((Array.isArray(refused) && refused.length === 0) || nothingLeft) {
    res.writeHead(202).end();
    return;
  }
  if (refused !== undefined) {
    res.writeHead(200, { "content-type": "application/json" });
    res.end(JSON.stringify(refused));
    return;
  }
  // Given the parsed body, the Node adapter would rebuild the request body with JSON.stringify,
  // which overflows the stack on deeply nested arguments. The SDK reads only the parsed body it
  // is handed, so the request goes to the adapter without one.
  const node = toNodeHandler({ fetch: (request, options) => handler.fetch(request, { ...options, parsedBody: forwarded }) }, onerror ? { onerror } : {});
  const { "content-length": _length, "transfer-encoding": _encoding, ...headers } = req.headers;
  await node({ method: "POST", url: req.url, headers, ...(req.auth ? { auth: req.auth } : {}), [Symbol.asyncIterator]: async function* () {} }, res);
}

/** Reads a request body of at most maxBytes; undefined when it is larger. */
export async function readBody(req: IncomingMessage, maxBytes: number): Promise<string | undefined> {
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of req) {
    const buf = typeof chunk === "string" ? Buffer.from(chunk) : (chunk as Buffer);
    size += buf.length;
    if (size > maxBytes) return undefined;
    chunks.push(buf);
  }
  return Buffer.concat(chunks).toString("utf8");
}
