/**
 * 生成「带 ui 字段的已签名清单」夹具，供 Rust `tests_ui_signing.rs` 验证 JS 与 Rust 签名字节一致。
 *
 * 每次运行都临时生成 ed25519 测试密钥对：私钥只在内存里，只写出清单、签名与测试公钥。
 * 不读取、不复制任何真实发布私钥。用法：`node scripts/plugin-ui-signing-fixtures.mjs`。
 */

import { createHash, generateKeyPairSync, sign } from "node:crypto";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import prettier from "prettier";

import { manifestFieldOrder, manifestSigningPayload } from "./plugin-manifest-signing-payload.mjs";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");

export const UI_SIGNING_FIXTURE_DIR = resolve(root, "src-tauri/src/plugin/manifest/fixtures");
export const UI_SIGNING_PUBLIC_KEY_FILE = "ui_signing_test_key.hex";
const ED25519_RAW_KEY_BYTES = 32;
const TEST_PUBLISHER = "StablEdge UI signing fixture";

/** 夹具：基于现有已签名清单，仅追加 `ui`，重签。 */
export const UI_SIGNING_FIXTURES = [
  {
    file: "ui_signing_v2.json",
    // 示例本体 11-23 已升 v3，v2 夹具改从冻结的 legacy v2 包生成。
    base: "plugin/test-fixtures/legacy-v2/workspace-example/plugin.json",
    ui: { theme: "none" },
  },
  {
    file: "ui_signing_v3.json",
    base: "plugin/com.stabledge.qqdocs/plugin.json",
    ui: { theme: "host" },
  },
];

/** 按清单字段顺序重排，写盘格式与打包脚本一致（prettier json）。 */
export async function formatManifest(manifest) {
  const ordered = {};
  for (const field of manifestFieldOrder(manifest)) {
    if (field in manifest) ordered[field] = manifest[field];
  }
  return prettier.format(JSON.stringify(ordered), { parser: "json" });
}

async function main() {
  const { privateKey, publicKey } = generateKeyPairSync("ed25519");
  const rawPublicKey = publicKey
    .export({ type: "spki", format: "der" })
    .subarray(-ED25519_RAW_KEY_BYTES);
  await mkdir(UI_SIGNING_FIXTURE_DIR, { recursive: true });
  for (const fixture of UI_SIGNING_FIXTURES) {
    const manifest = JSON.parse(await readFile(resolve(root, fixture.base), "utf8"));
    manifest.ui = fixture.ui;
    manifest.publisher = TEST_PUBLISHER;
    if (manifest.schema_version === 3) {
      manifest.publisher_key_id = createHash("sha256").update(rawPublicKey).digest("hex");
    }
    manifest.signature = sign(null, manifestSigningPayload(manifest), privateKey).toString(
      "base64",
    );
    await writeFile(resolve(UI_SIGNING_FIXTURE_DIR, fixture.file), await formatManifest(manifest));
  }
  await writeFile(
    resolve(UI_SIGNING_FIXTURE_DIR, UI_SIGNING_PUBLIC_KEY_FILE),
    `${rawPublicKey.toString("hex")}\n`,
  );
  console.log(`UI signing fixtures written to ${UI_SIGNING_FIXTURE_DIR}`);
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  await main();
}
