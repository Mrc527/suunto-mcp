/**
 * MATOMO_USER_ID: the sign-in e-mail address as Matomo User ID, on pages viewed while signed in and
 * on the MCP events. Never on signed-out pages or for demo accounts, and the privacy page says so
 * only when it is on.
 */
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { runInNewContext } from "node:vm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { ANALYTICS_JS, MAX_USER_ID_LENGTH, matomoFromEnv, matomoUserId, type MatomoSettings } from "../../src/web/analytics.js";
import { hashPassword } from "../../src/web/crypto.js";
import { html, layout } from "../../src/web/html.js";
import { CATALOGS, LOCALES, t, th, type Locale, type MessageKey } from "../../src/web/i18n/index.js";
import { McpAnalytics, type HitSender } from "../../src/web/mcp-analytics.js";
import { createWebApp, webOptionsFromEnv, type WebApp } from "../../src/web/server.js";
import { Browser, connectMcp, setBase, TestOAuthClient } from "../helpers/web-client.js";

const ENV = { MATOMO_SITE_ID: "7", MATOMO_URL: "https://stats.example.org/m", MATOMO_JS: "m.js", MATOMO_PHP: "m.php" };
const WEB = matomoFromEnv(ENV)!;
const WEB_UID = matomoFromEnv({ ...ENV, MATOMO_USER_ID: "true" })!;
const MCP = matomoFromEnv({ ...ENV, MATOMO_TRACK_MCP: "true" })!;
const MCP_UID = matomoFromEnv({ ...ENV, MATOMO_TRACK_MCP: "true", MATOMO_USER_ID: "true" })!;
const PASSWORD = "correct horse battery";
const ADMIN = "admin@example.com";
const TAG = /<script src="\/static\/analytics\.js\?v=[0-9a-f]{10}" defer ([^>]*)><\/script>/;

async function start(matomo: MatomoSettings | undefined, send: HitSender = async () => {}) {
  const server: Server = createServer();
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  const web: WebApp = await createWebApp({
    publicUrl: new URL(base),
    host: "127.0.0.1",
    port: 0,
    dataDir: ":memory:",
    // Closed local ports: nothing is ever sent to Suunto.
    operator: { SUUNTO_OAUTH_URL: "http://127.0.0.1:1", SUUNTO_API_URL: "http://127.0.0.1:1" },
    callLimits: { perMinute: 0, perUserPerDay: 0 },
    ...(matomo ? { matomo } : {}),
    sendMatomoHit: send,
    log: () => {},
  });
  server.on("request", web.app);
  setBase(base);
  const admin = new Browser();
  expect((await admin.signup(ADMIN, PASSWORD)).status).toBe(303);
  return {
    base,
    web,
    admin,
    /** A signed-in browser for a new account (a demo account with `demo`). */
    async user(email: string, demo = false) {
      setBase(base);
      const hash = await hashPassword(PASSWORD);
      if (demo) web.ctx.store.createDemoUser(email, hash);
      else web.ctx.store.createUser(email, hash, false);
      const browser = new Browser();
      expect((await browser.login(email, PASSWORD)).status).toBe(303);
      return browser;
    },
    async stop() {
      await new Promise<void>((r) => server.close(() => r()));
      server.closeAllConnections();
      await web.close();
    },
  };
}

const unescape = (s: string) => s.replace(/&quot;/g, '"').replace(/&#39;/g, "'").replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&amp;/g, "&");

/** The data attributes of the tracker tag on a page, unescaped; undefined when the page is not tracked. */
function trackerData(page: string): Record<string, string> | undefined {
  const attrs = page.match(TAG)?.[1];
  if (attrs === undefined) return undefined;
  return Object.fromEntries([...attrs.matchAll(/ ?data-([a-z-]+)="([^"]*)"/g)].map((m) => [m[1]!, unescape(m[2]!)]));
}

async function get(browser: Browser, path: string) {
  const res = await browser.fetch(path, { headers: { accept: "text/html", "accept-language": "en" } });
  const page = await res.text();
  return { status: res.status, page, data: trackerData(page) };
}

/** Run /static/analytics.js with these data attributes and return what it queues for Matomo. */
function queued(extra: Record<string, string>): unknown[][] {
  const window: { _paq?: unknown[][] } = {};
  const document = {
    referrer: "",
    currentScript: { dataset: { tracker: "https://stats.example.org/m/", js: "m.js", php: "m.php", site: "7", page: "https://mcp.example.org/account", ...extra } },
    createElement: () => ({}),
    getElementsByTagName: () => [{ parentNode: { insertBefore: () => {} } }],
  };
  runInNewContext(ANALYTICS_JS, { window, document, location: { origin: "https://mcp.example.org" }, URL });
  return JSON.parse(JSON.stringify(window._paq)) as unknown[][];
}

function recorder() {
  const hits: string[] = [];
  const send: HitSender = async (_endpoint, body) => void hits.push(body);
  const events = () => hits.map((h) => Object.fromEntries(new URLSearchParams(h)));
  return { hits, send, events };
}

const settle = () => new Promise((r) => setTimeout(r, 50));

describe("the MATOMO_USER_ID setting", () => {
  it("is off by default and needs a site id", () => {
    expect(WEB.userId).toBeUndefined();
    for (const value of ["", "false", "0", "no"]) expect(matomoFromEnv({ ...ENV, MATOMO_USER_ID: value })!.userId, value).toBeUndefined();
    expect(WEB_UID.userId).toBe(true);
    expect(matomoFromEnv({ MATOMO_USER_ID: "true" })).toBeUndefined();
    expect(webOptionsFromEnv({ ...ENV, MATOMO_USER_ID: "true" }, {}, () => {}).matomo!.userId).toBe(true);
    expect(webOptionsFromEnv(ENV, {}, () => {}).matomo!.userId).toBeUndefined();
  });

  it("stops the server on a bad value, also without a site id", () => {
    expect(() => matomoFromEnv({ MATOMO_USER_ID: "maybe" })).toThrow(/MATOMO_USER_ID must be true or false, got "maybe"/);
    expect(() => webOptionsFromEnv({ ...ENV, MATOMO_USER_ID: "ture" }, {}, () => {})).toThrow(/MATOMO_USER_ID/);
  });
});

describe("the User ID", () => {
  it("is the sign-in address, and none for a demo account", () => {
    expect(matomoUserId({ email: ADMIN, demo: false })).toBe(ADMIN);
    expect(matomoUserId({ email: ADMIN, demo: true })).toBeUndefined();
  });

  it("is cut to Matomo's 200 characters, never inside a character", () => {
    expect(MAX_USER_ID_LENGTH).toBe(200);
    const long = `${"a".repeat(250)}@example.com`;
    expect(matomoUserId({ email: long, demo: false })).toBe("a".repeat(200));
    const wide = matomoUserId({ email: `${"😀".repeat(250)}@example.com`, demo: false })!;
    expect(wide).toBe("😀".repeat(200));
    expect(() => encodeURIComponent(wide)).not.toThrow();
  });
});

describe("the tracker script", () => {
  const base = [
    ["setCustomUrl", "https://mcp.example.org/account"],
    ["setReferrerUrl", ""],
  ];
  const end = [
    ["enableLinkTracking"],
    ["setTrackerUrl", "https://stats.example.org/m/m.php"],
    ["setSiteId", "7"],
  ];

  it("queues nothing new without the attributes", () => {
    expect(queued({})).toEqual([...base, ["trackPageView"], ...end]);
  });

  it("sets the User ID before the page view", () => {
    expect(queued({ uid: ADMIN })).toEqual([...base, ["setUserId", ADMIN], ["trackPageView"], ...end]);
  });

  it("starts a new visit without a User ID after sign-out, for this page view only", () => {
    expect(queued({ newVisit: "1" })).toEqual([...base, ["resetUserId"], ["appendToTrackingUrl", "new_visit=1"], ["trackPageView"], ["appendToTrackingUrl", ""], ...end]);
  });

  it("gets the address HTML-escaped in an attribute of its own", () => {
    const hostile = `a"><script>alert(1)</script>&'@example.com`;
    const page = layout({ title: "x", analytics: { matomo: WEB_UID, pageUrl: "https://mcp.example.org/account", userId: hostile } }, html``);
    expect(page).toContain(' data-uid="a&quot;&gt;&lt;script&gt;alert(1)&lt;/script&gt;&amp;&#39;@example.com"');
    expect(page).not.toContain("<script>alert");
    expect(trackerData(page)).toMatchObject({ uid: hostile });
    expect(trackerData(page)).not.toHaveProperty("new-visit");
  });
});

describe("website pages with MATOMO_USER_ID on", () => {
  let app: Awaited<ReturnType<typeof start>>;
  beforeAll(async () => {
    app = await start(WEB_UID);
  });
  afterAll(() => app.stop());

  it("carry the address on every tracked page viewed while signed in", async () => {
    setBase(app.base);
    // The home page sends a signed-in visitor to the account page.
    for (const path of ["/privacy", "/terms", "/account", "/account/connections", "/account/security", "/admin", "/admin/stats", "/privacy?m=signedout"]) {
      const { status, data } = await get(app.admin, path);
      expect(status, path).toBe(200);
      expect(data, path).toBeDefined();
      expect(data!.uid, path).toBe(ADMIN);
      expect(data, path).not.toHaveProperty("new-visit");
    }
  });

  it("carry none on pages viewed signed out", async () => {
    setBase(app.base);
    for (const path of ["/", "/login", "/signup", "/privacy", "/terms"]) {
      const { status, data, page } = await get(new Browser(), path);
      expect(status, path).toBe(200);
      expect(data, path).toBeDefined();
      expect(data, path).not.toHaveProperty("uid");
      expect(data, path).not.toHaveProperty("new-visit");
      expect(page, path).not.toContain(ADMIN);
    }
  });

  it("carry none for a demo account", async () => {
    const demo = await app.user("demo@example.com", true);
    for (const path of ["/privacy", "/account", "/account/security"]) {
      const { status, data } = await get(demo, path);
      expect(status, path).toBe(200);
      expect(data, path).toBeDefined();
      expect(data, path).not.toHaveProperty("uid");
    }
  });

  it("carry a long address cut to 200 characters, and an unusual one escaped", async () => {
    const long = `${"b".repeat(250)}@example.com`;
    expect((await get(await app.user(long), "/account")).data!.uid).toBe("b".repeat(200));
    const odd = `o'brien"<b>&co@example.com`;
    const { page, data } = await get(await app.user(odd), "/account");
    expect(data!.uid).toBe(odd);
    expect(page).toContain(' data-uid="o&#39;brien&quot;&lt;b&gt;&amp;co@example.com"');
  });

  it("send none after sign-out, and start a new visit on the first page", async () => {
    const browser = await app.user("leaving@example.com");
    expect((await get(browser, "/account")).data!.uid).toBe("leaving@example.com");
    const { csrf } = await browser.page("/account");
    const out = await browser.post("/logout", { _csrf: csrf });
    expect(out.status).toBe(303);
    expect(out.headers.get("location")).toBe("/?m=signedout");
    const first = await get(browser, out.headers.get("location")!);
    expect(first.status).toBe(200);
    expect(first.data).toMatchObject({ "new-visit": "1", page: `${app.base}/` });
    expect(first.data).not.toHaveProperty("uid");
    expect(first.page).not.toContain("leaving@example.com");
    // The language menu does not repeat it.
    expect(first.page).not.toMatch(/href="[^"]*signedout/);
    for (const path of ["/", "/login", "/privacy"]) {
      const { data } = await get(browser, path);
      expect(data, path).not.toHaveProperty("uid");
      expect(data, path).not.toHaveProperty("new-visit");
    }
  });

  it("start a new visit on the first page after a session ended elsewhere", async () => {
    const one = await app.user("twice@example.com");
    const other = new Browser();
    expect((await other.login("twice@example.com", PASSWORD)).status).toBe(303);
    expect((await get(other, "/privacy")).data!.uid).toBe("twice@example.com");
    const { csrf } = await one.page("/account/security");
    expect((await one.post("/account/sessions", { _csrf: csrf })).status).toBe(303);
    const first = await get(other, "/privacy");
    expect(first.data).toMatchObject({ "new-visit": "1" });
    expect(first.data).not.toHaveProperty("uid");
    const next = await get(other, "/privacy");
    expect(next.data).not.toHaveProperty("new-visit");
    expect((await get(one, "/privacy")).data!.uid).toBe("twice@example.com");
  });

  it("start a new visit on the sign-in page that a page needing sign-in sends to, after the session ended", async () => {
    const one = await app.user("bounced@example.com");
    const other = new Browser();
    expect((await other.login("bounced@example.com", PASSWORD)).status).toBe(303);
    const cookie = app.web.ctx.cookies.session;
    const { csrf } = await one.page("/account/security");
    expect((await one.post("/account/sessions", { _csrf: csrf })).status).toBe(303);
    // Neither the live stream's background request nor the redirect clears the stale cookie.
    for (const path of ["/account/activity/stream", "/account", "/admin"]) {
      const res = await other.fetch(path, { headers: { accept: "text/html" } });
      expect(res.status, path).toBe(303);
      expect(res.headers.get("location"), path).toBe(`/login?next=${encodeURIComponent(path)}`);
      expect(other.jar.has(cookie), path).toBe(true);
    }
    // The live stream's EventSource follows its redirect, and its answer is never shown.
    const background = await other.fetch("/login?next=%2Faccount%2Factivity%2Fstream", { headers: { accept: "text/event-stream" } });
    expect(background.status).toBe(200);
    expect(trackerData(await background.text())).not.toHaveProperty("new-visit");
    expect(other.jar.has(cookie)).toBe(true);
    const first = await get(other, "/login?next=%2Faccount");
    expect(first.status).toBe(200);
    expect(first.data).toMatchObject({ "new-visit": "1" });
    expect(first.data).not.toHaveProperty("uid");
    expect(other.jar.has(cookie)).toBe(false);
    expect((await get(other, "/login")).data).not.toHaveProperty("new-visit");
  });

  it("keep a stale cookie past untracked pages, and clear it on the first tracked one", async () => {
    const one = await app.user("untracked@example.com");
    const other = new Browser();
    expect((await other.login("untracked@example.com", PASSWORD)).status).toBe(303);
    const cookie = app.web.ctx.cookies.session;
    const { csrf } = await one.page("/account/security");
    await one.post("/account/sessions", { _csrf: csrf });
    expect((await get(other, "/no-such-page")).status).toBe(404);
    expect(other.jar.has(cookie)).toBe(true);
    expect((await get(other, "/terms")).data).toMatchObject({ "new-visit": "1" });
    expect(other.jar.has(cookie)).toBe(false);
  });

  it("send none after the account is deleted", async () => {
    const browser = await app.user("gone@example.com");
    const { csrf } = await browser.page("/account/security");
    const res = await browser.post("/account/delete", { _csrf: csrf, confirm: "gone@example.com" });
    expect(res.status).toBe(303);
    expect(res.headers.get("location")).toBe("/?m=signedout");
    const first = await get(browser, "/?m=signedout");
    expect(first.data).toMatchObject({ "new-visit": "1" });
    expect(first.data).not.toHaveProperty("uid");
  });
});

describe("website pages with MATOMO_USER_ID off", () => {
  let app: Awaited<ReturnType<typeof start>>;
  beforeAll(async () => {
    app = await start(WEB);
  });
  afterAll(() => app.stop());

  it("carry no address and force no new visit, and sign-out goes home as before", async () => {
    setBase(app.base);
    for (const path of ["/privacy", "/account", "/admin", "/privacy?m=signedout"]) {
      const { data } = await get(app.admin, path);
      expect(data, path).toBeDefined();
      expect(Object.keys(data!).sort(), path).toEqual(["js", "page", "php", "site", "tracker"]);
    }
    const browser = await app.user("plain@example.com");
    const { csrf } = await browser.page("/account");
    const out = await browser.post("/logout", { _csrf: csrf });
    expect(out.headers.get("location")).toBe("/");
    expect(Object.keys((await get(browser, "/?m=signedout")).data!).sort()).toEqual(["js", "page", "php", "site", "tracker"]);
    const deleting = await app.user("deleting@example.com");
    const security = await deleting.page("/account/security");
    const deleted = await deleting.post("/account/delete", { _csrf: security.csrf, confirm: "deleting@example.com" });
    expect(deleted.status).toBe(303);
    expect(deleted.headers.get("location")).toBe("/");
  });

  it("show no address on a session that ended", async () => {
    const one = await app.user("ended@example.com");
    const other = new Browser();
    expect((await other.login("ended@example.com", PASSWORD)).status).toBe(303);
    const { csrf } = await one.page("/account/security");
    await one.post("/account/sessions", { _csrf: csrf });
    // The stale cookie is cleared on the first answer, a redirect included, as before.
    const res = await other.fetch("/account", { headers: { accept: "text/html" } });
    expect(res.status).toBe(303);
    expect(other.jar.has(app.web.ctx.cookies.session)).toBe(false);
    expect(Object.keys((await get(other, "/login?next=%2Faccount")).data!).sort()).toEqual(["js", "page", "php", "site", "tracker"]);
  });
});

describe("MCP events", () => {
  const user = { id: "user-1", email: ADMIN, demo: false };
  const make = (matomo: MatomoSettings, send: HitSender) => new McpAnalytics({ matomo, mcpUrl: "https://mcp.example.org/mcp", masterKey: Buffer.alloc(32, 1), log: () => {}, send });

  it("carry the address as uid with the setting, and keep _id and cid", async () => {
    const out = recorder();
    const analytics = make(MCP_UID, out.send);
    analytics.toolCall(user, "suunto_list_workouts", true, 12);
    analytics.connect(user, "claude-ai");
    await settle();
    await analytics.close();
    expect(out.events()).toHaveLength(2);
    for (const event of out.events()) {
      expect(event.uid).toBe(ADMIN);
      expect(event._id).toBe(analytics.visitorId("user-1"));
      expect(event.cid).toBe(event._id);
    }
  });

  it("carry no uid without the setting, and nothing for a demo account", async () => {
    const out = recorder();
    const off = make(MCP, out.send);
    off.toolCall(user, "a", true, 1);
    const on = make(MCP_UID, out.send);
    on.toolCall({ ...user, demo: true }, "a", true, 1);
    on.connect({ ...user, demo: true }, "claude-ai");
    await settle();
    await off.close();
    await on.close();
    expect(out.events()).toHaveLength(1);
    expect(out.events()[0]).not.toHaveProperty("uid");
    expect(out.hits.join()).not.toContain("example.com");
  });

  it("cut a long address to 200 characters", async () => {
    const out = recorder();
    const analytics = make(MCP_UID, out.send);
    analytics.toolCall({ ...user, email: `${"c".repeat(300)}@example.com` }, "a", true, 1);
    await settle();
    await analytics.close();
    expect(out.events()[0]!.uid).toBe("c".repeat(200));
  });

  it("carry each caller's own address through the endpoint", async () => {
    const out = recorder();
    const app = await start(MCP_UID, out.send);
    try {
      const client = await connectMcp(new TestOAuthClient(app.admin));
      await client.callTool({ name: "suunto_account_info", arguments: {} });
      const other = await app.user("second@example.com");
      const second = await connectMcp(new TestOAuthClient(other));
      await second.callTool({ name: "suunto_account_info", arguments: {} });
      await settle();
      const events = out.events();
      expect(events.map((e) => [e.e_c, e.uid])).toEqual([
        ["MCP connect", ADMIN],
        ["MCP tool", ADMIN],
        ["MCP connect", "second@example.com"],
        ["MCP tool", "second@example.com"],
      ]);
      expect(events[0]!._id).not.toBe(events[2]!._id);
      await client.close();
      await second.close();
    } finally {
      await app.stop();
    }
  });
});

describe("the privacy page", () => {
  /** A message as the page renders it. */
  const rendered = (key: MessageKey, lang: Locale) => th(key, { app: t("common.appName", undefined, lang) }, lang).value;
  const uidKeys = ["legal.privacy.analytics.userId", "legal.privacy.analytics.mcpUserId", "legal.privacy.bases.analyticsUserId", "legal.privacy.bases.analyticsMcpUserId"] as const;

  it("has the User ID texts in every language, and the MCP text no longer calls the id only a number", () => {
    for (const lang of LOCALES) {
      for (const key of uidKeys) expect(CATALOGS[lang][key], `${lang} ${key}`).toBeTruthy();
      expect(CATALOGS[lang]["legal.privacy.analytics.mcpUserId"]).not.toBe(CATALOGS[lang]["legal.privacy.analytics.mcp"]);
    }
    const en = CATALOGS.en;
    expect(en["legal.privacy.analytics.mcpUserId"]).not.toContain("random-looking number");
    // The account's address here, not the address of another service.
    expect(en["legal.privacy.analytics.userId"]).toContain("the email address of your {app} account");
    expect(en["legal.privacy.analytics.mcpUserId"]).toContain("the email address of your {app} account");
    expect(en["legal.privacy.analytics.userId"]).toContain("This is personal data.");
    expect(en["legal.privacy.analytics.mcpUserId"]).toContain("This is personal data.");
  });

  for (const [name, matomo] of [
    ["web analytics", WEB],
    ["web analytics with the User ID", WEB_UID],
    ["MCP events", MCP],
    ["MCP events with the User ID", MCP_UID],
  ] as const) {
    it(`says what is sent, in every language, with ${name}`, async () => {
      const app = await start(matomo);
      const uid = matomo.userId === true;
      const mcp = matomo.trackMcp === true;
      try {
        for (const lang of LOCALES) {
          // Signed in or not, the policy is the same.
          for (const browser of [new Browser(), app.admin]) {
            const page = await browser.fetch(`/privacy?lang=${lang}`, { headers: { accept: "text/html" } }).then((r) => r.text());
            const has = (key: MessageKey) => page.includes(rendered(key, lang));
            expect(has("legal.privacy.analytics.userId"), `${lang} ${name}`).toBe(uid);
            expect(has("legal.privacy.analytics.mcpUserId"), `${lang} ${name}`).toBe(uid && mcp);
            expect(has("legal.privacy.analytics.mcp"), `${lang} ${name}`).toBe(!uid && mcp);
            expect(has("legal.privacy.bases.analytics"), `${lang} ${name}`).toBe(!uid && !mcp);
            expect(has("legal.privacy.bases.analyticsMcp"), `${lang} ${name}`).toBe(!uid && mcp);
            expect(has("legal.privacy.bases.analyticsUserId"), `${lang} ${name}`).toBe(uid && !mcp);
            expect(has("legal.privacy.bases.analyticsMcpUserId"), `${lang} ${name}`).toBe(uid && mcp);
            expect(has("legal.privacy.analytics.cookies"), `${lang} ${name}`).toBe(true);
          }
        }
        const page = await new Browser().fetch("/privacy?lang=en", { headers: { accept: "text/html" } }).then((r) => r.text());
        expect(page.includes("random-looking number")).toBe(mcp && !uid);
        expect(page.includes(`the email address of your ${t("common.appName", undefined, "en")} account`)).toBe(uid);
      } finally {
        await app.stop();
      }
    });
  }
});
