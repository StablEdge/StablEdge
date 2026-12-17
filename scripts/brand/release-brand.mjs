// release.mjs 的品牌接入（release.mjs 已超行数上限，逻辑放这里，那边只留几行调用）：
//   - 按 STABLEDGE_BRAND（不设为 brand/default）写出品牌生成物，前端构建与 tauri build 都读它们；
//   - 叠加配置再过一遍 check-brand 的键检查，非默认品牌的 updater 地址不得指向我方域名；
//   - 叠加配置非空时给出 `--config <叠加配置>`，排在 release 自己的 --config 之前（tauri 按顺序合并）；
//   - updater.mode = disabled 时强制关掉更新器（不注入 plugins.updater，前端开关为 0）。
// 默认品牌：生成物与已提交的一致（不重写），叠加配置为 {}、不加 --config，更新器按原有 ENV 判断，
// release 流程与接入前逐字节一致。
import path from "node:path";

import { applyBrand } from "../brand-apply.mjs";
import { overlayProblems } from "../check-brand.mjs";
import { GENERATED, UPDATER_MODE } from "./constants.mjs";
import { BrandError, REPO_ROOT } from "./load.mjs";

const CONFIG_FLAG = "--config";

/**
 * 写出品牌生成物并给出 release 要用的结果：`{ brand, configArgs, updaterDisabled }`。
 * 品牌不合法、叠加配置越界或 updater 地址指向我方域名时抛 BrandError。
 */
export function prepareReleaseBrand({ env = process.env, repoRoot = REPO_ROOT } = {}) {
  const { brand, outputs } = applyBrand({ env, repoRoot });
  const overlayOutput = outputs.find((output) => output.path === GENERATED.TAURI_OVERLAY);
  const overlay = overlayOutput ? JSON.parse(overlayOutput.content) : {};
  const problems = overlayProblems(overlay);
  if (problems.length > 0) throw new BrandError(problems);
  const configArgs =
    Object.keys(overlay).length > 0
      ? [CONFIG_FLAG, path.join(repoRoot, GENERATED.TAURI_OVERLAY)]
      : [];
  return { brand, configArgs, updaterDisabled: brand.updater.mode === UPDATER_MODE.DISABLED };
}

/**
 * 品牌把更新器关掉时，覆盖 resolveUpdaterMode() 的结果；否则原样返回。
 * 同时设了 STABLEDGE_UPDATER_REQUIRED=1 视为自相矛盾，抛 BrandError。
 */
export function applyBrandUpdater(updater, releaseBrand) {
  if (!releaseBrand.updaterDisabled) return updater;
  if (updater.required) {
    throw new BrandError([
      `brand.json 写了 updater.mode = "${UPDATER_MODE.DISABLED}"，却设了 STABLEDGE_UPDATER_REQUIRED=1`,
    ]);
  }
  return { ...updater, enabled: false };
}

/** release.mjs 用：品牌准备好返回 `{ releaseBrand, updater }`；出错时经 fail() 报出并退出。 */
export function releaseBrandOrExit(resolveUpdater, fail, env = process.env) {
  try {
    const releaseBrand = prepareReleaseBrand({ env });
    return { releaseBrand, updater: applyBrandUpdater(resolveUpdater(), releaseBrand) };
  } catch (error) {
    if (!(error instanceof BrandError)) throw error;
    fail(`品牌配置：${error.message}`);
    process.exit(1);
  }
}
