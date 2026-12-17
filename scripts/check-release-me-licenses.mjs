#!/usr/bin/env node
/**
 * 发版强校验：StablEdge Me 包里要有四个许可文件（许可 P0-1；文件名见 gen-third-party-licenses.mjs 的
 * LICENSE_FILES：LICENSE、NOTICE、THIRD_PARTY_NOTICES.md、THIRD_PARTY_LICENSES）。
 *   1. 配置：叠加配置 tauri.me.licenses.conf.json 的 bundle.resources 把暂存目录 resources/me-licenses/
 *      映射到包内 licenses/。映射不写进 tauri.me.conf.json：暂存目录不入库，没生成就打包、开发会因资源目录
 *      不存在而失败；出包脚本生成之后再叠这份（Windows 是 build-me.mjs，Linux 是产品表的 tauriConfigs）。
 *   2. 文件：暂存目录存在时（生成过），四个文件都在且不空。带 --require-files 时目录不在也算失败
 *      （出包脚本生成之后调，确认真生成了）。
 * Linux 的 /usr/share/doc/stabledge-me/ 由 Linux 产品表的 docFiles 管，包检查逐字节比，不在这里查。
 * 团队版不叠这份配置、也不生成暂存目录，所以挂在 `npm run check:release` 上任何渠道都能跑。
 */

import fs from "node:fs";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

import {
  BUNDLE_TARGET,
  LICENSE_FILES,
  LICENSES_CONFIG_REL,
  STAGE_REL,
  STAGE_RESOURCE_KEY,
} from "./gen-third-party-licenses.mjs";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const DESKTOP_ROOT = path.resolve(__dirname, "..");

export const CHECK_NAME = "check:release-me-licenses";
export const REQUIRE_FILES_FLAG = "--require-files";

/** 叠加配置该有的资源映射。返回问题列表。 */
export function resourceIssues(config) {
  const resources = config?.bundle?.resources;
  if (resources && !Array.isArray(resources) && resources[STAGE_RESOURCE_KEY] === BUNDLE_TARGET) {
    return [];
  }
  return [`bundle.resources 要有 "${STAGE_RESOURCE_KEY}": "${BUNDLE_TARGET}"`];
}

/** 暂存目录里的四个文件；目录不在时只有 requireFiles 才算问题。 */
export function stagedIssues(stageDir, requireFiles) {
  if (!fs.existsSync(stageDir)) {
    return requireFiles
      ? [`${STAGE_REL}/ 不存在：先跑 node scripts/gen-third-party-licenses.mjs`]
      : [];
  }
  const issues = [];
  for (const name of LICENSE_FILES) {
    const file = path.join(stageDir, name);
    if (!fs.existsSync(file) || fs.statSync(file).size === 0) {
      issues.push(`${STAGE_REL}/${name} 缺或为空`);
    }
  }
  return issues;
}

export function runMeLicensesCheck({ desktopRoot = DESKTOP_ROOT, requireFiles = false } = {}) {
  const configPath = path.join(desktopRoot, LICENSES_CONFIG_REL);
  if (!fs.existsSync(configPath)) return [`${LICENSES_CONFIG_REL} 不存在`];
  const config = JSON.parse(fs.readFileSync(configPath, "utf8"));
  return [
    ...resourceIssues(config).map((issue) => `${LICENSES_CONFIG_REL}：${issue}`),
    ...stagedIssues(path.join(desktopRoot, STAGE_REL), requireFiles),
  ];
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) {
  const issues = runMeLicensesCheck({ requireFiles: process.argv.includes(REQUIRE_FILES_FLAG) });
  if (issues.length > 0) {
    for (const issue of issues) console.error(`[${CHECK_NAME}] ${issue}`);
    process.exit(1);
  }
  console.log(`[${CHECK_NAME}] OK`);
}
