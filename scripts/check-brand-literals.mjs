#!/usr/bin/env node
// check:brand 的字面量门禁（实现契约 §4）：代码里出现新的产品名字面量就失败。
//   - 扫描范围：scripts/brand/allowlist/*.json 里每个文件 scope（glob 列表）的并集，减去各自的 skip；
//   - 通用跳过规则（注释、测试代码、文案目录、生成物、非源码扩展名）见 scripts/brand/literals.mjs 文件头；
//   - 白名单条目 `{ file, match, category, reason }`：file 是仓库相对路径（可用 glob），match 是该行必须
//     包含的子串；一条覆盖该文件里所有含 match 的命中行。category 取 LITERAL_CATEGORIES；
//   - 没被任何条目覆盖的命中行 → 失败；没覆盖到任何命中的条目只提示（不失败）：domode 合到 internal
//     以后，internal 已改成 flavor::DISPLAY_NAME 的行不再命中，条目在那条线上会变成空转。
//
//   node scripts/check-brand-literals.mjs          门禁
//   node scripts/check-brand-literals.mjs --list   列出全部命中（含已登记的），写白名单时用
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { ALLOWLIST_DIR, LITERAL_CATEGORIES } from "./brand/constants.mjs";
import { REPO_ROOT } from "./brand/load.mjs";
import { LITERAL, globToRegExp, scanLiterals } from "./brand/literals.mjs";

const LOG_PREFIX = "[check:brand-literals]";
const LIST_FLAG = "--list";
const JSON_EXT = ".json";

const isText = (value) => typeof value === "string" && value.trim() !== "";
const isTextList = (value) => Array.isArray(value) && value.every(isText);

/** 校验一份白名单；返回 `{ scope, skip, entries, problems }`。 */
export function parseAllowlist(raw, source) {
  const problems = [];
  const fail = (text) => problems.push(`${source}：${text}`);
  if (raw === null || typeof raw !== "object" || Array.isArray(raw)) {
    fail("顶层必须是 { scope, skip, entries }");
    return { scope: [], skip: [], entries: [], problems };
  }
  if (!isTextList(raw.scope) || raw.scope.length === 0) fail("scope 必须是非空 glob 列表");
  if (raw.skip !== undefined && !isTextList(raw.skip)) fail("skip 必须是 glob 列表");
  if (!Array.isArray(raw.entries)) fail("entries 必须是数组");
  const entries = [];
  (Array.isArray(raw.entries) ? raw.entries : []).forEach((item, index) => {
    const where = `entries[${index}]`;
    const ok =
      item !== null &&
      typeof item === "object" &&
      isText(item.file) &&
      isText(item.match) &&
      LITERAL_CATEGORIES.includes(item.category) &&
      isText(item.reason);
    if (!ok) {
      fail(
        `${where} 需要 file / match / reason 非空，category 取 ${LITERAL_CATEGORIES.join("、")}`,
      );
      return;
    }
    entries.push({ ...item, source, fileRe: globToRegExp(item.file) });
  });
  const scope = isTextList(raw.scope) ? raw.scope : [];
  const skip = isTextList(raw.skip) ? raw.skip : [];
  return { scope, skip, entries, problems };
}

/** 读 ALLOWLIST_DIR 下全部白名单并合并。 */
export function loadAllowlists(root = REPO_ROOT) {
  const dir = path.join(root, ALLOWLIST_DIR);
  const merged = { scope: [], skip: [], entries: [], problems: [], files: [] };
  if (!fs.existsSync(dir)) {
    merged.problems.push(`${ALLOWLIST_DIR} 不存在`);
    return merged;
  }
  const names = fs.readdirSync(dir).filter((name) => name.endsWith(JSON_EXT));
  for (const name of names.sort()) {
    const source = `${ALLOWLIST_DIR}/${name}`;
    let parsed;
    try {
      parsed = parseAllowlist(JSON.parse(fs.readFileSync(path.join(dir, name), "utf8")), source);
    } catch (error) {
      merged.problems.push(`${source}：${error.message}`);
      continue;
    }
    merged.files.push(source);
    merged.scope.push(...parsed.scope);
    merged.skip.push(...parsed.skip);
    merged.entries.push(...parsed.entries);
    merged.problems.push(...parsed.problems);
  }
  return merged;
}

/** 命中与白名单对照：`{ unlisted, unused, covered }`。 */
export function compare(hits, entries) {
  const used = new Set();
  const unlisted = [];
  let covered = 0;
  for (const hit of hits) {
    const owners = entries.filter((e) => e.fileRe.test(hit.file) && hit.text.includes(e.match));
    if (owners.length === 0) unlisted.push(hit);
    else covered += 1;
    owners.forEach((entry) => used.add(entry));
  }
  const unused = entries.filter((entry) => !used.has(entry));
  return { unlisted, unused, covered };
}

/** 按 category 统计条目数。 */
export function categoryStats(entries) {
  const stats = Object.fromEntries(LITERAL_CATEGORIES.map((category) => [category, 0]));
  entries.forEach((entry) => (stats[entry.category] += 1));
  return stats;
}

const formatHit = (hit) => `  ${hit.file}:${hit.line} ${hit.text}`;

export function main(argv = process.argv.slice(2), root = REPO_ROOT) {
  const allowlists = loadAllowlists(root);
  if (allowlists.problems.length > 0) {
    console.error(`${LOG_PREFIX} 白名单不合法：`);
    allowlists.problems.forEach((text) => console.error(`  ${text}`));
    return 1;
  }
  const { files, hits } = scanLiterals(root, allowlists.scope, allowlists.skip);
  if (argv.includes(LIST_FLAG)) {
    hits.forEach((hit) => console.log(formatHit(hit)));
    return 0;
  }
  const { unlisted, unused, covered } = compare(hits, allowlists.entries);
  for (const entry of unused) {
    console.log(
      `${LOG_PREFIX} 提示：条目没有命中（${entry.source}）${entry.file} / ${entry.match}`,
    );
  }
  if (unlisted.length > 0) {
    console.error(
      `${LOG_PREFIX} 代码里出现 ${unlisted.length} 处未登记的「${LITERAL}」：` +
        "显示名改读品牌生成物（src/generated/brand.ts、crate::brand）；身份层或协议常量进白名单并写明理由",
    );
    unlisted.forEach((hit) => console.error(formatHit(hit)));
    return 1;
  }
  const stats = Object.entries(categoryStats(allowlists.entries))
    .map(([category, count]) => `${category} ${count}`)
    .join("，");
  console.log(
    `${LOG_PREFIX} 通过：扫描 ${files} 个文件，命中 ${hits.length} 行全部已登记（${covered} 行），` +
      `未登记 0 行；白名单 ${allowlists.entries.length} 条（${stats}）`,
  );
  return 0;
}

const invokedDirectly =
  process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (invokedDirectly) process.exit(main());
