#!/usr/bin/env node
/**
 * StablEdge Me 形态门禁（me 分支专有）：保证团队版与 Me 的数据隔离不被后续合并悄悄打破。
 *
 * 用法：
 *   node scripts/check-me-flavor.mjs          静态检查（秒级；dev-me / build-me 前自动运行）
 *   node scripts/check-me-flavor.mjs --full   静态检查 + me 形态的 cargo check 与形态相关 Rust 单测
 *
 * 静态检查：
 *   1. 形态标识被重新写死：会落盘或占系统级名字的值只允许出现在 src-tauri/src/flavor.rs
 *      （业务代码经 product.rs 引用）；测试代码与旧版指令文件路径除外。
 *   2. tauri.me.conf.json 与 flavor.rs、团队版配置漂移（产品名、identifier、scheme、窗口定义、
 *      updater、externalBin、安装钩子），Me 进程映像名落进团队版安装器的 taskkill 名单。
 *   3. ALL_PROJECT_PRIVATE_ENTRIES 缺条目、sidecar 不注入 STABLEDGE_FLAVOR（sidecar/command.rs）、Cargo feature 缺失。
 *   4. 前端能力位、终端客户端形态名与 flavor.rs 漂移（check-me-flavor-mirror.mjs）。
 *   5. 登记点之外对被剥路径的引用只降不升（me-strip-scan.mjs，清单 export/me-strip.list）。
 *   6. 宿主每个凭据租约调用点都已登记，用模型的路径先判能力位（check-me-broker-calls.mjs，P-004）。
 */

import { spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import {
  capsMirrorFailures,
  strippedCommandsMirrorFailures,
  tuiMirrorFailures,
} from "./check-me-flavor-mirror.mjs";
import { credentialCallScan } from "./check-me-broker-calls.mjs";
import { BASE_CONF, ME_CONF, readJson, tauriConfigFailures } from "./check-me-flavor-configs.mjs";
import { noLanggraphFailures } from "./check-me-no-langgraph.mjs";
import { isExportedTree, meStripFailures } from "./me-strip-scan.mjs";
import { mhBundleCheck } from "./me-mh-bundle.mjs";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const SRC_TAURI = path.join(ROOT, "src-tauri");
const RUST_SRC = path.join(SRC_TAURI, "src");
const FLAVOR_RS = path.join(RUST_SRC, "flavor.rs");
const SOURCE_OF_TRUTH = new Set(["flavor.rs", "product.rs"]);
const CARGO_TOML = path.join(SRC_TAURI, "Cargo.toml");
const LOCATOR_LAYOUT = path.join(SRC_TAURI, "storage-locator", "src", "layout.rs");
const BUILD_FLAVOR_TS = path.join(ROOT, "src", "platform", "buildFlavor.ts");
const TUI_FLAVOR_RS = path.join(ROOT, "tui", "src", "flavor.rs");
const COMMAND_REGISTRY_DIR = path.join(RUST_SRC, "command_registry");
const ME_STRIPPED_TS = path.join(ROOT, "src", "platform", "meStrippedCommands.ts");

/** 旧版项目指令文件（`.stabledge/AGENTS.md` 等）是用户仓库里的约定路径，不随形态变化。 */
const LEGACY_INSTRUCTION_FILES = new Set(
  [
    "security/rule_admin/mod.rs",
    "security/rule_proposal/io.rs",
    "security/rule_proposal/remote_io.rs",
    "security/rule_proposal/constants.rs",
    "security/server/routes/rule_proposal/scope.rs",
    "security/server/routes/project_instructions/contracts.rs",
    "security/server/shell_policy.rs",
    "workspace_search/constants.rs",
    "storage/workspace_convert.rs",
  ].map((p) => p.split("/").join(path.sep)),
);

/** 跨设备协议值经 UB 在设备之间传递，不注册系统 scheme，各形态取同一个值。 */
const CROSS_DEVICE_PROTOCOL_CONSTANTS = [
  { file: "collab/share/protocol.rs", name: "DEEPLINK_PREFIX" },
  { file: "issues/sync/stabledge_constants.rs", name: "TODO_LINK_PREFIX" },
].map(({ file, name }) => ({ file: file.split("/").join(path.sep), name }));

const FORBIDDEN_RUST = [
  { re: /\.join\("StablEdge( Me| Internal)?"\)/, why: "目录段名请用 product::PRODUCT_DIR" },
  { re: /(PathBuf::from|Path::new|\.push)\("StablEdge/, why: "目录段名请用 product::PRODUCT_DIR" },
  { re: /ApiKeyStore::new\("/, why: "凭据服务名请用 product::KEYRING_SERVICE" },
  { re: /"stabedge"|"stabledge-me"/, why: "凭据服务名请用 product::KEYRING_SERVICE" },
  { re: /"stabledge(-me)?:\/\//, why: "deep-link 地址请用 product 中的常量", protocol: true },
  { re: /scheme\(\)\s*[!=]=\s*"stabledge/, why: "scheme 判断请用 product::DEEP_LINK_SCHEME" },
  { re: /\.(title|tooltip)\("StablEdge/, why: "窗口标题 / 托盘提示请用 product::DISPLAY_NAME" },
  {
    re: /"(agent-sidecar|channel-connector)([-.][^"]*)?"/,
    why: "随包程序名请用 product::bundled_binary_names(SIDECAR_BIN_STEM / CONNECTOR_BIN_STEM)",
  },
  { re: /"\.sd(-me)?"/, why: "项目标记文件请用 product::WORKSPACE_MARKER_FILE", legacy: true },
  { re: /"\.stabledge(-me)?"/, why: "项目私有目录请用 product::PROJECT_DATA_DIR", legacy: true },
  {
    re: /"com\.(agent-desktop\.app|stabledge\.me)"/,
    why: "identifier 请用 flavor::APP_IDENTIFIER",
  },
];

const PRIVATE_ENTRIES = [
  ".sd",
  ".stabledge",
  ".sd-internal",
  ".stabledge-internal",
  ".sd-me",
  ".stabledge-me",
];
const PAIRED_KEYS = [
  "FLAVOR_NAME",
  "APP_IDENTIFIER",
  "DISPLAY_NAME",
  "DEEP_LINK_SCHEME",
  "PLUGIN_OAUTH_CALLBACK_URI",
  "KEYRING_SERVICE",
  "WORKSPACE_MARKER_FILE",
  "PROJECT_DATA_DIR",
  "SIDECAR_BIN_STEM",
  "CONNECTOR_BIN_STEM",
];

const failures = [];
const fail = (message) => failures.push(message);
const info = (message) => console.log(`[check-me] ${message}`);
const read = (file) => fs.readFileSync(file, "utf-8");

function walk(dir, out = []) {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const abs = path.join(dir, entry.name);
    if (entry.isDirectory()) walk(abs, out);
    else if (entry.name.endsWith(".rs")) out.push(abs);
  }
  return out;
}

function isTestFile(rel) {
  const base = path.basename(rel);
  return (
    rel.split(path.sep).includes("tests") ||
    base === "tests.rs" ||
    base.endsWith("_tests.rs") ||
    base.startsWith("tests_") ||
    base.startsWith("test_") ||
    base.endsWith("_test_support.rs")
  );
}

/** 去掉 `#[cfg(test)]` 起始的尾部测试模块与行注释，只扫生产代码。 */
function productionLines(source) {
  const lines = source.split(/\r?\n/);
  const result = [];
  for (let i = 0; i < lines.length; i++) {
    const trimmed = lines[i].trim();
    if (/^#\[cfg\(.*\btest\b.*\)\]$/.test(trimmed) && !trimmed.includes("not(test")) {
      let next = i + 1;
      while (next < lines.length && /^\s*#\[/.test(lines[next])) next += 1;
      if (/^\s*(pub(\([^)]*\))?\s+)?mod\s+\w+\s*\{/.test(lines[next] ?? "")) break;
    }
    if (trimmed.startsWith("//")) continue;
    result.push({ no: i + 1, text: lines[i] });
  }
  return result;
}

export function scanRustSource(rel, source) {
  const found = [];
  if (SOURCE_OF_TRUTH.has(rel) || isTestFile(rel)) return found;
  const legacy = LEGACY_INSTRUCTION_FILES.has(rel);
  const protocolConst = (text) =>
    CROSS_DEVICE_PROTOCOL_CONSTANTS.some(
      ({ file, name }) => rel === file && new RegExp(`\\bconst\\s+${name}\\s*:`).test(text),
    );
  for (const { no, text } of productionLines(source)) {
    for (const rule of FORBIDDEN_RUST) {
      if ((rule.legacy && legacy) || (rule.protocol && protocolConst(text))) continue;
      if (rule.re.test(text)) found.push(`src-tauri/src/${rel}:${no} ${rule.why}：${text.trim()}`);
    }
  }
  return found;
}

function checkRustLiterals() {
  let scanned = 0;
  for (const abs of walk(RUST_SRC)) {
    const rel = path.relative(RUST_SRC, abs);
    scanned += 1;
    for (const message of scanRustSource(rel, read(abs))) fail(message);
  }
  info(`Rust 形态标识扫描：${scanned} 个源文件`);
}

/** 从 flavor.rs 两个 values 块里读 `pub const X: &str = "..."`。 */
function readFlavorValues() {
  const source = read(FLAVOR_RS);
  const block = (marker) => {
    const start = source.indexOf(marker);
    if (start < 0) return {};
    const body = source.slice(start, source.indexOf("\n}", start));
    return Object.fromEntries(
      [...body.matchAll(/pub const (\w+): &str = "([^"]*)";/g)].map((m) => [m[1], m[2]]),
    );
  };
  return {
    team: block('#[cfg(not(feature = "me"))]\nmod values'),
    me: block('#[cfg(feature = "me")]\nmod values'),
  };
}

function checkFlavorModule(flavor) {
  for (const key of PAIRED_KEYS) {
    const t = flavor.team[key];
    const m = flavor.me[key];
    if (!t || !m) fail(`flavor.rs 缺少两档都必须定义的常量 ${key}`);
    else if (t === m) fail(`flavor.rs 中 ${key} 两档取值相同（${t}），隔离失效`);
  }
  if (flavor.me.FLAVOR_NAME !== "me") fail('flavor.rs：me 档 FLAVOR_NAME 必须是 "me"');
  for (const [side, v] of Object.entries(flavor)) {
    if (
      v.PLUGIN_OAUTH_CALLBACK_URI &&
      !v.PLUGIN_OAUTH_CALLBACK_URI.startsWith(`${v.DEEP_LINK_SCHEME}://`)
    )
      fail(`flavor.rs（${side}）：PLUGIN_OAUTH_CALLBACK_URI 必须使用本档的 DEEP_LINK_SCHEME`);
  }
  const layout = read(LOCATOR_LAYOUT);
  const dirOf = (cfg) =>
    new RegExp(`${cfg}\\]\\s*pub const DATA_DIR_NAME: &str = "([^"]+)"`).exec(layout)?.[1];
  const teamDir = dirOf('#\\[cfg\\(not\\(feature = "me"\\)\\)');
  const meDir = dirOf('#\\[cfg\\(feature = "me"\\)');
  if (teamDir !== "StablEdge" || meDir !== "StablEdge Me")
    fail(
      `storage-locator DATA_DIR_NAME 两档应为 StablEdge / StablEdge Me（现为 ${teamDir} / ${meDir}）`,
    );
  if (flavor.me.DISPLAY_NAME !== meDir) fail("me 档 DISPLAY_NAME 与数据目录名不一致（v0.3 §3.1）");
}

function checkMirrors(flavor) {
  capsMirrorFailures(read(FLAVOR_RS), read(BUILD_FLAVOR_TS)).forEach(fail);
  const registry = fs
    .readdirSync(COMMAND_REGISTRY_DIR)
    .filter((name) => name.endsWith(".rs"))
    .map((name) => read(path.join(COMMAND_REGISTRY_DIR, name)));
  strippedCommandsMirrorFailures(registry, read(ME_STRIPPED_TS)).forEach(fail);
  const hostStem = (conf, fallback) => readJson(conf).mainBinaryName ?? fallback;
  tuiMirrorFailures(read(TUI_FLAVOR_RS), {
    team: {
      DATA_DIR_NAME: "StablEdge",
      APP_IDENTIFIER: flavor.team.APP_IDENTIFIER,
      HOST_EXE_STEM: hostStem(BASE_CONF, "agent-desktop"),
    },
    me: {
      DATA_DIR_NAME: "StablEdge Me",
      APP_IDENTIFIER: flavor.me.APP_IDENTIFIER,
      HOST_EXE_STEM: hostStem(ME_CONF, ""),
    },
  }).forEach(fail);
}

function checkMisc() {
  const cargo = read(CARGO_TOML);
  for (const dep of ["stabledge-storage-locator/me", "stabledge-tui-client/me"])
    if (!new RegExp(`^me\\s*=\\s*\\[[^\\]]*"${dep}"`, "m").test(cargo))
      fail(`src-tauri/Cargo.toml 的 me feature 缺少 "${dep}"`);
  const flavorSource = read(FLAVOR_RS);
  const start = flavorSource.indexOf("pub const ALL_PROJECT_PRIVATE_ENTRIES");
  const declared = start < 0 ? "" : flavorSource.slice(start, flavorSource.indexOf("];", start));
  for (const entry of PRIVATE_ENTRIES)
    if (!declared.includes(`"${entry}"`))
      fail(`flavor.rs ALL_PROJECT_PRIVATE_ENTRIES 缺少 ${entry}`);
  // 0.4.7 管道化后拼 sidecar 环境变量的代码在 sidecar/command.rs::build()。
  const sidecarCommand = read(path.join(RUST_SRC, "sidecar", "command.rs"));
  if (
    !sidecarCommand.includes('const FLAVOR_ENV: &str = "STABLEDGE_FLAVOR";') ||
    !sidecarCommand.includes("cmd.env(FLAVOR_ENV, crate::flavor::FLAVOR_NAME)")
  )
    fail("sidecar/command.rs 必须把 STABLEDGE_FLAVOR 设为 crate::flavor::FLAVOR_NAME");
}

function run(label, cmd, args) {
  info(`${label}: ${cmd} ${args.join(" ")}`);
  const result = spawnSync(cmd, args, {
    cwd: ROOT,
    stdio: "inherit",
    shell: process.platform === "win32",
  });
  if (result.status !== 0) fail(`${label} 失败（退出码 ${result.status}）`);
}

function runFull() {
  const manifest = ["--manifest-path", "src-tauri/Cargo.toml", "--features", "me"];
  run("cargo check (me)", "node", ["scripts/run-cargo.mjs", "check", ...manifest, "--all-targets"]);
  // Me 终端版（对齐稿 v1 §5）：终端客户端和纯终端宿主各按 me 档编一次（只在出包前跑，不进每批门禁）。
  run("cargo check tui client (me)", "node", [
    "scripts/run-cargo.mjs",
    "check",
    "--manifest-path",
    "tui/Cargo.toml",
    "--features",
    "client-bin,me",
  ]);
  run("cargo check terminal host (me)", "node", [
    "scripts/run-cargo.mjs",
    "check",
    "--manifest-path",
    "src-tauri/Cargo.toml",
    "--no-default-features",
    "--features",
    "terminal-host,me",
  ]);
  const filters = [
    "flavor",
    "product",
    "crash::paths",
    "sidecar::locate",
    "fs_guard",
    "oauth",
    "me_core",
    "asr_client::pipe_transport",
    "credential_lease",
    "other_products",
    "keyring",
    "task_engine::llm_local",
    "plugin::window::auth_gate",
    "commands::agent::credentials",
    "update_policy",
  ];
  const tui = ["--manifest-path", "tui/Cargo.toml", "--features", "me"];
  run("cargo test tui (me)", "node", [
    "scripts/run-cargo.mjs",
    "test",
    ...tui,
    "--lib",
    "--",
    "flavor",
    "host_probe",
    "credential_store",
    "update",
  ]);
  run("cargo test (me)", "node", [
    "scripts/run-cargo.mjs",
    "test",
    ...manifest,
    "--lib",
    "--",
    ...filters,
  ]);
}

function main() {
  const flavor = readFlavorValues();
  checkFlavorModule(flavor);
  checkRustLiterals();
  tauriConfigFailures(flavor).forEach(fail);
  checkMirrors(flavor);
  checkMisc();
  // 被剥路径只许在登记点被引用，登记点之外的存量只降不升（D12，scripts/check-me-strip.mjs）。
  // 导出树（公开仓、干净环境出包）里 [replace] 来源已换进目标，登记表里的文件也可能已剥掉。
  const exported = isExportedTree(ROOT);
  if (exported) info("导出树：[replace] 只查目标，凭据登记表不报已不调的登记");
  meStripFailures(ROOT, { exported }).forEach(fail);
  credentialCallScan(ROOT, { exported }).forEach(fail);
  // Me 的 sidecar 不再用 langgraph / langchain / langsmith（Q-463）。
  noLanggraphFailures(ROOT).forEach(fail);
  const meConf = readJson(ME_CONF);
  // Me 的更新公告用自己的 version_content_me/，团队版的 version_content/ 不进 Me 包。
  const resources = meConf.bundle?.resources ?? {};
  if (
    resources["../version_content/"] !== null ||
    resources["../version_content_me/"] !== "version_content/"
  )
    fail(
      'tauri.me.conf.json 要把 "../version_content/" 置 null，并映射 "../version_content_me/": "version_content/"',
    );
  if (!fs.existsSync(path.join(ROOT, "version_content_me", `${meConf.version}.md`)))
    fail(`缺 Me 更新公告 version_content_me/${meConf.version}.md`);
  const mh = mhBundleCheck(ROOT, meConf);
  mh.failures.forEach(fail);
  info(mh.summary);
  if (failures.length === 0) info("静态检查通过");
  if (process.argv.includes("--full") && failures.length === 0) runFull();
  if (failures.length > 0) {
    for (const message of failures) console.error(`[check-me] FAIL: ${message}`);
    process.exit(1);
  }
  info("OK");
}

// 默认一定执行（Windows 上按入口路径比对可能对不上，会静默放行）；只有自测显式设置时跳过。
if (process.env.CHECK_ME_FLAVOR_NO_MAIN !== "1") main();
