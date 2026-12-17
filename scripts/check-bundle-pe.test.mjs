import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

import {
  checkBundlePe,
  isPyInstallerOnefile,
  LEGACY_BINARIES,
  legacyBinaryIssues,
  listOnefilePe,
} from "./check-bundle-pe.mjs";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const HOOKS = fs.readFileSync(path.join(ROOT, "src-tauri", "windows", "hooks.nsi"), "utf-8");
const RELEASE = "C:\\t\\release";
const DESKTOP = "C:\\d";
const ONEFILES = new Set(["C:\\d\\bin\\sidecar.exe", "C:\\d\\bin\\connector.exe"]);
const TAURI_CONF = JSON.stringify({
  bundle: { externalBin: ["binaries/agent-sidecar", "binaries/channel-connector"] },
});

function nsi(extra = []) {
  return [
    '!define MAINBINARYSRCPATH "C:\\t\\release\\agent-desktop.exe"',
    'File "${MAINBINARYSRCPATH}"',
    'File /a "/oname=agent-sidecar.exe" "C:\\d\\bin\\sidecar.exe"',
    'File /a "/oname=channel-connector.exe" "C:\\d\\bin\\connector.exe"',
    'File /a "/oname=python\\Lib\\x.pyd" "C:\\d\\res\\x.pyd"',
    'File /a "/oname=node-runtime\\deep\\new\\y.node" "C:\\d\\res\\y.node"',
    'File /a "/oname=python\\README.md" "C:\\d\\res\\README.md"',
    ...extra,
  ].join("\r\n");
}

function readText(nsiText) {
  return (file) => {
    if (file.endsWith("installer.nsi")) return nsiText;
    if (file.endsWith("tauri.conf.json")) return TAURI_CONF;
    return HOOKS;
  };
}

const ONEFILE_ENTRIES = [
  { name: "python313.dll", path: "T\\00001.dll" },
  { name: "pydantic_core\\_pydantic_core.cp313-win_amd64.pyd", path: "T\\00002.pyd" },
];
const spawnOk = () => ({ status: 0, stdout: `log line\n${JSON.stringify(ONEFILE_ENTRIES)}\n` });

function run({
  valid,
  nsiText = nsi(),
  signed = true,
  nsis = true,
  spawn = spawnOk,
  exists = () => true,
  isOnefile = (file) => ONEFILES.has(file),
}) {
  const verify = (files) => ([files].flat().every((f) => valid.has(f)) ? 0 : 1);
  return checkBundlePe({
    releaseDir: RELEASE,
    desktopRoot: DESKTOP,
    triple: "x86_64-pc-windows-msvc",
    nsis,
    signed,
    verify,
    spawn,
    readText: readText(nsiText),
    exists,
    isOnefile,
  });
}

const ALL_VALID = new Set([
  "C:\\t\\release\\agent-desktop.exe",
  ...ONEFILES,
  "C:\\d\\res\\x.pyd",
  "C:\\d\\res\\y.node",
  "T\\00001.dll",
  "T\\00002.pyd",
]);

test("all installed and onefile PE valid: no issues, non-PE files are not verified", () => {
  const { issues, notes } = run({ valid: ALL_VALID });
  assert.deepEqual(issues, []);
  assert.ok(notes.some((n) => n.includes("5 个 PE")));
});

test("an unsigned PE in any resources subdirectory turns the check red, no directory whitelist", () => {
  const valid = new Set([...ALL_VALID].filter((f) => f !== "C:\\d\\res\\y.node"));
  const { issues } = run({ valid });
  assert.equal(issues.length, 1);
  assert.match(issues[0], /安装清单里有 1 个 PE/);
  assert.ok(issues[0].includes("node-runtime\\deep\\new\\y.node"));
});

test("every onefile found in the install list is unpacked and each inner PE verified", () => {
  const valid = new Set([...ALL_VALID].filter((f) => f !== "T\\00002.pyd"));
  const calls = [];
  const spawn = (cmd, args) => {
    calls.push(args[1]);
    return spawnOk();
  };
  const { issues } = run({ valid, spawn });
  assert.deepEqual(calls.sort(), [...ONEFILES].sort());
  assert.equal(issues.length, 2);
  assert.ok(issues.every((i) => i.includes("_pydantic_core.cp313-win_amd64.pyd")));
  assert.ok(issues.some((i) => /agent-sidecar\.exe 内层/.test(i)));
  assert.ok(issues.some((i) => /channel-connector\.exe 内层/.test(i)));
});

test("no onefile recognized, helper failure or missing build venv is red, never silently skipped", () => {
  const none = run({ valid: ALL_VALID, isOnefile: () => false });
  assert.equal(none.issues.length, 1);
  assert.match(none.issues[0], /onefile/);
  const failing = run({ valid: ALL_VALID, spawn: () => ({ status: 1, stderr: "boom" }) });
  assert.equal(failing.issues.length, 2);
  assert.ok(failing.issues.every((i) => i.includes("boom")));
  const noVenv = run({ valid: ALL_VALID, exists: (p) => !p.endsWith("python.exe") });
  assert.equal(noVenv.issues.length, 1);
  assert.match(noVenv.issues[0], /build venv/);
});

test("without NSIS the onefile check falls back to tauri externalBin", () => {
  // 和被测代码一样用 path.join 拼：Windows 上还是原来那个字符串，在 Linux 上跑这条测试时分隔符也对得上。
  const sidecar = path.join(
    DESKTOP,
    "src-tauri",
    "binaries",
    "agent-sidecar-x86_64-pc-windows-msvc.exe",
  );
  const calls = [];
  const spawn = (cmd, args) => {
    calls.push(args[1]);
    return spawnOk();
  };
  const { issues } = run({
    valid: ALL_VALID,
    nsis: false,
    spawn,
    isOnefile: (f) => f === sidecar,
  });
  assert.deepEqual(issues, []);
  assert.deepEqual(calls, [sidecar]);
});

test("onefile detection looks for the PyInstaller cookie at the end of the file", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "check-bundle-pe-"));
  try {
    const one = path.join(dir, "one.exe");
    const plain = path.join(dir, "plain.exe");
    const magic = Buffer.from("MEI\x0c\x0b\x0a\x0b\x0e", "latin1");
    fs.writeFileSync(
      one,
      Buffer.concat([Buffer.from("MZ"), Buffer.alloc(4096), magic, Buffer.alloc(88)]),
    );
    fs.writeFileSync(plain, Buffer.concat([Buffer.from("MZ"), Buffer.alloc(4096)]));
    assert.equal(isPyInstallerOnefile(one), true);
    assert.equal(isPyInstallerOnefile(plain), false);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("the helper runs hidden with the archive and output dir", () => {
  const calls = [];
  const spawn = (cmd, args, opts) => {
    calls.push({ cmd, args, opts });
    return spawnOk();
  };
  const listed = listOnefilePe("C:\\b\\a.exe", { python: "py.exe", outDir: "C:\\o", spawn });
  assert.deepEqual(listed, { entries: ONEFILE_ENTRIES });
  assert.equal(calls[0].cmd, "py.exe");
  assert.deepEqual(calls[0].args.slice(1), ["C:\\b\\a.exe", "C:\\o"]);
  assert.match(calls[0].args[0], /list-onefile-pe\.py$/);
  assert.equal(calls[0].opts.windowsHide, true);
  const garbled = () => ({ status: 0, stdout: "?" });
  assert.ok(listOnefilePe("x", { python: "p", outDir: "o", spawn: garbled }).error);
});

test("unsigned mode skips signature checks but still checks legacy codegen binaries", () => {
  const nsiText = nsi([
    'File /a "/oname=codegen_commands.exe" "C:\\t\\release\\codegen_commands.exe"',
  ]);
  const { issues } = run({
    valid: new Set(),
    signed: false,
    nsiText,
    spawn: () => assert.fail("no onefile unpack without SIGNED=1"),
  });
  assert.equal(issues.length, 1);
  assert.match(issues[0], /codegen_commands\.exe/);
});

test("hooks.nsi PREINSTALL and PREUNINSTALL remove every legacy binary by exact name", () => {
  assert.deepEqual(legacyBinaryIssues([], HOOKS), []);
  const stripped = HOOKS.replaceAll("!insertmacro StablEdgeRemoveLegacyBins", "");
  const issues = legacyBinaryIssues([], stripped);
  assert.equal(issues.length, LEGACY_BINARIES.length * 2);
  assert.ok(issues.some((i) => i.includes("NSIS_HOOK_PREINSTALL")));
  assert.ok(issues.some((i) => i.includes("NSIS_HOOK_PREUNINSTALL")));
  assert.ok(issues[0].includes('Delete "$INSTDIR\\codegen_commands.exe"'));
  assert.ok(!/Delete "\$INSTDIR\\codegen\*/.test(HOOKS), "no wildcard deletes");
});
