/**
 * Accounts that never connect Suunto: REMINDER_DAYS after approval the person gets a reminder,
 * NOTICE_DAYS after the reminder a deletion notice, and GRACE_DAYS after the notice the account
 * is deleted. Each step waits for the one before it to have gone out, so without a mail server
 * nothing is ever deleted. Connecting Suunto at any time ends it for good. Administrators, demo
 * and disabled accounts are left alone (Store.listUnusedAccounts).
 */

import type { RequestNotices } from "./request-notices.js";
import type { Store } from "./store.js";

export const REMINDER_DAYS = 7;
export const NOTICE_DAYS = 30;
export const GRACE_DAYS = 5;
const DAY_MS = 86_400_000;
/** E-mails per sweep (the sweep runs hourly), so a backlog does not flood the SMTP server. */
const MAX_MAILS_PER_SWEEP = 20;
/** After a failed e-mail, the account is tried again this much later (memory only). */
const RETRY_MS = DAY_MS;

export interface UnusedAccountsOptions {
  store: Store;
  notices: RequestNotices;
  log: (m: string) => void;
  /** After an account is deleted: close its open MCP sessions. */
  deleted: (userId: string) => Promise<void>;
}

export class UnusedAccounts {
  private readonly retryAt = new Map<string, number>();
  private running: Promise<void> | undefined;
  private closed = false;

  constructor(private readonly opts: UnusedAccountsOptions) {}

  /** One pass; a pass still running is joined, not repeated. */
  sweep(now = Date.now()): Promise<void> {
    if (this.closed) return Promise.resolve();
    this.running ??= this.run(now)
      .catch((error: Error) => this.opts.log(`Unused-account sweep failed: ${error.message}`))
      .finally(() => (this.running = undefined));
    return this.running;
  }

  /** Stop: wait (at most `maxMs`) for a pass that is sending. */
  async close(maxMs = 3000): Promise<void> {
    this.closed = true;
    let limit: NodeJS.Timeout | undefined;
    await Promise.race([this.running, new Promise<void>((resolve) => (limit = setTimeout(resolve, maxMs)))]);
    clearTimeout(limit);
  }

  private async run(now: number): Promise<void> {
    const { store, notices, log } = this.opts;
    for (const account of store.listUnusedAccounts("delete", now - GRACE_DAYS * DAY_MS, 100)) {
      if (this.closed) return;
      if (!store.deleteUnusedAccount(account.id, now - GRACE_DAYS * DAY_MS)) continue;
      this.retryAt.delete(account.id);
      await this.opts.deleted(account.id);
      log("Deleted an account that never connected Suunto");
    }
    if (!notices.canSend) return;
    let budget = MAX_MAILS_PER_SWEEP;
    // Notices before reminders: they are the older accounts, and a backlog must not hold them up.
    for (const stage of ["notice", "reminder"] as const) {
      const before = now - (stage === "notice" ? NOTICE_DAYS : REMINDER_DAYS) * DAY_MS;
      for (const account of store.listUnusedAccounts(stage, before, budget + this.retryAt.size)) {
        if (this.closed || budget <= 0) return;
        if ((this.retryAt.get(account.id) ?? 0) > now) continue;
        // Earlier e-mails of this pass take seconds: the account may have changed meanwhile.
        if (!store.isUnusedDue(account.id, stage, before)) continue;
        budget--;
        const result = await notices.unusedAccount(stage, account, {
          noticeAfterDays: NOTICE_DAYS,
          graceDays: GRACE_DAYS,
          deleteAt: now + GRACE_DAYS * DAY_MS,
        });
        if (result.ok) {
          this.retryAt.delete(account.id);
          store.markUnusedMail(account.id, stage, now, before);
          log(`${stage === "reminder" ? "Reminder" : "Deletion notice"} sent to an account that never connected Suunto`);
          continue;
        }
        this.retryAt.set(account.id, now + RETRY_MS);
        log(`${stage === "reminder" ? "Reminder" : "Deletion notice"} to an account that never connected Suunto failed (${result.problem})`);
        // The mail server is down or refuses us: the rest waits for the next sweep.
        if (result.problem === "auth" || result.problem === "network" || result.problem === "noSmtp") return;
      }
    }
  }
}
