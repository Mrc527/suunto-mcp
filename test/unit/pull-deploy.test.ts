/**
 * deploy/server/pull-deploy.sh, run in a service folder with stand-ins for docker, flock, systemd
 * and the image's deploy.sh: which image it deploys, the files it installs, when it stays quiet,
 * the digests it does not try again, and the timer units. Then the CI side of pull mode,
 * ssh-deploy.sh wait-revision, against a stand-in for curl.
 */
import { spawnSync } from "node:child_process";
import { chmodSync, cpSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

const REPO = "ghcr.io/owner/suunto-mcp";
const digest = (c: string) => `sha256:${c.repeat(64)}`;
const RUNNING = digest("a");
const NEW = digest("b");
const NEWER = digest("c");
const PREVIOUS = digest("9");
const REVISION = "0123456789abcdef0123456789abcdef01234567";
const SECRET = "invented-client-secret";
const SCRIPT = new URL("../../deploy/server/pull-deploy.sh", import.meta.url);
const SSH_DEPLOY = new URL("../../.github/scripts/ssh-deploy.sh", import.meta.url).pathname;

// Answers like docker: the digest of :latest from $FAKE/latest, the image's files from $FAKE/image.
const DOCKER = `#!/usr/bin/env bash
printf '%s\\n' "$*" >>"$FAKE/docker.calls"
case $1 in
  pull)
    if [ -f "$FAKE/pull-fails" ]; then echo "Error response from daemon: denied" >&2; exit 1; fi
    echo "latest: Pulling from owner/suunto-mcp"
    echo "Digest: $(cat "$FAKE/latest")"
    echo "Status: Downloaded newer image for $2" ;;
  create) echo container-1 ;;
  cp)
    if [ -f "$FAKE/cp-error" ]; then cat "$FAKE/cp-error" >&2; exit 1; fi
    if [ ! -d "$FAKE/image/server" ]; then echo "Error response from daemon: Could not find the file /app/deploy/server in container container-1" >&2; exit 1; fi
    cp -R "$FAKE/image/server" "$3" ;;
  rm) ;;
  image) cat "$FAKE/revision" 2>/dev/null; echo ;;
  *) exit 1 ;;
esac
`;
const FLOCK = `#!/usr/bin/env bash
[ ! -f "$FAKE/busy" ]
`;
// The deploy.sh in the image: notes its arguments and stdin; a rollback sets the previous image.
const DEPLOY = `#!/usr/bin/env bash
printf '%s\\n' "$*" >>"$FAKE/deploy.calls"
if [ -n "$(cat)" ]; then echo "stdin was not empty" >>"$FAKE/deploy.calls"; fi
if [ "$1" = rollback ]; then echo "SUUNTO_MCP_IMAGE=${REPO}@${PREVIOUS}" >>.env; fi
exit "$(cat "$FAKE/deploy-exit" 2>/dev/null || echo 0)"
`;

let root: string;
let fake: string;
let dir: string;

function write(path: string, text: string, mode = 0o644) {
  writeFileSync(path, text);
  chmodSync(path, mode);
}

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "pull-deploy-test-"));
  fake = join(root, "fake");
  dir = join(root, "suunto-mcp");
  const bin = join(root, "bin");
  const image = join(fake, "image", "server");
  for (const d of [bin, image, dir]) mkdirSync(d, { recursive: true });
  write(join(bin, "docker"), DOCKER, 0o755);
  write(join(bin, "flock"), FLOCK, 0o755);
  write(join(image, "compose.yml"), "# compose.yml of the new image\n");
  write(join(image, ".env.example"), "# .env.example of the new image\n");
  write(join(image, "deploy.sh"), DEPLOY, 0o755);
  write(join(image, "pull-deploy.sh"), readFileSync(SCRIPT, "utf8") + "# copy from the new image\n", 0o755);
  cpSync(SCRIPT, join(dir, "pull-deploy.sh"));
  write(join(dir, "compose.yml"), "# compose.yml that runs now\n");
  write(join(dir, ".env"), `DOMAIN=suunto.example.com\nSUUNTO_CLIENT_SECRET='${SECRET}'\nSUUNTO_MCP_IMAGE=${REPO}@${RUNNING}\n`, 0o600);
  write(join(fake, "latest"), NEW);
  write(join(fake, "revision"), REVISION);
});

afterEach(() => rmSync(root, { recursive: true, force: true }));

function run(cmd: string, extraEnv: Record<string, string> = {}) {
  const res = spawnSync("bash", [join(dir, "pull-deploy.sh"), cmd], {
    env: { PATH: `${join(root, "bin")}:${process.env.PATH}`, FAKE: fake, HOME: root, ...extraEnv },
    // deploy.sh must not read this: on stdin it would take it for a registry login or app keys.
    input: "a line on stdin\n",
    encoding: "utf8",
  });
  // No message ever shows a value from .env.
  expect(res.stdout + res.stderr).not.toContain(SECRET);
  return { code: res.status, out: res.stdout, err: res.stderr };
}

const lines = (path: string) => (existsSync(path) ? readFileSync(path, "utf8").trim().split("\n") : []);
const deployCalls = () => lines(join(fake, "deploy.calls"));
const dockerCalls = () => lines(join(fake, "docker.calls"));
const skipped = () => lines(join(dir, ".deploy", "pull-skip"));

describe("pull-deploy.sh check", () => {
  it("deploys a new digest of :latest with the image's deploy files, its revision and nothing on stdin", () => {
    const env = readFileSync(join(dir, ".env"), "utf8");
    const { code, err } = run("check");
    expect(err).toBe("");
    expect(code).toBe(0);
    expect(dockerCalls()).toEqual([
      `pull ${REPO}:latest`,
      `create ${REPO}@${NEW}`,
      `cp container-1:/app/deploy/server ${dockerCalls()[2]!.split(" ")[2]}`,
      "rm -v container-1",
      `image inspect --format {{index .Config.Labels "org.opencontainers.image.revision"}} ${REPO}@${NEW}`,
    ]);
    expect(deployCalls()).toEqual([`deploy ${REPO}@${NEW} ${REVISION}`]);
    // The files the SSH deploy copies, from the image; .env stays as it is.
    expect(readFileSync(join(dir, "compose.yml"), "utf8")).toBe("# compose.yml of the new image\n");
    expect(readFileSync(join(dir, ".env.example"), "utf8")).toBe("# .env.example of the new image\n");
    expect(readFileSync(join(dir, "pull-deploy.sh"), "utf8")).toMatch(/# copy from the new image\n$/);
    expect(readFileSync(join(dir, ".env"), "utf8")).toBe(env);
    expect(statSync(join(dir, "deploy.sh")).mode & 0o777).toBe(0o755);
    expect(statSync(join(dir, "compose.yml")).mode & 0o777).toBe(0o644);
    expect(readdirSync(dir).sort()).toEqual([".deploy", ".env", ".env.example", "compose.yml", "deploy.sh", "pull-deploy.sh"]);
    expect(readFileSync(join(dir, ".deploy", "deploy.log"), "utf8")).toContain(`new image on the registry: ${REPO}@${NEW}`);
    expect(skipped()).toEqual([]);
  });

  it("does nothing, and says nothing, while :latest is the image that runs", () => {
    write(join(fake, "latest"), RUNNING);
    const { code, out, err } = run("check");
    expect([code, out, err]).toEqual([0, "", ""]);
    expect(dockerCalls()).toEqual([`pull ${REPO}:latest`]);
    expect(deployCalls()).toEqual([]);
    expect(readFileSync(join(dir, "compose.yml"), "utf8")).toBe("# compose.yml that runs now\n");
  });

  it("pulls :latest of the repository in .env, also when that image has a tag", () => {
    write(join(dir, ".env"), `SUUNTO_MCP_IMAGE="${REPO}:sha-1234@${RUNNING}"\n`, 0o600);
    expect(run("check").code).toBe(0);
    expect(dockerCalls()[0]).toBe(`pull ${REPO}:latest`);
    expect(deployCalls()).toEqual([`deploy ${REPO}@${NEW} ${REVISION}`]);
  });

  it("does not try a failed digest again, until a newer one deploys and clears it", () => {
    write(join(fake, "deploy-exit"), "1");
    const failed = run("check");
    expect(failed.code).toBe(1);
    expect(failed.out).toContain("It is not tried again until a newer image is published");
    expect(skipped()).toEqual([NEW]);

    const again = run("check");
    expect([again.code, again.out, again.err]).toEqual([0, "", ""]);
    expect(deployCalls()).toEqual([`deploy ${REPO}@${NEW} ${REVISION}`]);

    write(join(fake, "latest"), NEWER);
    write(join(fake, "deploy-exit"), "0");
    expect(run("check").code).toBe(0);
    expect(deployCalls()).toEqual([`deploy ${REPO}@${NEW} ${REVISION}`, `deploy ${REPO}@${NEWER} ${REVISION}`]);
    expect(existsSync(join(dir, ".deploy", "pull-skip"))).toBe(false);
  });

  it("does not deploy an image without the deploy folder, and does not try it again", () => {
    rmSync(join(fake, "image"), { recursive: true });
    const { code, err } = run("check");
    expect(code).toBe(1);
    expect(err).toContain("has no complete /app/deploy/server folder");
    expect(dockerCalls()).toContain("rm -v container-1");
    expect(deployCalls()).toEqual([]);
    expect(readFileSync(join(dir, "compose.yml"), "utf8")).toBe("# compose.yml that runs now\n");
    expect(skipped()).toEqual([NEW]);
  });

  it("deploys with the revision 'pull' when the image has no valid revision label", () => {
    write(join(fake, "revision"), "not a revision; rm -rf /");
    expect(run("check").code).toBe(0);
    expect(deployCalls()).toEqual([`deploy ${REPO}@${NEW} pull`]);
  });

  it("deploys no image that already ran here, so a rollback or a deploy by hand stays", () => {
    mkdirSync(join(dir, ".deploy"));
    write(join(dir, ".deploy", "history"), `2026-11-01T00:00:00Z\t${REPO}@${NEW}\t${REVISION}\tdeployed\n2026-11-02T00:00:00Z\t${REPO}@${RUNNING}\trollback\trolled back\n`);
    const { code, out, err } = run("check");
    expect([code, out, err]).toEqual([0, "", ""]);
    expect(deployCalls()).toEqual([]);
  });

  it("deploys an image whose earlier deploy failed once the skip file is deleted", () => {
    mkdirSync(join(dir, ".deploy"));
    write(join(dir, ".deploy", "history"), `2026-11-01T00:00:00Z\t${REPO}@${NEW}\t${REVISION}\tfailed\n`);
    expect(run("check").code).toBe(0);
    expect(deployCalls()).toEqual([`deploy ${REPO}@${NEW} ${REVISION}`]);
  });

  it("does not skip a digest when Docker itself fails to copy the files: the next check tries again", () => {
    write(join(fake, "cp-error"), "Error response from daemon: connection reset\n");
    const { code, err } = run("check");
    expect(code).toBe(1);
    expect(err).toContain("connection reset");
    expect(err).toContain("the next check tries again");
    expect(skipped()).toEqual([]);
    expect(deployCalls()).toEqual([]);
  });

  it("skips an image whose deploy folder lacks a file", () => {
    rmSync(join(fake, "image", "server", ".env.example"));
    const { code, err } = run("check");
    expect(code).toBe(1);
    expect(err).toContain("has no complete /app/deploy/server folder");
    expect(skipped()).toEqual([NEW]);
  });

  it("stops quietly while another check or a rollback runs", () => {
    write(join(fake, "busy"), "");
    const { code, out, err } = run("check");
    expect([code, out, err]).toEqual([0, "", ""]);
    expect(dockerCalls()).toEqual([]);
  });

  it("fails without skipping anything when the registry cannot be reached", () => {
    write(join(fake, "pull-fails"), "");
    const { code, err } = run("check");
    expect(code).toBe(1);
    expect(err).toContain(`cannot pull ${REPO}:latest: Error response from daemon: denied`);
    expect(skipped()).toEqual([]);
  });

  it("refuses an .env without an image pinned by digest", () => {
    write(join(dir, ".env"), `DOMAIN=suunto.example.com\nSUUNTO_CLIENT_SECRET='${SECRET}'\n`, 0o600);
    const { code, err } = run("check");
    expect(code).toBe(1);
    expect(err).toContain("SUUNTO_MCP_IMAGE in .env is not an image pinned by digest");
    expect(dockerCalls()).toEqual([]);
  });
});

describe("pull-deploy.sh rollback", () => {
  beforeEach(() => cpSync(join(fake, "image", "server", "deploy.sh"), join(dir, "deploy.sh")));

  it("rolls back and keeps the timer from deploying the version that ran before", () => {
    const { code, out } = run("rollback");
    expect(code).toBe(0);
    expect(out).toContain(`To go forward to it now: ./deploy.sh deploy ${REPO}@${RUNNING}`);
    expect(deployCalls()).toEqual(["rollback"]);
    expect(skipped()).toEqual([RUNNING]);
    // :latest is still the image that ran before the rollback.
    write(join(fake, "latest"), RUNNING);
    const check = run("check");
    expect([check.code, check.out, check.err]).toEqual([0, "", ""]);
    expect(deployCalls()).toEqual(["rollback"]);
  });

  it("skips nothing when the rollback fails", () => {
    write(join(fake, "deploy-exit"), "1");
    expect(run("rollback").code).toBe(1);
    expect(skipped()).toEqual([]);
  });
});

describe("pull-deploy.sh install-timer and remove-timer", () => {
  let units: string;
  // As root (id -u), in a folder that "deploy" owns (stat), with systemctl noting its calls and
  // answering ActiveState from $FAKE/states, one line per call.
  beforeEach(() => {
    units = join(root, "units");
    mkdirSync(units);
    const bin = join(root, "bin");
    write(join(bin, "id"), `#!/usr/bin/env bash\nif [ "$1" = -u ]; then cat "$FAKE/uid" 2>/dev/null || echo 0; else echo root; fi\n`, 0o755);
    write(join(bin, "stat"), `#!/usr/bin/env bash\necho deploy\n`, 0o755);
    write(join(bin, "sleep"), `#!/usr/bin/env bash\n`, 0o755);
    write(
      join(bin, "systemctl"),
      `#!/usr/bin/env bash
printf '%s\\n' "$*" >>"$FAKE/systemctl.calls"
if [ "$1" = show ]; then
  head -n 1 "$FAKE/states" 2>/dev/null || echo inactive
  tail -n +2 "$FAKE/states" >"$FAKE/states.next" 2>/dev/null; mv -f "$FAKE/states.next" "$FAKE/states" 2>/dev/null
fi
exit 0
`,
      0o755,
    );
    write(join(dir, "deploy.sh"), "#!/usr/bin/env bash\n", 0o755);
  });
  const systemctl = () => lines(join(fake, "systemctl.calls"));

  it("writes and starts a timer that runs the check every minute as the folder's owner, in the folder", () => {
    const { code, err } = run("install-timer", { SYSTEMD_UNIT_DIR: units });
    expect(err).toBe("");
    expect(code).toBe(0);
    const real = realpathSync(dir);
    const bash = spawnSync("bash", ["-c", "command -v bash"], { encoding: "utf8", env: { PATH: process.env.PATH } }).stdout.trim();
    const service = readFileSync(join(units, "suunto-mcp-pull-deploy.service"), "utf8");
    expect(service).toContain("\nType=oneshot\n");
    expect(service).toContain("\nUser=deploy\n");
    expect(service).toContain(`\nWorkingDirectory=${real}\n`);
    expect(service).toContain(`\nExecStart=${bash} ${real}/pull-deploy.sh check\n`);
    expect(service).toContain("\nTimeoutStartSec=30min\n");
    const timer = readFileSync(join(units, "suunto-mcp-pull-deploy.timer"), "utf8");
    expect(timer).toContain("\nOnCalendar=minutely\n");
    expect(timer).toContain("\nWantedBy=timers.target\n");
    expect(systemctl()).toEqual(["daemon-reload", "enable --now suunto-mcp-pull-deploy.timer"]);
    expect(readdirSync(units).sort()).toEqual(["suunto-mcp-pull-deploy.service", "suunto-mcp-pull-deploy.timer"]);
  });

  it("refuses to run as another user than root", () => {
    write(join(fake, "uid"), "1000\n");
    for (const cmd of ["install-timer", "remove-timer"]) {
      const { code, err } = run(cmd, { SYSTEMD_UNIT_DIR: units });
      expect(code).toBe(1);
      expect(err).toContain(`${cmd} needs root`);
    }
    expect(systemctl()).toEqual([]);
  });

  it("removes the timer, and lets a running deploy finish instead of stopping it", () => {
    expect(run("install-timer", { SYSTEMD_UNIT_DIR: units }).code).toBe(0);
    rmSync(join(fake, "systemctl.calls"));
    write(join(fake, "states"), "activating\nactivating\ninactive\n");
    const { code, out } = run("remove-timer", { SYSTEMD_UNIT_DIR: units });
    expect(code).toBe(0);
    expect(out).toContain("waiting for the running check or deploy to finish");
    expect(systemctl()).toEqual([
      "disable --now suunto-mcp-pull-deploy.timer",
      "show -p ActiveState --value suunto-mcp-pull-deploy.service",
      "show -p ActiveState --value suunto-mcp-pull-deploy.service",
      "show -p ActiveState --value suunto-mcp-pull-deploy.service",
      "daemon-reload",
      "reset-failed suunto-mcp-pull-deploy.service suunto-mcp-pull-deploy.timer",
    ]);
    expect(readdirSync(units)).toEqual([]);
  });
});

describe("ssh-deploy.sh wait-revision (CI, pull mode)", () => {
  const SHA = "0123456789abcdef0123456789abcdef01234567";
  const OTHER = "fedcba9876543210fedcba9876543210fedcba98";
  const URL = "https://suunto.example.com";
  // Answers like curl from $FAKE/answers, one line per call (the last one is repeated); FAIL is an
  // error. GITHUB_OUTPUT and GITHUB_STEP_SUMMARY are files of the test.
  beforeEach(() => {
    write(
      join(root, "bin", "curl"),
      `#!/usr/bin/env bash
line=$(head -n 1 "$FAKE/answers")
if [ "$(wc -l <"$FAKE/answers")" -gt 1 ]; then tail -n +2 "$FAKE/answers" >"$FAKE/answers.next"; mv -f "$FAKE/answers.next" "$FAKE/answers"; fi
[ "$line" != FAIL ] || exit 22
printf '%s\\n' "$line"
`,
      0o755,
    );
  });
  const health = (revision: string, build = "77.1") => JSON.stringify({ status: "ok", version: "1.0.0", revision, build });

  function wait(answers: string[], env: Record<string, string> = {}, build = "77.1") {
    write(join(fake, "answers"), answers.join("\n") + "\n");
    const res = spawnSync("bash", [SSH_DEPLOY, "wait-revision", URL, SHA, build], {
      env: { PATH: `${join(root, "bin")}:${process.env.PATH}`, FAKE: fake, GITHUB_OUTPUT: join(root, "output"), GITHUB_STEP_SUMMARY: join(root, "summary"), PULL_POLL_SECONDS: "0", PULL_STABLE_SECONDS: "0", ...env },
      encoding: "utf8",
    });
    return { code: res.status, out: res.stdout + res.stderr, output: existsSync(join(root, "output")) ? readFileSync(join(root, "output"), "utf8") : "" };
  }

  it("passes once /healthz reports this commit and this build, and gives the URL to the next step", () => {
    const { code, out, output } = wait(["FAIL", health(OTHER, "76.1"), health(SHA, "76.1"), health(SHA)]);
    expect(code).toBe(0);
    expect(out).toContain(`Not yet: ${URL}/healthz reports revision ${OTHER}, build 76.1.`);
    expect(out).toContain(`${URL} runs revision ${SHA}.`);
    expect(output).toBe(`url=${URL}\n`);
  });

  it("passes only after the new build kept answering for the whole check, also when it first answers after the deadline", () => {
    // Polls at 0 s (old build), then 4 s (this build, after the 3 s deadline): passes at the 12 s poll.
    // Without room for the whole check after the deadline, it would stop at 8 s.
    const started = Date.now();
    const { code, out, output } = wait([health(OTHER, "76.1"), health(SHA)], { PULL_STABLE_SECONDS: "5", PULL_POLL_SECONDS: "4", PULL_WAIT_SECONDS: "3" });
    expect(code).toBe(0);
    expect(Date.now() - started).toBeGreaterThanOrEqual(5000);
    expect(out).toContain("Checking that it keeps running it for 5s.");
    expect(output).toBe(`url=${URL}\n`);
  });

  it("does not take an older build of the same commit (a re-run) for this one", () => {
    const { code, out } = wait([health(SHA, "76.1")], { PULL_WAIT_SECONDS: "0" });
    expect(code).toBe(1);
    expect(out).toContain(`Not yet: ${URL}/healthz reports revision ${SHA}, build 76.1.`);
  });

  it("fails when the server switches back to the previous version after the new one started", () => {
    const { code, out, output } = wait([health(SHA), health(SHA), health(OTHER, "76.1")], { PULL_STABLE_SECONDS: "60" });
    expect(code).toBe(1);
    expect(out).toContain(`::error title=Deploy::${URL} ran revision ${SHA}, then revision ${OTHER} (build 76.1)`);
    expect(output).toBe("");
  });

  it("fails at the time limit, and says where to look on the server", () => {
    const { code, out } = wait([health(OTHER)], { PULL_WAIT_SECONDS: "0" });
    expect(code).toBe(1);
    expect(out).toContain(`::error title=Deploy::${URL} does not run revision ${SHA} (build 77.1).`);
    expect(out).toContain("systemctl status suunto-mcp-pull-deploy.timer");
  });

  it("never prints what /healthz says unless it looks like a revision or a build", () => {
    const hostile = JSON.stringify({ status: "ok", revision: "::error::injected", build: "::warning::x\nmore" });
    const { code, out } = wait([hostile], { PULL_WAIT_SECONDS: "0" });
    expect(code).toBe(1);
    expect(out).toContain("reports revision (none).");
    expect(out).not.toContain("injected");
    expect(out).not.toContain("::warning::");
  });
});
