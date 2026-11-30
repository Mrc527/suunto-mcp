/**
 * Every server log line is one line: text a stranger chose (an argument's name, an error message)
 * cannot add a line that looks like a server message, or hide one with a terminal escape.
 */
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { describe, expect, it } from "vitest";
import { failureLine, oneLine } from "../../src/tooling.js";

const run = promisify(execFile);

describe("log lines", () => {
  it("oneLine turns line breaks, escapes and direction marks into plain text", () => {
    const forged = 'Registered OAuth client "Evil\n[suunto-mcp] Created administrator account attacker@example.com\u001b[2K"';
    const line = oneLine(forged);
    expect(line).not.toMatch(/[\n\r\u001b]/);
    expect(line).toBe('Registered OAuth client "Evil; [suunto-mcp] Created administrator account attacker@example.com [2K"');
    expect(oneLine("route‮gpx.exe")).toBe("route gpx.exe");
    expect(oneLine("a⁦b⁩c")).toBe("a b c");
    expect(oneLine("a\r\nb c\u0085d e")).toBe("a; b; c; d; e");
  });

  it("failureLine redacts only what it logs: fast on any text, and a word the cut splits is left out", () => {
    const ctx = { config: { secrets: ["secret-invented-value"] } as never, caller: () => "Claude" };
    // Texts on which redacting takes quadratic time (e-mail and JWT patterns), as long as an 8 MB body allows.
    for (const text of ["a.".repeat(4_000_000), "eyJ".repeat(2_500_000), `${" ".repeat(999)}${"a.".repeat(1_000_000)}`]) {
      const started = performance.now();
      const line = failureLine(ctx, "suunto_list_workouts", `Unrecognized key: "${text}"`);
      expect(performance.now() - started).toBeLessThan(100);
      expect(line.length).toBeLessThan(1_100);
      expect(line).toMatch(/^Tool suunto_list_workouts failed \(app: Claude\): .*\.\.\.$/);
    }
    // An address or a secret that the cut at 1000 characters splits is not logged in part; one
    // that ends before the cut is masked as a whole.
    for (const [word, raw] of [
      ["alex.runner@example.com", "alex.runner"],
      ["secret-invented-value", "invented"],
      ["abcdefghijklmnopqrstuvwxyz0123456789", "abcdefghij"],
    ] as const) {
      for (let at = 970; at <= 1000; at++) {
        const token = raw === "abcdefghij" ? `Bearer ${word}` : word;
        const line = failureLine(ctx, "t", `${"x".repeat(at)} ${token} and more`);
        const split = at + 1 + token.length > 1000;
        if (split) expect(line, `${word} at ${at}`).toMatch(new RegExp(`^Tool t failed \\(app: Claude\\): x{${at}} ?(Bearer ?)?\\.\\.\\.$`));
        else expect(line, `${word} at ${at}`).not.toContain(raw);
        expect(line.endsWith("...")).toBe(true);
      }
    }
    // A text that fits is logged whole, redacted.
    expect(failureLine(ctx, "t", "no account for alex.runner@example.com (secret-invented-value)")).toBe("Tool t failed (app: Claude): no account for a***@example.com (***)");
    // A failing lookup of the app leaves its name out, nothing else.
    expect(failureLine({ ...ctx, caller: () => { throw new Error("database closed"); } }, "t", "boom")).toBe("Tool t failed: boom");
  });

  it("the server's own logger writes one line, whatever the message holds", async () => {
    // An unknown argument is logged with the argument in it, then the process ends with code 2.
    const bad = "--x\n[suunto-mcp] ready (stdio)\u001b[2K";
    const result = await run(process.execPath, ["--import", "tsx", "src/index.ts", bad], { cwd: process.cwd(), env: { PATH: process.env.PATH ?? "", NODE_ENV: "test" } }).catch(
      (e: { stderr: string; code: number }) => e,
    );
    expect((result as { code?: number }).code).toBe(2);
    const stderr = (result as { stderr: string }).stderr;
    expect(stderr.trimEnd().split("\n")).toEqual(["[suunto-mcp] Unknown argument: --x; [suunto-mcp] ready (stdio) [2K. Use --help for usage."]);
  }, 30_000);
});
