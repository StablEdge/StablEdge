// 插件开发手册（plugin-creator 分册）与平台真源的一致性门禁。手册是手写的，曾多次漏写
// SDK 方法、错误码和 Worker 宿主方法，第三方照着写出的插件调不通；协议或 SDK 变了而手册
// 没跟上时，这里直接红。规则 R1–R7 在 `plugin-creator-docs-rules.mjs`，真源解析在
// `plugin-creator-docs-sources.mjs`，显式豁免在 `plugin-creator-docs-exemptions.mjs`。
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { MANUAL_DIR, MANUAL_FILES } from "./plugin-creator-docs-constants.mjs";
import {
  checkErrorCodesForward,
  checkErrorCodesReverse,
  checkPermissions,
  checkSdkForward,
  checkSdkReverse,
  checkSkillLines,
  checkWorkerHostMethods,
} from "./plugin-creator-docs-rules.mjs";
import { loadSources } from "./plugin-creator-docs-sources.mjs";

const repo = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

export function checkDocs(manual, sources) {
  const reverse = checkErrorCodesReverse(manual, sources);
  return {
    violations: [
      ...checkWorkerHostMethods(manual, sources),
      ...checkErrorCodesForward(manual, sources),
      ...reverse.violations,
      ...checkSdkReverse(manual, sources),
      ...checkSdkForward(manual, sources),
      ...checkPermissions(manual, sources),
      ...checkSkillLines(manual),
    ],
    unregistered: reverse.unregistered,
  };
}

export function loadManual(root = repo) {
  return Object.fromEntries(
    MANUAL_FILES.map((file) => [file, fs.readFileSync(path.join(root, MANUAL_DIR, file), "utf8")]),
  );
}

export function checkRepo(root = repo) {
  return checkDocs(loadManual(root), loadSources(root));
}

const invokedDirectly =
  process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (invokedDirectly) {
  const { violations, unregistered } = checkRepo();
  for (const [code, where] of unregistered) {
    console.warn(
      `plugin-creator docs: 提示 ${code}（${where}）只在宿主实现字面量里找到，未登记到 docs/error-codes.md`,
    );
  }
  if (violations.length > 0) {
    console.error(`plugin-creator docs: ${violations.length} 处与真源不一致：`);
    for (const item of violations) {
      console.error(`  [${item.rule}] ${item.id}  ${item.where} → 应在/来自: ${item.expected}`);
    }
    process.exit(1);
  }
  console.log(`plugin-creator docs: ${MANUAL_FILES.length} 个分册与真源一致`);
}
