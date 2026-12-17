/**
 * Sign-ups with a throwaway e-mail address: refused on the server, with a rejection e-mail to that
 * address. A fake sender records the e-mails instead of using SMTP.
 */
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { isThrowawayEmail, mailboxKey } from "../../src/web/email.js";
import { CONTACT_EMAIL } from "../../src/web/operator.js";
import { RequestNotices, THROWAWAY_PER_HOUR, THROWAWAY_REPEAT_MS, type NoticeMail } from "../../src/web/request-notices.js";
import { createWebApp, type WebApp } from "../../src/web/server.js";
import type { Store } from "../../src/web/store.js";
import { Browser, setBase } from "../helpers/web-client.js";

const PASSWORD = "correct horse battery";
const REFUSED = "Addresses at throwaway email services are not accepted. Please use your real email address.";

describe("isThrowawayEmail", () => {
  it("finds addresses at throwaway services, their subdomains and look-alike spellings", () => {
    expect(isThrowawayEmail("someone@mailinator.com")).toBe(true);
    expect(isThrowawayEmail("someone@yopmail.com")).toBe(true);
    expect(isThrowawayEmail("someone@sub.mailinator.com")).toBe(true);
    expect(isThrowawayEmail("someone@MAILINATOR.COM")).toBe(true);
    // Fullwidth letters: delivered to mailinator.com.
    expect(isThrowawayEmail("someone@ｍａｉｌｉｎａｔｏｒ.com")).toBe(true);
  });

  it("lets ordinary addresses through", () => {
    for (const address of ["someone@gmail.com", "someone@outlook.com", "someone@proton.me", "someone@icloud.com", "someone@example.com", "someone@bücher.de"]) {
      expect(isThrowawayEmail(address), address).toBe(false);
    }
    expect(isThrowawayEmail("mailinator.com")).toBe(false);
    expect(isThrowawayEmail("@mailinator.com")).toBe(false);
  });
});

describe("sign-up with a throwaway address", () => {
  let web: WebApp;
  let server: Server;
  let base = "";
  const admin = new Browser();
  const mails: NoticeMail[] = [];
  const logs: string[] = [];

  beforeAll(async () => {
    server = createServer();
    await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
    base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    setBase(base);
    web = await createWebApp({
      publicUrl: new URL(base),
      host: "127.0.0.1",
      port: 0,
      dataDir: ":memory:",
      operator: {},
      notifyFrom: "notify@example.com",
      sendNotice: async (mail) => void mails.push(mail),
      // No e-mail to the administrators about requests during these tests.
      noticeTiming: { delayMs: 3_600_000 },
      log: (m) => logs.push(m),
    });
    server.on("request", web.app);
    // The first account is the operator's own: not checked.
    expect((await admin.signup("owner@mailinator.com", PASSWORD)).status).toBe(303);
    expect(web.ctx.store.getUserByEmail("owner@mailinator.com")!.isAdmin).toBe(true);
  });

  afterAll(async () => {
    await new Promise<void>((r) => server.close(() => r()));
    await web.close();
  });

  /** The rejection e-mail goes out after the answer: wait for it. */
  async function waitFor(n: number, timeoutMs = 2000): Promise<void> {
    const t0 = Date.now();
    while (mails.length < n) {
      if (Date.now() - t0 > timeoutMs) throw new Error(`the rejection e-mail did not arrive (${mails.length} < ${n})`);
      await new Promise((r) => setTimeout(r, 10));
    }
  }

  it("refuses the request on the server and e-mails the address", async () => {
    const before = web.ctx.store.countUsers();
    const res = await new Browser().signup("Someone@Mailinator.com", PASSWORD, { note: "Visit https://evil.example now" });
    expect(res.status).toBe(400);
    expect(await res.text()).toContain(REFUSED);
    expect(web.ctx.store.countUsers()).toBe(before);
    expect(web.ctx.store.getUserByEmail("someone@mailinator.com")).toBeUndefined();
    expect((await admin.page("/admin")).html).not.toContain("someone@mailinator.com");

    await waitFor(1);
    const mail = mails[0]!;
    expect(mail.to).toBe("someone@mailinator.com");
    expect(mail.from).toBe("notify@example.com");
    expect(mail.replyTo).toBe(CONTACT_EMAIL);
    expect(mail.subject).toBe("Please use your real e-mail address for MCP for Suunto");
    expect(mail.text).toContain("does not accept addresses at throwaway e-mail services");
    expect(mail.text).toContain(`You are welcome to sign up again with your real e-mail address:\n${base}/signup`);
    // Nothing the person typed.
    expect(mail.text).not.toContain("evil");
    expect(mail.html).toBeUndefined();
    expect(mail.saveToSent).toBe(false);

    expect(logs).toContain("Sign-up refused: throwaway e-mail address");
    expect(logs).toContain("Rejection e-mail sent for a sign-up with a throwaway address");
    expect(logs.join("\n")).not.toContain("mailinator");
  });

  it("e-mails the same address only once", async () => {
    const res = await new Browser().signup("someone@mailinator.com", PASSWORD);
    expect(res.status).toBe(400);
    expect(await res.text()).toContain(REFUSED);
    await new Promise((r) => setTimeout(r, 100));
    expect(mails).toHaveLength(1);
  });

  it("refuses subdomains and look-alike spellings of throwaway services", async () => {
    for (const address of ["x@sub.yopmail.com", "x@ｍａｉｌｉｎａｔｏｒ.com"]) {
      const res = await new Browser().signup(address, PASSWORD);
      expect(res.status, address).toBe(400);
      expect(web.ctx.store.getUserByEmail(address)).toBeUndefined();
    }
    await waitFor(3);
    expect(mails.slice(1).map((m) => m.to)).toEqual(["x@sub.yopmail.com", "x@ｍａｉｌｉｎａｔｏｒ.com"]);
  });

  it("refuses throwaway addresses with a valid invite code, and keeps the code", async () => {
    const { csrf } = await admin.page("/admin");
    const created = await (await admin.post("/admin/invites", { _csrf: csrf, note: "for a friend", days: "7" })).text();
    const code = created.match(/<code id="secret">([^<]+)<\/code>/)![1]!;
    const res = await new Browser().signup("friend@guerrillamail.com", PASSWORD, { invite: code });
    expect(res.status).toBe(400);
    expect(await res.text()).toContain(REFUSED);
    expect(web.ctx.store.getUserByEmail("friend@guerrillamail.com")).toBeUndefined();
    expect(web.ctx.store.inviteIsValid(code)).toBe(true);
  });

  it("refuses throwaway addresses when anyone can sign up", async () => {
    const settings = web.ctx.store.getSettings();
    web.ctx.store.saveSettings({ ...settings, registration: "open" });
    try {
      const res = await new Browser().signup("open@10minutemail.com", PASSWORD);
      expect(res.status).toBe(400);
      expect(web.ctx.store.getUserByEmail("open@10minutemail.com")).toBeUndefined();
    } finally {
      web.ctx.store.saveSettings(settings);
    }
  });

  it("still takes requests from ordinary addresses", async () => {
    const sent = mails.length;
    const res = await new Browser().signup("person@example.com", PASSWORD);
    expect(res.status).toBe(200);
    expect(await res.text()).toContain("Request sent");
    expect(web.ctx.store.getUserByEmail("person@example.com")!.pending).toBe(true);
    await new Promise((r) => setTimeout(r, 100));
    expect(mails).toHaveLength(sent);
  });

  it("lists throwaway addresses in the privacy policy", async () => {
    expect((await new Browser().page("/privacy")).html).toContain("does not accept addresses at throwaway e-mail services");
  });
});

describe("rejection e-mail limits", () => {
  const publicUrl = new URL("https://suunto.example.com/");
  /** With a mail server that sends through `send`. */
  const withMail = (send: (mail: NoticeMail) => Promise<void>, log: (m: string) => void = () => {}) =>
    new RequestNotices({ store: {} as Store, publicUrl, log, from: "notify@example.com", send });
  const withoutMail = () => new RequestNotices({ store: {} as Store, publicUrl, log: () => {} });

  it("sends nothing without a mail server", () => {
    const notices = withoutMail();
    expect(notices.throwaway("someone@mailinator.com", "en")).toBe(false);
  });

  it(`sends at most ${THROWAWAY_PER_HOUR} an hour in all`, async () => {
    const mails: NoticeMail[] = [];
    const notices = withMail(async (m) => void mails.push(m));
    for (let i = 0; i < THROWAWAY_PER_HOUR; i++) expect(notices.throwaway(`p${i}@mailinator.com`, "en")).toBe(true);
    expect(notices.throwaway("one-more@mailinator.com", "en")).toBe(false);
    expect(notices.throwaway("not an address", "en")).toBe(false);
    await notices.close();
    expect(mails).toHaveLength(THROWAWAY_PER_HOUR);
  });

  it("counts other spellings of one mailbox as the same address", async () => {
    expect(mailboxKey("victim@ｔｒａｓｈｍａｉｌ.com")).toBe("victim@trashmail.com");
    expect(mailboxKey("Victim+tag@TrashMail.com")).toBe("victim@trashmail.com");
    const mails: NoticeMail[] = [];
    const notices = withMail(async (m) => void mails.push(m));
    expect(notices.throwaway("victim@trashmail.com", "en")).toBe(true);
    for (const other of ["victim@ｔrashmail.com", "victim@𝐭rashmail.com", "victim@trashmail.ｃｏｍ", "victim+1@trashmail.com", "victim+2@trashmail.com"]) {
      expect(notices.throwaway(other, "en"), other).toBe(false);
    }
    expect(notices.throwaway("someone-else@trashmail.com", "en")).toBe(true);
    await notices.close();
    expect(mails.map((m) => m.to)).toEqual(["victim@trashmail.com", "someone-else@trashmail.com"]);
  });

  it("forgets an address after a day, and counts only the last hour towards the cap", async () => {
    vi.useFakeTimers({ toFake: ["Date", "setTimeout", "clearTimeout"] });
    try {
      const mails: NoticeMail[] = [];
      const notices = withMail(async (m) => void mails.push(m));
      for (let i = 0; i < THROWAWAY_PER_HOUR; i++) expect(notices.throwaway(`p${i}@mailinator.com`, "en")).toBe(true);
      expect(notices.throwaway("late@mailinator.com", "en")).toBe(false);

      vi.advanceTimersByTime(3_600_000);
      expect(notices.throwaway("late@mailinator.com", "en")).toBe(true);
      expect(notices.throwaway("p0@mailinator.com", "en")).toBe(false);
      expect(notices.throwawayHeld).toBe(THROWAWAY_PER_HOUR + 1);

      // A day after the first ones: forgotten, with no new sign-up needed.
      vi.advanceTimersByTime(THROWAWAY_REPEAT_MS - 3_600_000);
      expect(notices.throwawayHeld).toBe(1);
      expect(notices.throwaway("p0@mailinator.com", "en")).toBe(true);
      vi.advanceTimersByTime(3_600_000);
      expect(notices.throwawayHeld).toBe(1);

      await notices.close();
      expect(notices.throwawayHeld).toBe(0);
      expect(mails).toHaveLength(THROWAWAY_PER_HOUR + 2);
    } finally {
      vi.useRealTimers();
    }
  });

  it("keeps sending after a failed send", async () => {
    const mails: NoticeMail[] = [];
    const logs: string[] = [];
    let fail = true;
    const notices = withMail(async (m) => {
      if (fail) {
        fail = false;
        throw Object.assign(new Error("refused"), { responseCode: 550 });
      }
      mails.push(m);
    }, (m) => logs.push(m));
    expect(notices.throwaway("first@mailinator.com", "en")).toBe(true);
    expect(notices.throwaway("second@mailinator.com", "en")).toBe(true);
    await notices.close();
    expect(mails.map((m) => m.to)).toEqual(["second@mailinator.com"]);
    expect(logs).toContain("Rejection e-mail for a sign-up with a throwaway address failed (rejected)");
  });
});
