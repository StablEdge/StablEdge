// 0.4.7 外部任务平台（docs/0.4.7-外部任务平台CLI来源方案.md §4.1 / §10 U11）：业务代码不耦合供应商。
// 供应商差异只能写在平台规格数据与适配器里，业务层只认 SourceId 和 PlatformSpec。本检查扫
//   src-tauri/src/issues、src-tauri/src/connect_hub、src/features/issues、src/features/connect-hub、
//   python/app/tools/issue*（不存在的目录跳过），
// 在标识符、字符串 / 模板 / 正则字面量里大小写不敏感地找 VENDORS 里的供应商名（`Github =>` 这类
// match 分支按标识符命中，另标 match-arm）。口径：
//   - 词边界：先按非字母数字切段，再按驼峰 / 数字切词（`IssueSyncGithubAccount` → Github；`GitHub`、
//     `DingTalk` 这类两词拼写按相邻两词合并命中）；`nonlinear`、`linearly` 是一个词，不算；
//   - `linear` 另有上下文规则：前后词是 non / bi / piecewise / ease 或 gradient / interpolate / backoff 等
//     数学、CSS 用法，或在动画 / 过渡简写字符串、`ease: "linear"` 一类缓动取值里，不算；
//   - 注释（含 Rust 文档注释、Python docstring）不算：注释不进运行期分支，也不是会发出去的字符串；
//     说明历史和平台差异的注释本身有用，计入只会逼人删注释，不会让代码更解耦；
//   - 测试代码不算（与 check:channel-xfields / check:host-spawn-no-window 同口径）：`*_tests.rs`、
//     `tests.rs`、`tests/`、`#[cfg(test)]` 条目、只经测试门控声明的模块文件、`*.test.*` / `*.spec.*`、
//     `*TestFixtures.ts`、`test_*.py` 等。测试要用真实平台样例钉住映射，且不进发行包；
//   - 允许出现供应商名的位置（VENDOR_HOMES）：issues/platform/specs/、issues/platform/adapters/、
//     issues/platform/table.rs、cli/catalog/data/、src/generated/、i18n / locales 文案目录；图标资源
//     （svg / png）不是源码扩展名，本来就不扫。
// 存量登记在 `scripts/vendor-literals-allowlist.json`（{ file, pattern, count, reason }，pattern 是供应商名），
// 只减不增：未登记的文件 + 供应商、或命中数超过登记数即失败；命中数变少只提示下调
// （`node scripts/check-vendor-literals.mjs --write-allowlist` 只会下调 / 删除条目，从不新增或上调）。
// 已接入 `npm run check:all`。
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { findTestOnlyFiles, isTestFileName } from "./check-host-spawn-no-window-rules-rust.mjs";
import { hasInnerTestCfg, maskRust, testOnlyRanges } from "./check-host-spawn-no-window-rust.mjs";
import { LANG, SEGMENT, segment } from "./check-vendor-literals-lexer.mjs";

const repo = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

export const VENDORS = Object.freeze(["github", "feishu", "lark", "dingtalk", "linear", "gitlab"]);
export const SCAN_ROOTS = Object.freeze([
  "src-tauri/src/issues",
  "src-tauri/src/connect_hub",
  "src/features/issues",
  "src/features/connect-hub",
]);
/** `python/app/tools/issue*`：该目录下名字以 issue 开头的文件与子目录。 */
export const PYTHON_ROOT = Object.freeze({ dir: "python/app/tools", prefix: "issue" });
export const VENDOR_HOMES = Object.freeze([
  { path: "src-tauri/src/issues/platform/specs/", why: "平台声明式规格文件" },
  { path: "src-tauri/src/issues/platform/adapters/", why: "平台适配器" },
  { path: "src-tauri/src/issues/platform/table.rs", why: "PlatformSpec 规格表数据" },
  { path: "src-tauri/src/cli/catalog/data/", why: "CLI 目录数据" },
  { path: "src/generated/", why: "由规格表生成" },
]);
const I18N_DIRS = new Set(["i18n", "locales"]);
export const ALLOWLIST_FILE = "scripts/vendor-literals-allowlist.json";
export const KIND = Object.freeze({
  IDENTIFIER: "identifier",
  STRING: "string",
  MATCH_ARM: "match-arm",
});

const POSIX_SEP = "/";
const EXTENSION_LANG = Object.freeze({
  ".rs": LANG.RUST,
  ".ts": LANG.TS,
  ".tsx": LANG.TS,
  ".mts": LANG.TS,
  ".cts": LANG.TS,
  ".js": LANG.TS,
  ".jsx": LANG.TS,
  ".mjs": LANG.TS,
  ".cjs": LANG.TS,
  ".py": LANG.PYTHON,
});
const TS_TEST_FILE =
  /(?:\.(?:test|spec)(?:-helper)?\.[cm]?[jt]sx?|TestFixtures?\.[cm]?[jt]sx?|^test-fixtures\.[cm]?[jt]s)$/;
const TS_TEST_DIRS = new Set([
  "tests",
  "__tests__",
  "__mocks__",
  "__fixtures__",
  "test-fixtures",
  "testdata",
  "e2e",
]);
const PY_TEST_FILE = /^(?:test_\w*\.py|\w+_test\.py|conftest\.py)$/;
const PY_TEST_DIRS = new Set(["tests", "testdata", "test-fixtures"]);

const VENDOR_SET = new Set(VENDORS);
const ALNUM_RUN = /[A-Za-z0-9]+/g;
const SUBWORD = /[A-Z]+(?![a-z])|[A-Z]?[a-z]+|[0-9]+/g;
const IDENT_CHAR = /[A-Za-z0-9_]/;
/** 标识符之后到 `=>` 之间允许出现的东西：元组 / 结构体模式、`| 其他分支`、`if` 守卫。 */
const MATCH_ARM_TAIL = /^\s*(?:\([^()\n]*\)|\{[^{}\n]*\})?\s*(?:(?:\||\bif\b)[^\n;{}]*?)?=>/;
const LINEAR = "linear";
const LINEAR_BENIGN_BEFORE = new Set([
  "non",
  "bi",
  "tri",
  "multi",
  "piece",
  "piecewise",
  "sub",
  "quasi",
  "curvi",
  "ease",
  "repeating",
]);
const LINEAR_BENIGN_AFTER = new Set([
  "gradient",
  "interp",
  "interpolate",
  "interpolation",
  "lerp",
  "regression",
  "scale",
  "search",
  "backoff",
  "combination",
  "algebra",
  "ramp",
  "decay",
  "equation",
  "rgb",
  "srgb",
]);
/** 动画 / 过渡简写里与 linear 同现的记号（`opacity 200ms linear`、`spin 1s linear infinite`）。 */
const CSS_TIMING_CONTEXT =
  /(?:^|[\s,(])(?:\d+(?:\.\d+)?m?s|infinite|ease(?:-in-out|-in|-out)?|cubic-bezier|steps)(?=$|[\s,()])/;
/** `ease: "linear"`、`transitionTimingFunction = 'linear'` 这类缓动取值。 */
const EASING_KEY_BEFORE =
  /\b(?:ease|easing|timingFunction|transitionTimingFunction|animationTimingFunction)\s*[:=]\s*["'`]?$/;
const MAX_TEXT = 160;

export const toPosix = (file) => file.split(path.sep).join(POSIX_SEP);
const baseName = (file) => file.slice(file.lastIndexOf(POSIX_SEP) + 1);
const dirSegments = (file) => file.split(POSIX_SEP).slice(0, -1);

export function langOf(file) {
  return EXTENSION_LANG[path.extname(file)] ?? null;
}

/** `home` 以 `/` 结尾时是目录前缀，否则是单个文件。 */
function isUnderHome(file, home) {
  return home.endsWith(POSIX_SEP) ? file.startsWith(home) : file === home;
}

/** 允许出现供应商名的位置；返回理由，不在其中时返回 null。 */
export function vendorHome(file) {
  const posix = toPosix(file);
  const home = VENDOR_HOMES.find((item) => isUnderHome(posix, item.path));
  if (home) return home.why;
  return dirSegments(posix).some((dir) => I18N_DIRS.has(dir)) ? "i18n 文案" : null;
}

/** 按路径认作测试代码（Rust 另有 `#[cfg(test)]` 与测试门控模块，见 rustTestOnlyFiles）。 */
export function isTestPath(file) {
  const posix = toPosix(file);
  const lang = langOf(posix);
  const dirs = dirSegments(posix);
  if (lang === LANG.RUST) return isTestFileName(posix);
  if (lang === LANG.PYTHON) {
    return PY_TEST_FILE.test(baseName(posix)) || dirs.some((dir) => PY_TEST_DIRS.has(dir));
  }
  return TS_TEST_FILE.test(baseName(posix)) || dirs.some((dir) => TS_TEST_DIRS.has(dir));
}

function wordsOf(text, base) {
  const words = [];
  let run = 0;
  for (const match of text.matchAll(ALNUM_RUN)) {
    for (const part of match[0].matchAll(SUBWORD)) {
      words.push({ lower: part[0].toLowerCase(), start: base + match.index + part.index, run });
    }
    run += 1;
  }
  return words;
}

function isBenignLinear(source, seg, words, index, span) {
  if (LINEAR_BENIGN_BEFORE.has(words[index - 1]?.lower)) return true;
  if (LINEAR_BENIGN_AFTER.has(words[index + span]?.lower)) return true;
  if (seg.kind !== SEGMENT.STRING) return false;
  const text = source.slice(seg.start, seg.end);
  if (CSS_TIMING_CONTEXT.test(text)) return true;
  return text.trim().toLowerCase() === LINEAR && EASING_KEY_BEFORE.test(source.slice(0, seg.start));
}

function identifierEnd(source, from) {
  let j = from;
  while (j < source.length && IDENT_CHAR.test(source[j])) j += 1;
  return j;
}

function lineStarts(source) {
  const starts = [0];
  for (let j = 0; j < source.length; j += 1) {
    if (source[j] === "\n") starts.push(j + 1);
  }
  return starts;
}

function lineIndexAt(starts, offset) {
  let lo = 0;
  let hi = starts.length - 1;
  while (lo < hi) {
    const mid = (lo + hi + 1) >> 1;
    if (starts[mid] <= offset) lo = mid;
    else hi = mid - 1;
  }
  return lo;
}

function rustTestRanges(source) {
  const masked = maskRust(source);
  if (hasInnerTestCfg(masked)) return [[0, source.length]];
  return testOnlyRanges(masked);
}

/**
 * 一份源码里的供应商名命中：`{ file, line, vendor, kind, text }`。注释不算；Rust 的
 * `#[cfg(test)]` 条目不算。`lang` 取 LANG 之一。`vendors` 是要找的小写名字集合，缺省为
 * 本检查的 VENDORS；check:model-vendor-literals 用同一套切词换一组名字。
 */
export function findVendorLiterals(source, lang, file = "<inline>", vendors = VENDOR_SET) {
  const exempt = lang === LANG.RUST ? rustTestRanges(source) : [];
  const inExempt = (offset) => exempt.some(([from, to]) => offset >= from && offset < to);
  const starts = lineStarts(source);
  const lines = source.split("\n");
  const hits = [];
  for (const seg of segment(source, lang)) {
    if (seg.kind === SEGMENT.COMMENT) continue;
    const words = wordsOf(source.slice(seg.start, seg.end), seg.start);
    for (let index = 0; index < words.length; index += 1) {
      const word = words[index];
      const next = words[index + 1];
      let vendor = vendors.has(word.lower) ? word.lower : null;
      let span = 1;
      if (!vendor && next && next.run === word.run && vendors.has(word.lower + next.lower)) {
        vendor = word.lower + next.lower;
        span = 2;
      }
      if (!vendor) continue;
      const skip =
        inExempt(word.start) ||
        (vendor === LINEAR && isBenignLinear(source, seg, words, index, span));
      if (!skip) {
        let kind = seg.kind === SEGMENT.STRING ? KIND.STRING : KIND.IDENTIFIER;
        if (kind === KIND.IDENTIFIER && lang === LANG.RUST) {
          const tail = source.slice(identifierEnd(source, word.start), word.start + 240);
          if (MATCH_ARM_TAIL.test(tail)) kind = KIND.MATCH_ARM;
        }
        const line = lineIndexAt(starts, word.start);
        const text = lines[line].trim().slice(0, MAX_TEXT);
        hits.push({ file, line: line + 1, vendor, kind, text });
      }
      index += span - 1;
    }
  }
  return hits;
}

function walk(root, dir, out) {
  const full = path.join(root, dir);
  if (!fs.existsSync(full)) return out;
  for (const entry of fs.readdirSync(full, { withFileTypes: true })) {
    const relative = `${dir}${POSIX_SEP}${entry.name}`;
    if (entry.isDirectory()) walk(root, relative, out);
    else if (langOf(entry.name)) out.push(relative);
  }
  return out;
}

/** 扫描范围内的源码文件（仓库相对、`/` 分隔、排序），尚未剔除测试与 VENDOR_HOMES。 */
export function candidateFiles(root = repo) {
  const files = SCAN_ROOTS.flatMap((dir) => walk(root, dir, []));
  const pyDir = path.join(root, PYTHON_ROOT.dir);
  if (fs.existsSync(pyDir)) {
    for (const entry of fs.readdirSync(pyDir, { withFileTypes: true })) {
      if (!entry.name.startsWith(PYTHON_ROOT.prefix)) continue;
      const relative = `${PYTHON_ROOT.dir}${POSIX_SEP}${entry.name}`;
      if (entry.isDirectory()) walk(root, relative, files);
      else if (langOf(entry.name) === LANG.PYTHON) files.push(relative);
    }
  }
  return [...new Set(files)].sort();
}

/** 实际受检的文件：`{ file, lang, source }`。 */
export function scannedSources(root = repo) {
  const sources = candidateFiles(root)
    .filter((file) => vendorHome(file) === null && !isTestPath(file))
    .map((file) => ({
      file,
      lang: langOf(file),
      source: fs.readFileSync(path.join(root, file), "utf8"),
    }));
  const rustTestOnly = new Set(
    findTestOnlyFiles(sources.filter((item) => item.lang === LANG.RUST)),
  );
  return sources.filter((item) => !rustTestOnly.has(item.file));
}

export function scanRepo(root = repo) {
  const sources = scannedSources(root);
  const hits = sources.flatMap((item) => findVendorLiterals(item.source, item.lang, item.file));
  return { files: sources.length, hits };
}

const KEY_SEP = "\u0000";
const keyOf = (file, pattern) => `${file}${KEY_SEP}${pattern}`;
const isText = (value) => typeof value === "string" && value.trim().length > 0;

/** 校验白名单 JSON：返回 `{ entries, problems }`；problems 非空即失败。 */
export function parseAllowlist(raw, source = ALLOWLIST_FILE) {
  const entries = [];
  const problems = [];
  if (raw === null || typeof raw !== "object" || !Array.isArray(raw.entries)) {
    return { entries, problems: [`${source}: top level must be { entries: [...] }`] };
  }
  const seen = new Set();
  raw.entries.forEach((item, index) => {
    const where = `${source}#${index}`;
    if (item === null || typeof item !== "object" || Array.isArray(item)) {
      problems.push(`${where}: entry must be an object`);
      return;
    }
    const issues = [];
    if (!isText(item.file)) issues.push("file must be a non-empty string");
    if (!VENDOR_SET.has(item.pattern)) issues.push(`pattern must be one of ${VENDORS.join("/")}`);
    if (!Number.isInteger(item.count) || item.count < 1) {
      issues.push("count must be a positive integer");
    }
    if (!isText(item.reason)) issues.push("reason must be a non-empty string");
    if (issues.length > 0) {
      problems.push(...issues.map((text) => `${where}: ${text}`));
      return;
    }
    const entry = {
      file: item.file.trim(),
      pattern: item.pattern,
      count: item.count,
      reason: item.reason.trim(),
    };
    const key = keyOf(entry.file, entry.pattern);
    if (seen.has(key)) {
      problems.push(`${where}: duplicate entry ${entry.file} [${entry.pattern}]`);
      return;
    }
    seen.add(key);
    entries.push(entry);
  });
  return { entries, problems };
}

/** 读白名单；文件不存在时返回 `{ missing: true }`，读坏了作为 problem 报出，不静默放空。 */
export function loadAllowlist(root = repo) {
  const full = path.join(root, ALLOWLIST_FILE);
  if (!fs.existsSync(full)) return { entries: [], problems: [], missing: true };
  try {
    return { ...parseAllowlist(JSON.parse(fs.readFileSync(full, "utf8"))), missing: false };
  } catch (error) {
    return { entries: [], problems: [`${ALLOWLIST_FILE}: ${error.message}`], missing: false };
  }
}

function groupHits(hits) {
  const groups = new Map();
  for (const hit of hits) {
    const key = keyOf(hit.file, hit.vendor);
    if (!groups.has(key)) groups.set(key, { file: hit.file, pattern: hit.vendor, hits: [] });
    groups.get(key).hits.push(hit);
  }
  return groups;
}

/**
 * 命中与白名单对比：
 *   - unlisted：未登记的文件 + 供应商（全部命中）；
 *   - exceeded：命中数超过登记数（`{ file, pattern, allowed, actual, hits }`）；
 *   - lowerable：命中数少于登记数（`{ file, pattern, allowed, actual }`，actual 为 0 表示可删条目）。
 */
export function compareWithAllowlist(hits, entries) {
  const groups = groupHits(hits);
  const listed = new Map(entries.map((entry) => [keyOf(entry.file, entry.pattern), entry]));
  const unlisted = [];
  const exceeded = [];
  const lowerable = [];
  for (const [key, group] of groups) {
    const entry = listed.get(key);
    if (!entry) unlisted.push(...group.hits);
    else if (group.hits.length > entry.count) {
      exceeded.push({ ...group, allowed: entry.count, actual: group.hits.length });
    } else if (group.hits.length < entry.count) {
      lowerable.push({ ...group, allowed: entry.count, actual: group.hits.length });
    }
  }
  for (const [key, entry] of listed) {
    if (!groups.has(key)) {
      lowerable.push({ file: entry.file, pattern: entry.pattern, allowed: entry.count, actual: 0 });
    }
  }
  return { unlisted, exceeded, lowerable };
}

function byFilePattern(a, b) {
  if (a.file !== b.file) return a.file < b.file ? -1 : 1;
  return VENDORS.indexOf(a.pattern) - VENDORS.indexOf(b.pattern);
}

/** 只下调：登记数取 min(登记数, 实际数)，实际为 0 的条目删除；从不新增或上调。 */
export function shrinkAllowlist(entries, hits) {
  const groups = groupHits(hits);
  return entries
    .map((entry) => {
      const actual = groups.get(keyOf(entry.file, entry.pattern))?.hits.length ?? 0;
      return { ...entry, count: Math.min(entry.count, actual) };
    })
    .filter((entry) => entry.count > 0)
    .sort(byFilePattern);
}

/** 首次建档：把当前全部命中登记为存量，理由统一用 `reason`。 */
export function seedAllowlist(hits, reason) {
  const toEntry = (group) => ({
    file: group.file,
    pattern: group.pattern,
    count: group.hits.length,
    reason,
  });
  return [...groupHits(hits).values()].map(toEntry).sort(byFilePattern);
}

export const ALLOWLIST_COMMENT =
  "check:vendor-literals 的存量白名单（docs/0.4.7-外部任务平台CLI来源方案.md §10 U11）：只减不增。" +
  "pattern 是供应商名，count 是该文件里此供应商名在非注释、非测试代码中的命中数；新增条目或调大 count 即失败，" +
  "命中变少后用 `node scripts/check-vendor-literals.mjs --write-allowlist` 下调。";

function writeAllowlist(root, entries) {
  const body = { $comment: ALLOWLIST_COMMENT, entries };
  fs.writeFileSync(path.join(root, ALLOWLIST_FILE), `${JSON.stringify(body, null, 2)}\n`, "utf8");
}

const formatHit = (hit) => `  ${hit.file}:${hit.line} [${hit.vendor}/${hit.kind}] ${hit.text}`;

function report({ files, unlisted, exceeded, lowerable, listedHits, entryCount }) {
  let failed = false;
  if (unlisted.length > 0) {
    failed = true;
    console.error(
      "vendor literals: vendor names in business code; move the difference into PlatformSpec data " +
        "(issues/platform/table.rs, specs/) or issues/platform/adapters/, and read it via SourceId:",
    );
    unlisted.forEach((hit) => console.error(formatHit(hit)));
  }
  if (exceeded.length > 0) {
    failed = true;
    console.error(`vendor literals: allowlisted counts exceeded (${ALLOWLIST_FILE} only shrinks):`);
    for (const item of exceeded) {
      console.error(`  ${item.file} [${item.pattern}] ${item.actual} > ${item.allowed}`);
      item.hits.forEach((hit) => console.error(`  ${formatHit(hit)}`));
    }
  }
  if (lowerable.length > 0) {
    console.log(
      "vendor literals: counts went down, lower the allowlist " +
        "(node scripts/check-vendor-literals.mjs --write-allowlist):",
    );
    for (const item of lowerable) {
      const action = item.actual === 0 ? "remove entry" : `${item.allowed} -> ${item.actual}`;
      console.log(`  ${item.file} [${item.pattern}] ${action}`);
    }
  }
  if (!failed) {
    console.log(
      `vendor literals: ${files} files ok (${listedHits} allowlisted hits in ${entryCount} entries)`,
    );
  }
  return failed;
}

const SEED_FLAG = "--seed";
const WRITE_FLAG = "--write-allowlist";
const REASON_FLAG = "--reason=";

export function main(argv = process.argv.slice(2), root = repo) {
  const { files, hits } = scanRepo(root);
  const allowlist = loadAllowlist(root);
  if (allowlist.problems.length > 0) {
    console.error("vendor literals: invalid allowlist:");
    allowlist.problems.forEach((text) => console.error(`  ${text}`));
    return 1;
  }
  if (argv.includes(WRITE_FLAG)) {
    if (allowlist.missing) {
      const reason = argv.find((arg) => arg.startsWith(REASON_FLAG))?.slice(REASON_FLAG.length);
      if (!argv.includes(SEED_FLAG) || !isText(reason)) {
        const usage = `${WRITE_FLAG} ${SEED_FLAG} ${REASON_FLAG}"..."`;
        console.error(`vendor literals: ${ALLOWLIST_FILE} is missing; seeding needs ${usage}`);
        return 1;
      }
      const seeded = seedAllowlist(hits, reason.trim());
      writeAllowlist(root, seeded);
      console.log(`vendor literals: seeded ${seeded.length} entries (${hits.length} hits)`);
      return 0;
    }
    const shrunk = shrinkAllowlist(allowlist.entries, hits);
    writeAllowlist(root, shrunk);
    allowlist.entries = shrunk;
  }
  const { unlisted, exceeded, lowerable } = compareWithAllowlist(hits, allowlist.entries);
  const listedHits = hits.length - unlisted.length;
  const failed = report({
    files,
    unlisted,
    exceeded,
    lowerable,
    listedHits,
    entryCount: allowlist.entries.length,
  });
  return failed ? 1 : 0;
}

const invokedDirectly =
  process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (invokedDirectly) process.exit(main());
