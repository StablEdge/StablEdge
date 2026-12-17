import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";

import {
  cacheRoot,
  downloadPath,
  isLeftoverOf,
  isVersionDirName,
  lockPath,
  partialDir,
  removeLeftovers,
  removeOtherVersions,
} from "../lib/paths.mjs";
import { runtimeExe } from "../lib/install.mjs";
import { resolveTarget } from "../lib/platform.mjs";

const TEAM_DIRS = { win32: "StablEdge", linux: "stabledge" };
const ME_DIRS = { win32: "StablEdge Me", linux: "stabledge-me" };

test("windows cache lives under LOCALAPPDATA, not APPDATA", () => {
  const env = {
    LOCALAPPDATA: "C:\\Users\\me\\AppData\\Local",
    APPDATA: "C:\\Users\\me\\AppData\\Roaming",
  };
  const homedir = "C:\\Users\\me";
  const root = cacheRoot({ platform: "win32", env, homedir, cacheDir: TEAM_DIRS });
  assert.equal(root, "C:\\Users\\me\\AppData\\Local\\StablEdge\\npm-runtime");
  assert.equal(root.startsWith(env.APPDATA), false);
  assert.equal(
    cacheRoot({ platform: "win32", env, homedir, cacheDir: ME_DIRS }),
    "C:\\Users\\me\\AppData\\Local\\StablEdge Me\\npm-runtime",
  );
});

test("windows without LOCALAPPDATA reports a clear error", () => {
  assert.throws(
    () => cacheRoot({ platform: "win32", env: {}, homedir: "C:\\Users\\me", cacheDir: TEAM_DIRS }),
    (error) => error.key === "cacheRootUnavailable" && error.params.variable === "LOCALAPPDATA",
  );
});

test("linux cache honours an absolute XDG_CACHE_HOME, else ~/.cache", () => {
  const home = "/home/me";
  const linux = (env, cacheDir = TEAM_DIRS) =>
    cacheRoot({ platform: "linux", env, homedir: home, cacheDir });
  assert.equal(linux({ XDG_CACHE_HOME: "/var/cache/me" }), "/var/cache/me/stabledge/npm-runtime");
  assert.equal(linux({}), "/home/me/.cache/stabledge/npm-runtime");
  assert.equal(linux({ XDG_CACHE_HOME: "relative/dir" }), "/home/me/.cache/stabledge/npm-runtime");
  assert.equal(linux({}, ME_DIRS), "/home/me/.cache/stabledge-me/npm-runtime");
});

test("per-version names", () => {
  const root = path.join("cache", "root");
  assert.equal(lockPath(root, "0.4.6"), path.join(root, "0.4.6.lock"));
  assert.equal(partialDir(root, "0.4.6", "ab12"), path.join(root, "0.4.6.partial-ab12"));
  assert.equal(downloadPath(root, "0.4.6", "ab12"), path.join(root, "0.4.6.download-ab12.zip"));
  const { target } = resolveTarget("win32", "x64");
  assert.equal(
    runtimeExe(root, "0.4.6", target, "stabledge-tui"),
    path.join(root, "0.4.6", "stabledge-tui-0.4.6-windows-x64", "stabledge-tui.exe"),
  );
  assert.equal(
    runtimeExe(root, "0.4.7", target, "stabledge-me-tui"),
    path.join(root, "0.4.7", "stabledge-me-tui-0.4.7-windows-x64", "stabledge-tui.exe"),
  );
});

test("version directory names", () => {
  for (const name of ["0.4.6", "10.20.30", "0.5.0-beta.1"])
    assert.equal(isVersionDirName(name), true, name);
  for (const name of ["0.4", "v0.4.6", "0.4.6.lock", "0.4.6.partial-ab", "notes", "0.4.6 "]) {
    assert.equal(isVersionDirName(name), false, name);
  }
  assert.equal(isLeftoverOf("0.4.6.partial-ab", "0.4.6"), true);
  assert.equal(isLeftoverOf("0.4.6.download-ab.zip", "0.4.6"), true);
  assert.equal(isLeftoverOf("0.4.5.partial-ab", "0.4.6"), false);
});

test("only other version directories are removed", () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "stabledge-npm-paths-"));
  try {
    for (const name of ["0.4.5", "0.4.6", "0.4.4", "keep-me", "0.4.5.partial-ab"]) {
      fs.mkdirSync(path.join(root, name));
    }
    fs.writeFileSync(path.join(root, "0.4.3"), "a file named like a version");
    fs.writeFileSync(path.join(root, "0.4.6.lock"), "1");
    const removed = removeOtherVersions(root, "0.4.6").sort();
    assert.deepEqual(removed, ["0.4.4", "0.4.5"]);
    const left = fs.readdirSync(root).sort();
    assert.deepEqual(left, ["0.4.3", "0.4.5.partial-ab", "0.4.6", "0.4.6.lock", "keep-me"]);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test("leftovers of the current version are removed, nothing else", () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "stabledge-npm-leftover-"));
  try {
    fs.mkdirSync(path.join(root, "0.4.6.partial-aa"));
    fs.writeFileSync(path.join(root, "0.4.6.download-bb.zip"), "x");
    fs.mkdirSync(path.join(root, "0.4.5.partial-cc"));
    fs.mkdirSync(path.join(root, "0.4.6"));
    removeLeftovers(root, "0.4.6");
    assert.deepEqual(fs.readdirSync(root).sort(), ["0.4.5.partial-cc", "0.4.6"]);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test("missing cache root is not an error for cleanup", () => {
  const missing = path.join(os.tmpdir(), "stabledge-npm-does-not-exist-", String(process.pid));
  assert.deepEqual(removeOtherVersions(missing, "0.4.6"), []);
  removeLeftovers(missing, "0.4.6");
});
