#!/usr/bin/env node
/**
 * Linux 上的 clippy 对账：告警不许比账本（clippy-ledger.json）多。
 *
 * Windows 那边的 clippy 是 0 告警；Linux 上有一批「这个平台用不到」的告警（多数是 dead_code），
 * 一次清不完，所以先记账、只许变少：
 *
 *   - 账本一条 = 包 + 告警种类 + 文件 + 项名，外加这个键下有几处（count）；
 *   - 这次比账本多：红。要么修掉，要么手改账本加进去（提交里说明为什么）；
 *   - 这次比账本少：只提示。--write-lower 把账本调低，它只会调低和删条目，不会加、不会调高；
 *   - clippy 报了错、或者没跑完：红，哪怕一条告警都没有。
 *
 * 项名取编译器标出来的那段源码的第一行（连续空白并成一个空格，超过 120 个字符截断）。
 * 不记行号和告警原话：上面加一行代码、换个工具链小版本，都不该让账本变。
 * 同一处告警在库和库的测试构建里各报一遍，所以同一个键下按「行:列」去重。
 *
 * 用法（在仓库根）：
 *   node scripts/linux/check-clippy-ledger.mjs [--write-lower]   自己跑 cargo clippy 再比（只在 Linux 上）
 *     --write-lower：没有红的时候，把变少的写回账本
 *   node scripts/linux/check-clippy-ledger.mjs --from <文件>     比一份已经跑出来的 --message-format=json 输出，只比不写
 *     [--rustc-version "<rustc -V 的输出>"]   那份输出是哪个工具链跑的
 *
 * 调低账本只认「这次自己在 Linux 上、用账本记的那条命令和那个工具链、完整跑完」的输出：
 *   - --from 给的输出看不出是在哪个系统、带什么参数跑的（rustc -V 里没有系统名），所以它和 --write-lower 不能同用；
 *   - 工具链和账本记的不一样、或者取不到时：照常比、照常出结果，但不写账本。
 *     升级工具链时先手改账本的 toolchain.rustc，再调低。
 * 照别处跑出来的输出调低，账本会被调得过低甚至清空：下一次真跑就红，条目还得手工加回去。
 */
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

import { CHECK_EXIT } from "./package-constants.mjs";

const DESKTOP_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");

export const CHECK_NAME = "check:clippy-linux";
/** 以下两个路径相对仓库根。 */
export const LEDGER_FILE = "scripts/linux/clippy-ledger.json";
const SCRIPT_FILE = "scripts/linux/check-clippy-ledger.mjs";
/**
 * 打开的 feature：团队版的全部 feature。不用 --all-features：`me` 与 `codegen` 互斥
 * （TypeScript 绑定只从团队版生成，同开是编译错），Me 形态不在这本账里。
 */
export const CLIPPY_FEATURES = [
  "gui",
  "dictation",
  "focus-screen",
  "custom-protocol",
  "codegen",
  "terminal-host",
];
/** 账本是照这条命令记的；要改就连账本一起重记。 */
export const CLIPPY_ARGS = [
  "clippy",
  "--manifest-path",
  "src-tauri/Cargo.toml",
  "--all-targets",
  "--features",
  CLIPPY_FEATURES.join(","),
  "--message-format=json",
];
export const ITEM_MAX = 120;
export const NO_FILE = "(no file)";
export const NO_LINT = "(no lint name)";

const KEY_FIELDS = ["package", "lint", "file", "item"];
const SUMMARY_MESSAGE = /^\d+ warnings? emitted$/;
const SHOWN_ERRORS = 20;
/** cargo 的 JSON 输出一次全收进内存，给足余量（现在不到 1 MB）。 */
const MAX_OUTPUT_BYTES = 512 * 1024 * 1024;

export const keyOf = (entry) => JSON.stringify(KEY_FIELDS.map((field) => entry[field]));
const shown = (entry) => KEY_FIELDS.map((field) => entry[field]).join(" | ");
const total = (entries) => entries.reduce((sum, entry) => sum + entry.count, 0);

/** cargo 的 package_id 里的包名；新旧两种写法都认。 */
export function packageName(id) {
  const text = String(id ?? "");
  const cut = text.lastIndexOf("#");
  if (cut < 0) return text.split(" ")[0] || "?";
  const tail = text.slice(cut + 1);
  if (tail.includes("@")) return tail.split("@")[0];
  return text.slice(0, cut).split("/").at(-1) || "?";
}

/** 宏展开出来的位置，往外找到写在源码里的那一处。 */
function outermost(span) {
  let at = span;
  while (at.expansion?.span) at = at.expansion.span;
  return at;
}

function squeezed(text) {
  return Array.from(text.trim().replace(/\s+/g, " ")).slice(0, ITEM_MAX).join("");
}

/** 编译器标出来的那段源码的第一行；跨行的只取到第一行末尾。 */
export function itemOf(span) {
  const first = span.text?.[0];
  if (!first) return "";
  const chars = Array.from(first.text);
  const end = span.text.length === 1 ? first.highlight_end - 1 : chars.length;
  return squeezed(chars.slice(first.highlight_start - 1, end).join(""));
}

/** 一条告警落在哪几处。没标位置的（少见）按告警的第一行记一处，免得它悄悄溜过去。 */
function placesOf(message, text) {
  const said = squeezed(text.split("\n")[0]);
  const primary = (message.spans ?? []).filter((span) => span.is_primary).map(outermost);
  if (primary.length === 0) return [{ file: NO_FILE, item: said, at: "0:0" }];
  return primary.map((span) => ({
    file: span.file_name.replaceAll("\\", "/"),
    item: itemOf(span) || said,
    at: `${span.line_start}:${span.column_start}`,
  }));
}

const BY_KEY_FIELDS = (a, b) => {
  for (const field of ["package", "file", "lint", "item"]) {
    if (a[field] !== b[field]) return a[field] < b[field] ? -1 : 1;
  }
  return 0;
};

/**
 * 读 `cargo clippy --message-format=json` 的标准输出。
 * 返回 { entries, errors, finished, unparsed }；finished 是 true/false，输出里没有收尾那条时是 null。
 */
export function readDiagnostics(text) {
  const seen = new Map();
  const errors = [];
  let finished = null;
  let unparsed = 0;
  for (const line of text.split(/\r?\n/)) {
    if (!line.startsWith("{")) continue;
    let record;
    try {
      record = JSON.parse(line);
    } catch {
      unparsed += 1;
      continue;
    }
    if (record.reason === "build-finished") finished = record.success === true;
    if (record.reason !== "compiler-message") continue;
    const { message } = record;
    const level = String(message?.level ?? "");
    const said = String(message?.message ?? "");
    if (level.startsWith("error")) {
      errors.push(`${said} @ ${message.spans?.[0]?.file_name ?? NO_FILE}`);
      continue;
    }
    if (level !== "warning" || SUMMARY_MESSAGE.test(said)) continue;
    const head = { package: packageName(record.package_id), lint: message.code?.code ?? NO_LINT };
    for (const place of placesOf(message, said)) {
      const entry = { ...head, file: place.file, item: place.item };
      const found = seen.get(keyOf(entry)) ?? { entry, at: new Set() };
      found.at.add(place.at);
      seen.set(keyOf(entry), found);
    }
  }
  const entries = [...seen.values()].map(({ entry, at }) => ({ ...entry, count: at.size }));
  return { entries: entries.sort(BY_KEY_FIELDS), errors, finished, unparsed };
}

/** 账本文件自身的毛病（手改出来的）。 */
export function ledgerIssues(ledger) {
  if (!Array.isArray(ledger?.entries)) return ["账本里没有 entries 数组"];
  const issues = [];
  const keys = new Set();
  for (const [index, entry] of ledger.entries.entries()) {
    const where = `第 ${index + 1} 条`;
    if (KEY_FIELDS.some((field) => typeof entry?.[field] !== "string" || entry[field] === "")) {
      issues.push(`${where}缺 ${KEY_FIELDS.join("、")} 里的某一项`);
      continue;
    }
    if (!Number.isInteger(entry.count) || entry.count < 1)
      issues.push(`${where}的 count 不是正整数`);
    if (keys.has(keyOf(entry))) issues.push(`${where}和前面的重复：${shown(entry)}`);
    keys.add(keyOf(entry));
  }
  return issues;
}

/** 和账本比：extra 是这次多出来的（红），fewer 是这次少了的（只提示）。 */
export function compareWithLedger(ledgerEntries, nowEntries) {
  const before = new Map(ledgerEntries.map((entry) => [keyOf(entry), entry.count]));
  const now = new Map(nowEntries.map((entry) => [keyOf(entry), entry.count]));
  const extra = nowEntries
    .filter((entry) => entry.count > (before.get(keyOf(entry)) ?? 0))
    .map((entry) => ({ ...entry, ledger: before.get(keyOf(entry)) ?? 0 }));
  const fewer = ledgerEntries
    .filter((entry) => (now.get(keyOf(entry)) ?? 0) < entry.count)
    .map((entry) => ({ ...entry, now: now.get(keyOf(entry)) ?? 0 }));
  return { extra, fewer };
}

/** 调低以后的账本：每条取「账本和这次」里小的那个，到 0 的删掉；不加条目、不调高，别的字段原样留着。 */
export function loweredLedger(ledger, nowEntries) {
  const now = new Map(nowEntries.map((entry) => [keyOf(entry), entry.count]));
  const entries = ledger.entries
    .map((entry) => ({ ...entry, count: Math.min(entry.count, now.get(keyOf(entry)) ?? 0) }))
    .filter((entry) => entry.count > 0);
  return { ...ledger, entries };
}

/** 这次的工具链不是账本记的那个（或者取不到）时，返回不能调低的原因；是同一个就返回 null。 */
export function lowerBlockedBy(ledger, rustcVersion) {
  const recorded = ledger.toolchain?.rustc;
  if (!rustcVersion) return "取不到这次的工具链版本（rustc -V 没跑成）";
  if (recorded === rustcVersion) return null;
  const fix = "升级工具链时先手改账本的 toolchain.rustc，再调低";
  return `账本是用「${recorded ?? "没记"}」记的，这次是「${rustcVersion}」；${fix}`;
}

/** 给了 --write-lower 而这次不写账本的原因；能写时返回 null。 */
export function notLoweredBecause({ exitCode, lowered, ledger, rustcVersion }) {
  if (exitCode !== CHECK_EXIT.OK) return "有红的时候不调";
  if (!lowered) return "没有变少的";
  return lowerBlockedBy(ledger, rustcVersion);
}

function toolchainLines(ledger, rustcVersion) {
  const recorded = ledger.toolchain?.rustc;
  if (!rustcVersion) return ["  提示：不知道这次是哪个工具链跑的，没和账本记的比"];
  if (recorded === rustcVersion) return [];
  const note = "工具链不一样时告警可能跟着变；这一条只是提示，不影响这次比的结果";
  return [`  提示：账本是用「${recorded ?? "没记"}」记的，这次是「${rustcVersion}」。${note}`];
}

function failureLines(got, extra) {
  const lines = [];
  if (got.finished !== true) {
    lines.push("  clippy 没跑完（输出里没有成功收尾的那一条），这次的结果不算数");
  }
  if (got.errors.length > 0) lines.push(`  clippy 报了 ${got.errors.length} 个错：`);
  for (const error of got.errors.slice(0, SHOWN_ERRORS)) lines.push(`    ${error}`);
  if (extra.length > 0) {
    const more = extra.reduce((sum, entry) => sum + entry.count - entry.ledger, 0);
    lines.push(`  比账本多 ${more} 处。修掉，或者手改 ${LEDGER_FILE} 加进去并在提交里说明：`);
  }
  for (const entry of extra) {
    lines.push(`    + ${shown(entry)}（这次 ${entry.count} 处，账本 ${entry.ledger} 处）`);
  }
  return lines;
}

/**
 * 比一次；不读写文件、不退出进程，便于测试。
 * 返回 { exitCode, lines, lowered }；lowered 只在「没有红、而且确实变少了」时有，是调低以后的账本。
 */
export function runClippyLedgerCheck({ ledger, clippyOutput, rustcVersion }) {
  const broken = ledgerIssues(ledger);
  if (broken.length > 0) {
    const lines = [
      `[${CHECK_NAME}] ${LEDGER_FILE} 本身有问题：`,
      ...broken.map((item) => `  - ${item}`),
    ];
    return { exitCode: CHECK_EXIT.FAILED, lines };
  }
  const got = readDiagnostics(clippyOutput);
  const { extra, fewer } = compareWithLedger(ledger.entries, got.entries);
  const size = (entries) => `${entries.length} 个键、${total(entries)} 处`;
  const counts = `账本 ${size(ledger.entries)}；这次 ${size(got.entries)}`;
  const failed = failureLines(got, extra);
  const lines = [`[${CHECK_NAME}] ${failed.length > 0 ? "没过" : "OK"}（${counts}）`, ...failed];
  if (got.unparsed > 0) lines.push(`  提示：输出里有 ${got.unparsed} 行读不成 JSON`);
  lines.push(...toolchainLines(ledger, rustcVersion));
  if (failed.length > 0) return { exitCode: CHECK_EXIT.FAILED, lines };
  if (fewer.length === 0) return { exitCode: CHECK_EXIT.OK, lines };
  const less = fewer.reduce((sum, entry) => sum + entry.count - entry.now, 0);
  lines.push(`  提示：比账本少 ${less} 处，可以加 --write-lower 把账本调低：`);
  for (const entry of fewer) {
    lines.push(`    - ${shown(entry)}（账本 ${entry.count} 处，这次 ${entry.now} 处）`);
  }
  return { exitCode: CHECK_EXIT.OK, lines, lowered: loweredLedger(ledger, got.entries) };
}

export function parseArgs(argv) {
  const options = { from: null, rustcVersion: null, writeLower: false };
  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index];
    if (arg === "--write-lower") options.writeLower = true;
    else if (arg === "--from" && argv[index + 1]) options.from = argv[(index += 1)];
    else if (arg === "--rustc-version" && argv[index + 1])
      options.rustcVersion = argv[(index += 1)];
    else return null;
  }
  // 别处跑出来的输出只比不写，见文件头。
  if (options.from && options.writeLower) return null;
  return options;
}

function firstLineOf(command, args) {
  const result = spawnSync(command, args, { cwd: DESKTOP_ROOT, encoding: "utf-8" });
  return result.status === 0 ? result.stdout.split("\n")[0].trim() : null;
}

/** 自己跑一遍 clippy：cargo 的进度照常打到终端，JSON 收回来。 */
function clippyOutputFromCargo() {
  const result = spawnSync("cargo", CLIPPY_ARGS, {
    cwd: DESKTOP_ROOT,
    encoding: "utf-8",
    maxBuffer: MAX_OUTPUT_BYTES,
    stdio: ["ignore", "pipe", "inherit"],
  });
  if (result.error) throw new Error(`cargo 起不来：${result.error.message}`);
  return result.stdout;
}

function main(argv) {
  const options = parseArgs(argv);
  if (!options) {
    const flags = '[--write-lower] | --from <cargo 的 JSON 输出> [--rustc-version "<rustc -V>"]';
    console.error(`用法：node ${SCRIPT_FILE} ${flags}`);
    console.error("  --write-lower 不能和 --from 同用：调低账本只认这次自己跑出来的输出");
    return CHECK_EXIT.USAGE;
  }
  if (!options.from && process.platform !== "linux") {
    console.error(
      `[${CHECK_NAME}] 账本记的是 Linux 上的告警，只在 Linux 上跑；别的系统上请用 --from`,
    );
    return CHECK_EXIT.UNSUPPORTED_PLATFORM;
  }
  const ledgerPath = path.join(DESKTOP_ROOT, LEDGER_FILE);
  const ledger = JSON.parse(fs.readFileSync(ledgerPath, "utf-8"));
  const clippyOutput = options.from
    ? fs.readFileSync(options.from, "utf-8")
    : clippyOutputFromCargo();
  const rustcVersion = options.from ? options.rustcVersion : firstLineOf("rustc", ["-V"]);
  const { exitCode, lines, lowered } = runClippyLedgerCheck({ ledger, clippyOutput, rustcVersion });
  for (const line of lines) (exitCode === CHECK_EXIT.OK ? console.log : console.error)(line);
  if (!options.writeLower) return exitCode;
  const why = notLoweredBecause({ exitCode, lowered, ledger, rustcVersion });
  if (why) {
    console.log(`  没有动 ${LEDGER_FILE}：${why}`);
    return exitCode;
  }
  fs.writeFileSync(ledgerPath, `${JSON.stringify(lowered, null, 2)}\n`);
  const now = `${lowered.entries.length} 个键、${total(lowered.entries)} 处`;
  console.log(`  已把 ${LEDGER_FILE} 调低到 ${now}`);
  return exitCode;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    process.exit(main(process.argv.slice(2)));
  } catch (err) {
    console.error(`[${CHECK_NAME}] ${err.message}`);
    process.exit(CHECK_EXIT.FAILED);
  }
}
