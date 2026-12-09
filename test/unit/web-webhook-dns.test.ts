/**
 * The webhook sender's time limit covers the name lookup: a name server that never answers is a
 * timeout, not a delivery stuck for the resolver's own limit.
 */
import { describe, expect, it, vi } from "vitest";

vi.mock("node:dns/promises", () => {
  const lookup = () => new Promise(() => {});
  return { lookup, default: { lookup } };
});

const { webhookSender } = await import("../../src/web/webhooks.js");

describe("the webhook sender", () => {
  it("times out on a name that does not resolve in time", async () => {
    const started = Date.now();
    await expect(webhookSender({ timeoutMs: 150 })("https://never-answers.example/hook", {}, "{}")).rejects.toMatchObject({ problem: "timeout" });
    expect(Date.now() - started).toBeLessThan(2000);
  });
});
