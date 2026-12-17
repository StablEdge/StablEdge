#!/usr/bin/env node
// 品牌生成器：读 STABLEDGE_BRAND 指定的品牌目录（不设用 brand/default），校验后依次调用
// scripts/brand/renderers/index.mjs 里的渲染器写出生成物。
//
//   node scripts/brand-apply.mjs           写盘（内容没变的文件不重写，不动 mtime）
//   node scripts/brand-apply.mjs --check   不写盘，逐字节比对已提交的生成物，有差异就失败并列出文件
//
// 默认品牌的生成物提交进仓库；release.mjs 在 tauri build 之前以写模式调用。说明见 docs/品牌配置.md。
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { CHECK_FLAG } from "./brand/constants.mjs";
import { BrandError, REPO_ROOT, loadBrand, updaterEndpointProblems } from "./brand/load.mjs";
import { RENDERERS } from "./brand/renderers/index.mjs";

const LOG_PREFIX = "[brand]";

/** 跑全部渲染器，返回 [{ path, content }]；路径重复视为渲染器清单写错。 */
export function renderAll(brand, repoRoot = REPO_ROOT) {
  const outputs = [];
  const seen = new Set();
  for (const renderer of RENDERERS) {
    for (const output of renderer.render(brand, { repoRoot })) {
      if (seen.has(output.path)) {
        throw new Error(`${renderer.name}：生成物路径重复 ${output.path}`);
      }
      seen.add(output.path);
      outputs.push(output);
    }
  }
  return outputs;
}

const readOrNull = (file) => (fs.existsSync(file) ? fs.readFileSync(file, "utf8") : null);

/** 与磁盘上已有内容不同的生成物路径。 */
export function driftedPaths(outputs, repoRoot = REPO_ROOT) {
  return outputs
    .filter((output) => readOrNull(path.join(repoRoot, output.path)) !== output.content)
    .map((output) => output.path);
}

/**
 * 生成并（写模式下）落盘。返回 `{ brand, outputs, drifted }`；check=true 时不写盘。
 * 品牌不合法抛 BrandError；非默认品牌的 updater 地址指向我方域名也按 BrandError 抛出。
 */
export function applyBrand(options = {}) {
  const { check = false, env = process.env, repoRoot = REPO_ROOT, brandDir } = options;
  const brand = loadBrand({ env, repoRoot, brandDir });
  const endpointProblems = updaterEndpointProblems(brand, env);
  if (endpointProblems.length > 0) throw new BrandError(endpointProblems);
  const outputs = renderAll(brand, repoRoot);
  const drifted = driftedPaths(outputs, repoRoot);
  if (!check) {
    for (const output of outputs.filter((item) => drifted.includes(item.path))) {
      const file = path.join(repoRoot, output.path);
      fs.mkdirSync(path.dirname(file), { recursive: true });
      fs.writeFileSync(file, output.content, "utf8");
    }
  }
  return { brand, outputs, drifted };
}

export function main(argv = process.argv.slice(2), env = process.env) {
  const check = argv.includes(CHECK_FLAG);
  let result;
  try {
    result = applyBrand({ check, env });
  } catch (error) {
    console.error(`${LOG_PREFIX} ${error.message}`);
    return 1;
  }
  const { brand, outputs, drifted } = result;
  const where = path.relative(REPO_ROOT, brand.brandDir) || ".";
  if (check && drifted.length > 0) {
    const label = `${brand.id}（${where}）`;
    console.error(`${LOG_PREFIX} 生成物与品牌 ${label} 不一致，请运行 brand-apply：`);
    drifted.forEach((item) => console.error(`  ${item}`));
    return 1;
  }
  const verb = check ? "一致" : `已写 ${drifted.length} 个`;
  const summary = `${outputs.length} 个生成物，${verb}`;
  console.log(`${LOG_PREFIX} 品牌 ${brand.id}（${where}）：${summary}`);
  return 0;
}

const invokedDirectly =
  process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (invokedDirectly) process.exit(main());
