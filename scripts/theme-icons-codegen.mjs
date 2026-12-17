#!/usr/bin/env node
/**
 * 主题图标名单 codegen（方案 2.10 第 4 点）：
 *   src/shared/ui/icons/registered/*.ts（themedIcon("X", …) 登记的图标名）
 *   src/shared/ui/icons/iconSlots.ts（ICON_SLOT 的图标位 id）
 *   → protocol/theme/icon-names.json：宿主导入主题包时校验 manifest `icons.byName` /
 *     `icons.bySlot` 的键，前端运行时以 THEMEABLE_ICON_NAMES / THEMEABLE_ICON_SLOTS 为准，两边同源。
 *
 * 产物纳入 check:codegen:theme-icons（check-generated-files.mjs 重跑后比对字节）。
 * 用法：node scripts/theme-icons-codegen.mjs
 */

import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { ICON_SLOTS_FILE, parseIconSlots } from "./check-theme-icons.mjs";
import { compareIconNames, readRegisteredNames } from "./theme-icons-migrate.mjs";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
export const ICON_NAMES_OUTPUT = "protocol/theme/icon-names.json";
export const GENERATED_NOTE = "由 scripts/theme-icons-codegen.mjs 生成，禁止手改";
export const ICON_NAMES_VERSION = 1;
const JSON_INDENT = 2;

/** names 按码点排序（与 THEMEABLE_ICON_NAMES 同序），slots 按 ICON_SLOT 登记顺序。 */
export function renderIconNames(names, slotIds) {
  const payload = {
    $comment: GENERATED_NOTE,
    version: ICON_NAMES_VERSION,
    names: [...names].sort(compareIconNames),
    slots: [...slotIds],
  };
  return `${JSON.stringify(payload, null, JSON_INDENT)}\n`;
}

function main() {
  const names = readRegisteredNames();
  if (names.size === 0) throw new Error("registered/*.ts 里没有读到任何 themedIcon 登记");
  const slotsText = fs.readFileSync(path.join(ROOT, ICON_SLOTS_FILE), "utf-8");
  const slotIds = parseIconSlots(slotsText).map((s) => s.id);
  const out = path.join(ROOT, ICON_NAMES_OUTPUT);
  fs.mkdirSync(path.dirname(out), { recursive: true });
  fs.writeFileSync(out, renderIconNames(names, slotIds));
  console.log(
    `[theme-icons] ${ICON_NAMES_OUTPUT}：${names.size} 个图标名，${slotIds.length} 个图标位`,
  );
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) main();
