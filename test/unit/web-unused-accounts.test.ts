/**
 * Accounts that never connect Suunto: reminder, deletion notice, deletion. The sweep is driven with
 * its own clock; a fake sender records the e-mails.
 */
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import type { NoticeMail } from "../../src/web/request-notices.js";
import { createWebApp, type WebApp } from "../../src/web/server.js";
import type { SuuntoAccountSettings } from "../../src/web/store.js";
import { GRACE_DAYS, NOTICE_DAYS, REMINDER_DAYS } from "../../src/web/unused-accounts.js";

const DAY = 86_400_000;
const NO_SUUNTO = { SUUNTO_OAUTH_URL: "http://127.0.0.1:1", SUUNTO_API_URL: "http://127.0.0.1:1" };

const mails: NoticeMail[] = [];
let failSends = false;
/** Called as each e-mail is sent, to change accounts in the middle of a sweep. */
let onSend: ((mail: NoticeMail) => void) | undefined;
let web: WebApp;

async function app(withMail: boolean): Promise<WebApp> {
  return createWebApp({
    publicUrl: new URL("http://127.0.0.1:9"),
    host: "127.0.0.1",
    port: 0,
    dataDir: ":memory:",
    operator: NO_SUUNTO,
    ...(withMail
      ? {
          notifyFrom: "notify@example.com",
          sendNotice: async (mail: NoticeMail) => {
            if (failSends) throw Object.assign(new Error("refused"), { responseCode: 550 });
            mails.push(mail);
            onSend?.(mail);
          },
          noticeTiming: { delayMs: 3_600_000 },
        }
      : {}),
    log: () => {},
  });
}

const settings = (): SuuntoAccountSettings => ({ username: "u", refreshToken: "r", clientId: "c", units: "metric", readOnly: false, connectedAt: Date.now() });

beforeAll(async () => {
  web = await app(true);
  web.ctx.store.createUser("owner@example.com", "x", true);
});

afterAll(async () => {
  await web.close();
});

beforeEach(() => {
  mails.length = 0;
  failSends = false;
  onSend = undefined;
});

const store = () => web.ctx.store;
const to = (address: string) => mails.filter((m) => m.to === address);

describe("unused accounts", () => {
  it("reminds after a week, sends a dated notice a month later, and deletes 5 days after that", async () => {
    const user = store().createUser("idle@example.com", "x", false);
    store().setLang(user.id, "it");
    const t0 = Date.now();

    await web.unused.sweep(t0 + (REMINDER_DAYS - 1) * DAY);
    expect(to("idle@example.com")).toHaveLength(0);

    const reminded = t0 + REMINDER_DAYS * DAY + 1000;
    await web.unused.sweep(reminded);
    const [reminder] = to("idle@example.com");
    expect(reminder!.subject).toContain("Collega il tuo account Suunto");
    expect(reminder!.text).toContain("http://127.0.0.1:9/account");
    expect(reminder!.text).toContain(`${NOTICE_DAYS} giorni`);
    await web.unused.sweep(reminded + DAY);
    expect(to("idle@example.com")).toHaveLength(1);

    await web.unused.sweep(reminded + (NOTICE_DAYS - 1) * DAY);
    expect(to("idle@example.com")).toHaveLength(1);
    const noticed = reminded + NOTICE_DAYS * DAY;
    await web.unused.sweep(noticed);
    const notice = to("idle@example.com")[1]!;
    const date = new Intl.DateTimeFormat("it", { dateStyle: "long", timeZone: "UTC" }).format(new Date(noticed + GRACE_DAYS * DAY));
    expect(notice.subject).toBe(`Il tuo account MCP for Suunto verrà eliminato il ${date}`);

    await web.unused.sweep(noticed + GRACE_DAYS * DAY - 1);
    expect(store().getUser(user.id)).toBeDefined();
    await web.unused.sweep(noticed + GRACE_DAYS * DAY);
    expect(store().getUser(user.id)).toBeUndefined();
    expect(to("idle@example.com")).toHaveLength(2);
  });

  it("stops for good once Suunto was connected, even if it is removed again", async () => {
    const user = store().createUser("late@example.com", "x", false);
    const t0 = Date.now();
    await web.unused.sweep(t0 + REMINDER_DAYS * DAY + 1000);
    expect(to("late@example.com")).toHaveLength(1);
    store().saveSuuntoSettings(user.id, settings());
    store().saveSuuntoSettings(user.id, undefined);
    await web.unused.sweep(t0 + 100 * DAY);
    expect(to("late@example.com")).toHaveLength(1);
    expect(store().getUser(user.id)).toBeDefined();
  });

  it("leaves administrators, demo, disabled and waiting accounts alone", async () => {
    const admin = store().createUser("admin2@example.com", "x", false);
    store().setAdmin(admin.id, true);
    const demo = store().createDemoUser("demo@example.com", "x");
    const disabled = store().createUser("off@example.com", "x", false);
    store().setDisabled(disabled.id, true);
    const waiting = store().createUser("wait@example.com", "x", false, { note: "" });
    for (let d = REMINDER_DAYS; d <= 100; d += 10) await web.unused.sweep(Date.now() + d * DAY);
    for (const address of ["admin2@example.com", "demo@example.com", "off@example.com", "wait@example.com"]) expect(to(address), address).toHaveLength(0);
    for (const u of [admin, demo, disabled, waiting]) expect(store().getUser(u.id)).toBeDefined();
    store().deleteUser(waiting.id);
  });

  it("counts from the approval of an access request", async () => {
    const user = store().createUser("asked@example.com", "x", false, { note: "" });
    await web.unused.sweep(Date.now() + 60 * DAY);
    expect(to("asked@example.com")).toHaveLength(0);
    store().approveAccessRequest(user.id);
    const t0 = Date.now();
    await web.unused.sweep(t0 + (REMINDER_DAYS - 1) * DAY);
    expect(to("asked@example.com")).toHaveLength(0);
    await web.unused.sweep(t0 + REMINDER_DAYS * DAY + 1000);
    expect(to("asked@example.com")).toHaveLength(1);
  });

  it("starts again when a disabled account is enabled, so an old notice never deletes it", async () => {
    const user = store().createUser("back@example.com", "x", false);
    const t0 = Date.now();
    const noticed = t0 + (REMINDER_DAYS + NOTICE_DAYS) * DAY + 2000;
    await web.unused.sweep(t0 + REMINDER_DAYS * DAY + 1000);
    await web.unused.sweep(noticed);
    expect(to("back@example.com")).toHaveLength(2);
    store().setDisabled(user.id, true);
    store().setDisabled(user.id, false);
    await web.unused.sweep(noticed + GRACE_DAYS * DAY);
    expect(store().getUser(user.id)).toBeDefined();
    // That sweep is weeks after the re-enable: a fresh reminder, not a deletion.
    expect(to("back@example.com").map((m) => m.subject)).toEqual([expect.stringContaining("Connect"), expect.stringContaining("deleted"), expect.stringContaining("Connect")]);
  });

  it("starts again when an administrator becomes an ordinary user", async () => {
    const user = store().createUser("former@example.com", "x", false);
    const t0 = Date.now();
    const noticed = t0 + (REMINDER_DAYS + NOTICE_DAYS) * DAY + 2000;
    await web.unused.sweep(t0 + REMINDER_DAYS * DAY + 1000);
    await web.unused.sweep(noticed);
    expect(to("former@example.com")).toHaveLength(2);
    store().setAdmin(user.id, true);
    store().setAdmin(user.id, false);
    await web.unused.sweep(noticed + GRACE_DAYS * DAY);
    expect(store().getUser(user.id)).toBeDefined();
  });

  it("checks each account again right before its e-mail, as earlier e-mails of the pass take time", async () => {
    const a = store().createUser("first@example.com", "x", false);
    const b = store().createUser("second@example.com", "x", false);
    onSend = (mail) => {
      if (mail.to !== "first@example.com" && mail.to !== "second@example.com") return;
      onSend = undefined;
      store().saveSuuntoSettings((mail.to === "first@example.com" ? b : a).id, settings());
    };
    await web.unused.sweep(Date.now() + REMINDER_DAYS * DAY + 1000);
    expect(to("first@example.com").length + to("second@example.com").length).toBe(1);
  });

  it("does not keep a notice sent while the countdown was restarted", async () => {
    const user = store().createUser("racing@example.com", "x", false);
    const t0 = Date.now();
    const noticed = t0 + (REMINDER_DAYS + NOTICE_DAYS) * DAY + 2000;
    await web.unused.sweep(t0 + REMINDER_DAYS * DAY + 1000);
    onSend = (mail) => {
      if (mail.to !== "racing@example.com") return;
      onSend = undefined;
      store().setDisabled(user.id, true);
      store().setDisabled(user.id, false);
    };
    await web.unused.sweep(noticed);
    // The notice went out but is not kept; the restarted countdown sends a fresh reminder.
    expect(to("racing@example.com").map((m) => m.subject)).toEqual([expect.stringContaining("Connect"), expect.stringContaining("deleted"), expect.stringContaining("Connect")]);
    await web.unused.sweep(noticed + GRACE_DAYS * DAY);
    expect(store().getUser(user.id)).toBeDefined();
  });

  it("does not record a failed e-mail, and tries that account again a day later", async () => {
    const user = store().createUser("bounce@example.com", "x", false);
    const due = Date.now() + REMINDER_DAYS * DAY + 1000;
    failSends = true;
    await web.unused.sweep(due);
    failSends = false;
    await web.unused.sweep(due + 3_600_000);
    expect(to("bounce@example.com")).toHaveLength(0);
    await web.unused.sweep(due + DAY);
    expect(to("bounce@example.com")).toHaveLength(1);
    store().deleteUser(user.id);
  });
});

describe("unused accounts without a mail server", () => {
  it("never deletes an account, because no notice can be sent", async () => {
    const quiet = await app(false);
    try {
      const user = quiet.ctx.store.createUser("nomail@example.com", "x", false);
      for (let d = 0; d <= 200; d += 5) await quiet.unused.sweep(Date.now() + d * DAY);
      expect(quiet.ctx.store.getUser(user.id)).toBeDefined();
    } finally {
      await quiet.close();
    }
  });
});
