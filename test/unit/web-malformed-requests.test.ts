/**
 * Requests that are not what a browser sends (bots, scanners, broken clients) must get an answer
 * like any stale form, never a crash. Express 5 leaves req.body undefined when a POST carries no
 * form, and a handler that read req.body.email answered 500 ("Unhandled error" in the log).
 */
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { hashPassword } from "../../src/web/crypto.js";
import { createWebApp, type WebApp } from "../../src/web/server.js";
import { Browser, setBase } from "../helpers/web-client.js";

let web: WebApp;
let server: Server;
let base = "";
const logs: string[] = [];
const admin = new Browser();
const user = new Browser();
const PASSWORD = "correct horse battery";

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
    operator: { SUUNTO_OAUTH_URL: "http://127.0.0.1:1", SUUNTO_API_URL: "http://127.0.0.1:1" },
    log: (m) => logs.push(m),
  });
  server.on("request", web.app);
  expect((await admin.signup("admin@example.com", PASSWORD)).status).toBe(303);
  web.ctx.store.createUser("user@example.com", await hashPassword(PASSWORD), false);
  expect((await user.login("user@example.com", PASSWORD)).status).toBe(303);
});

afterAll(async () => {
  await new Promise<void>((r) => server.close(() => r()));
  await web.close();
});

const FORM_ROUTES = [
  "/login",
  "/signup",
  "/logout",
  "/oauth/consent",
  "/account/connections/revoke",
  "/account/demo",
  "/account/password",
  "/account/sessions",
  "/account/suunto/connect",
  "/account/suunto/remove",
  "/account/suunto/settings",
  "/account/delete",
  "/admin/settings",
  "/admin/selftest",
  "/admin/invites",
  "/admin/invites/delete",
  "/admin/users/action",
  "/admin/demo",
  "/admin/demo/reset",
  "/admin/requests/action",
  "/admin/notices",
  "/admin/notices/test",
  "/admin/clients/delete",
];

const BODIES: [string, RequestInit][] = [
  ["no body", { method: "POST" }],
  ["a JSON body", { method: "POST", headers: { "content-type": "application/json" }, body: '{"email":"x@example.com","_csrf":"x"}' }],
  ["plain text", { method: "POST", headers: { "content-type": "text/plain" }, body: "email=x@example.com" }],
  ["an empty form", { method: "POST", headers: { "content-type": "application/x-www-form-urlencoded" }, body: "" }],
];

describe("requests that are not a browser's form", () => {
  it("never crash a form route, signed out, as a user or as the administrator", async () => {
    const before = logs.length;
    for (const who of [new Browser(), user, admin]) {
      // Signing out clears the cookie of whoever asks: tried only signed out.
      for (const path of FORM_ROUTES.filter((p) => p !== "/logout" || who.jar.size === 0)) {
        for (const [label, init] of BODIES) {
          const res = await who.fetch(path, init);
          expect(res.status, `${path} with ${label}`).toBeLessThan(500);
        }
      }
    }
    expect(logs.slice(before).filter((l) => /Unhandled error/.test(l))).toEqual([]);
    // Nobody was signed out or changed by them.
    expect((await admin.fetch("/admin")).status).toBe(200);
    expect((await user.fetch("/account")).status).toBe(200);
  });

  it("refuse malformed client credentials at the token endpoint instead of crashing", async () => {
    const before = logs.length;
    for (const credentials of ["%E0%A4%A:secret", "client:%ZZ", "nocolon", ":"]) {
      const res = await fetch(`${base}/token`, {
        method: "POST",
        headers: { authorization: `Basic ${Buffer.from(credentials).toString("base64")}`, "content-type": "application/x-www-form-urlencoded" },
        body: "grant_type=authorization_code&code=x",
      });
      expect(res.status, credentials).toBeGreaterThanOrEqual(400);
      expect(res.status, credentials).toBeLessThan(500);
    }
    expect(logs.slice(before).filter((l) => /Unhandled error/.test(l))).toEqual([]);
  });
});
