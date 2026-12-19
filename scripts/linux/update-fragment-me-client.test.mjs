import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

import { LINUX_PRODUCT, PRODUCTS } from "./linux-product-table.mjs";
import { PKG_KIND } from "./package-constants.mjs";
import { PLATFORM_KEYS } from "./update-fragment.mjs";

// 只在有 Me 代码的组合上跑（check:me:full）：STATIC_MANIFEST_TARGET 是 Me 客户端的常量，官方线上没有。
// 读不到就判失败，不跳过。片段的键和宿主通道的一致性在 update-fragment.test.mjs（通用组）。
const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "..");
/** Me 客户端认的静态清单平台键；片段的键必须和它逐字一样，否则合成的 latest.json 和客户端对不上。 */
const CLIENT_KEYS_FILE = "src/api/updatePolicyConstants.ts";

/** 从客户端源码里取 STATIC_MANIFEST_TARGET 的某一项（只认 `名字: "值",` 这种写法，认不出就失败）。 */
function clientKey(source, name) {
  const block = source.match(/export const STATIC_MANIFEST_TARGET = \{([^}]*)\}/);
  assert.ok(block, `${CLIENT_KEYS_FILE} 里找不到 STATIC_MANIFEST_TARGET`);
  const entry = block[1].match(new RegExp(`\\b${name}: "([^"]+)",`));
  assert.ok(entry, `STATIC_MANIFEST_TARGET 里找不到 ${name}`);
  return entry[1];
}

// 更新地址以 Me 的 tauri.me.conf.json 为准（维护者 12-17）：Linux 产品表的清单顺序和它逐条一样，
// 不然 Linux 包出包时用产品表覆盖掉的就和 Windows 包不是同一套地址。
test("Linux 产品表的更新清单和 Me 的 tauri.me.conf.json 逐条、同顺序", () => {
  const config = JSON.parse(
    fs.readFileSync(path.join(REPO_ROOT, "src-tauri/tauri.me.conf.json"), "utf8"),
  );
  assert.deepEqual(
    PRODUCTS[LINUX_PRODUCT.ME].updaterManifests.map((manifest) => manifest.endpoint),
    config.plugins.updater.endpoints,
  );
});

test("片段的两个键和 Me 客户端 STATIC_MANIFEST_TARGET 的 Linux 两项逐字一样", () => {
  const source = fs.readFileSync(path.join(REPO_ROOT, CLIENT_KEYS_FILE), "utf8");
  assert.equal(PLATFORM_KEYS[PKG_KIND.DEB], clientKey(source, "LINUX_DEB"));
  assert.equal(PLATFORM_KEYS[PKG_KIND.RPM], clientKey(source, "LINUX_RPM"));
});
