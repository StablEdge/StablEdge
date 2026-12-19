import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";

import {
  defaultZipPath,
  extractDirIssue,
  fileFingerprint,
  helpIssues,
  runIssue,
  sanitizedEnv,
  SELF_CHECK_TIMEOUT_MS,
} from "./check-tui-dist.mjs";

const RELEASE_HELP = [
  "用法：stabledge-tui [--no-spawn] [--thread <thread-id>]",
  "  --no-spawn  连不上就退出，不起宿主",
  "  --self-check  自检：用临时目录起一次内置宿主并连上，不弹窗口、不碰本机数据，通过返回 0",
].join("\n");

test("the self-check limit is within the agreed 10 seconds", () => {
  assert.ok(SELF_CHECK_TIMEOUT_MS <= 10_000);
});

test("release help passes; debug env names and the debug line fail", () => {
  assert.deepEqual(helpIssues(RELEASE_HELP), []);
  const debug = `${RELEASE_HELP}\n  [debug] 环境变量：STABLEDGE_TUI_HOST 宿主程序，STABLEDGE_TUI_BRIDGE 桥文件。`;
  const issues = helpIssues(debug);
  assert.ok(issues.some((issue) => issue.includes("STABLEDGE_TUI_HOST")));
  assert.ok(issues.some((issue) => issue.includes("debug")));
  for (const name of ["STABLEDGE_DEV_SERVER", "STABLEDGE_E2E_DATA_DIR", "AGENT_DEBUG"]) {
    assert.equal(helpIssues(`x ${name} y`).length, 1, name);
  }
  for (const name of ["STABLEDGE_TEST_MODE", "RUST_LOG", "RUST_BACKTRACE"]) {
    assert.equal(helpIssues(`x ${name} y`).length, 1, name);
  }
});

test("debug settings are stripped before running the binary", () => {
  const env = sanitizedEnv({
    PATH: "p",
    STABLEDGE_TUI_HOST: "x",
    stabledge_tui_bridge: "y",
    STABLEDGE_E2E_DATA_DIR: "z",
    STABLEDGE_DEV_FLAG: "1",
    STABLEDGE_RELEASE_SIGNED: "1",
  });
  assert.deepEqual(env, { PATH: "p", STABLEDGE_RELEASE_SIGNED: "1" });
});

test("the extract dir must be outside the repo and off PATH", () => {
  const repoRoot = path.resolve("C:/repo");
  const opts = { repoRoot, platform: "win32" };
  const temp = path.resolve("C:/Temp/stabledge-tui-dist-check-1");
  assert.equal(extractDirIssue(temp, { ...opts, pathValue: "C:\\Windows;C:\\Tools" }), null);
  assert.match(extractDirIssue(path.join(repoRoot, "dist"), opts), /仓库/);
  // 目录分隔符跟着跑测试的系统走：被测代码用的是本机的 path。
  const onPath = `C:\\Windows;${temp.toUpperCase()}${path.sep}stabledge-tui-0.4.6-windows-x64`;
  assert.match(extractDirIssue(temp, { ...opts, pathValue: onPath }), /PATH/);
});

test("run results become plain-language issues", () => {
  assert.equal(runIssue("--self-check", { status: 0 }, 10_000), null);
  const timeout = { error: Object.assign(new Error("t"), { code: "ETIMEDOUT" }) };
  assert.match(runIssue("--self-check", timeout, 10_000), /10 秒/);
  const failed = { status: 1, stderr: "line\n自检失败：宿主没有写出桥文件\n" };
  assert.match(runIssue("--self-check", failed, 10_000), /退出码 1：自检失败/);
});

test("fingerprints notice a file appearing or changing", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "check-tui-dist-test-"));
  try {
    const file = path.join(dir, "tui-bridge.json");
    assert.equal(fileFingerprint(file), "absent");
    fs.writeFileSync(file, "{}");
    const first = fileFingerprint(file);
    assert.notEqual(first, "absent");
    fs.writeFileSync(file, "{ }");
    assert.notEqual(fileFingerprint(file), first);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("the default zip name matches tui-dist", () => {
  const zip = defaultZipPath(path.resolve("R"), "0.4.6", "win32");
  // 架构取本机（tui-dist 的 distName 默认 process.arch）：Windows 出包机是 x64，arm Mac 上跑测试是 arm64（§98）。
  assert.equal(path.basename(zip), `stabledge-tui-0.4.6-windows-${process.arch}.zip`);
  assert.equal(path.basename(path.dirname(zip)), "dist-tui");
});
