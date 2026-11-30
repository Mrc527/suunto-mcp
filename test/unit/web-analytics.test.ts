/**
 * Optional Matomo web analytics: off unless configured, only on the pages that opt in, and never
 * with the requested address, which can hold codes, states and ids.
 */
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { runInNewContext } from "node:vm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { ANALYTICS_JS, matomoFromEnv } from "../../src/web/analytics.js";
import { CATALOGS, LOCALES } from "../../src/web/i18n/index.js";
import { createWebApp, webOptionsFromEnv, type WebApp } from "../../src/web/server.js";
import { Browser, setBase } from "../helpers/web-client.js";

const ENV = { MATOMO_SITE_ID: "7", MATOMO_URL: "https://stats.example.org/m", MATOMO_JS: "m.js", MATOMO_PHP: "m.php" };
const POLICY =
  "default-src 'self'; img-src 'self' data:; style-src 'self'; script-src 'self'; connect-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'self'";
const TRACKED_POLICY =
  "default-src 'self'; img-src 'self' data: https://stats.example.org; style-src 'self'; script-src 'self' https://stats.example.org; connect-src 'self' https://stats.example.org; frame-ancestors 'none'; base-uri 'none'; form-action 'self'";
const PASSWORD = "correct horse battery";
const TAG = /<script src="\/static\/analytics\.js\?v=[0-9a-f]{10}" defer [^>]*><\/script>/;
const QUERY = "code=SECRETCODE&state=SECRETSTATE";

async function start(matomo: ReturnType<typeof matomoFromEnv>, keys = false) {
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
    ...(matomo ? { matomo } : {}),
    ...(keys ? { suuntoKeys: { clientId: "test-client", clientSecret: "test-secret", subscriptionKey: "test-key" } } : {}),
    log: () => {},
  });
  server.on("request", web.app);
  setBase(base);
  const admin = new Browser();
  expect((await admin.signup("admin@example.com", PASSWORD)).status).toBe(303);
  return {
    base,
    admin,
    async stop() {
      await new Promise<void>((r) => server.close(() => r()));
      await web.close();
    },
  };
}

async function get(browser: Browser, path: string) {
  const res = await browser.fetch(path, { headers: { accept: "text/html", "accept-language": "en" } });
  return { status: res.status, policy: res.headers.get("content-security-policy"), html: await res.text() };
}

/** The consent page of a newly registered app. */
async function consentPath(browser: Browser, base: string): Promise<string> {
  const redirect = "https://claude.ai/api/mcp/auth_callback";
  const registered = await browser.fetch("/register", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ client_name: "Claude", redirect_uris: [redirect], token_endpoint_auth_method: "none" }),
  });
  const { client_id } = (await registered.json()) as { client_id: string };
  const query = new URLSearchParams({ response_type: "code", client_id, redirect_uri: redirect, code_challenge: "a".repeat(43), code_challenge_method: "S256", state: "s", resource: `${base}/mcp` });
  const answer = await browser.fetch(`/authorize?${query}`);
  return answer.headers.get("location")!;
}

/** Run /static/analytics.js as a browser would and return what it queues for Matomo. */
function queued(referrer: string): unknown[][] {
  const inserted: { src?: string }[] = [];
  const window: { _paq?: unknown[][] } = {};
  const document = {
    referrer,
    currentScript: { dataset: { tracker: "https://stats.example.org/m/", js: "m.js", php: "m.php", site: "7", page: "https://mcp.example.org/login" } },
    createElement: () => ({}),
    getElementsByTagName: () => [{ parentNode: { insertBefore: (element: { src?: string }) => inserted.push(element) } }],
  };
  runInNewContext(ANALYTICS_JS, { window, document, location: { origin: "https://mcp.example.org", href: `https://mcp.example.org/login?${QUERY}` }, URL });
  expect(inserted.map((e) => e.src)).toEqual(["https://stats.example.org/m/m.js"]);
  // Arrays made inside the vm have another Array prototype.
  return JSON.parse(JSON.stringify(window._paq)) as unknown[][];
}

describe("Matomo settings", () => {
  it("are off without a site id, whatever else is set", () => {
    expect(matomoFromEnv({})).toBeUndefined();
    expect(matomoFromEnv({ MATOMO_SITE_ID: " ", MATOMO_URL: "https://stats.example.org" })).toBeUndefined();
    expect(webOptionsFromEnv({}, {}, () => {}).matomo).toBeUndefined();
  });

  it("have the standard file names by default and a base URL ending in a slash", () => {
    expect(matomoFromEnv({ MATOMO_SITE_ID: "3", MATOMO_URL: "https://stats.example.org" })).toEqual({ url: "https://stats.example.org/", siteId: "3", js: "matomo.js", php: "matomo.php" });
    expect(webOptionsFromEnv(ENV, {}, () => {}).matomo).toEqual({ url: "https://stats.example.org/m/", siteId: "7", js: "m.js", php: "m.php" });
  });

  it("stop the server on a bad value", () => {
    const bad: [Record<string, string>, RegExp][] = [
      ...["0", "-1", "1.5", "x", "07"].map((id): [Record<string, string>, RegExp] => [{ MATOMO_SITE_ID: id }, /MATOMO_SITE_ID/]),
      [{ MATOMO_URL: "" }, /MATOMO_URL/],
      ...[
        "stats.example.org",
        "http://stats.example.org",
        "https://",
        "https://user:pw@stats.example.org",
        "https://stats.example.org/?a=1",
        "https://stats.example.org/?",
        "https://stats.example.org/#x",
        "https://a;default-src.example.org",
        "https://[::1]/",
      ].map((url): [Record<string, string>, RegExp] => [{ MATOMO_URL: url }, /MATOMO_URL/]),
      ...["../m.js", "a/b.js", ".htaccess", "m.js?x", "m js", "https://other.example/m.js"].map((name): [Record<string, string>, RegExp] => [{ MATOMO_JS: name }, /MATOMO_JS/]),
      [{ MATOMO_PHP: "dir/m.php" }, /MATOMO_PHP/],
    ];
    for (const [change, message] of bad) {
      expect(() => webOptionsFromEnv({ ...ENV, ...change }, {}, () => {}), JSON.stringify(change)).toThrow(message);
    }
  });
});

describe("the tracker script", () => {
  it("reports the page's fixed address and the snippet's calls", () => {
    expect(queued("")).toEqual([
      ["setCustomUrl", "https://mcp.example.org/login"],
      ["setReferrerUrl", ""],
      ["trackPageView"],
      ["enableLinkTracking"],
      ["setTrackerUrl", "https://stats.example.org/m/m.php"],
      ["setSiteId", "7"],
    ]);
  });

  it("cuts another site's referrer to origin and path, and drops this site's and unusable ones", () => {
    const referrer = (value: string) => queued(value).find((c) => c[0] === "setReferrerUrl")![1];
    expect(referrer("https://user:pw@other.example/a/b?token=SECRET#frag")).toBe("https://other.example/a/b");
    expect(referrer(`https://mcp.example.org/oauth/consent?request=SECRET`)).toBe("");
    expect(referrer("android-app://com.example/x")).toBe("");
    expect(referrer("not a url")).toBe("");
  });
});

describe("with web analytics off", () => {
  let app: Awaited<ReturnType<typeof start>>;
  beforeAll(async () => {
    app = await start(undefined);
  });
  afterAll(() => app.stop());

  it("adds nothing to any page and leaves the headers as they were", async () => {
    setBase(app.base);
    for (const [browser, path] of [
      [new Browser(), "/"],
      [new Browser(), "/login"],
      [new Browser(), "/signup"],
      [new Browser(), "/privacy"],
      [new Browser(), "/terms"],
      [app.admin, "/account"],
      [app.admin, "/account/connections"],
      [app.admin, "/account/security"],
      [app.admin, "/admin"],
      [app.admin, "/admin/stats"],
    ] as const) {
      const page = await get(browser, path);
      expect(page.status, path).toBe(200);
      expect(page.policy, path).toBe(POLICY);
      expect(page.html, path).not.toMatch(/analytics\.js|matomo|_paq/i);
    }
    expect((await app.admin.fetch("/static/analytics.js")).status).toBe(404);
  });

  it("keeps the home page's answer about what is stored", async () => {
    setBase(app.base);
    const { html } = await get(new Browser(), "/");
    expect(html).toContain("Only what it needs to work:");
    expect(html).not.toContain("visit statistics");
  });

  it("keeps the privacy policy's no-analytics statements", async () => {
    setBase(app.base);
    const { html } = await get(new Browser(), "/privacy");
    expect(html).toContain("We use no analytics, advertising or tracking services");
    expect(html).toContain("There are no tracking or advertising cookies.");
    expect(html).toContain("In short: we keep only what the service needs");
    expect(html).toContain("We store only what the service needs to work:");
    expect(html).not.toContain("Matomo");
    expect(html).not.toContain('href="#analytics"');
  });
});

describe("with web analytics on", () => {
  let app: Awaited<ReturnType<typeof start>>;
  beforeAll(async () => {
    app = await start(matomoFromEnv(ENV));
  });
  afterAll(() => app.stop());

  const tag = (page: { html: string }) => page.html.match(TAG)?.[0];
  const untracked = (page: { html: string; policy: string | null }, what: string) => {
    expect(page.html, what).not.toContain("/static/analytics.js");
    expect(page.policy ?? "", what).not.toContain("stats.example.org");
  };

  it("serves the script", async () => {
    setBase(app.base);
    const res = await new Browser().fetch("/static/analytics.js");
    expect(res.status).toBe(200);
    expect(res.headers.get("content-type")).toContain("javascript");
    expect(await res.text()).toBe(ANALYTICS_JS);
  });

  it("changes the home page's answer about what is stored", async () => {
    setBase(app.base);
    expect((await get(new Browser(), "/")).html).toContain("Apart from visit statistics of its website pages");
  });

  it("is on the website pages, with the fixed address and only the additions the tracker needs", async () => {
    setBase(app.base);
    for (const [browser, path] of [
      [new Browser(), "/"],
      [new Browser(), "/login"],
      [new Browser(), "/signup"],
      [new Browser(), "/privacy"],
      [new Browser(), "/terms"],
      [app.admin, "/account/connections"],
      [app.admin, "/account/security"],
      [app.admin, "/admin"],
      [app.admin, "/admin/stats"],
      [app.admin, "/account"],
    ] as const) {
      const page = await get(browser, `${path}?${QUERY}&next=%2Foauth%2Fconsent%3Frequest%3DSECRETID&user=SECRETUSER`);
      expect(page.status, path).toBe(200);
      expect(tag(page), path).toContain(
        `data-tracker="https://stats.example.org/m/" data-js="m.js" data-php="m.php" data-site="7" data-page="${app.base}${path}"`,
      );
      expect(tag(page), path).not.toMatch(/SECRET/);
      expect(page.policy, path).toBe(TRACKED_POLICY);
    }
  });

  it("keeps a page's own form-action additions", async () => {
    // With Suunto keys the account page also allows Suunto's sign-in page as a form target.
    const other = await start(matomoFromEnv(ENV), true);
    try {
      const page = await get(other.admin, "/account");
      expect(tag(page)).toBeDefined();
      expect(page.policy).toBe(`${TRACKED_POLICY} http://127.0.0.1:1`);
    } finally {
      await other.stop();
    }
  });

  it("is not on the consent page, error pages or unknown paths", async () => {
    setBase(app.base);
    const path = await consentPath(app.admin, app.base);
    expect(path).toMatch(/^\/oauth\/consent\?request=/);
    const consent = await get(app.admin, path);
    expect(consent.status).toBe(200);
    expect(consent.html).toContain('action="/oauth/consent"');
    untracked(consent, "consent");
    untracked(await get(app.admin, "/oauth/consent?request=gone"), "expired consent");
    untracked(await get(new Browser(), "/invite/SECRETCODE"), "unknown path");
  });

  it("is not on answers to forms, which can show a new code or echo what was typed", async () => {
    setBase(app.base);
    const { csrf } = await app.admin.page("/admin");
    const invite = await app.admin.post("/admin/invites", { _csrf: csrf });
    const html = await invite.text();
    expect(html).toContain('<code id="secret">');
    untracked({ html, policy: invite.headers.get("content-security-policy") }, "new invite code");

    const visitor = new Browser();
    const form = await visitor.page("/login");
    const failed = await visitor.post("/login", { _csrf: form.csrf, email: "admin@example.com", password: "wrong password" });
    expect(failed.status).toBe(401);
    untracked({ html: await failed.text(), policy: failed.headers.get("content-security-policy") }, "failed sign-in");
  });

  it("is described by the privacy policy in every language, in place of the no-analytics texts", async () => {
    setBase(app.base);
    for (const lang of LOCALES) {
      const { html } = await get(new Browser(), `/privacy?lang=${lang}`);
      expect(html, lang).toContain('<section class="card" id="analytics"');
      expect(html, lang).toContain("<code>stats.example.org</code>");
      expect(html, lang).toContain("<code>_pk_id</code>");
      // Every statement that "only what the service needs" is kept or shared has its analytics wording.
      expect(html.split('href="#analytics"').length - 1, lang).toBeGreaterThanOrEqual(7);
      expect(html.split("<code>stats.example.org</code>").length - 1, lang).toBe(2);
      for (const key of ["legal.privacy.introAnalytics", "legal.privacy.data.leadAnalytics", "legal.privacy.bases.analytics", "legal.privacy.recipients.matomo", "legal.privacy.analytics.title", "legal.privacy.analytics.text", "legal.privacy.analytics.cookies", "legal.privacy.recipients.analytics", "legal.privacy.cookies.leadAnalytics"] as const) {
        expect(CATALOGS[lang][key], `${lang} ${key}`).toBeTruthy();
      }
    }
    const { html } = await get(new Browser(), "/privacy?lang=en");
    expect(html).not.toContain("In short: we keep only what the service needs");
    expect(html).not.toContain("We store only what the service needs to work:");
    expect(html).not.toContain("We use no analytics");
    expect(html).not.toContain("There are no tracking or advertising cookies.");
  });
});
