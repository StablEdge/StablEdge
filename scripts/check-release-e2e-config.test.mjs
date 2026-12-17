import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";

import {
  E2E_CAPABILITY_IDENTIFIER,
  E2E_DATA_DIR_ENV,
  E2E_TAURI_CONFIG_EXAMPLE_FILE_NAME,
  E2E_TAURI_CONFIG_FILE_NAME,
  E2E_TAURI_CONFIG_MARKER_ENV,
  E2E_TAURI_CONFIG_REL_PATH,
  SCRIPTS_DIR_NAME,
  TAURI_CONFIG_ENV,
  TAURI_DEBUG_ENV,
  TAURI_DEBUG_ENV_TRUE,
  TAURI_DIR_NAME,
  TAURI_MAIN_CONFIG_FILE_NAME,
  TEST_SERVER_HOST_PLACEHOLDER,
  buildCarriesE2eDataDir,
  buildUsesE2eConfig,
  isScannedTauriConfigName,
  runReleaseE2eConfigCheck,
} from "./check-release-e2e-config.mjs";
import { BUILD_CHANNEL, BUILD_CHANNEL_ENV } from "./release-channel.mjs";

const DESKTOP_ROOT = path.resolve(import.meta.dirname, "..");
const EXAMPLE_PATH = path.join(import.meta.dirname, E2E_TAURI_CONFIG_EXAMPLE_FILE_NAME);
const DEFAULT_CAPABILITY_PATH = path.join(
  DESKTOP_ROOT,
  TAURI_DIR_NAME,
  "capabilities",
  "default.json",
);
const PLUGIN_WINDOW_CAPABILITY_PATH = path.join(
  DESKTOP_ROOT,
  TAURI_DIR_NAME,
  "capabilities",
  "plugin-window.json",
);
const MAIN_CONFIG_PATH = path.join(DESKTOP_ROOT, TAURI_DIR_NAME, TAURI_MAIN_CONFIG_FILE_NAME);
const E2E_ARGV = ["node", "check", "build", "--debug", "--config", E2E_TAURI_CONFIG_REL_PATH];
const PLAIN_ARGV = ["node", "check"];
/** 主配置 CSP 自带的回环地址（非测试服务器）。 */
const LOOPBACK_IP = "127.0.0.1";
const DEBUG_ENV = { [TAURI_DEBUG_ENV]: TAURI_DEBUG_ENV_TRUE };
const EXAMPLE_JSON = JSON.parse(fs.readFileSync(EXAMPLE_PATH, "utf-8"));
/** tauri CLI 写入 TAURI_CONFIG 的形态：合并后的 `--config` JSON 字符串。 */
const E2E_TAURI_CONFIG_VALUE = JSON.stringify(EXAMPLE_JSON);

function withConfigDir(files, fn) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "release-e2e-config-"));
  for (const [name, content] of Object.entries(files)) {
    fs.writeFileSync(path.join(dir, name), content, "utf-8");
  }
  try {
    return fn([dir]);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

function run(argv, env, files = {}) {
  return withConfigDir(files, (configDirs) => runReleaseE2eConfigCheck({ argv, env, configDirs }));
}

test("e2e debug 构建在 dev 渠道（未设置 / 显式 dev）通过", () => {
  for (const env of [{ ...DEBUG_ENV }, { ...DEBUG_ENV, [BUILD_CHANNEL_ENV]: BUILD_CHANNEL.DEV }]) {
    assert.equal(run(E2E_ARGV, env).exitCode, 0);
    assert.equal(
      run(PLAIN_ARGV, { ...env, [TAURI_CONFIG_ENV]: E2E_TAURI_CONFIG_VALUE }).exitCode,
      0,
    );
  }
});

test("带 e2e 配置 + release 渠道拦截", () => {
  const env = { ...DEBUG_ENV, [BUILD_CHANNEL_ENV]: BUILD_CHANNEL.RELEASE };
  const r = run(E2E_ARGV, env);
  assert.equal(r.exitCode, 1);
  assert.match(r.lines.join("\n"), /release/);
});

test("带 e2e 配置 + internal 渠道拦截", () => {
  const env = { ...DEBUG_ENV, [BUILD_CHANNEL_ENV]: BUILD_CHANNEL.INTERNAL };
  assert.equal(run(E2E_ARGV, env).exitCode, 1);
});

test("带 e2e 配置 + 渠道值非法按严格处理拦截", () => {
  assert.equal(run(E2E_ARGV, { ...DEBUG_ENV, [BUILD_CHANNEL_ENV]: "relase" }).exitCode, 1);
});

test("带 e2e 配置但非 debug 构建拦截（渠道信号缺失时取更严格判定）", () => {
  assert.equal(run(E2E_ARGV, {}).exitCode, 1);
  assert.equal(run(PLAIN_ARGV, { [TAURI_CONFIG_ENV]: E2E_TAURI_CONFIG_VALUE }).exitCode, 1);
});

test("通过 TAURI_CONFIG 环境传入的 e2e 配置 + release 渠道拦截", () => {
  const env = {
    ...DEBUG_ENV,
    [BUILD_CHANNEL_ENV]: BUILD_CHANNEL.RELEASE,
    [TAURI_CONFIG_ENV]: E2E_TAURI_CONFIG_VALUE,
  };
  assert.equal(run(PLAIN_ARGV, env).exitCode, 1);
});

test("wdio 标记变量 + release 渠道拦截", () => {
  const env = {
    ...DEBUG_ENV,
    [BUILD_CHANNEL_ENV]: BUILD_CHANNEL.RELEASE,
    [E2E_TAURI_CONFIG_MARKER_ENV]: E2E_TAURI_CONFIG_REL_PATH,
  };
  assert.equal(run(PLAIN_ARGV, env).exitCode, 1);
});

test("不带 e2e 配置时 release 渠道正常通过（不误伤正式打包与签名 --config）", () => {
  const signingOverride = JSON.stringify({ bundle: { createUpdaterArtifacts: true } });
  const env = { [BUILD_CHANNEL_ENV]: BUILD_CHANNEL.RELEASE, [TAURI_CONFIG_ENV]: signingOverride };
  assert.equal(buildUsesE2eConfig({ argv: PLAIN_ARGV, env }), false);
  assert.equal(run(PLAIN_ARGV, env).exitCode, 0);
});

/** e2e 数据根覆盖变量的示例值（只看是否非空，不访问磁盘）。 */
const E2E_DATA_DIR_VALUE = path.join(os.tmpdir(), "stabledge-e2e-sample");

test("e2e 数据根覆盖变量 + release 渠道拦截（报错点名变量）", () => {
  const env = {
    ...DEBUG_ENV,
    [BUILD_CHANNEL_ENV]: BUILD_CHANNEL.RELEASE,
    [E2E_DATA_DIR_ENV]: E2E_DATA_DIR_VALUE,
  };
  const r = run(PLAIN_ARGV, env);
  assert.equal(r.exitCode, 1);
  assert.match(r.lines.join("\n"), new RegExp(E2E_DATA_DIR_ENV));
});

test("e2e 数据根覆盖变量 + internal / 非法渠道 / 非 debug 构建拦截", () => {
  for (const env of [
    { ...DEBUG_ENV, [BUILD_CHANNEL_ENV]: BUILD_CHANNEL.INTERNAL },
    { ...DEBUG_ENV, [BUILD_CHANNEL_ENV]: "relase" },
    {},
  ]) {
    assert.equal(run(PLAIN_ARGV, { ...env, [E2E_DATA_DIR_ENV]: E2E_DATA_DIR_VALUE }).exitCode, 1);
  }
});

test("e2e 数据根覆盖变量在 dev 渠道 debug 构建通过；空串不算带了", () => {
  const env = { ...DEBUG_ENV, [E2E_DATA_DIR_ENV]: E2E_DATA_DIR_VALUE };
  assert.equal(run(PLAIN_ARGV, env).exitCode, 0);
  assert.equal(buildCarriesE2eDataDir({ [E2E_DATA_DIR_ENV]: "  " }), false);
  const release = { [BUILD_CHANNEL_ENV]: BUILD_CHANNEL.RELEASE, [E2E_DATA_DIR_ENV]: "" };
  assert.equal(run(PLAIN_ARGV, release).exitCode, 0);
});

test("tauri.conf.json / tauri.*.conf.json 引用 e2e 配置即拦截（任何渠道）", () => {
  for (const [name, content] of [
    [TAURI_MAIN_CONFIG_FILE_NAME, `{"x": "${E2E_TAURI_CONFIG_FILE_NAME}"}`],
    [
      "tauri.windows.conf.json",
      `{"app":{"security":{"capabilities":["${E2E_CAPABILITY_IDENTIFIER}"]}}}`,
    ],
    ["tauri.dev.conf.json", `{"x": "tauri.e2e.conf.json5"}`],
  ]) {
    const r = run(PLAIN_ARGV, {}, { [name]: content });
    assert.equal(r.exitCode, 1, name);
    assert.match(r.lines.join("\n"), new RegExp(name.replace(/\./g, "\\.")));
  }
});

test("example 与 e2e 配置本身不算引用", () => {
  const files = {
    [E2E_TAURI_CONFIG_EXAMPLE_FILE_NAME]: E2E_TAURI_CONFIG_VALUE,
    [E2E_TAURI_CONFIG_FILE_NAME]: E2E_TAURI_CONFIG_VALUE,
    "tauri.dev.conf.json.example": `{"x": "${E2E_TAURI_CONFIG_FILE_NAME}"}`,
  };
  assert.equal(run(PLAIN_ARGV, {}, files).exitCode, 0);
  assert.equal(isScannedTauriConfigName(E2E_TAURI_CONFIG_EXAMPLE_FILE_NAME), false);
  assert.equal(isScannedTauriConfigName(E2E_TAURI_CONFIG_FILE_NAME), false);
  assert.equal(isScannedTauriConfigName("tauri.updater.dev.conf.json"), true);
  assert.equal(isScannedTauriConfigName("servers.json"), false);
});

test("仓库当前 src-tauri / scripts 下的 tauri 配置不引用 e2e 配置", () => {
  const r = runReleaseE2eConfigCheck({ argv: PLAIN_ARGV, env: {} });
  assert.equal(r.exitCode, 0, r.lines.join("\n"));
});

test("模板只含占位符：http:default 只放通一个精确的测试服务器 origin", () => {
  const raw = fs.readFileSync(EXAMPLE_PATH, "utf-8");
  const ips = raw.match(/\b\d{1,3}\.\d{1,3}\.\d{1,3}\.\d{1,3}\b/g) ?? [];
  assert.deepEqual(
    ips.filter((ip) => ip !== LOOPBACK_IP),
    [],
    "模板除主配置已有的回环地址外不得写任何 IP",
  );
  const caps = EXAMPLE_JSON.app.security.capabilities;
  const inline = caps.filter((c) => typeof c === "object");
  assert.equal(inline.length, 1);
  assert.equal(inline[0].identifier, E2E_CAPABILITY_IDENTIFIER);
  // 插件窗口壳页只走 plugin-window capability（Q140），内网 http allow 不给它。
  assert.deepEqual(inline[0].webviews, ["main", "workspace-*"]);
  assert.equal(Object.hasOwn(inline[0], "windows"), false, "不得用 windows 授权");
  const http = inline[0].permissions.filter((p) => p.identifier === "http:default");
  assert.equal(http.length, 1);
  const urls = http[0].allow.map((a) => a.url);
  assert.deepEqual(urls, [`http://${TEST_SERVER_HOST_PLACEHOLDER}:*`]);
  for (const url of urls) assert.doesNotMatch(url, /^https?:\/\/\*|^\*/, "禁止通配主机");
});

test("模板与 default capability 共存：capabilities 数组显式引用 default.json 的标识", () => {
  // tauri v2 规则（tauri-utils acl::get_capabilities）：app.security.capabilities 非空时，
  // 只启用列表中的项，capabilities/ 目录里未被引用的文件全部失效。--config 合并（RFC 7396）
  // 整体替换数组，所以模板必须把 default.json 的标识列进来。
  const defaultId = JSON.parse(fs.readFileSync(DEFAULT_CAPABILITY_PATH, "utf-8")).identifier;
  assert.ok(EXAMPLE_JSON.app.security.capabilities.includes(defaultId));
  // 插件窗口单独一份 capability（Q140），漏列则 e2e 里插件窗口打不开文件对话框。
  const pluginWindowId = JSON.parse(
    fs.readFileSync(PLUGIN_WINDOW_CAPABILITY_PATH, "utf-8"),
  ).identifier;
  assert.ok(EXAMPLE_JSON.app.security.capabilities.includes(pluginWindowId));
  const mainConfig = JSON.parse(fs.readFileSync(MAIN_CONFIG_PATH, "utf-8"));
  assert.equal(mainConfig.app.security.capabilities, undefined, "主配置未声明 capabilities");
});

test("模板 CSP = 主配置 CSP 在 connect-src 上只追加测试服务器 origin", () => {
  const mainCsp = JSON.parse(fs.readFileSync(MAIN_CONFIG_PATH, "utf-8")).app.security.csp;
  const connect = (csp) =>
    csp
      .split(";")
      .find((d) => d.trim().startsWith("connect-src"))
      .trim();
  const exampleCsp = EXAMPLE_JSON.app.security.csp;
  assert.equal(connect(exampleCsp), `${connect(mainCsp)} http://${TEST_SERVER_HOST_PLACEHOLDER}:*`);
  const others = (csp) =>
    csp
      .split(";")
      .map((d) => d.trim())
      .filter((d) => !d.startsWith("connect-src"));
  assert.deepEqual(others(exampleCsp), others(mainCsp));
});

test("e2e 配置路径常量与目录约定一致", () => {
  assert.equal(E2E_TAURI_CONFIG_REL_PATH, `${TAURI_DIR_NAME}/${E2E_TAURI_CONFIG_FILE_NAME}`);
  assert.ok(
    fs.existsSync(path.join(DESKTOP_ROOT, SCRIPTS_DIR_NAME, E2E_TAURI_CONFIG_EXAMPLE_FILE_NAME)),
  );
});
