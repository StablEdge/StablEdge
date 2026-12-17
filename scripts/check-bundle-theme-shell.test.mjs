import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

import {
  checkThemeShellPre,
  consistencyIssues,
  installedIssues,
  PE_MACHINE_X64,
  readHookDefines,
  readRetiredNames,
  readRustClsids,
  readSources,
  sdtAssociationName,
  THEME_ICON,
  THEME_ICON_SOURCE,
  THEME_SHELL_BINARY,
  THEME_SHELL_DLL,
  THEME_SHELL_MIN_BYTES,
  themeShellResources,
} from "./check-bundle-theme-shell.mjs";

const DESKTOP_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const ROOT = path.join("C:", "build");
const DLL = path.join(ROOT, THEME_SHELL_BINARY);
const ICON = path.join(ROOT, THEME_ICON_SOURCE);
const VERSION = "0.4.6";
const PE_HEAD = Buffer.from("MZ");
const ICO_HEAD = Buffer.from([0, 0, 1, 0]);

function deps(overrides = {}) {
  const sizes = new Map([
    [DLL, THEME_SHELL_MIN_BYTES + 1],
    [ICON, 4096],
  ]);
  const heads = new Map([
    [DLL, PE_HEAD],
    [ICON, ICO_HEAD],
  ]);
  return {
    sizeOf: (file) => sizes.get(file) ?? null,
    readHead: (file, n) => (heads.get(file) ?? Buffer.alloc(n)).subarray(0, n),
    peMachine: () => PE_MACHINE_X64,
    fileVersion: () => `${VERSION}.0`,
    ...overrides,
  };
}

const runPre = (overrides) =>
  checkThemeShellPre({ desktopRoot: ROOT, version: VERSION }, deps(overrides));

test("a well-formed DLL and icon pass and the DLL is handed back for signing", () => {
  const result = runPre();
  assert.deepEqual(result.issues, []);
  assert.equal(result.dll, DLL);
  assert.equal(result.notes.length, 2);
});

test("missing, tiny or non-PE DLLs are reported and not handed back", () => {
  for (const overrides of [
    { sizeOf: (file) => (file === DLL ? null : 4096) },
    { sizeOf: (file) => (file === DLL ? THEME_SHELL_MIN_BYTES - 1 : 4096) },
    { readHead: (file, n) => (file === DLL ? Buffer.from("PK") : ICO_HEAD).subarray(0, n) },
  ]) {
    const result = runPre(overrides);
    assert.equal(result.issues.length, 1, JSON.stringify(result.issues));
    assert.match(result.issues[0], /DLL/);
    assert.equal(result.dll, null);
  }
});

test("wrong machine or version is reported", () => {
  const machine = runPre({ peMachine: () => 0x14c });
  assert.match(machine.issues.join("\n"), /x86_64/);
  const version = runPre({ fileVersion: () => "0.4.5.0" });
  assert.match(version.issues.join("\n"), /版本不匹配/);
  const missing = runPre({ fileVersion: () => "" });
  assert.match(missing.issues.join("\n"), /<missing>/);
});

test("a missing or non-ICO icon is reported", () => {
  const missing = runPre({ sizeOf: (file) => (file === ICON ? null : THEME_SHELL_MIN_BYTES) });
  assert.match(missing.issues.join("\n"), /图标缺失/);
  const png = runPre({
    readHead: (file, n) =>
      (file === ICON ? Buffer.from([0x89, 0x50, 0x4e, 0x47]) : PE_HEAD).subarray(0, n),
  });
  assert.match(png.issues.join("\n"), /不是 ICO/);
});

test("the install list must carry the DLL and icon at the install root", () => {
  const root = [
    { dest: "agent-desktop.exe", source: "a" },
    { dest: THEME_SHELL_DLL, source: "b" },
    { dest: THEME_ICON, source: "c" },
  ];
  assert.deepEqual(installedIssues(root), []);
  const nested = [{ dest: `icons\\${THEME_ICON}`, source: "c" }];
  assert.equal(installedIssues(nested).length, 2);
});

test("release resources map the DLL and icon to the install root", () => {
  assert.deepEqual(
    Object.values(themeShellResources()).sort(),
    [THEME_ICON, THEME_SHELL_DLL].sort(),
  );
  // DLL 是出包时现编的产物，不入库；图标入库，登记的源路径必须真实存在。
  const icon = Object.keys(themeShellResources()).find((source) => source.endsWith(THEME_ICON));
  assert.ok(fs.existsSync(path.join(DESKTOP_ROOT, "src-tauri", icon)));
});

test("parsers read defines, GUID constants, retired names and the association name", () => {
  assert.deepEqual(readHookDefines('!define A "x"\n; !define B "y"\n!define C "{1-2}"'), {
    A: "x",
    C: "{1-2}",
  });
  const rust = "pub const CLSID_X: GUID = GUID::from_u128(0x799dd6f3_0f7f_487d_9bb3_bedde4a5e3e2);";
  assert.deepEqual(readRustClsids(rust), { CLSID_X: "{799DD6F3-0F7F-487D-9BB3-BEDDE4A5E3E2}" });
  const leftover = 'pub const RETIRED_DLL_NAMES: [&str; 2] = [\n    "a.old",\n    "a.old2",\n];';
  assert.deepEqual(readRetiredNames(leftover), ["a.old", "a.old2"]);
  const conf = {
    bundle: {
      fileAssociations: [
        { ext: ["seplugin"], name: "P" },
        { ext: ["sdt"], name: "T" },
      ],
    },
  };
  assert.equal(sdtAssociationName(conf), "T");
  assert.equal(sdtAssociationName({}), null);
});

const packageVersion = () =>
  JSON.parse(fs.readFileSync(path.join(DESKTOP_ROOT, "package.json"), "utf-8")).version;

test("the repository's hooks, crate, host cleanup and tauri.conf.json agree", () => {
  const version = packageVersion();
  assert.deepEqual(consistencyIssues({ ...readSources(DESKTOP_ROOT), version }), []);
});

function renameSdtAssociation(text, name) {
  const conf = JSON.parse(text);
  const sdt = conf.bundle.fileAssociations.find((item) => item.ext.includes("sdt"));
  sdt.name = name;
  return JSON.stringify(conf);
}

test("drift in any identifier is reported", () => {
  const real = { ...readSources(DESKTOP_ROOT), version: packageVersion() };
  const cases = [
    { hooks: real.hooks.replace("{799DD6F3", "{799DD6F4") },
    { constants: real.constants.replace("0x197c930b", "0x197c930c") },
    { manifest: real.manifest.replace('name = "stabledge_theme_shell"', 'name = "theme_shell"') },
    { leftover: real.leftover.replace("dll.old2", "dll.bak") },
    { tauriConf: renameSdtAssociation(real.tauriConf, "StablEdge.Theme") },
    { version: "9.9.9" },
  ];
  for (const change of cases) {
    const issues = consistencyIssues({ ...real, ...change });
    assert.equal(issues.length, 1, `${JSON.stringify(Object.keys(change))}: ${issues.join("; ")}`);
  }
});
