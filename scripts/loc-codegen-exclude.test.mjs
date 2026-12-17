/**
 * Q401：行数基线排除 codegen 产物的单测。真实产物路径从生成器自己的清单派生
 * （protocol/registry.json、THEME_OUTPUT、check:codegen:* 的文件参数、encrypt-servers 的 Rust 源站清单），
 * 生成器改头时这里会失败。
 */
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

import {
  CODEGEN_HEADER_APP_PROTOCOL,
  CODEGEN_HEADER_MARKERS,
  isCodegenArtifact,
} from "./loc-codegen-exclude.mjs";
import { REGISTERED_ORIGINS_RS_REL } from "./check-registered-origins.mjs";
import { THEME_OUTPUT } from "./plugin-theme-codegen.mjs";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const read = (rel) => fs.readFileSync(path.join(ROOT, rel), "utf-8");

/** `check:codegen:*` 脚本里登记的生成文件参数（第一个参数是 npm 生成器脚本名）。 */
function checkGeneratedScriptOutputs() {
  const scripts = JSON.parse(read("package.json")).scripts;
  const out = [];
  for (const [name, command] of Object.entries(scripts)) {
    if (!name.startsWith("check:codegen:")) continue;
    const match = /check-generated-files\.mjs\s+\S+\s+(.+)$/.exec(command);
    if (match) out.push(...match[1].trim().split(/\s+/));
  }
  return out;
}

function appProtocolOutputs() {
  const registry = JSON.parse(read("protocol/registry.json"));
  return registry.contracts.flatMap((c) => Object.values(c.outputs));
}

const LOC_SCANNED_EXT = /\.(ts|tsx|js|jsx|rs|py|mjs)$/;
const CODEGEN_OUTPUTS = [
  ...new Set([
    ...checkGeneratedScriptOutputs(),
    ...appProtocolOutputs(),
    ...Object.values(THEME_OUTPUT),
    REGISTERED_ORIGINS_RS_REL,
  ]),
].filter((rel) => LOC_SCANNED_EXT.test(rel) && fs.existsSync(path.join(ROOT, rel)));

test("生成器清单派生出的全部 codegen 产物都被识别", () => {
  assert.ok(CODEGEN_OUTPUTS.length >= 30, `产物清单过少：${CODEGEN_OUTPUTS.length}`);
  for (const rel of [
    "src/generated/commands.ts",
    "src/generated/sidecar.ts",
    "src/generated/ipc_constants.ts",
    "python/app/ipc/generated_constants.py",
    "src-tauri/src/plugin/generated_worker_protocol.rs",
    "src-tauri/src/channel/generated_inbound.rs",
    REGISTERED_ORIGINS_RS_REL,
  ]) {
    assert.ok(CODEGEN_OUTPUTS.includes(rel), `清单缺少 ${rel}`);
  }
  for (const rel of CODEGEN_OUTPUTS) {
    assert.equal(isCodegenArtifact(read(rel)), true, `${rel} 未被识别为 codegen 产物`);
    assert.equal(
      isCodegenArtifact(fs.readFileSync(path.join(ROOT, rel))),
      true,
      `${rel}（Buffer）`,
    );
  }
});

test("同目录手写文件与生成器源码仍计入行数检查", () => {
  for (const rel of [
    "src-tauri/src/plugin/installer.rs",
    "src-tauri/src/plugin/manager.rs",
    "src-tauri/src/channel/provider_state.rs",
    "src-tauri/src/ipc/constants.rs",
    "src-tauri/src/codegen.rs",
    "src-tauri/src/codegen_ipc.rs",
    "src-tauri/src/credentials/origin_allowlist.rs",
    "src/platform/commands.ts",
    "src/components/fileIcons/fileIcons.generated.ts",
    "python/app/ipc/constants.py",
  ]) {
    assert.equal(isCodegenArtifact(read(rel)), false, `${rel} 被误判为 codegen 产物`);
  }
});

test("没有头标记的文件不被排除", () => {
  assert.equal(isCodegenArtifact(""), false);
  assert.equal(isCodegenArtifact("//! 手写模块\nfn main() {}\n"), false);
  assert.equal(isCodegenArtifact(Buffer.from("# plain python\n", "utf-8")), false);
});

test("标记只在中间行出现不算", () => {
  for (const marker of CODEGEN_HEADER_MARKERS) {
    assert.equal(isCodegenArtifact(`// 手写\n// ${marker}\n`), false, marker);
    assert.equal(isCodegenArtifact(`fn f() {}\r\nconst S: &str = "${marker}";\r\n`), false);
  }
});

test("首行标记兼容 BOM、CRLF 与不同注释前缀", () => {
  const marker = CODEGEN_HEADER_APP_PROTOCOL;
  assert.equal(isCodegenArtifact(`\uFEFF//! ${marker}\r\nuse x;\r\n`), true);
  assert.equal(isCodegenArtifact(`"""${marker}"""\n`), true);
  assert.equal(isCodegenArtifact(Buffer.from(`// @generated ${marker}`, "utf-8")), true);
});
