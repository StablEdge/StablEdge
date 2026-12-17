import assert from "node:assert/strict";
import path from "node:path";
import test from "node:test";

import {
  DEBUG_PROFILE_DIR,
  findStaleSidecars,
  formatStaleWarning,
  isSidecarExeName,
  warnStaleDebugSidecar,
} from "./sidecar-staleness.mjs";

const TARGET = path.join("C:", "se-conv-target");
const HEAD_MS = 1_800_000_000_000;
const OLDER_MS = HEAD_MS - 1;
const NEWER_MS = HEAD_MS + 1;
const PLAIN = path.join(TARGET, DEBUG_PROFILE_DIR, "agent-sidecar.exe");
const TRIPLE = path.join(TARGET, DEBUG_PROFILE_DIR, "agent-sidecar-x86_64-pc-windows-msvc.exe");
const OTHER = path.join(TARGET, DEBUG_PROFILE_DIR, "stabledge.exe");

test("识别 agent-sidecar*.exe 文件名", () => {
  assert.equal(isSidecarExeName("agent-sidecar.exe"), true);
  assert.equal(isSidecarExeName("agent-sidecar-x86_64-pc-windows-msvc.exe"), true);
  assert.equal(isSidecarExeName("agent-sidecar.pdb"), false);
  assert.equal(isSidecarExeName("stabledge.exe"), false);
});

test("早于 HEAD 提交时间的冻结包判为过期", () => {
  const files = [
    { path: PLAIN, mtimeMs: OLDER_MS },
    { path: TRIPLE, mtimeMs: NEWER_MS },
    { path: OTHER, mtimeMs: OLDER_MS },
  ];
  assert.deepEqual(findStaleSidecars({ targetDir: TARGET, headCommitMs: HEAD_MS, files }), [
    { path: PLAIN, mtimeMs: OLDER_MS },
  ]);
});

test("未设置 CARGO_TARGET_DIR 或拿不到 HEAD 时间时不警告", () => {
  const files = [{ path: PLAIN, mtimeMs: OLDER_MS }];
  assert.deepEqual(findStaleSidecars({ targetDir: undefined, headCommitMs: HEAD_MS, files }), []);
  assert.deepEqual(findStaleSidecars({ targetDir: TARGET, headCommitMs: Number.NaN, files }), []);
});

test("警告文本包含文件路径和源码 sidecar 提示", () => {
  const msg = formatStaleWarning([{ path: PLAIN, mtimeMs: OLDER_MS }], HEAD_MS);
  assert.match(msg, /WARNING/);
  assert.ok(msg.includes(PLAIN));
  assert.ok(msg.includes("python/app/main.py"));
});

test("未设置 CARGO_TARGET_DIR 时入口直接跳过且不打印", () => {
  const logged = [];
  const stale = warnStaleDebugSidecar({ env: {}, cwd: ".", log: (m) => logged.push(m) });
  assert.deepEqual(stale, []);
  assert.deepEqual(logged, []);
});
