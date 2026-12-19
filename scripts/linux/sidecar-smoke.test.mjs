/**
 * sidecar-smoke.mjs 的 runSmoke：拿一个说同样管道协议的假辅助程序（node 脚本）代替冻结出来的那个，
 * 走通过、起不来、卡住、组件补报、关管道后退出码不对、它起的进程不退这几种。
 */
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";

import { SIDECAR_FLAVOR } from "./sidecar-smoke-core.mjs";
import { runSmoke } from "./sidecar-smoke.mjs";

const POSIX_ONLY = process.platform === "win32" && "进程组只在 POSIX 上查";
/** 测试里各阶段等得短一些：假辅助程序要么立刻回，要么根本不回。 */
const SHORT = { HELLO: 5_000, READY: 1_500, LATE_COMPONENTS: 1_500, EXIT: 1_500 };

const FAKE = String.raw`
import fs from "node:fs";
import { spawn } from "node:child_process";
const mode = process.argv[2];
function send(msg) {
  const body = Buffer.from(JSON.stringify(msg));
  const head = Buffer.alloc(5);
  head.writeUInt32BE(body.length, 0);
  head.writeUInt8(1, 4);
  fs.writeSync(1, Buffer.concat([head, body]));
}
send({ kind: "hello", protocol_version: 1, pid: process.pid });
if (mode === "crash") {
  process.stderr.write("ModuleNotFoundError: No module named 'app.api.share_summary_routes'\n");
  process.exit(1);
}
if (mode === "hang") setInterval(() => {}, 1000);
else {
  const core = { ok: true, version: "0.1.0" };
  if (mode === "late") {
    send({ kind: "ready", components: { me_core: { ok: false, code: "COMPONENT_START_TIMEOUT" } } });
    setTimeout(() => send({ kind: "note", method: "component.ready", params: { name: "me_core", report: core } }), 50);
  } else send({ kind: "ready", components: mode === "me" ? { me_core: core } : {} });
  if (mode === "orphan") {
    spawn(process.execPath, ["-e", "setTimeout(() => {}, 60000)"], { stdio: "ignore" }).unref();
  }
  process.stdin.on("end", () => process.exit(mode === "bad-exit" ? 3 : 0));
  process.stdin.resume();
}
`;

function withFake(run) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "sidecar-smoke-test-"));
  const script = path.join(dir, "fake-sidecar.mjs");
  fs.writeFileSync(script, FAKE);
  const smoke = (mode, flavor = SIDECAR_FLAVOR.RELEASE) =>
    runSmoke({
      command: process.execPath,
      args: [script, mode],
      env: { ...process.env },
      flavor,
      timeouts: SHORT,
    });
  return Promise.resolve(run(smoke)).finally(() =>
    fs.rmSync(dir, { recursive: true, force: true }),
  );
}

test("通过：hello、ready，关管道以后正常退出", () =>
  withFake(async (smoke) => {
    const release = await smoke("ok");
    assert.deepEqual(release.components, []);
    assert.ok(release.readyMs >= release.helloMs);
    const me = await smoke("me", SIDECAR_FLAVOR.ME);
    assert.deepEqual(me.components, ["me_core ok（version=0.1.0）"]);
  }));

test("起到一半崩了：报还没等到 ready，带上它标准错误里的报错", () =>
  withFake(async (smoke) => {
    await assert.rejects(smoke("crash"), (err) => {
      assert.match(err.message, /还没等到ready就退出了（退出码 1）/);
      assert.match(
        err.message,
        /ModuleNotFoundError: No module named 'app\.api\.share_summary_routes'/,
      );
      return true;
    });
  }));

test("一直不发 ready：到点就停，整个杀掉", () =>
  withFake(async (smoke) => {
    await assert.rejects(smoke("hang"), /等ready超过 1\.5 秒/);
  }));

test("Me 的 ready 里没有内核组件：不过", () =>
  withFake(async (smoke) => {
    await assert.rejects(smoke("ok", SIDECAR_FLAVOR.ME), /ready 里没有组件 me_core/);
  }));

test("组件晚到：等补报，补报 ok 就过", () =>
  withFake(async (smoke) => {
    const result = await smoke("late", SIDECAR_FLAVOR.ME);
    assert.deepEqual(result.components, ["me_core ok（version=0.1.0）（补报）"]);
  }));

test("关管道以后退出码不是 0：不过", () =>
  withFake(async (smoke) => {
    await assert.rejects(smoke("bad-exit"), /关管道以后没有正常退出（退出码 3）/);
  }));

test("它退了、它起的进程还活着：不过，并且整组杀掉", { skip: POSIX_ONLY }, () =>
  withFake(async (smoke) => {
    await assert.rejects(smoke("orphan"), /它起的进程还有活着的/);
  }),
);
