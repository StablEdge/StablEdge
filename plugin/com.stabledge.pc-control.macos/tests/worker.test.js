// @vitest-environment node
/**
 * mac 版 worker（payload/worker/main.mjs）协议测试：把 main.mjs 拷到临时目录，旁边放一个
 * 假的 pc-host（Node 脚本，按宿主行协议应答），覆盖 initialize / invoke / batch /
 * 错误码还原 / 超时重启 / 屏幕录制授权换宿主 / 补可执行位 / 宿主缺失。
 * 不依赖 Swift 与系统授权，任何平台都能跑。
 */
import { spawn } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const MAIN = path.join(HERE, "..", "payload", "worker", "main.mjs");

// 假宿主的 JS 本体放在 pc-host.js，pc-host 本身是 sh 包装。不能直接写 `#!${process.execPath}`：
// App 内置 node 的路径带空格（/Applications/StablEdge Internal.app/...），shebang 会在空格处截断。
const FAKE_HOST_LAUNCHER = `#!/bin/sh
exec "${process.execPath}" "$0.js" "$@"
`;

const FAKE_HOST = `const out = (f) => process.stdout.write(JSON.stringify(f) + "\\n");
out({ id: 0, ok: true, result: { ready: true, pid: process.pid, version: "fake" } });
let buf = "";
process.stdin.setEncoding("utf8");
process.stdin.on("data", (c) => {
  buf += c;
  let i;
  while ((i = buf.indexOf("\\n")) >= 0) {
    const line = buf.slice(0, i); buf = buf.slice(i + 1);
    const m = JSON.parse(line);
    const a = m.args || {};
    if (a.hang) continue;
    if (a.fail) { out({ id: m.id, ok: false, error: a.fail, ...(a.fail_data ? { data: a.fail_data } : {}) }); continue; }
    if (m.op === "ping") { out({ id: m.id, ok: true, result: { pong: true, pid: process.pid } }); continue; }
    out({ id: m.id, ok: true, result: { op: m.op, args: a, path: m.path ?? null, pid: process.pid } });
  }
});
process.stdin.on("end", () => process.exit(0));
`;

let dir;
let workers = [];

function setup({ host = true, mode = 0o755 } = {}) {
  const src = fs
    .readFileSync(MAIN, "utf8")
    .replace(/const CALL_TIMEOUT_MS = \d+;/, "const CALL_TIMEOUT_MS = 800;");
  expect(src).toContain("const CALL_TIMEOUT_MS = 800;");
  fs.writeFileSync(path.join(dir, "main.mjs"), src);
  if (host) {
    fs.writeFileSync(path.join(dir, "pc-host.js"), FAKE_HOST);
    fs.writeFileSync(path.join(dir, "pc-host"), FAKE_HOST_LAUNCHER);
    fs.chmodSync(path.join(dir, "pc-host"), mode);
  }
}

function startWorker() {
  const proc = spawn(process.execPath, [path.join(dir, "main.mjs")], {
    env: { ...process.env, STABLEDGE_PLUGIN_DATA_DIR: path.join(dir, "data") },
    stdio: ["pipe", "pipe", "pipe"],
  });
  const waiting = new Map();
  let buf = "";
  let seq = 1;
  proc.stdout.setEncoding("utf8");
  proc.stdout.on("data", (c) => {
    buf += c;
    let i;
    while ((i = buf.indexOf("\n")) >= 0) {
      const frame = JSON.parse(buf.slice(0, i));
      buf = buf.slice(i + 1);
      waiting.get(frame.id)?.(frame);
      waiting.delete(frame.id);
    }
  });
  const call = (method, params = {}) =>
    new Promise((resolve) => {
      const id = seq++;
      waiting.set(id, resolve);
      proc.stdin.write(`${JSON.stringify({ jsonrpc: "2.0", id, method, params })}\n`);
    });
  const invoke = (operation, input = {}) => call("worker.invoke", { operation, input });
  const w = { proc, call, invoke };
  workers.push(w);
  return w;
}

beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), "pc-control-worker-"));
  workers = [];
});

afterEach(() => {
  for (const w of workers) w.proc.kill();
  fs.rmSync(dir, { recursive: true, force: true });
});

describe("pc-control macOS worker", () => {
  it("initialize 声明全部操作（含 mac 新增）", async () => {
    setup();
    const w = startWorker();
    const r = await w.call("worker.initialize", { plugin_id: "com.stabledge.pc-control", worker_id: "main" });
    expect(r.result.protocol_version).toBe("2.0");
    expect(r.result.plugin_id).toBe("com.stabledge.pc-control");
    expect(r.result.methods).toContain("pc.app_state");
    expect(r.result.methods).toContain("pc.permissions");
    expect(r.result.methods).toContain("pc.launch");
    // 1.0.6 完全静默：没有前台策略
    expect(r.result.methods).not.toContain("pc.policy");
    expect([...r.result.methods].sort()).toEqual(r.result.methods);
    expect((await w.call("worker.health")).result.status).toBe("ready");
  });

  it("probe 不启动宿主；ping 时启动并回报 pid", async () => {
    setup();
    const w = startWorker();
    const a = (await w.invoke("pc.probe")).result.output;
    expect(a.host_exists).toBe(true);
    expect(a.host_running).toBe(false);
    const b = (await w.invoke("pc.probe", { ping: true })).result.output;
    expect(b.host_ping.pong).toBe(true);
    expect(typeof b.host_ping.pid).toBe("number");
  });

  it("透传操作并把截图写到插件数据目录，默认 max_width 1920", async () => {
    setup();
    const w = startWorker();
    const r = (await w.invoke("pc.screenshot", { grid: true })).result.output;
    expect(r.op).toBe("screenshot");
    expect(r.args).toEqual({ grid: true, max_width: 1920 });
    expect(r.path.startsWith(path.join(dir, "data", "shots"))).toBe(true);
    expect(r.note).toMatch(/图片坐标/);
    const s = (await w.invoke("pc.app_state", { app: "Finder", screenshot: false })).result.output;
    expect(s.path).toBeNull();
    const k = (await w.invoke("pc.hotkey", { keys: ["cmd", "c"] })).result.output;
    expect(k).toMatchObject({ op: "hotkey", args: { keys: ["cmd", "c"] } });
  });

  it("宿主错误码还原到 error.data.code", async () => {
    setup();
    const w = startWorker();
    const r = await w.invoke("pc.click", { fail: "UNKNOWN_REF: element 9 is gone" });
    expect(r.error.code).toBe(-32000);
    expect(r.error.data.code).toBe("UNKNOWN_REF");
    expect(r.error.message).toBe("UNKNOWN_REF: element 9 is gone");
    const plain = await w.invoke("pc.click", { fail: "something odd" });
    expect(plain.error.data.code).toBe("HOST_ERROR");
    const unknown = await w.invoke("pc.nope");
    expect(unknown.error.code).toBe(-32601);
  });

  it("宿主错误帧的 data（reason / user_action_required）透传到 error.data 与 batch 结果（§42）", async () => {
    setup();
    const w = startWorker();
    const fail_data = { user_action_required: true, reason: "pc.focus is not supported", window: { handle: 7 } };
    const r = await w.invoke("pc.focus", { app: "Preview", fail: "BACKGROUND_UNAVAILABLE: do it yourself", fail_data });
    expect(r.error.data).toEqual({ ...fail_data, code: "BACKGROUND_UNAVAILABLE" });
    // data 里即使带 code 也以错误码为准
    const r2 = await w.invoke("pc.click", { fail: "TARGET_IS_HOST: lands on StablEdge", fail_data: { code: "x", reason: "host_app" } });
    expect(r2.error.data.code).toBe("TARGET_IS_HOST");
    const b = (await w.invoke("pc.batch", {
      steps: [{ op: "drag", args: { fail: "BACKGROUND_UNAVAILABLE: no route", fail_data } }],
    })).result.output;
    expect(b.results[0]).toMatchObject({ ok: false, code: "BACKGROUND_UNAVAILABLE", data: fail_data });
    const l = (await w.invoke("pc.launch", { app: "Preview" })).result.output;
    expect(l).toMatchObject({ op: "launch", args: { app: "Preview" } });
    const p = await w.invoke("pc.policy", {});
    expect(p.error.code).toBe(-32601);
  });

  it("batch：默认遇错停止，continue_on_error 继续，禁止嵌套", async () => {
    setup();
    const w = startWorker();
    const steps = [
      { op: "move", args: { x: 1, y: 2 } },
      { op: "click", args: { fail: "FAILSAFE: mouse in corner" } },
      { op: "pc.key", args: { key: "enter" } },
    ];
    const a = (await w.invoke("pc.batch", { steps })).result.output;
    expect(a.stopped_at).toBe(1);
    expect(a.results.map((s) => s.ok)).toEqual([true, false]);
    expect(a.results[1].code).toBe("FAILSAFE");
    const b = (await w.invoke("pc.batch", { steps, continue_on_error: true })).result.output;
    expect(b.completed).toBe(3);
    expect(b.results.map((s) => s.op)).toEqual(["pc.move", "pc.click", "pc.key"]);
    const nested = await w.invoke("pc.batch", { steps: [{ op: "batch", args: {} }] });
    expect(nested.error.data.code).toBe("BAD_ARGS");
    const empty = await w.invoke("pc.batch", { steps: [] });
    expect(empty.error.data.code).toBe("BAD_ARGS");
  });

  it("调用超时会重启宿主", async () => {
    setup();
    const w = startWorker();
    const before = (await w.invoke("pc.info")).result.output.pid;
    const hung = await w.invoke("pc.ui_tree", { hang: true });
    expect(hung.error.data.code).toBe("HOST_TIMEOUT");
    const after = (await w.invoke("pc.info")).result.output.pid;
    expect(after).not.toBe(before);
  });

  it("屏幕录制授权错误后换新宿主重新检查", async () => {
    setup();
    const w = startWorker();
    const before = (await w.invoke("pc.info")).result.output.pid;
    const denied = await w.invoke("pc.screenshot", { fail: "PERMISSION_SCREEN_RECORDING: not granted" });
    expect(denied.error.data.code).toBe("PERMISSION_SCREEN_RECORDING");
    const after = (await w.invoke("pc.info")).result.output.pid;
    expect(after).not.toBe(before);
  });

  it("插件包丢掉的可执行位在启动前补回", async () => {
    setup({ mode: 0o644 });
    const w = startWorker();
    const r = await w.invoke("pc.info");
    expect(r.result.output.op).toBe("info");
    expect(fs.statSync(path.join(dir, "pc-host")).mode & 0o111).not.toBe(0);
  });

  it("宿主缺失报 HOST_MISSING", async () => {
    setup({ host: false });
    const w = startWorker();
    const r = await w.invoke("pc.info");
    expect(r.error.data.code).toBe("HOST_MISSING");
  });

  it("shutdown 后进程退出并带走宿主", async () => {
    setup();
    const w = startWorker();
    const pid = (await w.invoke("pc.info")).result.output.pid;
    const exited = new Promise((resolve) => w.proc.on("exit", resolve));
    expect((await w.call("worker.shutdown")).result.stopped).toBe(true);
    expect(await exited).toBe(0);
    await new Promise((r) => setTimeout(r, 100));
    expect(() => process.kill(pid, 0)).toThrow();
  });
});
