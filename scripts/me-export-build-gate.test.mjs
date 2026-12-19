import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";

import {
  MACOS_DEP_FILES,
  STEPS,
  linkDeps,
  parseArgs,
  unlinkDeps,
} from "./me-export-build-gate.mjs";

test("parseArgs 默认跑四项，--only 只认已知项", () => {
  const opts = parseArgs(["out", "--deps-from", "repo"]);
  assert.deepEqual(opts.only, [...STEPS]);
  assert.equal(opts.depsFrom, "repo");
  assert.deepEqual(parseArgs(["out", "--only", "tsc,cargo"]).only, ["tsc", "cargo"]);
  assert.throws(() => parseArgs(["out", "--only", "lint"]), /未知检查项/);
  assert.throws(() => parseArgs([]), /缺少导出树目录/);
});

test("parseArgs：build 只在点名时跑，要干净环境，不能和 --deps-from 同用", () => {
  assert.ok(!parseArgs(["out"]).only.includes("build"));
  const opts = parseArgs(["out", "--only", "build", "--resources-from", "repo"]);
  assert.deepEqual(opts.only, ["build"]);
  assert.equal(opts.resourcesFrom, "repo");
  assert.throws(() => parseArgs(["out", "--only", "build", "--deps-from", "repo"]), /干净环境/);
});

test("linkDeps 只补缺的目录，unlinkDeps 只拆链接、不动源", () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "me-build-gate-"));
  try {
    const repo = path.join(tmp, "repo");
    const out = path.join(tmp, "out");
    fs.mkdirSync(path.join(repo, "node_modules", "pkg"), { recursive: true });
    fs.writeFileSync(path.join(repo, "node_modules", "pkg", "index.js"), "x");
    fs.mkdirSync(path.join(repo, "src-tauri", "resources", "runtime"), { recursive: true });
    fs.mkdirSync(path.join(repo, "src-tauri", "binaries"), { recursive: true });
    fs.writeFileSync(path.join(repo, "src-tauri", "binaries", "tool.exe"), "bin");
    // 导出树里已有的资源目录不覆盖
    fs.mkdirSync(path.join(out, "src-tauri", "resources", "me-data"), { recursive: true });
    fs.mkdirSync(path.join(repo, "src-tauri", "resources", "me-data"), { recursive: true });

    const made = linkDeps(out, repo, "win32");
    assert.deepEqual(made.sort(), [
      "node_modules",
      "src-tauri/binaries/tool.exe",
      "src-tauri/resources/runtime",
    ]);
    assert.ok(fs.existsSync(path.join(out, "node_modules", "pkg", "index.js")));

    unlinkDeps(out, made);
    assert.equal(fs.existsSync(path.join(out, "node_modules")), false);
    assert.equal(fs.existsSync(path.join(out, "src-tauri", "resources", "runtime")), false);
    assert.equal(fs.existsSync(path.join(out, "src-tauri", "binaries")), false);
    assert.ok(fs.existsSync(path.join(out, "src-tauri", "resources", "me-data")));
    assert.ok(fs.existsSync(path.join(repo, "node_modules", "pkg", "index.js")));
    assert.ok(fs.existsSync(path.join(repo, "src-tauri", "binaries", "tool.exe")));
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test("macOS：只在 darwin 上拷 pc-host，拆掉时连空目录一起删，原有文件不动（§98）", () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "me-build-gate-mac-"));
  try {
    const repo = path.join(tmp, "repo");
    const out = path.join(tmp, "out");
    for (const rel of MACOS_DEP_FILES) {
      fs.mkdirSync(path.dirname(path.join(repo, rel)), { recursive: true });
      fs.writeFileSync(path.join(repo, rel), "macho");
    }
    // 导出树里已有的同目录文件（macos 套件的 main.mjs）拆完还在；macos12 套件只有 plugin.json
    const keep = "plugin/com.stabledge.pc-control.macos/payload/worker/main.mjs";
    const keep12 = "plugin/com.stabledge.pc-control.macos12/plugin.json";
    for (const rel of [keep, keep12]) {
      fs.mkdirSync(path.dirname(path.join(out, rel)), { recursive: true });
      fs.writeFileSync(path.join(out, rel), "x");
    }

    assert.deepEqual(linkDeps(out, repo, "win32"), []);
    const made = linkDeps(out, repo, "darwin");
    assert.deepEqual(made, [...MACOS_DEP_FILES]);
    for (const rel of MACOS_DEP_FILES) assert.ok(fs.existsSync(path.join(out, rel)));

    unlinkDeps(out, made);
    for (const rel of MACOS_DEP_FILES) assert.equal(fs.existsSync(path.join(out, rel)), false);
    assert.ok(fs.existsSync(path.join(out, keep)));
    assert.ok(fs.existsSync(path.join(out, keep12)));
    assert.equal(
      fs.existsSync(path.join(out, "plugin/com.stabledge.pc-control.macos12/payload")),
      false,
    );
    for (const rel of MACOS_DEP_FILES) assert.ok(fs.existsSync(path.join(repo, rel)));
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});
