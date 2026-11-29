/**
 * Saves a copy of each e-mail the server sends in the sender account's Sent mailbox, over IMAP
 * (SENT_IMAP_URL): some SMTP servers, iCloud's among them, keep none. The copy is saved in the
 * background after the SMTP server accepted the e-mail, so its result never changes the send's.
 */

import { ImapFlow, type ImapFlowOptions } from "imapflow";

/** How long to wait for the IMAP server: to connect, for its greeting, and for each answer. */
export const IMAP_TIMEOUTS = { connectionTimeout: 30_000, greetingTimeout: 20_000, socketTimeout: 60_000 } as const;

/** The longest one copy may take in all (a server that keeps trickling never hits socketTimeout). */
export const SAVE_TIMEOUT_MS = 90_000;

const EXAMPLE = "imaps://user:password@imap.example.com:993";

/** The parts of an ImapFlow client used here (tests pass a fake). */
export type SentImapClient = Pick<ImapFlow, "on" | "connect" | "list" | "append" | "logout" | "close">;

/** Appends one e-mail to the Sent mailbox. */
export type SentAppender = (raw: Buffer) => Promise<void>;

/** A failure whose text is safe to log. */
class SentCopyError extends Error {}

function imapOptions(imapUrl: string): ImapFlowOptions {
  const url = new URL(imapUrl);
  return {
    // An IPv6 address comes in brackets in a URL.
    host: url.hostname.replace(/^\[|\]$/g, ""),
    port: url.port ? Number(url.port) : 993,
    // TLS from the start, whatever the port: the password is never sent in clear text.
    secure: true,
    auth: { user: decodeURIComponent(url.username), pass: decodeURIComponent(url.password) },
    // ImapFlow's own log would show addresses and mailbox names.
    logger: false,
    ...IMAP_TIMEOUTS,
  };
}

/**
 * Checks SENT_IMAP_URL. Returns an error message (that never contains the URL, which holds a
 * password), or undefined when it is fine.
 */
export function sentImapUrlProblem(imapUrl: string): string | undefined {
  let url: URL;
  try {
    url = new URL(imapUrl);
  } catch {
    return `SENT_IMAP_URL is not a valid URL (for example ${EXAMPLE})`;
  }
  if (url.protocol !== "imaps:") return "SENT_IMAP_URL must start with imaps:// (TLS from the start)";
  if (!url.hostname) return "SENT_IMAP_URL has no host name";
  if (!url.username || !url.password) return `SENT_IMAP_URL must contain a user name and a password (for example ${EXAMPLE})`;
  try {
    imapOptions(imapUrl);
  } catch {
    return "SENT_IMAP_URL has a user name or password that is not correctly percent-encoded (write % as %25)";
  }
  return undefined;
}

/**
 * Appends to `mailbox`, or else to the mailbox the server itself flags as \Sent (a guess from a
 * folder's name does not count). One connection per e-mail: they are rare.
 */
export function imapSentAppender(
  imapUrl: string,
  mailbox?: string,
  opts: { createClient?: (options: ImapFlowOptions) => SentImapClient; timeoutMs?: number } = {},
): SentAppender {
  const createClient = opts.createClient ?? ((options: ImapFlowOptions) => new ImapFlow(options));
  return async (raw) => {
    const client = createClient(imapOptions(imapUrl));
    // Errors reach the failing command; without a listener an 'error' event would stop the process.
    client.on("error", () => {});
    const save = async () => {
      await client.connect();
      let path = mailbox;
      if (!path) {
        const sent = (await client.list()).find(
          (m) =>
            !m.flags.has("\\Noselect") &&
            !m.flags.has("\\NonExistent") &&
            (m.flags.has("\\Sent") || (m.specialUse === "\\Sent" && m.specialUseSource === "extension")),
        );
        if (!sent) throw new SentCopyError("the server flags no mailbox as \\Sent: set SENT_IMAP_MAILBOX");
        path = sent.path;
      }
      if (!(await client.append(path, raw, ["\\Seen"], new Date()))) throw new SentCopyError("rejected");
    };
    let timer: NodeJS.Timeout | undefined;
    const late = new Promise<never>((_resolve, reject) => {
      timer = setTimeout(() => reject(new SentCopyError("timeout")), opts.timeoutMs ?? SAVE_TIMEOUT_MS);
    });
    try {
      await Promise.race([save(), late]);
    } catch (error) {
      client.close();
      throw error;
    } finally {
      clearTimeout(timer);
    }
    // The copy is saved: a failing sign-out changes nothing.
    void client.logout().catch(() => client.close());
  };
}

/** Why a copy could not be saved: a category only, never the server's or the library's own text. */
export function sentCopyProblem(error: unknown): string {
  if (error instanceof SentCopyError) return error.message;
  const e = error as { code?: unknown; authenticationFailed?: unknown; serverResponseCode?: unknown; responseStatus?: unknown };
  if (e?.authenticationFailed) return "auth";
  if (e?.serverResponseCode === "TRYCREATE") return "no such mailbox: check SENT_IMAP_MAILBOX";
  if (e?.serverResponseCode || e?.responseStatus === "NO" || e?.responseStatus === "BAD") return "rejected";
  if (typeof e?.code === "string" && /CONN|TIMEOUT|TIMEDOUT|SOCKET|TLS|CERT|ENOTFOUND|EAI_AGAIN|EPIPE|UNREACH/i.test(e.code)) return "network";
  return "other";
}

/** Saves copies in the background, and keeps track of them so a shutdown can wait for them. */
export class SentCopies {
  private readonly pending = new Set<Promise<void>>();
  private closed = false;

  constructor(
    private readonly append: SentAppender,
    private readonly log: (m: string) => void,
  ) {}

  /** Start saving a copy. Never throws, now or later: a failure is only logged. */
  save(raw: Buffer): void {
    // Nothing waits for this one any more, and the process may exit before it can log its own failure.
    if (this.closed) this.log("warning: a sent e-mail's copy for the Sent mailbox started during shutdown and may not be saved");
    const saving: Promise<void> = Promise.resolve()
      .then(() => this.append(raw))
      .catch((error: unknown) => this.log(`warning: could not save a copy of a sent e-mail in the Sent mailbox (${sentCopyProblem(error)})`))
      .finally(() => this.pending.delete(saving));
    this.pending.add(saving);
  }

  /** At shutdown: wait (at most `maxMs`) for the copies being saved, and log those given up. */
  async close(maxMs = 5000): Promise<void> {
    if (this.pending.size) {
      let limit: NodeJS.Timeout | undefined;
      await Promise.race([Promise.all(this.pending), new Promise<void>((resolve) => (limit = setTimeout(resolve, maxMs)))]);
      clearTimeout(limit);
    }
    this.closed = true;
    if (this.pending.size) this.log(`warning: stopping before ${this.pending.size} copy(ies) of sent e-mails could be saved in the Sent mailbox`);
  }
}
