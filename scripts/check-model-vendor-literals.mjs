// P-013（用户 11-14：不耦合任何一个供应商）：桌面三端的业务代码不按模型名 / 模型厂商名分支。
// 模型之间的差异（能不能选缓存时长、品牌图标、思考开关、上下文超长……）一律由 model-hub 目录数据下发
// （`brand`、`capabilities.*`，见 model-hub/docs/MH-能力数据化-对齐稿.md），桌面只读数据。本检查扫
//   src/、python/app/、src-tauri/src/，
// 用 check:vendor-literals 的同一套切词口径（标识符、字符串 / 模板 / 正则字面量里大小写不敏感、按词边界
// 找名字；注释、测试代码不算），名字表换成 MODEL_VENDORS。允许出现名字的位置（MODEL_VENDOR_HOMES）：
// 生成产物、图标素材、i18n 文案；`src-tauri/resources/me-captable` 这类数据目录不在扫描范围内。
// 存量登记在 `scripts/model-vendor-literals-allowlist.json`（{ file, pattern, count, reason }），只减不增：
// 未登记的文件 + 名字、或命中数超过登记数即失败；命中变少用 `--write-allowlist` 下调（从不新增或上调）。
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { findTestOnlyFiles } from "./check-host-spawn-no-window-rules-rust.mjs";
import { LANG } from "./check-vendor-literals-lexer.mjs";
import {
  compareWithAllowlist,
  findVendorLiterals,
  isTestPath,
  langOf,
  toPosix,
} from "./check-vendor-literals.mjs";

const repo = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

/** 模型厂商 / 模型族名（小写；驼峰两词拼写如 DeepSeek、MiniMax、OpenAI 按相邻两词合并命中）。 */
export const MODEL_VENDORS = Object.freeze([
  "claude",
  "anthropic",
  "gpt",
  "openai",
  "deepseek",
  "kimi",
  "moonshot",
  "qwen",
  "dashscope",
  "doubao",
  "volcengine",
  "minimax",
  "glm",
  "zhipu",
  "hunyuan",
  "gemini",
  "mimo",
  "grok",
]);
const MODEL_VENDOR_SET = new Set(MODEL_VENDORS);
export const SCAN_ROOTS = Object.freeze(["src", "python/app", "src-tauri/src"]);
export const MODEL_VENDOR_HOMES = Object.freeze([
  { path: "src/generated/", why: "代码生成产物" },
  { path: "src/assets/", why: "图标等素材" },
  { path: "src/features/model-branding/brandIcons.ts", why: "目录品牌 id → 图标素材表" },
  {
    path: "src/features/me-core/model-config/providerLogos.tsx",
    why: "Me 服务商预设 logo 素材表（logo 键来自预设数据）",
  },
]);
const I18N_DIRS = new Set(["i18n", "locales"]);
const SKIP_DIRS = new Set(["node_modules", "__pycache__", ".venv", "target"]);
export const ALLOWLIST_FILE = "scripts/model-vendor-literals-allowlist.json";
const POSIX_SEP = "/";

/** 允许出现名字的位置；返回理由，不在其中时返回 null。 */
export function modelVendorHome(file) {
  const posix = toPosix(file);
  const home = MODEL_VENDOR_HOMES.find((item) => posix.startsWith(item.path));
  if (home) return home.why;
  const dirs = posix.split(POSIX_SEP).slice(0, -1);
  return dirs.some((dir) => I18N_DIRS.has(dir)) ? "i18n 文案" : null;
}

export function findModelVendorLiterals(source, lang, file = "<inline>") {
  return findVendorLiterals(source, lang, file, MODEL_VENDOR_SET);
}

function walk(root, dir, out) {
  const full = path.join(root, dir);
  if (!fs.existsSync(full)) return out;
  for (const entry of fs.readdirSync(full, { withFileTypes: true })) {
    const relative = `${dir}${POSIX_SEP}${entry.name}`;
    if (entry.isDirectory()) {
      if (!SKIP_DIRS.has(entry.name)) walk(root, relative, out);
    } else if (langOf(entry.name)) out.push(relative);
  }
  return out;
}

export function scanRepo(root = repo) {
  const sources = SCAN_ROOTS.flatMap((dir) => walk(root, dir, []))
    .sort()
    .filter((file) => modelVendorHome(file) === null && !isTestPath(file))
    .map((file) => ({
      file,
      lang: langOf(file),
      source: fs.readFileSync(path.join(root, file), "utf8"),
    }));
  const rustTestOnly = new Set(
    findTestOnlyFiles(sources.filter((item) => item.lang === LANG.RUST)),
  );
  const scanned = sources.filter((item) => !rustTestOnly.has(item.file));
  const hits = scanned.flatMap((item) =>
    findModelVendorLiterals(item.source, item.lang, item.file),
  );
  return { files: scanned.length, hits };
}

const isText = (value) => typeof value === "string" && value.trim().length > 0;

/** 校验白名单 JSON：返回 `{ entries, problems }`；problems 非空即失败。 */
export function parseAllowlist(raw, source = ALLOWLIST_FILE) {
  if (raw === null || typeof raw !== "object" || !Array.isArray(raw.entries)) {
    return { entries: [], problems: [`${source}: top level must be { entries: [...] }`] };
  }
  const entries = [];
  const problems = [];
  const seen = new Set();
  raw.entries.forEach((item, index) => {
    const where = `${source}#${index}`;
    const valid =
      item !== null &&
      typeof item === "object" &&
      isText(item.file) &&
      MODEL_VENDOR_SET.has(item.pattern) &&
      Number.isInteger(item.count) &&
      item.count > 0 &&
      isText(item.reason);
    if (!valid) {
      problems.push(`${where}: needs file, pattern (one of MODEL_VENDORS), count >= 1 and reason`);
      return;
    }
    const key = `${item.file.trim()}\u0000${item.pattern}`;
    if (seen.has(key)) {
      problems.push(`${where}: duplicate entry ${item.file} [${item.pattern}]`);
      return;
    }
    seen.add(key);
    entries.push({
      file: item.file.trim(),
      pattern: item.pattern,
      count: item.count,
      reason: item.reason.trim(),
    });
  });
  return { entries, problems };
}

function countBy(hits) {
  const counts = new Map();
  for (const hit of hits) {
    const key = `${hit.file}\u0000${hit.vendor}`;
    counts.set(key, (counts.get(key) ?? 0) + 1);
  }
  return counts;
}

const byFilePattern = (a, b) =>
  a.file === b.file
    ? MODEL_VENDORS.indexOf(a.pattern) - MODEL_VENDORS.indexOf(b.pattern)
    : a.file < b.file
      ? -1
      : 1;

/** 只下调：登记数取 min(登记数, 实际数)，实际为 0 的条目删除；从不新增或上调。 */
export function shrinkAllowlist(entries, hits) {
  const counts = countBy(hits);
  return entries
    .map((entry) => ({
      ...entry,
      count: Math.min(entry.count, counts.get(`${entry.file}\u0000${entry.pattern}`) ?? 0),
    }))
    .filter((entry) => entry.count > 0)
    .sort(byFilePattern);
}

/** 首次建档：把当前全部命中登记为存量。 */
export function seedAllowlist(hits, reason) {
  return [...countBy(hits)]
    .map(([key, count]) => {
      const [file, pattern] = key.split("\u0000");
      return { file, pattern, count, reason };
    })
    .sort(byFilePattern);
}

const ALLOWLIST_COMMENT =
  "check:model-vendor-literals 的存量白名单（P-013）：只减不增。pattern 是模型厂商 / 模型族名，count 是该文件里" +
  "非注释、非测试代码中的命中数；新增条目或调大 count 即失败，命中变少后用 " +
  "`node scripts/check-model-vendor-literals.mjs --write-allowlist` 下调。";

function writeAllowlist(root, entries) {
  const body = { $comment: ALLOWLIST_COMMENT, entries };
  fs.writeFileSync(path.join(root, ALLOWLIST_FILE), `${JSON.stringify(body, null, 2)}\n`, "utf8");
}

const formatHit = (hit) => `  ${hit.file}:${hit.line} [${hit.vendor}/${hit.kind}] ${hit.text}`;
const TAG = "model vendor literals";

export function main(argv = process.argv.slice(2), root = repo) {
  const { files, hits } = scanRepo(root);
  const full = path.join(root, ALLOWLIST_FILE);
  if (!fs.existsSync(full)) {
    const reason = argv.find((arg) => arg.startsWith("--reason="))?.slice("--reason=".length);
    if (!argv.includes("--seed") || !isText(reason)) {
      console.error(`${TAG}: ${ALLOWLIST_FILE} is missing; seeding needs --seed --reason="..."`);
      return 1;
    }
    const seeded = seedAllowlist(hits, reason.trim());
    writeAllowlist(root, seeded);
    console.log(`${TAG}: seeded ${seeded.length} entries (${hits.length} hits)`);
    return 0;
  }
  let allowlist;
  try {
    allowlist = parseAllowlist(JSON.parse(fs.readFileSync(full, "utf8")));
  } catch (error) {
    allowlist = { entries: [], problems: [`${ALLOWLIST_FILE}: ${error.message}`] };
  }
  if (allowlist.problems.length > 0) {
    console.error(`${TAG}: invalid allowlist:`);
    allowlist.problems.forEach((text) => console.error(`  ${text}`));
    return 1;
  }
  if (argv.includes("--write-allowlist")) {
    allowlist.entries = shrinkAllowlist(allowlist.entries, hits);
    writeAllowlist(root, allowlist.entries);
  }
  const { unlisted, exceeded, lowerable } = compareWithAllowlist(hits, allowlist.entries);
  if (unlisted.length > 0) {
    console.error(
      `${TAG}: model / vendor names in business code; read the difference from the model catalog ` +
        "(top-level brand, capabilities.*) delivered by model-hub instead:",
    );
    unlisted.forEach((hit) => console.error(formatHit(hit)));
  }
  for (const item of exceeded) {
    console.error(
      `${TAG}: ${item.file} [${item.pattern}] ${item.actual} > ${item.allowed} (allowlist only shrinks)`,
    );
    item.hits.forEach((hit) => console.error(`  ${formatHit(hit)}`));
  }
  for (const item of lowerable) {
    const action = item.actual === 0 ? "remove entry" : `${item.allowed} -> ${item.actual}`;
    console.log(
      `${TAG}: lower the allowlist (--write-allowlist): ${item.file} [${item.pattern}] ${action}`,
    );
  }
  const failed = unlisted.length > 0 || exceeded.length > 0;
  if (!failed) {
    console.log(
      `${TAG}: ${files} files ok (${hits.length} allowlisted hits in ${allowlist.entries.length} entries)`,
    );
  }
  return failed ? 1 : 0;
}

const invokedDirectly =
  process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (invokedDirectly) process.exit(main());
