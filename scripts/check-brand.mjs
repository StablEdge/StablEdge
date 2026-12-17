#!/usr/bin/env node
// check:brand —— 品牌配置门禁（docs/品牌配置.md §门禁）：
//   (a) 默认品牌重新生成 == 已提交的生成物（brand-apply --check，固定用 brand/default，不看 STABLEDGE_BRAND）；
//   (b) tauri.conf.json 合并默认叠加后的整份配置，与 scripts/fixtures/brand-baseline/tauri.merged.json
//       逐字节一致。version 单独豁免（换成占位值再比）：它每次发版都会改、由 check:version 守四处一致，
//       而叠加配置本身不许出现 version（见 c），把它放进快照只会让每次发版都要改快照，不多守任何东西；
//   (c) 叠加配置里不出现禁用键（installerHooks / languages / customLanguageFiles / identifier /
//       productName / mainBinaryName / version / plugins / app），也不出现允许清单之外的字段；
//   (d) 身份层改值必须报错（load.mjs 实现，scripts/check-brand.test.mjs 覆盖）；
//   (e) STABLEDGE_BRAND 指向非默认品牌时：updater.mode 必须显式；env 模式下 STABLEDGE_UPDATER_ENDPOINT
//       落在我方域名就报错。设了 STABLEDGE_BRAND 时还会完整渲染一遍该品牌（不写盘）并做 (c)。
//
//   node scripts/check-brand.mjs                    跑全部检查
//   node scripts/check-brand.mjs --write-baseline   tauri.conf.json 有意改动后刷新 (b) 的快照
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { applyBrand, renderAll } from "./brand-apply.mjs";
import {
  BASELINE_FILE,
  BASELINE_UPDATE_FLAG,
  BASELINE_VERSION_PLACEHOLDER,
  DEFAULT_BRAND_DIR,
  ENV_BRAND,
  GENERATED,
  JSON_INDENT,
  OVERLAY_ALLOWED_PATHS,
  OVERLAY_FORBIDDEN_KEYS,
  TAURI_CONF,
} from "./brand/constants.mjs";
import { REPO_ROOT, loadBrand, updaterEndpointProblems } from "./brand/load.mjs";
import { buildOverlay } from "./brand/renderers/tauri.mjs";

const LOG_PREFIX = "[check:brand]";
const PATH_SEP = ".";

const isPlainObject = (value) =>
  value !== null && typeof value === "object" && !Array.isArray(value);

/** RFC 7396 JSON Merge Patch：tauri-cli 合并 `--config` 的规则（数组整个替换，null 删除键）。 */
export function mergePatch(target, patch) {
  if (!isPlainObject(patch)) return structuredClone(patch);
  const out = isPlainObject(target) ? structuredClone(target) : {};
  for (const [key, value] of Object.entries(patch)) {
    if (value === null) delete out[key];
    else out[key] = mergePatch(out[key], value);
  }
  return out;
}

const isAllowedBranch = (keyPath) =>
  OVERLAY_ALLOWED_PATHS.some((allowed) => allowed.startsWith(`${keyPath}${PATH_SEP}`));

/** 叠加配置的问题：禁用键（任意层级）与允许清单之外的路径。 */
export function overlayProblems(overlay, where = GENERATED.TAURI_OVERLAY) {
  const problems = [];
  const walk = (node, trail) => {
    for (const [key, value] of Object.entries(node)) {
      const keyPath = [...trail, key].join(PATH_SEP);
      if (OVERLAY_FORBIDDEN_KEYS.includes(key)) {
        problems.push(`${where}：出现禁用键 ${keyPath}`);
      } else if (isPlainObject(value) && isAllowedBranch(keyPath)) {
        walk(value, [...trail, key]);
      } else if (!OVERLAY_ALLOWED_PATHS.includes(keyPath)) {
        problems.push(`${where}：${keyPath} 不在允许清单里`);
      }
    }
  };
  if (!isPlainObject(overlay)) return [`${where}：顶层必须是对象`];
  walk(overlay, []);
  return problems;
}

const readJson = (file) => JSON.parse(fs.readFileSync(file, "utf8"));

/** tauri.conf.json 合并叠加后的快照文本（version 已换成占位值）。 */
export function mergedSnapshot(repoRoot, overlay) {
  const merged = mergePatch(readJson(path.join(repoRoot, TAURI_CONF)), overlay);
  merged.version = BASELINE_VERSION_PLACEHOLDER;
  return `${JSON.stringify(merged, null, JSON_INDENT)}\n`;
}

function defaultBrandProblems(repoRoot) {
  const { brand, drifted } = applyBrand({ check: true, repoRoot, brandDir: DEFAULT_BRAND_DIR });
  const problems = drifted.map((file) => `生成物与默认品牌不一致：${file}（运行 brand-apply）`);
  const overlayFile = path.join(repoRoot, GENERATED.TAURI_OVERLAY);
  const committed = fs.existsSync(overlayFile) ? readJson(overlayFile) : {};
  problems.push(...overlayProblems(committed));
  const snapshot = mergedSnapshot(repoRoot, buildOverlay(brand, repoRoot));
  const baselineFile = path.join(repoRoot, BASELINE_FILE);
  const baseline = fs.existsSync(baselineFile) ? fs.readFileSync(baselineFile, "utf8") : null;
  if (baseline !== snapshot) {
    problems.push(
      `${BASELINE_FILE}：默认品牌合并后的 tauri 配置和快照不一致。` +
        `确认是有意改动 ${TAURI_CONF} 后，运行 node scripts/check-brand.mjs ${BASELINE_UPDATE_FLAG}`,
    );
  }
  return problems;
}

function selectedBrandProblems(env, repoRoot) {
  if ((env[ENV_BRAND] ?? "").trim() === "") return [];
  const brand = loadBrand({ env, repoRoot });
  const problems = [...updaterEndpointProblems(brand, env)];
  renderAll(brand, repoRoot);
  problems.push(...overlayProblems(buildOverlay(brand, repoRoot), `${ENV_BRAND} 叠加配置`));
  return problems;
}

/** 跑全部检查，返回问题列表（空 = 通过）。品牌不合法时把 BrandError 的条目并入。 */
export function runChecks({ env = process.env, repoRoot = REPO_ROOT } = {}) {
  const problems = [];
  const checks = [() => defaultBrandProblems(repoRoot), () => selectedBrandProblems(env, repoRoot)];
  for (const check of checks) {
    try {
      problems.push(...check());
    } catch (error) {
      problems.push(...(error.messages ?? [error.message]));
    }
  }
  return problems;
}

function writeBaseline(repoRoot) {
  const brand = loadBrand({ repoRoot, brandDir: DEFAULT_BRAND_DIR });
  const file = path.join(repoRoot, BASELINE_FILE);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, mergedSnapshot(repoRoot, buildOverlay(brand, repoRoot)), "utf8");
  console.log(`${LOG_PREFIX} 已刷新 ${BASELINE_FILE}`);
}

export function main(argv = process.argv.slice(2), env = process.env) {
  if (argv.includes(BASELINE_UPDATE_FLAG)) {
    writeBaseline(REPO_ROOT);
    return 0;
  }
  const problems = runChecks({ env });
  if (problems.length > 0) {
    console.error(`${LOG_PREFIX} 失败 ${problems.length} 项：`);
    problems.forEach((item) => console.error(`  - ${item}`));
    return 1;
  }
  console.log(`${LOG_PREFIX} 通过（生成物无漂移、合并快照一致、叠加键合规）`);
  return 0;
}

const invokedDirectly =
  process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (invokedDirectly) process.exit(main());
