/**
 * E-mails administrators when someone requests access (the waitlist), and welcomes a person
 * whose request an administrator approved.
 *
 * The e-mails go through the operator's SMTP server (SMTP_URL), from NOTIFY_FROM (or the SMTP user
 * name when it is an e-mail address) to the address each administrator signs in with. The
 * connection to the SMTP server must be encrypted (see smtpSender). Without SMTP_URL no e-mail
 * is sent: the admin page still lists the requests. Requests that come close together arrive in
 * one e-mail: the first one about a minute after a request, the next ones at least ten minutes
 * apart. Which requests were already reported is stored in the database, so a restart (a deploy)
 * neither loses nor repeats one. When no e-mail can be sent, it is tried again a few times, then
 * given up: the requests are still listed on the admin page.
 *
 * The address and the message of a request are typed by a stranger: the e-mail is plain text,
 * the subject never contains them, invisible, control and direction-changing characters are
 * removed, and links are made unclickable ("example[.]com").
 *
 * The welcome e-mail goes the same way (from NOTIFY_FROM, through the operator's SMTP server) to
 * the person whose request was approved, in the language they requested access in: how to sign
 * in and start, that the service is free while it is experimental, and that it is used at their
 * own risk (as in the terms of use). Replies go to the approving administrator (Reply-To). It
 * contains no text the person typed, and it is sent only to an ordinary address (isEmail), so
 * nothing they typed can reach a header. When it cannot be sent, the request is approved anyway
 * and the admin page says why.
 *
 * The password-recovery e-mail goes the same way (the operator's SMTP server, from the same
 * sender) to the person, in the language of their account: the reset link, its expiry, and that
 * ignoring it is safe. It has an HTML version (recovery-mail.ts) and contains no text the person
 * typed.
 *
 * The test e-mail and the welcome e-mail are sent while a page waits. The mail server can accept
 * the connection and then never answer, so the page waits for the delivery until a deadline at
 * most, then says it did not answer; the e-mail may still go out afterwards. The copy in the
 * Sent mailbox (SENT_IMAP_URL) saves in the background: the page never waits for it, and its
 * result never changes what the page says.
 *
 * An account that never connects Suunto gets a reminder, then a deletion notice
 * (unused-accounts.ts), in plain text in the language of the account, in the background, with
 * replies to the operator's contact address. They contain no text the person typed.
 *
 * A sign-up with a throwaway address is refused, and that address gets a plain-text e-mail in
 * the language of the sign-up page: throwaway addresses are not accepted, sign up again with a
 * real one. It goes in the background, at most once a day per address and THROWAWAY_PER_HOUR in
 * all, so the form cannot be used to send e-mail in bulk. It contains no text the person typed.
 */

import nodemailer from "nodemailer";
import MailComposer from "nodemailer/lib/mail-composer";
import { isEmail, mailboxKey } from "./email.js";
import { DEFAULT_LOCALE, HTML_LANG, isLocale, t, tn, type Locale } from "./i18n/index.js";
import { CONTACT_EMAIL } from "./operator.js";
import { recoveryMail } from "./recovery-mail.js";
import type { Store, User } from "./store.js";
import { welcomeMail } from "./welcome-mail.js";

/** Why an administrator (or a welcomed person: "recipient") could not be e-mailed. */
export type NoticeProblem = "noSmtp" | "invalid" | "auth" | "network" | "rejected" | "recipient" | "other";

export interface NoticeMail {
  /** The administrator's address, or the welcomed person's (always checked with isEmail). */
  to: string;
  /** NOTIFY_FROM, or the SMTP user name when it is an e-mail address. */
  from: string;
  /** Where replies go (the welcome e-mail: the approving administrator). */
  replyTo?: string;
  subject: string;
  text: string;
  /** An HTML version of the text (the welcome e-mail), and the images it shows (cid:). */
  html?: string;
  inline?: { cid: string; filename: string; contentType: string; content: Buffer }[];
  /** When false, no copy in the sender's Sent folder (the password-recovery e-mail holds a live link). */
  saveToSent?: boolean;
}

/**
 * Sends one e-mail (tests pass their own). A sender that does more after the delivery (a copy
 * in the Sent mailbox) calls `delivered` once the e-mail went out, so a page can stop waiting
 * then, without waiting for the rest.
 */
export type NoticeSender = (mail: NoticeMail, progress?: { delivered?: () => void }) => Promise<void>;

export interface NoticeResult {
  at: number;
  ok: boolean;
  problem?: NoticeProblem;
}

export interface NoticeStatus {
  /** Where the e-mails go. Absent when they cannot be sent. */
  address?: string;
  /** Why no e-mail can be sent (no SMTP server configured, no valid address). */
  problem?: NoticeProblem;
  /** The last e-mail to this administrator since the server started. */
  last?: NoticeResult;
}

export interface NoticeTiming {
  /** Wait after a new request, so requests that come together arrive in one e-mail. */
  delayMs?: number;
  /** At least this much time between two e-mails. */
  gapMs?: number;
  /** Waits before trying again when no e-mail could be sent. After the last one, the requests are given up. */
  retryMs?: number[];
}

export interface RequestNoticesOptions extends NoticeTiming {
  store: Store;
  publicUrl: URL;
  log: (m: string) => void;
  /** How e-mails are sent. None: no e-mail is sent (no SMTP_URL). */
  send?: NoticeSender;
  /**
   * Sender address (NOTIFY_FROM, or the SMTP user when it is an e-mail address). Needed with
   * `send`: the administrator's own address is not used, because the operator's SMTP server
   * usually may not send as that address (it refuses the e-mail, or the e-mail bounces).
   */
  from?: string;
  /**
   * How long a page waits for its e-mail to be delivered (the test e-mail, the welcome e-mail)
   * before it says the mail server did not answer (default 20 seconds; tests use a short one).
   */
  sendTimeoutMs?: number;
}

/** Requests listed one by one in an e-mail; more are only counted. */
export const MAX_LISTED = 10;

/** Rejection e-mails to throwaway addresses, in all, per hour; the rest get only the page's error. */
export const THROWAWAY_PER_HOUR = 20;
/** The same throwaway address gets the rejection e-mail at most once in this time. */
export const THROWAWAY_REPEAT_MS = 24 * 3_600_000;

/**
 * Checks SMTP_URL (smtps://user:pass@host:465, or smtp://user:pass@host:587 with STARTTLS).
 * Returns an error message (that never contains the URL, which holds a password), or undefined
 * when it is fine.
 */
export function smtpUrlProblem(smtpUrl: string): string | undefined {
  let url: URL;
  try {
    url = new URL(smtpUrl);
  } catch {
    return "SMTP_URL is not a valid URL (for example smtps://user:password@mail.example.com:465)";
  }
  if (url.protocol !== "smtp:" && url.protocol !== "smtps:") return "SMTP_URL must start with smtp:// or smtps://";
  if (!url.hostname) return "SMTP_URL has no host name";
  return undefined;
}

/** The SMTP user name when it is an e-mail address: the default sender (most servers only send as their user). */
export function smtpUserAddress(smtpUrl: string): string | undefined {
  try {
    const user = decodeURIComponent(new URL(smtpUrl).username);
    return isEmail(user) ? user : undefined;
  } catch {
    return undefined;
  }
}

/**
 * How long to wait for the SMTP server, in milliseconds: to connect, for its greeting, and for
 * each answer. Without them nodemailer waits up to two minutes to connect and ten minutes for an
 * answer. The approve button waits for the welcome e-mail, so a silent server would keep the
 * administrator waiting (and a proxy in front of the service would show an error page).
 */
export const SMTP_TIMEOUTS = { connectionTimeout: 30_000, greetingTimeout: 30_000, socketTimeout: 60_000 } as const;

/**
 * Sends through the operator's SMTP server, given as a URL (smtps://user:pass@host:465).
 *
 * The connection must be encrypted before the password is sent. smtps:// uses TLS from the
 * start. For smtp:// nodemailer would only switch to TLS when the server offers STARTTLS, and
 * someone on the network can remove that offer: then the password and the e-mail would go out
 * in clear text. requireTLS makes the send fail instead. An operator can turn this off on
 * purpose with ?requireTLS=false in the URL (the URL's options win), for example for a mail
 * server on the same machine. The waits are limited (SMTP_TIMEOUTS); the URL can change them
 * too (?socketTimeout=120000).
 */
export function smtpSender(smtpUrl: string, saveCopy?: (raw: Buffer) => void): NoticeSender {
  return async (mail, progress) => {
    const transport = nodemailer.createTransport({ url: smtpUrl, requireTLS: true, ...SMTP_TIMEOUTS });
    try {
      // mail.saveToSent === false (the recovery e-mail) skips the Sent copy even with SENT_IMAP_URL.
      await sendOne(transport, mail, mail.saveToSent === false ? undefined : saveCopy, progress);
    } finally {
      transport.close();
    }
  };
}

async function sendOne(
  transport: ReturnType<typeof nodemailer.createTransport>,
  mail: NoticeMail,
  saveCopy?: (raw: Buffer) => void,
  progress?: { delivered?: () => void },
): Promise<void> {
  const message = {
    from: mail.from,
    to: mail.to,
    ...(mail.replyTo ? { replyTo: mail.replyTo } : {}),
    subject: mail.subject,
    text: mail.text,
    ...(mail.html ? { html: mail.html } : {}),
    ...(mail.inline?.length ? { attachments: mail.inline.map((a) => ({ ...a, contentDisposition: "inline" as const })) } : {}),
    // Marks the e-mail as automatic, so no out-of-office reply answers it.
    headers: { "Auto-Submitted": "auto-generated" },
    xMailer: false as const,
    disableFileAccess: true,
    disableUrlAccess: true,
  };
  if (!saveCopy) {
    await transport.sendMail(message);
    // The e-mail went out: what follows can no longer make it fail.
    progress?.delivered?.();
    return;
  }
  // Built once, so SMTP and the Sent mailbox get the same bytes (CRLF line endings, as IMAP needs).
  const node = new MailComposer({ ...message, newline: "windows" }).compile();
  const raw = await node.build();
  await transport.sendMail({ envelope: node.getEnvelope(), raw });
  // The e-mail went out: what follows can no longer make it fail.
  progress?.delivered?.();
  saveCopy(raw);
}

/** What went wrong, from a nodemailer error. */
export function classifySendError(error: unknown): NoticeProblem {
  const e = error as { code?: unknown; responseCode?: unknown };
  if (e?.code === "EAUTH" || e?.responseCode === 535 || e?.responseCode === 534) return "auth";
  if (typeof e?.code === "string" && ["ECONNECTION", "ETIMEDOUT", "ESOCKET", "EDNS", "ETLS", "ECONNREFUSED", "ECONNRESET", "ENOTFOUND", "EAI_AGAIN"].includes(e.code)) {
    return "network";
  }
  if (typeof e?.responseCode === "number" && e.responseCode >= 400) return "rejected";
  return "other";
}

/**
 * Text typed by a stranger, safe to show in a plain-text e-mail: compatibility forms folded
 * (fullwidth dots and colons become plain ones), every kind of line break turned into "\n", other
 * spaces into plain spaces, and control, format, private-use, unassigned and invisible characters
 * (direction changes, zero-width characters, variation selectors, tag characters) removed.
 */
export function cleanText(text: string): string {
  return text
    .normalize("NFKC")
    .replace(/\r\n?|[\u000B\u000C\u0085\u2028\u2029]/g, "\n")
    .replace(/[^\S\n]|\u2800/g, " ")
    .replace(/[\p{Cc}\p{Cf}\p{Co}\p{Cn}\p{Cs}\p{Default_Ignorable_Code_Point}]/gu, (c) => (c === "\n" ? c : ""));
}

/** Links that mail apps cannot turn into something to tap: "https[:]//example[.]com". */
export function defang(text: string): string {
  return text.replace(/:\/\//g, "[:]//").replace(/\.(?=[\p{L}\p{N}\p{M}])/gu, "[.]");
}

/**
 * A request's message, quoted line by line ("> ") with at most one empty line in a row, without
 * hidden characters and with unclickable links.
 */
export function quoteMessage(note: string): string[] {
  const clean = defang(cleanText(note))
    .replace(/ +$/gm, "")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
  return clean ? clean.split("\n").map((line) => `> ${line}`.trimEnd()) : [];
}

/**
 * A request's address on one line: as it is when it is an ordinary address (a mail app may offer
 * to write to it), otherwise cleaned and unclickable (older versions checked addresses less
 * strictly).
 */
export function showAddress(address: string): string {
  if (isEmail(address)) return address;
  return defang(cleanText(address).replace(/\s+/g, " ").trim());
}

/** A date and time in the administrator's language and time zone ("8 Nov 2026, 15:04 CET"). */
export function when(ms: number, lang: Locale, timeZone: string): string {
  try {
    // dateStyle and timeStyle cannot be combined with timeZoneName: the parts are listed instead.
    return new Intl.DateTimeFormat(HTML_LANG[lang], {
      year: "numeric",
      month: "short",
      day: "numeric",
      hour: "2-digit",
      minute: "2-digit",
      timeZone,
      timeZoneName: "short",
    }).format(new Date(ms));
  } catch {
    return `${new Date(ms).toISOString().replace("T", " ").slice(0, 16)} UTC`;
  }
}

/** A calendar day in the reader's language and the given time zone ("8 November 2026"). */
export function day(ms: number, lang: Locale, timeZone: string): string {
  try {
    return new Intl.DateTimeFormat(HTML_LANG[lang], { dateStyle: "long", timeZone }).format(new Date(ms));
  } catch {
    return new Date(ms).toISOString().slice(0, 10);
  }
}

interface Recipient {
  address: string;
  timeZone: string;
}

const LATE = Symbol("late");

/** What `p` gives, or LATE when it takes longer than `ms`. */
async function within<T>(p: Promise<T>, ms: number): Promise<T | typeof LATE> {
  let timer: NodeJS.Timeout | undefined;
  const late = new Promise<typeof LATE>((resolve) => {
    timer = setTimeout(() => resolve(LATE), Math.max(0, ms));
  });
  try {
    return await Promise.race([p, late]);
  } finally {
    clearTimeout(timer);
  }
}

export class RequestNotices {
  private readonly store: Store;
  private readonly send: NoticeSender | undefined;
  private readonly delayMs: number;
  private readonly gapMs: number;
  private readonly retryMs: number[];
  private readonly sendTimeoutMs: number;
  private timer: NodeJS.Timeout | undefined;
  private dueAt = 0;
  private lastSentAt = 0;
  private failures = 0;
  /** While retrying after a failure: no run before this time, even for a new request. */
  private retryAt = 0;
  private queue: Promise<void> = Promise.resolve();
  private closed = false;
  /** The last e-mail per administrator, shown on the admin page (memory only). */
  private readonly results = new Map<string, NoticeResult>();
  /**
   * Throwaway mailboxes e-mailed (mailboxKey), with when; each is forgotten after
   * THROWAWAY_REPEAT_MS, as the privacy policy says (memory only; THROWAWAY_PER_HOUR bounds it).
   */
  private readonly throwawaySent = new Map<string, { at: number; timer: NodeJS.Timeout }>();
  private throwawayRun: Promise<void> = Promise.resolve();

  constructor(private readonly opts: RequestNoticesOptions) {
    if (opts.send && !opts.from) throw new Error("A sender address is needed to send e-mails (NOTIFY_FROM)");
    this.store = opts.store;
    this.send = opts.send;
    this.delayMs = opts.delayMs ?? 60_000;
    this.gapMs = opts.gapMs ?? 10 * 60_000;
    this.retryMs = opts.retryMs ?? [5 * 60_000, 30 * 60_000, 2 * 3600_000];
    this.sendTimeoutMs = opts.sendTimeoutMs ?? 20_000;
  }

  /** Whether e-mails can be sent at all (SMTP_URL is set): then an approved person gets a welcome e-mail. */
  get canSend(): boolean {
    return this.send !== undefined;
  }

  /**
   * Whether a password-recovery e-mail can be sent at all (the sign-in page hides its "forgot"
   * link when it cannot): with SMTP_URL it can.
   */
  get recoveryAvailable(): boolean {
    return this.canSend;
  }

  /** At startup: report requests that were not reported before the last stop. */
  start(): void {
    if (this.store.listUnnotifiedAccessRequests().length) this.schedule(this.delayMs);
  }

  /** Someone requested access: e-mail the administrators soon. */
  requested(): void {
    this.schedule(this.delayMs);
  }

  /** Where this administrator's e-mails go, or why none can be sent, and how the last one went. */
  status(admin: User): NoticeStatus {
    const recipient = this.recipient(admin);
    const last = this.results.get(admin.id);
    return {
      ...("problem" in recipient ? { problem: recipient.problem } : { address: recipient.address }),
      ...(last ? { last } : {}),
    };
  }

  /** Send a test e-mail to an administrator now, in their language. */
  async sendTest(admin: User, lang: Locale): Promise<{ ok: true; address: string } | { ok: false; problem: NoticeProblem }> {
    const recipient = this.recipient(admin);
    if ("problem" in recipient) return { ok: false, problem: recipient.problem };
    const app = t("common.appName", undefined, lang);
    const site = this.opts.publicUrl.host;
    const mail: NoticeMail = {
      to: recipient.address,
      from: this.opts.from!,
      subject: t("admin.notices.test.subject", { app }, lang),
      text: [t("admin.notices.test.text", { site }, lang), "", "-- ", this.footer(lang)].join("\n"),
    };
    try {
      // A late answer from the mail server may still let the e-mail go out after the page said
      // it did not; it is only a test.
      await this.sendInTime(mail);
      this.opts.log("Test e-mail about access requests sent to an administrator");
      return { ok: true, address: recipient.address };
    } catch (error) {
      const problem = classifySendError(error);
      this.opts.log(`Test e-mail about access requests failed (${problem})`);
      return { ok: false, problem };
    }
  }

  /**
   * Welcome a person whose access request was just approved: to their address, in the language
   * they requested access in, with replies to the approving administrator.
   */
  async welcome(admin: User, person: User): Promise<{ ok: true; address: string } | { ok: false; problem: NoticeProblem }> {
    if (!this.send) return { ok: false, problem: "noSmtp" };
    if (person.demo || !isEmail(person.email)) return { ok: false, problem: "recipient" };
    const lang = isLocale(person.lang) ? person.lang : DEFAULT_LOCALE;
    const welcome = welcomeMail(lang, this.opts.publicUrl);
    const mail: NoticeMail = {
      to: person.email,
      from: this.opts.from!,
      // The operator's contact address when the administrator's is not an ordinary one.
      replyTo: !admin.demo && isEmail(admin.email) ? admin.email : CONTACT_EMAIL,
      subject: welcome.subject,
      text: welcome.text,
      html: welcome.html,
      inline: welcome.inline,
    };
    try {
      // The approval itself is done already. When the mail server answers too late, the welcome
      // e-mail may still go out after the page said it did not: the person then hears twice,
      // which is better than a page that waits for a minute.
      await this.sendInTime(mail);
      this.opts.log("Welcome e-mail sent for an approved access request");
      return { ok: true, address: person.email };
    } catch (error) {
      const problem = classifySendError(error);
      this.opts.log(`Welcome e-mail for an approved access request failed (${problem})`);
      return { ok: false, problem };
    }
  }

  /**
   * Send the password-recovery e-mail (the reset link) to the person, in the language of their
   * account: through the operator's SMTP server, with replies to the operator's contact address.
   */
  async recovery(person: User, resetUrl: string): Promise<{ ok: true; address: string } | { ok: false; problem: NoticeProblem }> {
    if (!this.send) return { ok: false, problem: "noSmtp" };
    if (person.demo || !isEmail(person.email)) return { ok: false, problem: "recipient" };
    const lang = isLocale(person.lang) ? person.lang : DEFAULT_LOCALE;
    // saveToSent: false: the e-mail holds a live reset link; a copy in a mailbox anyone else
    // can read (the operator's SENT_IMAP account) would be a takeover for an hour.
    const mail: NoticeMail = { to: person.email, from: this.opts.from!, ...recoveryMail(lang, resetUrl, this.opts.publicUrl), ...(isEmail(CONTACT_EMAIL) ? { replyTo: CONTACT_EMAIL } : {}), saveToSent: false };
    try {
      await this.sendInTime(mail);
      this.opts.log("Password-recovery e-mail sent to a user");
      return { ok: true, address: person.email };
    } catch (error) {
      const problem = classifySendError(error);
      this.opts.log(`Password-recovery e-mail failed (${problem})`);
      return { ok: false, problem };
    }
  }

  /**
   * E-mail an account that never connected Suunto, in the language of the account: the reminder,
   * or the deletion notice with the day of the deletion (in the server's default time zone). Sent
   * in the background (no page waits), with replies to the operator's contact address.
   */
  async unusedAccount(
    stage: "reminder" | "notice",
    person: User,
    times: { noticeAfterDays: number; graceDays: number; deleteAt: number },
  ): Promise<{ ok: true } | { ok: false; problem: NoticeProblem }> {
    if (!this.send) return { ok: false, problem: "noSmtp" };
    if (person.demo || !isEmail(person.email)) return { ok: false, problem: "recipient" };
    const lang = isLocale(person.lang) ? person.lang : DEFAULT_LOCALE;
    const app = t("common.appName", undefined, lang);
    const replyTo = isEmail(CONTACT_EMAIL) ? CONTACT_EMAIL : undefined;
    const account = new URL("account", this.opts.publicUrl).href;
    const date = day(times.deleteAt, lang, this.store.getSettings().defaultTimeZone);
    const body =
      stage === "reminder"
        ? [
            t("admin.unused.reminder.none", { app }, lang),
            "",
            t("admin.unused.reminder.connect", undefined, lang),
            account,
            "",
            t("admin.unused.reminder.later", { days: times.noticeAfterDays, grace: times.graceDays }, lang),
            t("admin.unused.reminder.ignore", undefined, lang),
          ]
        : [t("admin.unused.notice.none", { app, date }, lang), "", t("admin.unused.notice.keep", undefined, lang), account, "", t("admin.unused.notice.ignore", undefined, lang)];
    const text = [
      t("admin.welcome.hello", undefined, lang),
      "",
      ...body,
      ...(replyTo ? ["", t("admin.welcome.questions", undefined, lang)] : []),
      "",
      "-- ",
      app,
      this.opts.publicUrl.href,
      "",
      t("common.footer.disclaimer", undefined, lang),
    ].join("\n");
    const subject = stage === "reminder" ? t("admin.unused.reminder.subject", { app }, lang) : t("admin.unused.notice.subject", { app, date }, lang);
    try {
      await this.send({ to: person.email, from: this.opts.from!, ...(replyTo ? { replyTo } : {}), subject, text });
      return { ok: true };
    } catch (error) {
      return { ok: false, problem: classifySendError(error) };
    }
  }

  /**
   * Send an e-mail while a page waits: the mail server can accept the connection and then never
   * answer, so the page waits until the deadline at most, then throws a network error (ETIMEDOUT)
   * that says it did not answer. The e-mail may still go out afterwards (a test that was a test,
   * or the welcome of an approval that is done anyway). The copy in the Sent mailbox saves in
   * the background and never extends the wait.
   */
  private async sendInTime(mail: NoticeMail): Promise<void> {
    const send = this.send!;
    let delivered!: () => void;
    const wentOut = new Promise<"delivered">((resolve) => {
      delivered = () => resolve("delivered");
    });
    const sending = send(mail, { delivered });
    // The page may stop waiting: a failure after that must not become an unhandled rejection.
    sending.catch(() => {});
    // A sender that does not report the delivery has delivered when it is done.
    const done = await within(Promise.race([wentOut, sending]), this.sendTimeoutMs);
    if (done === LATE) throw Object.assign(new Error("The mail server did not answer in time"), { code: "ETIMEDOUT" });
  }

  /**
   * Queue the rejection e-mail for a sign-up with a throwaway address, sent in the background so
   * the page does not wait for the mail server. Returns whether it was queued: not without a mail
   * server, for an address e-mailed in the last THROWAWAY_REPEAT_MS, or past THROWAWAY_PER_HOUR.
   */
  throwaway(address: string, lang: Locale): boolean {
    if (!this.send || !this.opts.from || this.closed || !isEmail(address)) return false;
    const key = mailboxKey(address);
    if (this.throwawaySent.has(key)) return false;
    const now = Date.now();
    let lastHour = 0;
    for (const { at } of this.throwawaySent.values()) if (now - at < 3_600_000) lastHour++;
    if (lastHour >= THROWAWAY_PER_HOUR) return false;
    // Recorded before the send, so a second sign-up during the send does not e-mail again.
    const timer = setTimeout(() => this.throwawaySent.delete(key), THROWAWAY_REPEAT_MS);
    timer.unref();
    this.throwawaySent.set(key, { at: now, timer });
    this.throwawayRun = this.throwawayRun
      .then(() => this.sendThrowaway(address, lang))
      .catch(() => this.opts.log("Rejection e-mail for a sign-up with a throwaway address failed (uncaught)"));
    return true;
  }

  /** How many throwaway mailboxes are remembered (tests). */
  get throwawayHeld(): number {
    return this.throwawaySent.size;
  }

  private async sendThrowaway(address: string, lang: Locale): Promise<void> {
    const app = t("common.appName", undefined, lang);
    const replyTo = isEmail(CONTACT_EMAIL) ? CONTACT_EMAIL : undefined;
    const text = [
      t("admin.welcome.hello", undefined, lang),
      "",
      t("admin.throwaway.mail.tried", { app }, lang),
      t("admin.throwaway.mail.refused", { app }, lang),
      "",
      t("admin.throwaway.mail.again", undefined, lang),
      new URL("signup", this.opts.publicUrl).href,
      "",
      ...(replyTo ? [t("admin.throwaway.mail.mistake", undefined, lang)] : []),
      t("admin.throwaway.mail.ignore", undefined, lang),
      "",
      "-- ",
      app,
      this.opts.publicUrl.href,
      "",
      t("common.footer.disclaimer", undefined, lang),
    ].join("\n");
    try {
      await this.send!({
        to: address,
        from: this.opts.from!,
        ...(replyTo ? { replyTo } : {}),
        subject: t("admin.throwaway.mail.subject", { app }, lang),
        text,
        // No copy in a Sent mailbox: the privacy policy keeps the address a day at most.
        saveToSent: false,
      });
      this.opts.log("Rejection e-mail sent for a sign-up with a throwaway address");
    } catch (error) {
      this.opts.log(`Rejection e-mail for a sign-up with a throwaway address failed (${classifySendError(error)})`);
    }
  }

  /** Send now what is due (tests; the timer calls it otherwise). Runs one at a time. */
  flush(): Promise<void> {
    const run = this.queue.then(() => this.deliver());
    this.queue = run.catch((error: Error) => this.opts.log(`Access request e-mails failed: ${error.message}`));
    return this.queue;
  }

  /** Stop the timer and wait (at most `maxMs`) for an e-mail being sent. */
  async close(maxMs = 3000): Promise<void> {
    this.closed = true;
    clearTimeout(this.timer);
    this.timer = undefined;
    for (const { timer } of this.throwawaySent.values()) clearTimeout(timer);
    this.throwawaySent.clear();
    let limit: NodeJS.Timeout | undefined;
    await Promise.race([Promise.all([this.queue, this.throwawayRun]), new Promise<void>((resolve) => (limit = setTimeout(resolve, maxMs)))]);
    clearTimeout(limit);
  }

  private schedule(waitMs: number): void {
    if (this.closed) return;
    const at = Math.max(Date.now() + waitMs, this.lastSentAt + this.gapMs, this.retryAt);
    // A run that is already planned earlier will include the new request.
    if (this.timer && this.dueAt <= at) return;
    clearTimeout(this.timer);
    this.dueAt = at;
    this.timer = setTimeout(() => {
      this.timer = undefined;
      void this.flush();
    }, at - Date.now());
    this.timer.unref();
  }

  private async deliver(): Promise<void> {
    if (this.closed) return;
    const requests = this.store.listUnnotifiedAccessRequests();
    if (!requests.length) {
      this.failures = 0;
      return;
    }
    // Never two e-mails closer together than the gap (a request that came in during a send).
    if (Date.now() < this.lastSentAt + this.gapMs) return this.schedule(0);
    const ids = requests.map((u) => u.id);
    let sent = 0;
    let tried = 0;
    for (const admin of this.store.listRequestNoticeRecipients()) {
      // Shutting down: what was sent is already recorded, the rest waits for the next start.
      if (this.closed) break;
      const recipient = this.recipient(admin);
      if ("problem" in recipient) {
        this.results.set(admin.id, { at: Date.now(), ok: false, problem: recipient.problem });
        continue;
      }
      tried++;
      const lang = isLocale(admin.lang) ? admin.lang : DEFAULT_LOCALE;
      try {
        await this.send!(this.requestMail(requests, recipient, lang));
        // Recorded at the first success, so a stop in the middle never repeats an e-mail.
        if (sent++ === 0) this.store.markAccessRequestsNotified(ids);
        this.results.set(admin.id, { at: Date.now(), ok: true });
      } catch (error) {
        const problem = classifySendError(error);
        this.results.set(admin.id, { at: Date.now(), ok: false, problem });
        this.opts.log(`Could not e-mail an administrator about new access requests (${problem})`);
      }
    }
    if (sent > 0) {
      this.failures = 0;
      this.retryAt = 0;
      this.lastSentAt = Date.now();
      this.opts.log(`E-mailed ${sent} administrator(s) about ${ids.length} new access request(s)`);
    } else if (this.closed) {
      return;
    } else if (tried === 0) {
      // Nobody gets these e-mails (turned off, or no SMTP server): the admin page lists them.
      this.store.markAccessRequestsNotified(ids);
      this.failures = 0;
      this.retryAt = 0;
    } else if (this.failures < this.retryMs.length) {
      // A new request does not bring the next try forward (each try signs in to the SMTP server).
      const wait = this.retryMs[this.failures++]!;
      this.retryAt = Date.now() + wait;
      clearTimeout(this.timer);
      this.timer = undefined;
      this.schedule(wait);
      return;
    } else {
      this.store.markAccessRequestsNotified(ids);
      this.failures = 0;
      this.retryAt = 0;
      this.opts.log("Gave up e-mailing the administrators about new access requests; they are listed on the admin page");
    }
    // Requests that came in while the e-mails were being sent.
    if (this.store.listUnnotifiedAccessRequests().length) this.schedule(this.delayMs);
  }

  /** Where an administrator's e-mails go, or why none can be sent. */
  private recipient(admin: User): Recipient | { problem: NoticeProblem } {
    if (!this.send) return { problem: "noSmtp" };
    if (admin.demo || !isEmail(admin.email)) return { problem: "invalid" };
    return { address: admin.email, timeZone: this.store.getSettings().defaultTimeZone };
  }

  private requestMail(requests: User[], to: Recipient, lang: Locale): NoticeMail {
    const app = t("common.appName", undefined, lang);
    const site = this.opts.publicUrl.host;
    const review = new URL("admin#requests", this.opts.publicUrl).href;
    const lines = [tn("admin.notices.mail.intro", requests.length, { site }, lang), ""];
    for (const request of requests.slice(0, MAX_LISTED)) {
      lines.push(`${showAddress(request.email)} (${when(request.createdAt, lang, to.timeZone)})`);
      lines.push(...quoteMessage(request.requestNote ?? ""));
      lines.push("");
    }
    if (requests.length > MAX_LISTED) lines.push(tn("admin.notices.mail.more", requests.length - MAX_LISTED, {}, lang), "");
    lines.push(t("admin.notices.mail.warning", undefined, lang), "");
    lines.push(t("admin.notices.mail.review", { url: review }, lang), "");
    lines.push("-- ", this.footer(lang));
    return {
      to: to.address,
      from: this.opts.from!,
      subject: tn("admin.notices.mail.subject", requests.length, { app }, lang),
      text: lines.join("\n"),
    };
  }

  private footer(lang: Locale): string {
    return t("admin.notices.mail.footer", { app: t("common.appName", undefined, lang), url: new URL("admin#requests", this.opts.publicUrl).href }, lang);
  }
}
