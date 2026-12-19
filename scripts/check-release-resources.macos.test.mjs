// mac 分支（保护清单 §55）：check-release-resources 在 darwin 上按「主配置 + tauri.macos.conf.json 合并后」查许可文件。
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";

import {
  BUNDLED_LICENSE_RULES,
  MACOS_BUNDLED_LICENSE_RULES,
  MACOS_RIPGREP_RESOURCE_DIR,
  RIPGREP_LICENSE_FILES,
  RIPGREP_RESOURCE_DIR,
  TAURI_MACOS_CONFIG_FILE_NAME,
  mergeTauriConfig,
  runReleaseResourcesCheck,
} from "./check-release-resources.mjs";

/** 最小 office-worker 夹具：让主配置的覆盖检查通过，用例只看许可文件。 */
const WORKER_FILES = {
  "office-worker/worker.mjs": "export const w = 1;\n",
  "office-worker/node_modules/jszip/index.js": "module.exports = {};\n",
};
const MAIN_RESOURCES = {
  "../office-worker/node_modules/": "office-worker/node_modules/",
  "../office-worker/worker.mjs": "office-worker/worker.mjs",
  "resources/ripgrep/": "ripgrep/",
};
/** 和仓库里 tauri.macos.conf.json 的写法一致：去掉 Windows 目录，改映射 mac 目录。 */
const MAC_OVERLAY = { "resources/ripgrep/": null, "resources/ripgrep-macos/": "ripgrep/" };

const files = (dir, names) => Object.fromEntries(names.map((n) => [`${dir}/${n}`, "x\n"]));
const WIN_RG = files(RIPGREP_RESOURCE_DIR, ["rg.exe", ...RIPGREP_LICENSE_FILES]);

function run({ overlay = MAC_OVERLAY, extraFiles = {}, platform = "darwin", winRg = WIN_RG } = {}) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "release-resources-mac-"));
  try {
    for (const [rel, content] of Object.entries({ ...WORKER_FILES, ...winRg, ...extraFiles })) {
      fs.mkdirSync(path.dirname(path.join(root, rel)), { recursive: true });
      fs.writeFileSync(path.join(root, rel), content);
    }
    const write = (name, resources) =>
      fs.writeFileSync(
        path.join(root, "src-tauri", name),
        JSON.stringify({ bundle: { resources } }),
      );
    write("tauri.conf.json", MAIN_RESOURCES);
    if (overlay !== undefined) write(TAURI_MACOS_CONFIG_FILE_NAME, overlay);
    // platform 为 null 时不传，走 runReleaseResourcesCheck 的缺省值（domode 用例的调用方式）。
    const r = runReleaseResourcesCheck(
      platform === null ? { desktopRoot: root } : { desktopRoot: root, platform },
    );
    return { ...r, text: r.lines.join("\n") };
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
}

test("macOS 规则：ripgrep-macos 要求与 Windows ripgrep 同一组许可文件（含 PCRE2）", () => {
  assert.deepEqual(
    MACOS_BUNDLED_LICENSE_RULES.map((r) => [r.dir, [...r.files]]),
    [[MACOS_RIPGREP_RESOURCE_DIR, ["COPYING", "LICENSE-MIT", "UNLICENSE", "LICENCE-PCRE2"]]],
  );
  // domode 的规则表不被 mac 规则污染。
  assert.ok(BUNDLED_LICENSE_RULES.every((r) => r.dir !== MACOS_RIPGREP_RESOURCE_DIR));
});

test("mergeTauriConfig 按 JSON merge patch：null 删键、对象递归、其它替换", () => {
  const merged = mergeTauriConfig(
    { bundle: { resources: { a: "a/", b: "b/" }, targets: ["msi"] }, x: 1 },
    { bundle: { resources: { a: null, c: "c/" }, targets: ["app"] } },
  );
  assert.deepEqual(merged, { bundle: { resources: { b: "b/", c: "c/" }, targets: ["app"] }, x: 1 });
});

test("darwin：ripgrep-macos 许可齐全通过", () => {
  const r = run({
    extraFiles: files(MACOS_RIPGREP_RESOURCE_DIR, ["rg", ...RIPGREP_LICENSE_FILES]),
  });
  assert.equal(r.exitCode, 0, r.text);
});

test("darwin：ripgrep-macos 只有 rg 与 LICENSE-MIT 被拦，报出缺的三份", () => {
  const r = run({ extraFiles: files(MACOS_RIPGREP_RESOURCE_DIR, ["rg", "LICENSE-MIT"]) });
  assert.equal(r.exitCode, 1, r.text);
  assert.match(r.text, /macOS 合并后/);
  for (const name of ["COPYING", "UNLICENSE", "LICENCE-PCRE2"]) {
    assert.ok(r.text.includes(`${MACOS_RIPGREP_RESOURCE_DIR}/${name}`), r.text);
  }
  assert.ok(!r.text.includes(`${MACOS_RIPGREP_RESOURCE_DIR}/LICENSE-MIT`), r.text);
});

test("win32（及不传 platform）：同一夹具不查 ripgrep-macos，结果与原来一致", () => {
  const extraFiles = files(MACOS_RIPGREP_RESOURCE_DIR, ["rg", "LICENSE-MIT"]);
  assert.equal(run({ extraFiles, platform: "win32" }).exitCode, 0);
  assert.equal(run({ extraFiles, platform: null }).exitCode, 0);
  // 对照：同一夹具在 darwin 上被拦。
  assert.equal(run({ extraFiles }).exitCode, 1);
});

test("darwin：没有 tauri.macos.conf.json 时只做原有检查", () => {
  const r = run({ overlay: undefined });
  assert.equal(r.exitCode, 0, r.text);
});

test("darwin：覆盖配置去掉了 Windows ripgrep 时不再要求 Windows 目录的许可文件进 mac 包", () => {
  // Windows 目录缺 PCRE2 许可，但 mac 合并后已不带它；主配置的逐份检查仍照原样报 Windows 目录。
  const winRg = files(RIPGREP_RESOURCE_DIR, ["rg.exe", "COPYING", "LICENSE-MIT", "UNLICENSE"]);
  const extraFiles = files(MACOS_RIPGREP_RESOURCE_DIR, ["rg", ...RIPGREP_LICENSE_FILES]);
  const r = run({ winRg, extraFiles });
  assert.equal(r.exitCode, 1, r.text);
  assert.match(r.text, /src-tauri\/tauri\.conf\.json 带了 ripgrep 却没带/);
  assert.ok(!r.text.includes("macOS 合并后"), r.text);
});

test("仓库当前配置在 darwin 上通过（mac 包实际带的 ripgrep-macos 许可齐全）", () => {
  const r = runReleaseResourcesCheck({ platform: "darwin" });
  assert.equal(r.exitCode, 0, r.lines.join("\n"));
  const dir = path.resolve(import.meta.dirname, "..", MACOS_RIPGREP_RESOURCE_DIR);
  for (const name of RIPGREP_LICENSE_FILES) assert.ok(fs.existsSync(path.join(dir, name)), name);
});
