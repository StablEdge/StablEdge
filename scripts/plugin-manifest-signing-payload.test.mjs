import assert from "node:assert/strict";
import { createPublicKey, verify } from "node:crypto";
import { readFile, readdir } from "node:fs/promises";
import { dirname, relative, resolve } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

import { manifestSigningPayload } from "./plugin-manifest-signing-payload.mjs";
import {
  UI_SIGNING_FIXTURE_DIR,
  UI_SIGNING_FIXTURES,
  UI_SIGNING_PUBLIC_KEY_FILE,
} from "./plugin-ui-signing-fixtures.mjs";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
// raw ed25519 公钥 → SPKI DER 的固定前缀（RFC 8410）。
const ED25519_SPKI_PREFIX = Buffer.from("302a300506032b6570032100", "hex");

/** 至少这些清单必须带官方签名；防止扫描结果为空时测试空转通过。 */
const REQUIRED_SIGNED_MANIFESTS = [
  "plugin/examples/idea-board/plugin.json",
  "plugin/examples/task-board/plugin.json",
  "plugin/examples/workspace-example/plugin.json",
  "plugin/examples/worker-ocr/plugin.json",
  // 11-23 三个示例升 v3 前原样冻结的 v2 包，保住 legacy 字段顺序的签名字节覆盖。
  "plugin/test-fixtures/legacy-v2/idea-board/plugin.json",
  "plugin/test-fixtures/legacy-v2/task-board/plugin.json",
  "plugin/test-fixtures/legacy-v2/workspace-example/plugin.json",
];

/** `plugin/` 下所有带 signature 的清单（未签名的源码插件不验签）。 */
async function signedManifests() {
  const found = [];
  async function walk(directory) {
    for (const entry of await readdir(directory, { withFileTypes: true })) {
      if (entry.name === "node_modules" || entry.name === "payload") continue;
      const path = resolve(directory, entry.name);
      if (entry.isDirectory()) await walk(path);
      else if (entry.isFile() && entry.name === "plugin.json") {
        const manifest = JSON.parse(await readFile(path, "utf8"));
        if (manifest.signature) found.push(relative(root, path).replaceAll("\\", "/"));
      }
    }
  }
  await walk(resolve(root, "plugin"));
  found.sort();
  for (const required of REQUIRED_SIGNED_MANIFESTS) {
    assert.ok(found.includes(required), `${required} 应带官方签名`);
  }
  return found;
}

const SIGNED_MANIFESTS = await signedManifests();

function publicKeyFromRaw(raw) {
  return createPublicKey({
    key: Buffer.concat([ED25519_SPKI_PREFIX, raw]),
    format: "der",
    type: "spki",
  });
}

async function officialPublisherKey() {
  const installer = await readFile(resolve(root, "src-tauri/src/plugin/installer.rs"), "utf8");
  const match = /const OFFICIAL_PUBLISHER_KEY: \[u8; 32\] = \[([\s\S]*?)\];/.exec(installer);
  assert.ok(match, "installer.rs 中找不到 OFFICIAL_PUBLISHER_KEY");
  return publicKeyFromRaw(Buffer.from(match[1].match(/\d+/g).map(Number)));
}

async function readManifest(path) {
  return JSON.parse(await readFile(path, "utf8"));
}

function verifies(manifest, key) {
  return verify(
    null,
    manifestSigningPayload(manifest),
    key,
    Buffer.from(manifest.signature, "base64"),
  );
}

test("搬迁后的载荷函数对现有已签名清单逐字节不变（官方公钥验签通过）", async () => {
  const key = await officialPublisherKey();
  for (const relative of SIGNED_MANIFESTS) {
    const manifest = await readManifest(resolve(root, relative));
    assert.equal("ui" in manifest, false, `${relative} 不应声明 ui`);
    assert.ok(verifies(manifest, key), `${relative} 签名载荷与原签名不一致`);
  }
});

test("官方签名清单同时覆盖 v2（legacy 字段顺序）与 v3", async () => {
  const versions = new Set();
  for (const relative of SIGNED_MANIFESTS) {
    versions.add((await readManifest(resolve(root, relative))).schema_version);
  }
  assert.ok(versions.has(2), "至少要有一份 v2 官方签名清单");
  assert.ok(versions.has(3), "至少要有一份 v3 官方签名清单");
});

test("声明 ui 会改变签名字节，旧签名随之失效", async () => {
  const key = await officialPublisherKey();
  for (const relative of SIGNED_MANIFESTS) {
    const manifest = await readManifest(resolve(root, relative));
    const before = manifestSigningPayload(manifest);
    for (const theme of ["host", "none"]) {
      const withUi = { ...manifest, ui: { theme } };
      assert.notDeepEqual(manifestSigningPayload(withUi), before, `${relative} ui.theme=${theme}`);
      assert.equal(verifies(withUi, key), false, `${relative} 加 ui 后旧签名不应通过`);
    }
  }
});

test("windows[].launch：缺省与 workspace 签名字节相同，window / panel 改变字节", () => {
  const manifestWith = (launch) => ({
    schema_version: 3,
    plugin_id: "com.example.launch",
    name: "Launch",
    version: "1.0.0",
    contributions: {
      workspaces: [{ id: "main", title: "Main", entrypoint: "payload/ui/index.html" }],
      windows: [
        {
          id: "float",
          title: "Float",
          workspace: "main",
          size: { width: 320, height: 200 },
          ...(launch === undefined ? {} : { launch }),
        },
      ],
    },
    files: {},
  });
  const absent = manifestSigningPayload(manifestWith(undefined));
  assert.equal(absent.includes(Buffer.from('"launch"')), false, "缺省 launch 不进签名字节");
  assert.deepEqual(manifestSigningPayload(manifestWith("workspace")), absent);
  const window = manifestSigningPayload(manifestWith("window"));
  assert.notDeepEqual(window, absent);
  assert.ok(window.includes(Buffer.from('"launch":"window"')));
  const panel = manifestSigningPayload(manifestWith("panel"));
  assert.notDeepEqual(panel, absent);
  assert.notDeepEqual(panel, window);
  assert.ok(panel.includes(Buffer.from('"launch":"panel"')));
});

test("带 ui 的 v2 / v3 夹具可用测试公钥验签，篡改 ui 后失败", async () => {
  const hex = (
    await readFile(resolve(UI_SIGNING_FIXTURE_DIR, UI_SIGNING_PUBLIC_KEY_FILE), "utf8")
  ).trim();
  const key = publicKeyFromRaw(Buffer.from(hex, "hex"));
  const versions = new Set();
  for (const fixture of UI_SIGNING_FIXTURES) {
    const manifest = await readManifest(resolve(UI_SIGNING_FIXTURE_DIR, fixture.file));
    versions.add(manifest.schema_version);
    assert.deepEqual(manifest.ui, fixture.ui);
    assert.ok(verifies(manifest, key), `${fixture.file} 应验签通过`);
    const flipped = fixture.ui.theme === "host" ? "none" : "host";
    assert.equal(verifies({ ...manifest, ui: { theme: flipped } }, key), false);
  }
  assert.deepEqual([...versions].sort(), [2, 3]);
});
