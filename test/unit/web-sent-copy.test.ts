/**
 * The copy of each sent e-mail in the Sent mailbox (SENT_IMAP_URL). A fake client stands in for
 * IMAP; e-mails go to an SMTP server on this machine.
 */
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { createServer, type AddressInfo, type Server } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { ImapFlowOptions } from "imapflow";
import { SMTPServer } from "smtp-server";
import { describe, expect, it, vi } from "vitest";
import { smtpSender, type NoticeMail } from "../../src/web/request-notices.js";
import { IMAP_TIMEOUTS, imapSentAppender, SentCopies, sentCopyProblem, sentImapUrlProblem, type SentImapClient } from "../../src/web/sent-copy.js";
import { createWebApp, webOptionsFromEnv } from "../../src/web/server.js";

const IMAP_URL = "imaps://sender%40example.com:imap-secret-pw@imap.example.com";
const MAIL: NoticeMail = {
  to: "person@example.com",
  from: "Notices <notify@example.com>",
  replyTo: "admin@example.com",
  subject: "Welcome – grüezi",
  text: "Hello\nsecond line\n.a line that starts with a dot",
  html: '<p>Hello <img src="cid:logo@test"></p>',
  inline: [{ cid: "logo@test", filename: "logo.png", contentType: "image/png", content: Buffer.from([0, 1, 2, 3]) }],
};

async function withSmtp(refuse: boolean, run: (url: string, received: { data: string; to: string[]; from: string }[]) => Promise<void>) {
  const received: { data: string; to: string[]; from: string }[] = [];
  const server = new SMTPServer({
    authOptional: true,
    disabledCommands: ["STARTTLS"],
    onData(stream, session, done) {
      const chunks: Buffer[] = [];
      stream.on("data", (c: Buffer) => chunks.push(c));
      stream.on("end", () => {
        if (refuse) return done(Object.assign(new Error("no"), { responseCode: 554 }));
        const { mailFrom, rcptTo } = session.envelope;
        received.push({ data: Buffer.concat(chunks).toString("utf8"), from: mailFrom ? mailFrom.address : "", to: rcptTo.map((r) => r.address) });
        done();
      });
    },
  });
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  const port = ((server as unknown as { server: Server }).server.address() as AddressInfo).port;
  try {
    await run(`smtp://127.0.0.1:${port}?requireTLS=false`, received);
  } finally {
    await new Promise<void>((r) => server.close(() => r()));
  }
}

type Listed = { path: string; flags: Set<string>; specialUse?: string; specialUseSource?: string };
const box = (path: string, flags: string[] = [], more: Partial<Listed> = {}): Listed => ({ path, flags: new Set(flags), ...more });

function fakeImap(over: Partial<Record<keyof SentImapClient, unknown>> = {}, listed: Listed[] = [box("INBOX"), box("Sent Messages", ["\\Sent"])]) {
  const calls = {
    options: [] as ImapFlowOptions[],
    on: vi.fn(),
    connect: vi.fn(async () => {}),
    list: vi.fn(async () => listed),
    append: vi.fn(async () => ({ destination: "x" })),
    logout: vi.fn(async () => {}),
    close: vi.fn(),
    ...over,
  };
  const createClient = (options: ImapFlowOptions) => {
    calls.options.push(options);
    return calls as unknown as SentImapClient;
  };
  return { calls: calls as typeof calls & { append: ReturnType<typeof vi.fn> }, createClient };
}

describe("sending with a copy", () => {
  it("sends and saves the same bytes, with the envelope nodemailer would use", async () => {
    await withSmtp(false, async (url, received) => {
      const saved: Buffer[] = [];
      await smtpSender(url, (raw) => saved.push(raw))(MAIL);
      expect(saved).toHaveLength(1);
      const copy = saved[0]!.toString("utf8");
      // SMTP ends the message with a line break before its final dot.
      expect([copy, `${copy}\r\n`]).toContain(received[0]!.data);
      expect(received[0]!.from).toBe("notify@example.com");
      expect(received[0]!.to).toEqual(["person@example.com"]);
      expect(copy).not.toMatch(/(^|[^\r])\n/);
      for (const header of [/^From: Notices <notify@example\.com>\r$/m, /^To: person@example\.com\r$/m, /^Reply-To: admin@example\.com\r$/m, /^Auto-Submitted: auto-generated\r$/m, /^Message-ID: <.+@example\.com>\r$/im, /^Date: /m]) {
        expect(copy).toMatch(header);
      }
      expect(copy).not.toMatch(/^(X-Mailer|Bcc):/im);
      expect(copy).toContain("Content-ID: <logo@test>");
    });
  });

  it("saves nothing for an e-mail that must not be copied (the password-recovery e-mail)", async () => {
    await withSmtp(false, async (url) => {
      const save = vi.fn();
      await smtpSender(url, save)({ ...MAIL, saveToSent: false });
      expect(save).not.toHaveBeenCalled();
    });
  });

  it("saves nothing when the SMTP server refuses the e-mail", async () => {
    await withSmtp(true, async (url) => {
      const save = vi.fn();
      await expect(smtpSender(url, save)(MAIL)).rejects.toMatchObject({ responseCode: 554 });
      expect(save).not.toHaveBeenCalled();
    });
  });

  it("succeeds without waiting while the copy hangs, and when it fails", async () => {
    await withSmtp(false, async (url, received) => {
      const logs: string[] = [];
      const hanging = new SentCopies(() => new Promise<void>(() => {}), (m) => logs.push(m));
      await smtpSender(url, (raw) => hanging.save(raw))(MAIL);
      const failing = new SentCopies(
        () => {
          throw new Error("imap-secret-pw person@example.com");
        },
        (m) => logs.push(m),
      );
      await smtpSender(url, (raw) => failing.save(raw))(MAIL);
      await failing.close();
      expect(received).toHaveLength(2);
      expect(logs).toEqual(["warning: could not save a copy of a sent e-mail in the Sent mailbox (other)"]);
    });
  });
});

describe("SentCopies at shutdown", () => {
  it("waits for a copy being saved", async () => {
    let done = false;
    const logs: string[] = [];
    const copies = new SentCopies(() => new Promise<void>((r) => setTimeout(() => ((done = true), r()), 20)), (m) => logs.push(m));
    copies.save(Buffer.from("x"));
    await copies.close();
    expect(done).toBe(true);
    expect(logs).toEqual([]);
  });

  it("warns about a copy that starts after the shutdown wait", async () => {
    const logs: string[] = [];
    const append = vi.fn(() => new Promise<void>(() => {}));
    const copies = new SentCopies(append, (m) => logs.push(m));
    await copies.close();
    copies.save(Buffer.from("x"));
    await Promise.resolve();
    expect(append).toHaveBeenCalledTimes(1);
    expect(logs).toEqual(["warning: a sent e-mail's copy for the Sent mailbox started during shutdown and may not be saved"]);
  });

  it("logs the copies it gives up on", async () => {
    const logs: string[] = [];
    const copies = new SentCopies(() => new Promise<void>(() => {}), (m) => logs.push(m));
    copies.save(Buffer.from("x"));
    await copies.close(10);
    expect(logs).toEqual(["warning: stopping before 1 copy(ies) of sent e-mails could be saved in the Sent mailbox"]);
  });
});

describe("imapSentAppender", () => {
  const raw = Buffer.from("Subject: x\r\n\r\ny\r\n");

  it("connects with TLS and appends the bytes, marked as read, to the mailbox flagged \\Sent", async () => {
    const { calls, createClient } = fakeImap();
    await imapSentAppender(IMAP_URL, undefined, { createClient })(raw);
    expect(calls.options[0]).toMatchObject({ host: "imap.example.com", port: 993, secure: true, logger: false, auth: { user: "sender@example.com", pass: "imap-secret-pw" }, ...IMAP_TIMEOUTS });
    expect(calls.append).toHaveBeenCalledWith("Sent Messages", raw, ["\\Seen"], expect.any(Date));
    expect(calls.append.mock.calls[0]![1]).toBe(raw);
    expect(calls.logout).toHaveBeenCalled();
  });

  it("uses SENT_IMAP_MAILBOX as given, without listing, and the URL's port and IPv6 host", async () => {
    const { calls, createClient } = fakeImap();
    await imapSentAppender("imaps://u:p@[::1]:1993", "Gesendet", { createClient })(raw);
    expect(calls.list).not.toHaveBeenCalled();
    expect(calls.append.mock.calls[0]![0]).toBe("Gesendet");
    expect(calls.options[0]).toMatchObject({ host: "::1", port: 1993 });
  });

  it("takes a mailbox name with a space from the environment through to the append", async () => {
    const options = webOptionsFromEnv({ PUBLIC_URL: "https://mcp.example.com", SMTP_URL: "smtps://n%40example.com:pw@smtp.example.com", SENT_IMAP_URL: IMAP_URL, SENT_IMAP_MAILBOX: "Sent Messages" }, {}, () => {});
    const { calls, createClient } = fakeImap({}, []);
    await imapSentAppender(options.sentImapUrl!, options.sentImapMailbox, { createClient })(raw);
    expect(calls.append.mock.calls[0]![0]).toBe("Sent Messages");
  });

  it("does not guess the Sent mailbox from its name", async () => {
    const { calls, createClient } = fakeImap({}, [
      box("Sent", [], { specialUse: "\\Sent", specialUseSource: "name" }),
      box("Old Sent", ["\\Sent", "\\Noselect"]),
    ]);
    const error = await imapSentAppender(IMAP_URL, undefined, { createClient })(raw).catch((e: unknown) => e);
    expect(sentCopyProblem(error)).toContain("set SENT_IMAP_MAILBOX");
    expect(calls.append).not.toHaveBeenCalled();
    expect(calls.close).toHaveBeenCalled();
  });

  it("fails when the server refuses the append or the sign-in", async () => {
    const refused = fakeImap({ append: vi.fn(async () => false) });
    expect(sentCopyProblem(await imapSentAppender(IMAP_URL, "Sent", { createClient: refused.createClient })(raw).catch((e: unknown) => e))).toBe("rejected");
    const noAuth = fakeImap({ connect: vi.fn(async () => Promise.reject(Object.assign(new Error("x"), { authenticationFailed: true }))) });
    expect(sentCopyProblem(await imapSentAppender(IMAP_URL, "Sent", { createClient: noAuth.createClient })(raw).catch((e: unknown) => e))).toBe("auth");
    expect(noAuth.calls.close).toHaveBeenCalled();
    expect(sentCopyProblem({ serverResponseCode: "TRYCREATE" })).toContain("check SENT_IMAP_MAILBOX");
    expect(sentCopyProblem({ code: "NoConnection" })).toBe("network");
  });

  it("gives up on a server that stops answering, and closes the connection", async () => {
    const { calls, createClient } = fakeImap({ append: vi.fn(() => new Promise(() => {})) });
    const error = await imapSentAppender(IMAP_URL, "Sent", { createClient, timeoutMs: 20 })(raw).catch((e: unknown) => e);
    expect(sentCopyProblem(error)).toBe("timeout");
    expect(calls.close).toHaveBeenCalled();
  });
});

describe("settings", () => {
  const base = { PUBLIC_URL: "https://mcp.example.com", SMTP_URL: "smtps://notify%40example.com:smtp-pw@smtp.example.com:465" };
  const read = (env: Record<string, string>) => webOptionsFromEnv(env, {}, () => {});

  it("reads SENT_IMAP_URL (or SENT_IMAP_URL_FILE) and SENT_IMAP_MAILBOX; empty means not set", () => {
    expect(read({ ...base, SENT_IMAP_URL: IMAP_URL, SENT_IMAP_MAILBOX: " Sent Messages " })).toMatchObject({ sentImapUrl: IMAP_URL, sentImapMailbox: "Sent Messages" });
    const dir = mkdtempSync(join(tmpdir(), "sent-copy-test-"));
    try {
      writeFileSync(join(dir, "url"), `${IMAP_URL}\n`);
      expect(read({ ...base, SENT_IMAP_URL: "", SENT_IMAP_URL_FILE: join(dir, "url") }).sentImapUrl).toBe(IMAP_URL);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
    const off = read({ ...base, SENT_IMAP_URL: "", SENT_IMAP_MAILBOX: "" });
    expect(off.sentImapUrl).toBeUndefined();
    expect(off.sentImapMailbox).toBeUndefined();
  });

  it.each([
    ["not a url imap-secret-pw", "not a valid URL"],
    ["imap://u:imap-secret-pw@imap.example.com:143", "must start with imaps://"],
    ["imaps:u:imap-secret-pw", "no host name"],
    ["imaps://imap.example.com", "user name and a password"],
    ["imaps://u@imap.example.com", "user name and a password"],
    ["imaps://:imap-secret-pw@imap.example.com", "user name and a password"],
    ["imaps://u:imap-secret-pw%zz@imap.example.com", "percent-encoded"],
  ])("refuses %s without repeating it", (url, expected) => {
    expect(sentImapUrlProblem(url)).toContain(expected);
    let message = "";
    try {
      read({ ...base, SENT_IMAP_URL: url });
    } catch (error) {
      message = (error as Error).message;
    }
    expect(message).toContain(expected);
    expect(message).not.toContain("imap-secret-pw");
    expect(message).not.toContain(url);
  });

  it("needs SMTP_URL", () => {
    expect(() => read({ PUBLIC_URL: base.PUBLIC_URL, SENT_IMAP_URL: IMAP_URL })).toThrow("SENT_IMAP_URL needs SMTP_URL");
  });
});

describe("the web service", () => {
  it("reports a sent e-mail as sent when the copy cannot be saved, and logs why before it stops", async () => {
    // A port nothing listens on: the real IMAP client fails to connect.
    const closed = createServer();
    await new Promise<void>((r) => closed.listen(0, "127.0.0.1", r));
    const imapPort = (closed.address() as AddressInfo).port;
    await new Promise<void>((r) => closed.close(() => r()));
    await withSmtp(false, async (smtpUrl, received) => {
      const logs: string[] = [];
      const web = await createWebApp({
        publicUrl: new URL("http://localhost:3999"),
        host: "127.0.0.1",
        port: 0,
        dataDir: ":memory:",
        allowPrivateClientMetadata: false,
        operator: {},
        smtpUrl,
        notifyFrom: "notify@example.com",
        sentImapUrl: `imaps://u:imap-secret-pw@127.0.0.1:${imapPort}`,
        log: (m) => logs.push(m),
      });
      const admin = web.ctx.store.createUser("admin@example.com", "unused", true);
      await expect(web.ctx.notices.sendTest(admin, "en")).resolves.toEqual({ ok: true, address: "admin@example.com" });
      await web.close();
      expect(received).toHaveLength(1);
      expect(logs).toContain("warning: could not save a copy of a sent e-mail in the Sent mailbox (network)");
      expect(logs.join("\n")).not.toContain("imap-secret-pw");
    });
  });
});
