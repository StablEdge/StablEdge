import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";

import {
  ESBUILD_EXE,
  SKILL_RUNTIME_SOURCE,
  TSX_ENTRY,
  checkSkillRuntimeInstalled,
  checkSkillRuntimeSource,
  installedSkillRuntimeFiles,
  packageDirOf,
  readLockPackages,
  skillRuntimeIssues,
} from "./check-bundle-skill-runtime.mjs";
import { repo } from "./uninstall-purge-nsis.mjs";

const LOCK = Object.freeze({
  "": { dependencies: { tsx: "4.21.0" } },
  "node_modules/tsx": { version: "4.21.0" },
  "node_modules/esbuild": { version: "0.27.7" },
  "node_modules/@esbuild/win32-x64": { version: "0.27.7", optional: true },
});
const WIN_EXE = `node_modules/@esbuild/win32-x64/${ESBUILD_EXE}`;
const GOOD = [
  TSX_ENTRY,
  "node_modules/tsx/package.json",
  "node_modules/esbuild/package.json",
  "node_modules/esbuild/bin/esbuild",
  "node_modules/@esbuild/win32-x64/package.json",
  WIN_EXE,
  "node_modules/.package-lock.json",
  "node_modules/.bin/tsx.cmd",
];
const VERSIONS = {
  "node_modules/tsx/package.json": "4.21.0",
  "node_modules/esbuild/package.json": "0.27.7",
  "node_modules/@esbuild/win32-x64/package.json": "0.27.7",
};
const files = (rels) => rels.map((rel) => ({ rel, source: rel }));
const issuesOf = (rels, versions = VERSIONS, windows = true) =>
  skillRuntimeIssues(files(rels), LOCK, { readVersion: (source) => versions[source], windows });

test("package directories follow npm's nested layout", () => {
  assert.equal(packageDirOf("node_modules/tsx/dist/cli.mjs"), "node_modules/tsx");
  assert.equal(
    packageDirOf("node_modules/@esbuild/win32-x64/esbuild.exe"),
    "node_modules/@esbuild/win32-x64",
  );
  assert.equal(
    packageDirOf("node_modules/tsx/node_modules/@esbuild/win32-x64/esbuild.exe"),
    "node_modules/tsx/node_modules/@esbuild/win32-x64",
  );
  assert.equal(packageDirOf("node_modules/.package-lock.json"), null);
  assert.equal(packageDirOf("node_modules/.bin/tsx.cmd"), null);
  assert.equal(packageDirOf("README.md"), null);
});

test("a flat runtime that matches the lock passes", () => {
  assert.deepEqual(issuesOf(GOOD), []);
});

test("the old layout with tsx's nested esbuild is reported twice over", () => {
  const nested = "node_modules/tsx/node_modules/@esbuild/win32-x64";
  const issues = issuesOf([...GOOD, `${nested}/package.json`, `${nested}/${ESBUILD_EXE}`]);
  assert.equal(issues.length, 2, issues.join("\n"));
  assert.match(issues[0], new RegExp(nested));
  assert.match(issues[1], /2 份/);
});

test("vite's esbuild replacing the pinned one is caught by version", () => {
  const issues = issuesOf(GOOD, {
    ...VERSIONS,
    "node_modules/@esbuild/win32-x64/package.json": "0.25.12",
  });
  assert.deepEqual(issues, [
    "skill-runtime 的 node_modules/@esbuild/win32-x64 版本 0.25.12 与 lock 的 0.27.7 不一致",
  ]);
});

test("a missing esbuild.exe or tsx entry is reported; non-Windows skips the exe count", () => {
  const noExe = GOOD.filter((rel) => rel !== WIN_EXE);
  assert.match(issuesOf(noExe).join("\n"), /实际 0 份/);
  assert.deepEqual(issuesOf(noExe, VERSIONS, false), []);
  assert.match(issuesOf(GOOD.filter((rel) => rel !== TSX_ENTRY)).join("\n"), /缺 tsx 入口/);
});

test("installed files are picked from the installer manifest by destination", () => {
  const picked = installedSkillRuntimeFiles([
    { dest: "agent-desktop.exe", source: "C:\\b\\agent-desktop.exe" },
    { dest: "skill-runtime\\node_modules\\tsx\\dist\\cli.mjs", source: "C:\\s\\cli.mjs" },
    { dest: "office-worker\\node_modules\\jszip\\package.json", source: "C:\\o\\package.json" },
  ]);
  assert.deepEqual(picked, [{ rel: TSX_ENTRY, source: "C:\\s\\cli.mjs" }]);
});

function withTree(build) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "skill-runtime-"));
  try {
    const src = path.join(root, SKILL_RUNTIME_SOURCE);
    fs.mkdirSync(src, { recursive: true });
    fs.copyFileSync(
      path.join(repo, SKILL_RUNTIME_SOURCE, "package-lock.json"),
      path.join(src, "package-lock.json"),
    );
    return build(root, src);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
}

function write(base, rel, text = "") {
  fs.mkdirSync(path.dirname(path.join(base, rel)), { recursive: true });
  fs.writeFileSync(path.join(base, rel), text);
}

function writeGood(src, lock) {
  for (const rel of GOOD) {
    const dir = packageDirOf(rel);
    write(
      src,
      rel,
      rel.endsWith("/package.json") ? JSON.stringify({ version: lock[dir].version }) : "x",
    );
  }
}

test("--pre points at the install script when the runtime was not pre-installed", () => {
  withTree((root) => {
    const { issues } = checkSkillRuntimeSource(root);
    assert.match(issues.join("\n"), /npm run skill-runtime:install/);
  });
});

test("--pre and --post read the real lock and the real files", () => {
  withTree((root, src) => {
    const lock = readLockPackages(root);
    writeGood(src, lock);
    assert.deepEqual(checkSkillRuntimeSource(root).issues, []);
    const nsi = [
      `!define MAINBINARYSRCPATH "${path.join(root, "agent-desktop.exe")}"`,
      'File "${MAINBINARYSRCPATH}"',
      ...GOOD.map(
        (rel) =>
          `File /a "/oname=skill-runtime\\${rel.replaceAll("/", "\\")}" "${path.join(src, rel)}"`,
      ),
    ];
    const nsiPath = path.join(root, "installer.nsi");
    fs.writeFileSync(nsiPath, nsi.join("\r\n"));
    assert.deepEqual(checkSkillRuntimeInstalled(nsiPath, root).issues, []);
    const extra = `node_modules/tsx/node_modules/esbuild/${ESBUILD_EXE}`;
    write(src, extra, "x");
    fs.appendFileSync(
      nsiPath,
      `\r\nFile /a "/oname=skill-runtime\\${extra.replaceAll("/", "\\")}" "${path.join(src, extra)}"`,
    );
    assert.equal(checkSkillRuntimeSource(root).issues.length, 2);
    assert.equal(checkSkillRuntimeInstalled(nsiPath, root).issues.length, 2);
  });
});
