#!/usr/bin/env node
// 纯终端版 zip 的出包检查（对齐文档 `tui-合入出包对齐-1124.md` 第 3b 节）。
//
// 用法：node scripts/check-tui-dist.mjs [--flavor team|me] [<zip 路径>]
//   默认 dist-tui/stabledge-tui-<tauri.conf version>-windows-x64.zip；`--flavor me` 默认
//   dist-tui/stabledge-me-tui-<叠了 tauri.me.conf.json 的 version>-windows-x64.zip。
//   STABLEDGE_RELEASE_SIGNED=1 时另验包里我们自己出的 exe 的 Authenticode。
//
// 检查项：
//   1. 解压到系统临时目录下的新目录（断言不在仓库里、不在 PATH 里），查完删掉；
//   2. `stabledge-tui --version` 退出码 0，版本等于 tauri.conf.json 的 version；
//   3. `stabledge-tui --self-check` 在 SELF_CHECK_TIMEOUT_MS 内退出码 0：客户端带
//      `--tui-self-check <隔离根>` 拉起包里的 stabledge-host，宿主在隔离的临时数据根里起来、
//      桥能连上、`host.shutdown` 后退出；不弹窗口；并核对正式数据根的桥文件前后没被动过；
//   4. `--help` 里没有调试用的环境变量名（HELP_FORBIDDEN_ENV_PATTERNS）和 `[debug]` 行；
//   5. 包里所有文件按 release-literals.mjs 的规则查地址明文；
//   6. SIGNED=1：stabledge-tui / agent-sidecar / channel-connector 签名 Valid；
//   7. 按形态（tui-dist-flavor.mjs）：包根的文件名没有空格；Me 包里没有团队版名字的随包程序和图形版
//      主程序，LICENSE、NOTICE 和 export/me-root/ 的逐字节相同；Me 包的自有 exe 里没有团队版更新公钥，
//      桥的两端（bridgeEndExecutables）里没有被剥的团队桥方法名（ownForbiddenLiterals，匹配口径同
//      release-literals 的自有文件一档）。
//   8. Me 包：端到端自检（check-me-tui-e2e.mjs）——包里的宿主不要登录、列了 me.models，首次没有服务商，
//      用本地假 OpenAI 兼容服务配一个模型，/models 读得到，`stabledge-tui exec` 发一条消息拿到回复。
// 子进程都去掉 STABLEDGE_TUI_* / STABLEDGE_E2E* / STABLEDGE_DEV* 环境变量再跑，免得本机调试
// 设置把检查带偏。

import { execFileSync, spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

import { versionIssue } from "./check-bundle-tui.mjs";
import { runMeTuiE2e } from "./check-me-tui-e2e.mjs";
import { findForbiddenLiterals, scanTreeForLiterals } from "./release-literals.mjs";
import {
  archiveExt,
  BIN_NAME,
  DEFAULT_OUT,
  exeSuffix,
  HOST_BIN_NAME,
  ownExecutables,
} from "./tui-dist-lib.mjs";
import {
  FLAVORS,
  flavorConf,
  flavorDistName,
  forbiddenEntries,
  licenseEntries,
  ME,
  ownForbiddenLiterals,
  splitFlavorArg,
  TEAM,
} from "./tui-dist-flavor.mjs";
import { verifyWindowsFile } from "./windows-sign.mjs";

const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
/** 自检总时限（客户端自己的上限是 8 秒，这里多给宿主退出的余量）。 */
export const SELF_CHECK_TIMEOUT_MS = 10_000;
const QUICK_TIMEOUT_MS = 30_000;
const TEMP_PREFIX = "stabledge-tui-dist-check-";
const RM_RETRIES = 5;
const RM_RETRY_DELAY_MS = 500;
const LOG = "[check:tui-dist]";

/** `--help`（release 构建）里不许出现的调试 / 测试用环境变量名。 */
export const HELP_FORBIDDEN_ENV_PATTERNS = Object.freeze([
  /STABLEDGE_DEV\w*/,
  /STABLEDGE_TUI_\w+/,
  /STABLEDGE_E2E\w*/,
  /\b[A-Z0-9_]+_DEBUG\b/,
  /\b[A-Z0-9_]*_TEST[A-Z0-9_]*\b/,
  /\bRUST_LOG\b/,
  /\bRUST_BACKTRACE\b/,
]);
/** debug 构建才打印的那行的标记。 */
export const HELP_DEBUG_MARKER = "[debug]";
/** 跑被测程序前从环境里去掉的前缀。 */
export const SANITIZED_ENV_PREFIXES = Object.freeze([
  "STABLEDGE_TUI_",
  "STABLEDGE_E2E",
  "STABLEDGE_DEV",
]);
/** 正式数据根的桥文件（Windows：%APPDATA%\<形态数据目录>\tui-bridge.json），只 stat 不读。 */
const BRIDGE_FILE_NAME = "tui-bridge.json";

export function helpIssues(text) {
  const issues = [];
  for (const pattern of HELP_FORBIDDEN_ENV_PATTERNS) {
    const hit = pattern.exec(text);
    if (hit) issues.push(`--help 里出现调试用的环境变量名 ${hit[0]}`);
  }
  if (text.includes(HELP_DEBUG_MARKER)) issues.push("--help 里有 debug 构建才有的说明行");
  return issues;
}

export function sanitizedEnv(env) {
  return Object.fromEntries(
    Object.entries(env).filter(
      ([key]) => !SANITIZED_ENV_PREFIXES.some((prefix) => key.toUpperCase().startsWith(prefix)),
    ),
  );
}

const sameOrInside = (child, parent, platform) => {
  const norm = (p) => (platform === "win32" ? path.resolve(p).toLowerCase() : path.resolve(p));
  const rel = path.relative(norm(parent), norm(child));
  return rel === "" || (!rel.startsWith("..") && !path.isAbsolute(rel));
};

/** 解压目录必须干净：不在仓库里，PATH 里也没有它或它下面的目录。返回问题或 null。 */
export function extractDirIssue(dir, { repoRoot, pathValue = "", platform = process.platform }) {
  if (sameOrInside(dir, repoRoot, platform)) return `解压目录在仓库里：${dir}`;
  const delimiter = platform === "win32" ? ";" : ":";
  const entries = pathValue.split(delimiter).filter(Boolean);
  if (entries.some((entry) => sameOrInside(entry, dir, platform))) {
    return `解压目录在 PATH 里：${dir}`;
  }
  return null;
}

/** spawnSync 结果 → 问题描述；正常返回 null。 */
export function runIssue(label, result, timeoutMs) {
  if (result.error?.code === "ETIMEDOUT") return `${label} 超过 ${timeoutMs / 1000} 秒没退出`;
  if (result.error) return `${label} 启动失败：${result.error.message}`;
  if (result.status !== 0) {
    const stderr = String(result.stderr ?? "").trim();
    const detail = stderr.split(/\r?\n/).at(-1) ?? "";
    return `${label} 退出码 ${result.status}${detail ? `：${detail}` : ""}`;
  }
  return null;
}

/** 文件的「存在 + mtime + 大小」指纹；不存在时为 "absent"。 */
export function fileFingerprint(file, stat = fs.statSync) {
  try {
    const info = stat(file);
    return `${info.mtimeMs}:${info.size}`;
  } catch {
    return "absent";
  }
}

export function defaultZipPath(
  repoRoot,
  version,
  platform = process.platform,
  flavor = FLAVORS[TEAM],
) {
  const name = flavorDistName(flavor, version, platform);
  return path.join(repoRoot, DEFAULT_OUT, `${name}${archiveExt(platform)}`);
}

/** 包里（相对包根，`/` 分隔）按形态不该有的东西：文件名带空格、禁用的 exe。 */
export function layoutIssues(files, flavor, platform = process.platform) {
  const issues = [];
  // 只查包根这一层（我们自己放的 exe、说明、许可、标记）：第三方运行时里本来就有带空格的
  // 文件（如 setuptools 的 `script (dev).tmpl`），不归我们管。
  const spaced = files.filter((rel) => !rel.includes("/") && rel.includes(" "));
  for (const rel of spaced.slice(0, 5)) issues.push(`文件名有空格：${rel}`);
  const present = new Set(files);
  for (const rel of forbiddenEntries(flavor, platform)) {
    if (present.has(rel)) issues.push(`${flavor.id} 包里不该有 ${rel}`);
  }
  return issues;
}

/** 许可文件要和仓库里的原文件逐字节相同（Me：export/me-root/ 的 LICENSE、NOTICE）。 */
export function licenseIssues(root, repo, flavor, read = fs.readFileSync) {
  const issues = [];
  for (const { from, to } of licenseEntries(repo, flavor)) {
    let packed;
    try {
      packed = read(path.join(root, to));
    } catch {
      issues.push(`包根没有 ${to}`);
      continue;
    }
    if (!Buffer.from(packed).equals(Buffer.from(read(from)))) {
      issues.push(`${to} 和 ${path.relative(repo, from)} 不一致`);
    }
  }
  return issues;
}

/** 公钥这类长串在报错里只留开头。 */
const LITERAL_PREVIEW = 24;

/** 自有 exe（`rels`，相对包根）里不许有的字面量：纯子串，latin1 与 UTF-16LE 各查一遍。缺的文件由别的检查报。 */
export function ownLiteralIssues(root, rels, literals, read = fs.readFileSync) {
  if (literals.length === 0) return [];
  return rels.flatMap((rel) => {
    let bytes;
    try {
      bytes = read(path.join(root, rel));
    } catch {
      return [];
    }
    return findForbiddenLiterals(bytes, literals).map(
      (literal) => `${rel}：含 Me 包不许有的字面量 ${literal.slice(0, LITERAL_PREVIEW)}`,
    );
  });
}

/** 终端桥的两端（相对包根）：被剥的桥方法名只可能编进这两个程序。 */
export const bridgeEndExecutables = (platform = process.platform) =>
  [BIN_NAME, HOST_BIN_NAME].map((name) => `${name}${exeSuffix(platform)}`);

function listFiles(root, rel = "") {
  return fs.readdirSync(path.join(root, rel), { withFileTypes: true }).flatMap((entry) => {
    const child = rel ? `${rel}/${entry.name}` : entry.name;
    return entry.isDirectory() ? listFiles(root, child) : [child];
  });
}

function realBridgeFile(flavor) {
  const base = process.platform === "win32" ? process.env.APPDATA : process.env.XDG_CONFIG_HOME;
  return base ? path.join(base, flavor.dataDir, BRIDGE_FILE_NAME) : null;
}

function run(exe, args, timeoutMs, env) {
  return spawnSync(exe, args, {
    encoding: "utf8",
    timeout: timeoutMs,
    windowsHide: true,
    stdio: ["ignore", "pipe", "pipe"],
    env,
  });
}

function checkExtracted(root, version, flavor, issues) {
  const exe = path.join(root, `${BIN_NAME}${exeSuffix(process.platform)}`);
  if (!fs.existsSync(exe)) {
    issues.push(`包里没有 ${path.basename(exe)}（解压后应在 ${path.basename(root)}/ 下）`);
    return;
  }
  const env = sanitizedEnv(process.env);
  const versionProblem = versionIssue(run(exe, ["--version"], QUICK_TIMEOUT_MS, env), version);
  if (versionProblem) issues.push(versionProblem);
  else console.log(`${LOG} --version = ${version}`);

  const bridge = realBridgeFile(flavor);
  const before = bridge ? fileFingerprint(bridge) : null;
  const started = Date.now();
  const selfCheck = run(exe, ["--self-check"], SELF_CHECK_TIMEOUT_MS, env);
  const selfIssue = runIssue("--self-check", selfCheck, SELF_CHECK_TIMEOUT_MS);
  if (selfIssue) issues.push(selfIssue);
  else console.log(`${LOG} --self-check 通过（${Date.now() - started} ms）`);
  if (bridge && fileFingerprint(bridge) !== before) {
    issues.push("--self-check 改动了正式数据根下的 tui-bridge.json（应只用临时数据目录）");
  }

  const help = run(exe, ["--help"], QUICK_TIMEOUT_MS, env);
  const helpRun = runIssue("--help", help, QUICK_TIMEOUT_MS);
  issues.push(...(helpRun ? [helpRun] : helpIssues(help.stdout ?? "")));
}

/** Me 包跑端到端自检，失败记一条。 */
async function meEndToEnd(root, issues) {
  const hostExe = path.join(root, `${HOST_BIN_NAME}${exeSuffix(process.platform)}`);
  const clientExe = path.join(root, `${BIN_NAME}${exeSuffix(process.platform)}`);
  try {
    await runMeTuiE2e({ hostExe, clientExe, repo: REPO });
    console.log(`${LOG} Me 端到端自检通过`);
  } catch (error) {
    issues.push(`Me 端到端自检：${error.message}`);
  }
}

async function main() {
  const { flavor, rest } = splitFlavorArg(process.argv.slice(2));
  const conf = flavorConf(path.join(REPO, "src-tauri"), flavor);
  const { version } = conf;
  const zip = path.resolve(rest[0] ?? defaultZipPath(REPO, version, process.platform, flavor));
  if (!fs.existsSync(zip)) throw new Error(`没找到 ${zip}；先跑 node scripts/tui-dist.mjs`);
  const temp = fs.mkdtempSync(path.join(os.tmpdir(), TEMP_PREFIX));
  const issues = [];
  try {
    const dirIssue = extractDirIssue(temp, { repoRoot: REPO, pathValue: process.env.PATH });
    if (dirIssue) throw new Error(dirIssue);
    execFileSync("tar", ["-xf", zip, "-C", temp], { stdio: "inherit" });
    const root = path.join(temp, flavorDistName(flavor, version));
    checkExtracted(root, version, flavor, issues);
    if (flavor === FLAVORS[ME]) await meEndToEnd(root, issues);
    issues.push(...layoutIssues(listFiles(root), flavor));
    issues.push(...licenseIssues(root, REPO, flavor));
    const literals = scanTreeForLiterals(root);
    issues.push(...literals.issues);
    const own = ownExecutables(conf).map(({ rel }) => rel);
    const forbidden = ownForbiddenLiterals(flavor, REPO);
    issues.push(...ownLiteralIssues(root, own, forbidden.everyExe));
    issues.push(...ownLiteralIssues(root, bridgeEndExecutables(), forbidden.bridgeEnds));
    for (const note of literals.notes) console.log(`${LOG} ${note}`);
    if (process.env.STABLEDGE_RELEASE_SIGNED === "1") {
      for (const { rel } of ownExecutables(conf)) {
        if (verifyWindowsFile(path.join(root, rel)) !== 0) issues.push(`${rel} 签名不是 Valid`);
        else console.log(`${LOG} ${rel} 签名 Valid`);
      }
    } else {
      console.log(`${LOG} 跳过验签（STABLEDGE_RELEASE_SIGNED != 1）`);
    }
  } finally {
    try {
      fs.rmSync(temp, {
        recursive: true,
        force: true,
        maxRetries: RM_RETRIES,
        retryDelay: RM_RETRY_DELAY_MS,
      });
    } catch (error) {
      console.warn(`${LOG} 临时目录没删掉（可手动删）：${temp} — ${error.message}`);
    }
  }
  for (const issue of issues) console.error(`${LOG} FAIL: ${issue}`);
  if (issues.length > 0) process.exit(1);
  console.log(`${LOG} OK · ${path.basename(zip)}`);
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().catch((error) => {
    console.error(`${LOG} FAIL: ${error.message}`);
    process.exit(1);
  });
}
