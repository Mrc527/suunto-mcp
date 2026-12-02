/**
 * Password recovery: the request for a link by e-mail (POST /forgot-password) and the link's
 * page (GET/POST /reset-password). One server has the operator's SMTP server as its e-mail
 * channel, the other none (so the sign-in page hides the link).
 */
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { hashPassword } from "../../src/web/crypto.js";
import type { NoticeMail } from "../../src/web/request-notices.js";
import { RESET_TTL_MS } from "../../src/web/routes-recovery.js";
import { createWebApp, type WebApp } from "../../src/web/server.js";
import { startMockSuunto, type MockSuunto } from "../helpers/mock-suunto.js";
import { Browser, connectSuunto, setBase } from "../helpers/web-client.js";

const PASSWORD = "correct horse battery";
const NEW_PASSWORD = "a different correct horse";

/** Closed local ports: a server set up with these never reaches real Suunto. */
const NO_SUUNTO: Record<string, string> = { SUUNTO_OAUTH_URL: "http://127.0.0.1:1", SUUNTO_API_URL: "http://127.0.0.1:1" };

/** The reset link's token, out of a recovery e-mail. */
function tokenOf(mail: NoticeMail): string {
  const m = mail.text.match(/reset-password\?token=([A-Za-z0-9_-]+)/);
  expect(m?.[1]).toBeDefined();
  return m![1]!;
}

// Every request in these blocks comes from one address, so the tests together spend almost all
// of the per-IP limit (20 in 15 min) on /forgot-password, and user@example.com all five of its
// per-address slots for the hour. A new test that adds POSTs for that address, or two more from
// this IP, gets a 429 in an unrelated test.
describe("with an e-mail channel (the operator's SMTP server)", () => {
  let web: WebApp;
  let server: Server;
  let base = "";
  const admin = new Browser();
  const user = new Browser();
  const mails: NoticeMail[] = [];
  const logs: string[] = [];
  /** How long the e-mail sender takes (the timing test makes it long). */
  let slowMailMs = 0;
  /** When set, the e-mail sender fails (the administrator's failed-send test). */
  let failMail = false;
  let mock: MockSuunto;

  beforeAll(async () => {
    // Listen first: the mock accepts only the redirect URI of this server, as Suunto does.
    server = createServer();
    await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
    base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    setBase(base);
    mock = await startMockSuunto({ redirectUris: [`${base}/suunto/callback`] });
    web = await createWebApp({
      publicUrl: new URL(base),
      host: "127.0.0.1",
      port: 0,
      dataDir: ":memory:",
      notifyFrom: "no-reply@example.com",
      sendNotice: async (mail) => {
        if (slowMailMs) await new Promise((r) => setTimeout(r, slowMailMs));
        if (failMail) throw new Error("no");
        mails.push(mail);
      },
      // The mock Suunto (its hosts and app keys): nothing is ever sent to Suunto.
      operator: mock.env(),
      log: (m) => logs.push(m),
    });
    server.on("request", web.app);
    expect((await admin.signup("admin@example.com", PASSWORD)).status).toBe(303);
    web.ctx.store.saveSettings({ ...web.ctx.store.getSettings(), registration: "open" });
    expect((await user.signup("user@example.com", PASSWORD)).status).toBe(303);
  });

  afterAll(async () => {
    await new Promise<void>((r) => server.close(() => r()));
    await web.close();
    await mock.close();
  });

  // The recovery e-mail goes out after the answer: wait for it.
  async function waitFor(n: number, timeoutMs = 2000): Promise<void> {
    const t0 = Date.now();
    while (mails.length < n) {
      if (Date.now() - t0 > timeoutMs) throw new Error(`the recovery e-mail did not arrive (${mails.length} < ${n})`);
      await new Promise((r) => setTimeout(r, 10));
    }
  }

  it("offers the link on the sign-in page", async () => {
    const fresh = new Browser(); // a signed-in browser is redirected from /login
    const { html } = await fresh.page("/login");
    expect(html).toContain('href="/forgot-password"');
  });

  it("shows the request form on the forgot page", async () => {
    const { res, html } = await user.page("/forgot-password");
    expect(res.status).toBe(200);
    expect(html).toContain('name="email"');
    expect(html).toContain("Send link");
  });

  it("refuses forms without a CSRF token", async () => {
    const res = await user.post("/forgot-password", { email: "user@example.com" });
    expect(res.status).toBe(400);
  });

  it("answers the same and sends nothing for an unknown address", async () => {
    const { csrf } = await user.page("/forgot-password");
    const before = mails.length;
    const res = await user.post("/forgot-password", { _csrf: csrf, email: "ghost@example.com" });
    expect(res.status).toBe(200);
    const html = await res.text();
    expect(html).toContain("Check your e-mail");
    expect(mails.length).toBe(before);
  });

  it("sends the link to the address of a real account", async () => {
    const { csrf } = await user.page("/forgot-password");
    const before = mails.length;
    const res = await user.post("/forgot-password", { _csrf: csrf, email: "user@example.com" });
    expect(res.status).toBe(200);
    expect(await res.text()).toContain("Check your e-mail");
    await waitFor(before + 1); // the e-mail goes out after the answer
    const mail = mails[before]!;
    expect(mail.to).toBe("user@example.com");
    expect(mail.from).toBe("no-reply@example.com");
    expect(mail.saveToSent).toBe(false); // the live link never goes into a Sent folder
    expect(mail.text).toContain(`${base}/reset-password?token=${tokenOf(mail)}`);
    expect(mail.html).toContain(`${base}/reset-password?token=${tokenOf(mail)}`); // the HTML version carries the same link
  });

  it("answers without waiting for the mail server", async () => {
    // A stalled mail server must not stall the answer: the time it takes must not show which
    // addresses have an account.
    const { csrf } = await user.page("/forgot-password");
    const before = mails.length;
    slowMailMs = 3000;
    const t0 = Date.now();
    const res = await user.post("/forgot-password", { _csrf: csrf, email: "user@example.com" });
    expect(res.status).toBe(200);
    expect(Date.now() - t0).toBeLessThan(1500);
    expect(mails.length).toBe(before); // the 3 s sender is still running: the answer did not wait for it
    await waitFor(before + 1, 5000); // the e-mail still goes out, in the background
    slowMailMs = 0; // it stays slow until it has gone out, or the next tests would wait for it
  });

  it("does not tell strangers which addresses are registered", async () => {
    // A signed-out stranger: the whole answer, layout included, must not depend on the address.
    const stranger = new Browser();
    const { csrf } = await stranger.page("/forgot-password");
    const known = await (await stranger.post("/forgot-password", { _csrf: csrf, email: "user@example.com" })).text();
    const unknown = await (await stranger.post("/forgot-password", { _csrf: csrf, email: "ghost@example.com" })).text();
    expect(known.replace(/user@example\.com/g, "X")).toBe(unknown.replace(/ghost@example\.com/g, "X"));
  });

  it("opens the form for a live link, the invalid page for a dead one", async () => {
    const { csrf } = await user.page("/forgot-password");
    const before = mails.length;
    await user.post("/forgot-password", { _csrf: csrf, email: "user@example.com" });
    await waitFor(before + 1);
    const token = tokenOf(mails[mails.length - 1]!);
    const form = await user.page(`/reset-password?token=${token}`);
    expect(form.res.status).toBe(200);
    expect(form.html).toContain(`name="token" value="${token}"`);
    const dead = await user.page("/reset-password?token=not-a-real-token");
    expect(dead.res.status).toBe(400);
    expect(dead.html).toContain("no longer valid");
  });

  it("lets the person set a new password, and closes the account down", async () => {
    // A live app connection (and the browser session from the sign-up) that the reset must end.
    const id = web.ctx.store.getUserByEmail("user@example.com")!.id;
    const issued = web.ctx.store.issueTokens({ clientId: "test-client", userId: id, scopes: ["suunto"], accessTtlMs: 3_600_000, refreshTtlMs: 3_600_000 });
    const { csrf: formCsrf } = await user.page("/forgot-password");
    const before = mails.length;
    await user.post("/forgot-password", { _csrf: formCsrf, email: "user@example.com" });
    await waitFor(before + 1);
    const token = tokenOf(mails[mails.length - 1]!);

    const { csrf: resetCsrf } = await user.page(`/reset-password?token=${token}`);
    const done = await user.post("/reset-password", { _csrf: resetCsrf, token, password: NEW_PASSWORD, password2: NEW_PASSWORD });
    expect(done.status).toBe(303);
    expect(done.headers.get("location")).toBe("/login?m=passwordreset");

    // The old password no longer signs in, the new one does.
    const out = new Browser();
    expect((await out.login("user@example.com", PASSWORD)).status).toBe(401);
    expect((await out.login("user@example.com", NEW_PASSWORD)).status).toBe(303);
    // The old session cookie is gone, and the app connection is revoked.
    const account = await user.fetch("/account");
    expect(account.status).toBe(303);
    expect(web.ctx.store.getToken(issued.access)!.revoked).toBe(true);
    // The link works only once.
    const again = await user.page(`/reset-password?token=${token}`);
    expect(again.res.status).toBe(400);
    // The confirmation, on the sign-in page.
    const { html } = await user.page("/login?m=passwordreset");
    expect(html).toContain("Password updated. Please sign in.");
  });

  it("refuses a too-short password without spending the link", async () => {
    // A different account: user@example.com is already at its per-address limit.
    const second = new Browser();
    expect((await second.signup("second@example.com", PASSWORD)).status).toBe(303);
    const { csrf } = await second.page("/forgot-password");
    const before = mails.length;
    await second.post("/forgot-password", { _csrf: csrf, email: "second@example.com" });
    await waitFor(before + 1);
    const token = tokenOf(mails[mails.length - 1]!);
    const { csrf: resetCsrf } = await second.page(`/reset-password?token=${token}`);
    const res = await second.post("/reset-password", { _csrf: resetCsrf, token, password: "short", password2: "short" });
    expect(res.status).toBe(400);
    const form = await second.page(`/reset-password?token=${token}`);
    expect(form.res.status, form.res.headers.get("location")).toBe(200);
  });

  it("a signed-in visitor cannot use another account's link", async () => {
    const owner = new Browser();
    const attacker = new Browser();
    expect((await attacker.signup("third@example.com", PASSWORD)).status).toBe(303);
    // A live link for second@example.com.
    const { csrf } = await owner.page("/forgot-password");
    const before = mails.length;
    expect((await owner.post("/forgot-password", { _csrf: csrf, email: "second@example.com" })).status).toBe(200);
    await waitFor(before + 1);
    const token = tokenOf(mails[mails.length - 1]!);
    // Signed in as someone else, the link is refused: GET and POST.
    expect((await attacker.page(`/reset-password?token=${token}`)).res.status).toBe(400);
    const { csrf: attackerCsrf } = await attacker.page("/forgot-password");
    const posted = await attacker.post("/reset-password", { _csrf: attackerCsrf, token, password: "attacker new password", password2: "attacker new password" });
    expect(posted.status).toBe(400);
    // second's password is unchanged, and the link is still live for its owner.
    const fresh = new Browser();
    expect((await fresh.login("second@example.com", PASSWORD)).status).toBe(303);
    expect((await owner.page(`/reset-password?token=${token}`)).res.status).toBe(200);
  });

  it("a used link cannot be posted again", async () => {
    // Continues the previous test: second's link, spent by its owner.
    const owner = new Browser();
    expect((await owner.login("second@example.com", PASSWORD)).status).toBe(303);
    const token = tokenOf(mails[mails.length - 1]!);
    const { csrf: resetCsrf } = await owner.page(`/reset-password?token=${token}`);
    const done = await owner.post("/reset-password", { _csrf: resetCsrf, token, password: NEW_PASSWORD, password2: NEW_PASSWORD });
    expect(done.status).toBe(303);
    // The replay (from a signed-out browser) changes nothing.
    const anon = new Browser();
    const { csrf: anonCsrf } = await anon.page("/forgot-password");
    const replay = await anon.post("/reset-password", { _csrf: anonCsrf, token, password: "replayed new password", password2: "replayed new password" });
    expect(replay.status).toBe(400);
    // Two fresh browsers: a browser that is signed in cannot post the sign-in form again.
    expect((await new Browser().login("second@example.com", "replayed new password")).status).toBe(401);
    expect((await new Browser().login("second@example.com", NEW_PASSWORD)).status).toBe(303);
  });

  it("a password change kills a live link", async () => {
    const f3 = web.ctx.store.createUser("f3@example.com", await hashPassword(PASSWORD), false);
    const token = web.ctx.store.createPasswordReset(f3.id, RESET_TTL_MS);
    const anon = new Browser();
    expect((await anon.page(`/reset-password?token=${token}`)).res.status).toBe(200);
    await web.ctx.store.setPassword(f3.id, await hashPassword("changed 12345678"));
    expect((await anon.page(`/reset-password?token=${token}`)).res.status).toBe(400);
  });

  it("an administrator securing the account kills a live link", async () => {
    const f4 = web.ctx.store.createUser("f4@example.com", await hashPassword(PASSWORD), false);
    const f5 = web.ctx.store.createUser("f5@example.com", await hashPassword(PASSWORD), false);
    const anon = new Browser();
    // "Reset password" (the action for an account that may be in the wrong hands).
    const t4 = web.ctx.store.createPasswordReset(f4.id, RESET_TTL_MS);
    const { csrf } = await admin.page("/admin");
    expect((await admin.post("/admin/users/action", { _csrf: csrf, id: f4.id, action: "reset" })).status).toBe(200);
    expect((await anon.page(`/reset-password?token=${t4}`)).res.status).toBe(400);
    // Disabling, and making it a demo account.
    const t5 = web.ctx.store.createPasswordReset(f5.id, RESET_TTL_MS);
    const { csrf: c2 } = await admin.page("/admin");
    expect((await admin.post("/admin/users/action", { _csrf: c2, id: f5.id, action: "disable" })).status).toBe(303);
    expect((await anon.page(`/reset-password?token=${t5}`)).res.status).toBe(400);
    const t5b = web.ctx.store.createPasswordReset(f5.id, RESET_TTL_MS);
    const { csrf: c3 } = await admin.page("/admin");
    expect((await admin.post("/admin/users/action", { _csrf: c3, id: f5.id, action: "demo-on" })).status).toBe(303);
    expect((await anon.page(`/reset-password?token=${t5b}`)).res.status).toBe(400);
  });

  it("closes the live service connection of the account", async () => {
    const f6 = web.ctx.store.createUser("f6@example.com", await hashPassword(PASSWORD), false);
    const f6Browser = new Browser();
    expect((await f6Browser.login("f6@example.com", PASSWORD)).status).toBe(303);
    expect((await connectSuunto(f6Browser)).res.headers.get("location")).toBe("/account?m=connected");
    const entries = (web.ctx.pool as unknown as { entries: Map<string, unknown> }).entries;
    web.ctx.pool.get(web.ctx.store.getUser(f6.id)!);
    expect(entries.has(f6.id)).toBe(true);
    // The reset, through its own link (no channel needed: the token is in the link).
    const anon = new Browser();
    const { csrf: reqCsrf } = await anon.page("/forgot-password");
    const before = mails.length;
    await anon.post("/forgot-password", { _csrf: reqCsrf, email: "f6@example.com" });
    await waitFor(before + 1);
    const token = tokenOf(mails[mails.length - 1]!);
    const { csrf: resetCsrf } = await anon.page(`/reset-password?token=${token}`);
    const done = await anon.post("/reset-password", { _csrf: resetCsrf, token, password: NEW_PASSWORD, password2: NEW_PASSWORD });
    expect(done.status).toBe(303);
    expect(entries.has(f6.id)).toBe(false);
  });

  it("does not send a link for a disabled account", async () => {
    const f4 = web.ctx.store.getUserByEmail("f4@example.com")!;
    const { csrf } = await admin.page("/admin");
    expect((await admin.post("/admin/users/action", { _csrf: csrf, id: f4.id, action: "disable" })).status).toBe(303);
    const before = mails.length;
    const stranger = new Browser();
    const { csrf: sCsrf } = await stranger.page("/forgot-password");
    expect((await stranger.post("/forgot-password", { _csrf: sCsrf, email: "f4@example.com" })).status).toBe(200);
    const row = web.ctx.store.db.prepare("SELECT COUNT(*) AS n FROM password_resets WHERE user_id = ?").get(f4.id) as { n: number };
    expect(Number(row.n)).toBe(0);
    expect(mails.length).toBe(before);
  });

  it("never e-mails a demo account", async () => {
    const demo = web.ctx.store.createDemoUser("reviewer@example.com", await hashPassword("whatever-123456"));
    const { csrf } = await user.page("/forgot-password");
    const before = mails.length;
    const res = await user.post("/forgot-password", { _csrf: csrf, email: "reviewer@example.com" });
    expect(res.status).toBe(200);
    expect(mails.length).toBe(before);
    expect(demo.email).toBe("reviewer@example.com");
  });

  it("limits requests per address", async () => {
    const { csrf } = await user.page("/forgot-password");
    let last = 0;
    for (let i = 0; i < 5; i++) last = (await user.post("/forgot-password", { _csrf: csrf, email: "flood@example.com" })).status;
    expect(last).toBe(200);
    const blocked = await user.post("/forgot-password", { _csrf: csrf, email: "flood@example.com" });
    expect(blocked.status).toBe(429);
  });

  it("tells the administrator when the e-mail fails", async () => {
    failMail = true;
    try {
      const { csrf } = await admin.page("/admin");
      const id = web.ctx.store.getUserByEmail("user@example.com")!.id;
      const res = await admin.post("/admin/users/action", { _csrf: csrf, id, action: "recovery" });
      expect(res.status).toBe(200);
      expect(await res.text()).toContain("No password reset link could be sent to user@example.com");
    } finally {
      failMail = false; // the tests below send real e-mails through the same sender
    }
  });

  it("lets an administrator send a link for a user", async () => {
    const { html } = await admin.page("/admin");
    expect(html).toContain('value="recovery"');
    const { csrf } = await admin.page("/admin");
    const id = web.ctx.store.getUserByEmail("user@example.com")!.id;
    const before = mails.length;
    const res = await admin.post("/admin/users/action", { _csrf: csrf, id, action: "recovery" });
    expect(res.status).toBe(200);
    expect(await res.text()).toContain("A password reset link went to user@example.com");
    expect(mails.length).toBe(before + 1);
    expect(mails[mails.length - 1]!.to).toBe("user@example.com");
    expect(mails[mails.length - 1]!.saveToSent).toBe(false);
  });

  it("does not send a link for a demo account on the administrator's request", async () => {
    const demoId = web.ctx.store.getUserByEmail("reviewer@example.com")!.id;
    const { csrf } = await admin.page("/admin");
    const before = mails.length;
    const res = await admin.post("/admin/users/action", { _csrf: csrf, id: demoId, action: "recovery" });
    expect(res.status).toBe(303);
    expect(mails.length).toBe(before);
  });

  it("limits the administrator's recovery action only", async () => {
    // The three tests above used three of the administrator's five per quarter of an hour.
    const { csrf } = await admin.page("/admin");
    const id = web.ctx.store.getUserByEmail("user@example.com")!.id;
    let last = 200;
    for (let i = 0; i < 2; i++) last = (await admin.post("/admin/users/action", { _csrf: csrf, id, action: "recovery" })).status;
    expect(last).toBe(200);
    expect((await admin.post("/admin/users/action", { _csrf: csrf, id, action: "recovery" })).status).toBe(429);
    // Other actions are not limited.
    const f5id = web.ctx.store.getUserByEmail("f5@example.com")!.id;
    const { csrf: c2 } = await admin.page("/admin");
    expect((await admin.post("/admin/users/action", { _csrf: c2, id: f5id, action: "demo-off" })).status).toBe(303);
  });

  it("logs the recovery, without the address", () => {
    expect(logs.some((l) => l === "Password recovery requested")).toBe(true);
    expect(logs.some((l) => l === "Password changed through a recovery link")).toBe(true);
    expect(logs.join("\n")).not.toContain("user@example.com");
  });
});

describe("without an e-mail channel", () => {
  let web: WebApp;
  let server: Server;
  let base = "";
  const admin = new Browser();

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
      operator: NO_SUUNTO,
      log: () => {},
    });
    server.on("request", web.app);
    expect((await admin.signup("admin@example.com", PASSWORD)).status).toBe(303);
  });

  afterAll(async () => {
    await new Promise<void>((r) => server.close(() => r()));
    await web.close();
  });

  it("hides the link on the sign-in page", async () => {
    const fresh = new Browser(); // a signed-in browser is redirected from /login
    const { html } = await fresh.page("/login");
    expect(html).not.toContain('href="/forgot-password"');
  });

  it("tells a direct visitor that no e-mail can be sent, and creates no token", async () => {
    const { res, html } = await admin.page("/forgot-password");
    expect(res.status).toBe(200);
    expect(html).toContain("cannot send e-mails");
    const { csrf } = await admin.page("/forgot-password");
    const sent = await (await admin.post("/forgot-password", { _csrf: csrf, email: "admin@example.com" })).text();
    expect(sent).toContain("cannot send e-mails");
    const row = web.ctx.store.db.prepare("SELECT COUNT(*) AS n FROM password_resets").get() as { n: number };
    expect(Number(row.n)).toBe(0);
  });

  it("refuses an expired link", async () => {
    const id = web.ctx.store.getUserByEmail("admin@example.com")!.id;
    const token = web.ctx.store.createPasswordReset(id, 200);
    await new Promise((r) => setTimeout(r, 300));
    const res = await admin.page(`/reset-password?token=${token}`);
    expect(res.res.status).toBe(400);
  });

  it("refuses a posted expired link", async () => {
    const id = web.ctx.store.getUserByEmail("admin@example.com")!.id;
    const token = web.ctx.store.createPasswordReset(id, 200);
    await new Promise((r) => setTimeout(r, 300)); // the 200 ms TTL is over
    const { csrf } = await admin.page("/forgot-password");
    const res = await admin.post("/reset-password", { _csrf: csrf, token, password: NEW_PASSWORD, password2: NEW_PASSWORD });
    expect(res.status).toBe(400);
  });

  it("does not count a failed CSRF form against an address", async () => {
    // Five forms without a token use up nothing: the next valid one still goes through.
    const fresh = new Browser();
    for (let i = 0; i < 5; i++) {
      const res = await fresh.post("/forgot-password", { email: "admin@example.com" });
      expect(res.status).toBe(400);
    }
    const { csrf } = await fresh.page("/forgot-password");
    expect((await fresh.post("/forgot-password", { _csrf: csrf, email: "admin@example.com" })).status).toBe(200);
  });
});

describe("with an e-mail channel and a short link lifetime", () => {
  let web: WebApp;
  let server: Server;
  let base = "";
  const admin = new Browser();
  const mails: NoticeMail[] = [];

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
      notifyFrom: "no-reply@example.com",
      recoveryTtlMs: 200, // links expire almost at once
      sendNotice: async (mail) => {
        mails.push(mail);
      },
      operator: NO_SUUNTO,
      log: () => {},
    });
    server.on("request", web.app);
    expect((await admin.signup("admin@example.com", PASSWORD)).status).toBe(303);
  });

  afterAll(async () => {
    await new Promise<void>((r) => server.close(() => r()));
    await web.close();
  });

  async function waitFor(n: number): Promise<void> {
    const t0 = Date.now();
    while (mails.length < n) {
      if (Date.now() - t0 > 2000) throw new Error(`the recovery e-mail did not arrive (${mails.length} < ${n})`);
      await new Promise((r) => setTimeout(r, 10));
    }
  }

  it("keeps a link from /forgot-password for the configured time only", async () => {
    const { csrf } = await admin.page("/forgot-password");
    const res = await admin.post("/forgot-password", { _csrf: csrf, email: "admin@example.com" });
    expect(res.status).toBe(200);
    await waitFor(1);
    const token = tokenOf(mails[0]!);
    const row = web.ctx.store.db.prepare("SELECT expires_at - created_at AS ttl FROM password_resets").get() as { ttl: number };
    expect(Number(row.ttl)).toBe(200); // the option reached the route
    await new Promise((r) => setTimeout(r, 300)); // it is over
    expect((await admin.page(`/reset-password?token=${token}`)).res.status).toBe(400);
    const { csrf: formCsrf } = await admin.page("/forgot-password");
    const posted = await admin.post("/reset-password", { _csrf: formCsrf, token, password: NEW_PASSWORD, password2: NEW_PASSWORD });
    expect(posted.status).toBe(400);
    // The expired link changed nothing: the old password still signs in, and the new one does not.
    const fresh = new Browser();
    expect((await fresh.login("admin@example.com", PASSWORD)).status).toBe(303);
    expect((await new Browser().login("admin@example.com", NEW_PASSWORD)).status).toBe(401);
  });
});
