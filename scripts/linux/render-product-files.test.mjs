import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

import { LINUX_PRODUCT, linuxProduct } from "./linux-product.mjs";
import {
  RENDERED_PRODUCTS,
  officialLeftovers,
  renderPlan,
  renderProductText,
} from "./render-product-files.mjs";

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "..");
const ME = linuxProduct(LINUX_PRODUCT.ME);
const readRepo = (relative) => fs.readFileSync(path.join(REPO_ROOT, relative), "utf8");

test("只渲染官方版以外的形态", () => {
  assert.deepEqual(
    RENDERED_PRODUCTS.map((product) => product.product),
    [LINUX_PRODUCT.ME],
  );
});

test("换包名只换完整的名字，polkit 前缀和显示名各换各的", () => {
  const cases = [
    [
      "/usr/share/stabledge/apparmor/stabledge-sandbox",
      "/usr/share/stabledge-me/apparmor/stabledge-me-sandbox",
    ],
    ["NAME=stabledge-sandbox", "NAME=stabledge-me-sandbox"],
    ['warn() { echo "stabledge: $*"; }', 'warn() { echo "stabledge-me: $*"; }'],
    ["com.stabledge.update.install", "com.stabledge.me.update.install"],
    ["com.stabledge.pc-control", "com.stabledge.pc-control"],
    ["Name=StablEdge", "Name=StablEdge Me"],
    ["StablEdgeLauncher", "StablEdgeLauncher"],
    ["stabledged", "stabledged"],
  ];
  for (const [from, to] of cases) assert.equal(renderProductText(from, ME), to, from);
});

test("渲染结果里留着官方的路径或名字就报出来", () => {
  assert.deepEqual(officialLeftovers("ROOT=/usr/lib/stabledge-me\nNAME=stabledge-me-sandbox"), []);
  assert.ok(officialLeftovers("ROOT=/usr/lib/stabledge\n").includes("/usr/lib/stabledge"));
  assert.ok(officialLeftovers("echo stabledge done").includes("stabledge"));
  assert.ok(officialLeftovers("id=com.stabledge.update.install").includes("com.stabledge.update"));
});

test("仓库里的 Me 随包文件就是照官方版渲染出来的，没有官方遗留", () => {
  for (const product of RENDERED_PRODUCTS) {
    for (const item of renderPlan(product, readRepo)) {
      assert.equal(
        readRepo(item.target),
        item.text,
        `${item.target}：跑一次 render-product-files.mjs`,
      );
      assert.deepEqual(officialLeftovers(item.text), [], item.target);
      assert.ok(item.target.startsWith(`${product.renderedDir}/`), item.target);
    }
  }
});
