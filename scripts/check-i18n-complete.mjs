#!/usr/bin/env node
/**
 * 手写完整性门禁 CLI（薄入口，规则见 i18n-complete.mjs 与 docs/i18n-手写语言包约定.md「完整性门禁」）。
 * 只读：不改语言包、白名单和保留原文登记册，不写任何文件，也没有 --fix。有任何问题 exit 1。
 * 用法：
 *   node scripts/check-i18n-complete.mjs            逐条列出问题，末尾附汇总
 *   node scripts/check-i18n-complete.mjs --summary  只打印各规则在各语种的计数
 *   node scripts/check-i18n-complete.mjs --json     把全部 issues 以 JSON 输出到 stdout
 * zh-TW / zh-HK 的简体字判定取 i18n-cjk.mjs 导出的 hasSimplified(text)。该模块按命名空间动态导入：
 * 它加载失败（如依赖缺失）或没有 hasSimplified 时，给出明确报错，而不是模块解析堆栈。
 */
import { readdirSync } from "node:fs";
import { checkComplete, summarizeIssues } from "./i18n-complete.mjs";
import { loadCompleteAllow } from "./i18n-complete-allow.mjs";
import { loadKeepOriginal } from "./i18n-keep-original.mjs";
import { LOCALES_DIR, loadLocale } from "./i18n-locale-io.mjs";
import { I18N_ALL_LOCALES } from "./i18n-locale-manifest.mjs";

const TAG = "[i18n-complete]";
const FLAG_SUMMARY = "--summary";
const FLAG_JSON = "--json";
const KNOWN_FLAGS = [FLAG_SUMMARY, FLAG_JSON];
const EXIT_PROBLEMS = 1;
const EXIT_SETUP = 2;
const JSON_INDENT = 2;
const NO_ALLOW = { entries: [] };
const NEED_HAN_TABLE =
  "请先合入 i18n-han-table 分支（i18n-cjk.mjs 改为查静态表并导出 hasSimplified）再运行本门禁。";

async function loadCjk() {
  try {
    return await import("./i18n-cjk.mjs");
  } catch (err) {
    console.error(`${TAG} 无法加载 scripts/i18n-cjk.mjs：${err.message}`);
    console.error(`${TAG} ${NEED_HAN_TABLE}`);
    return null;
  }
}

function formatIssue(i) {
  const id = i.ns ? `${i.ns}:${i.key}` : i.key;
  const value = i.value === "" ? "" : `| ${i.value}`;
  return [TAG, i.rule, i.locale, id, value, i.hint ? `— ${i.hint}` : ""].filter(Boolean).join(" ");
}

function printSummary(issues) {
  console.log(`${TAG} summary（rule: 语种 计数）`);
  for (const { rule, total, byLocale } of summarizeIssues(issues)) {
    const parts = Object.entries(byLocale).map(([locale, n]) => `${locale} ${n}`);
    console.log(`  ${rule}: ${total}${parts.length > 0 ? `（${parts.join("，")}）` : ""}`);
  }
}

async function main() {
  const flags = process.argv.slice(2);
  const unknown = flags.filter((f) => !KNOWN_FLAGS.includes(f));
  if (unknown.length > 0 || (flags.includes(FLAG_SUMMARY) && flags.includes(FLAG_JSON))) {
    console.error(
      `${TAG} 用法：node scripts/check-i18n-complete.mjs [${FLAG_SUMMARY} | ${FLAG_JSON}]`,
    );
    return EXIT_SETUP;
  }
  const cjk = await loadCjk();
  if (!cjk) return EXIT_SETUP;
  if (typeof cjk.hasSimplified !== "function") {
    console.error(
      `${TAG} scripts/i18n-cjk.mjs 没有导出 hasSimplified(text)，无法判定 zh-TW / zh-HK「与 zh-CN 相同且含简体字」。`,
    );
    console.error(`${TAG} ${NEED_HAN_TABLE}`);
    return EXIT_SETUP;
  }
  const localeDirs = readdirSync(LOCALES_DIR, { withFileTypes: true })
    .filter((d) => d.isDirectory())
    .map((d) => d.name);
  const issues = checkComplete({
    files: Object.fromEntries(I18N_ALL_LOCALES.map((l) => [l, loadLocale(l)])),
    localeDirs,
    allow: loadCompleteAllow(),
    keepOriginal: loadKeepOriginal(),
    hasSimplified: cjk.hasSimplified,
    cjkBaseResidue: (locale, value) =>
      cjk.cjkResidue({ allow: NO_ALLOW, locale, ns: "", key: "", value }) !== null,
  });
  if (flags.includes(FLAG_JSON)) {
    process.stdout.write(`${JSON.stringify(issues, null, JSON_INDENT)}\n`);
  } else {
    if (!flags.includes(FLAG_SUMMARY)) for (const i of issues) console.error(formatIssue(i));
    printSummary(issues);
    if (issues.length === 0) console.log(`${TAG} handwritten completeness check passed`);
    else console.error(`${TAG} ${issues.length} problem(s) found`);
  }
  return issues.length > 0 ? EXIT_PROBLEMS : 0;
}

// 用 exitCode 而不是 process.exit：--json 输出很大时，提前退出会截断管道里的 stdout。
process.exitCode = await main();
