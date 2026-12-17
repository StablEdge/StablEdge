import assert from "node:assert/strict";
import { test } from "node:test";

import { RULE, findSpawnViolations } from "./check-host-spawn-no-window.mjs";
import { maskJs } from "./check-host-spawn-no-window-node.mjs";

const OFFICE = "office-worker";
const HELPER = `${OFFICE}/child-process-options.mjs`;
const HELPER_SOURCE =
  "export function withHiddenWindow(options = {}) {\n" +
  "  return { ...options, windowsHide: true };\n}\n";
const WORKER = "plugin/com.stabledge.pc-control/payload/worker/main.mjs";

const label = (hit) => `${hit.file}:${hit.line}:${hit.rule}`;
const hits = (files, allowlist = []) =>
  findSpawnViolations(
    Object.entries(files).map(([file, source]) => ({ file, source })),
    { allowlist },
  ).map(label);

test("child_process calls without windowsHide are reported, with it they pass", () => {
  const source =
    'import { spawn, execFile as run } from "node:child_process";\n' +
    'spawn("powershell.exe", args, { stdio: "pipe" });\n' +
    'run("git", ["status"], { windowsHide: true }, () => {});\n' +
    'spawn("node", [], {\n  stdio: ["pipe", "pipe", "pipe"],\n  windowsHide: true,\n});\n' +
    'run("git", ["log"], { windowsHide: false });\n';
  assert.deepEqual(hits({ [WORKER]: source }), [
    `${WORKER}:2:${RULE.NODE_SPAWN}`,
    `${WORKER}:8:${RULE.NODE_SPAWN}`,
  ]);
});

test("namespace, default and require bindings are followed", () => {
  const file = `${OFFICE}/x.mjs`;
  const source =
    'import * as cp from "child_process";\nimport proc from "node:child_process";\n' +
    'const { execSync } = require("child_process");\n' +
    'const child = await import("node:child_process");\n' +
    'cp.exec("dir");\nproc.fork("w.mjs", [], { windowsHide: true });\n' +
    'execSync("ver");\nchild.spawnSync("cmd", { windowsHide: true });\n';
  assert.deepEqual(hits({ [file]: source }), [
    `${file}:5:${RULE.NODE_SPAWN}`,
    `${file}:7:${RULE.NODE_SPAWN}`,
  ]);
});

test("the office-worker helper passes once its module is verified", () => {
  const file = `${OFFICE}/docx-font-fallback.mjs`;
  const source =
    'import { execFile } from "node:child_process";\n' +
    'import { withHiddenWindow } from "./child-process-options.mjs";\n' +
    'execFile("powershell.exe", args, withHiddenWindow({ timeout: 8000 }), (error) => {});\n';
  assert.deepEqual(hits({ [file]: source, [HELPER]: HELPER_SOURCE }), []);
  assert.deepEqual(hits({ [file]: source }), [`${HELPER}:0:${RULE.WRAPPER_UNVERIFIED}`]);
  const broken = HELPER_SOURCE.replace("windowsHide: true", "windowsHide: false");
  assert.deepEqual(hits({ [file]: source, [HELPER]: broken }), [
    `${HELPER}:0:${RULE.WRAPPER_UNVERIFIED}`,
  ]);
  const plugin = `${WORKER.replace("main.mjs", "x.mjs")}`;
  assert.deepEqual(hits({ [plugin]: source, [HELPER]: HELPER_SOURCE }), [
    `${plugin} (no withHiddenWindow module for this package):0:${RULE.WRAPPER_UNVERIFIED}`,
  ]);
});

test("passing a spawn function around as a value is reported", () => {
  const file = `${OFFICE}/x.mjs`;
  const source =
    'import { promisify } from "node:util";\nimport { execFile } from "node:child_process";\n' +
    "const execFileAsync = promisify(execFile);\nconst opts = { spawn: 1 };\n";
  assert.deepEqual(hits({ [file]: source }), [`${file}:3:${RULE.NODE_INDIRECT}`]);
});

test("comments, strings, templates and regex literals are not call sites", () => {
  const file = `${OFFICE}/x.mjs`;
  const source =
    'import { spawn } from "node:child_process";\n' +
    '// spawn("a")\n/* spawn("b") */\nconst s = "spawn(\'c\')";\n' +
    'const t = `spawn(${x})`;\nconst r = /spawn\\("d"\\)/;\nconst q = a / b / c;\n';
  assert.deepEqual(hits({ [file]: source }), []);
  const masked = maskJs(source);
  assert.equal(masked.length, source.length);
  assert.equal(masked.split("\n").length, source.split("\n").length);
});

test("tests, probes, e2e and files without child_process imports are not reported", () => {
  const bare = 'import { spawn } from "node:child_process";\nspawn("node");\n';
  assert.deepEqual(
    hits({
      [`${OFFICE}/worker-protocol.test.mjs`]: bare,
      [`${OFFICE}/probes/worker-protocol-probe.mjs`]: bare,
      [`${OFFICE}/xlsx-draft.test-helper.mjs`]: bare,
      "plugin/com.stabledge.pc-control/tests/overlay-smoke.mjs": bare,
      "scripts/release.mjs": bare,
      "e2e/helpers/process.mjs": bare,
      [`${OFFICE}/other.mjs`]: 'const spawn = (x) => x;\nspawn("node");\n',
    }),
    [],
  );
});

test("a node allowlist entry exempts its site and goes stale when the site is gone", () => {
  const source =
    'import { spawn } from "node:child_process";\n' +
    'function openTerminal() {\n  spawn("wt.exe", [], { detached: true });\n}\n';
  const allow = [
    {
      lang: "node",
      file: WORKER,
      function: "openTerminal",
      match: 'spawn("wt.exe"',
      scope: "site",
      reason: "user asked for an external terminal",
    },
  ];
  assert.deepEqual(hits({ [WORKER]: source }, allow), []);
  const removed = source.replace('spawn("wt.exe", [], { detached: true });', "");
  assert.deepEqual(hits({ [WORKER]: removed }, allow), [`${WORKER}:0:${RULE.EXEMPTION_STALE}`]);
});
