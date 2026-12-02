/**
 * /healthz and the image's commit: the pipeline's pull mode waits until the revision and build
 * of a running web server are those of the image it published, so /healthz reports them.
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createWebApp, webOptionsFromEnv, type WebApp } from "../../src/web/server.js";

let web: WebApp;

beforeAll(async () => {
  web = await createWebApp({
    publicUrl: new URL("http://127.0.0.1:1"),
    host: "127.0.0.1",
    port: 0,
    dataDir: ":memory:",
    operator: {},
    log: () => {},
  });
});

afterAll(async () => {
  await web.close();
});

async function health(app = web): Promise<{ status: number; body: Record<string, unknown> }> {
  const server = app.app.listen(0, "127.0.0.1");
  await new Promise((r) => server.once("listening", r));
  try {
    const { port } = server.address() as { port: number };
    const res = await fetch(`http://127.0.0.1:${port}/healthz`);
    return { status: res.status, body: (await res.json()) as Record<string, unknown> };
  } finally {
    server.closeAllConnections();
    await new Promise((r) => server.close(r));
  }
}

describe("/healthz and the image's commit", () => {
  it("reports REVISION and BUILD in every answer when they are set, and nothing when they are not", async () => {
    const revision = "0123456789abcdef0123456789abcdef01234567";
    const fromEnv = webOptionsFromEnv({ PUBLIC_URL: "https://suunto.example.com", REVISION: ` ${revision} `, BUILD: " 123.2 " }, {}, () => {});
    expect([fromEnv.revision, fromEnv.build]).toEqual([revision, "123.2"]);
    // The Dockerfile sets both to an empty value when the build passes none.
    const empty = webOptionsFromEnv({ PUBLIC_URL: "https://suunto.example.com", REVISION: "", BUILD: "" }, {}, () => {});
    expect([empty.revision, empty.build]).toEqual([undefined, undefined]);
    const withRevision = await createWebApp({ publicUrl: new URL("http://127.0.0.1:1"), host: "127.0.0.1", port: 0, dataDir: ":memory:", operator: {}, revision, build: "123.2", log: () => {} });
    try {
      expect((await health(withRevision)).body).toMatchObject({ status: "ok", revision, build: "123.2" });
      expect((await health()).body).not.toHaveProperty("revision");
      expect((await health()).body).not.toHaveProperty("build");
    } finally {
      await withRevision.close();
    }
  });
});
