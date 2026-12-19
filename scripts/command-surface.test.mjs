import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";

import {
  RESERVED_SURFACE_COMMANDS,
  RULE_CALLER_INVALID,
  RULE_SURFACE_CALLER_MISSING,
  RULE_SURFACE_GUARD_NOT_FOUND,
  RULE_SURFACE_GUARD_UNKNOWN,
  RULE_SURFACE_NOT_IN_GUARD,
  evaluateSurfacePolicy,
  parseSurfaceOnlyCommands,
} from "./command-surface.mjs";

const DESKTOP_ROOT = path.resolve(import.meta.dirname, "..");
const read = (...segs) => fs.readFileSync(path.join(DESKTOP_ROOT, ...segs), "utf-8");
const GUARD = `
pub(crate) const SURFACE_ONLY_COMMANDS: &[&str] = &[
    "forge_import_prepare",
    // 注释里的 "commented_out" 不算
    "forge_oauth_start",
];
`;
const rules = (commands, src = GUARD) => evaluateSurfacePolicy(commands, src).map((p) => p.rule);

test("从 guard 源码抽出名单并忽略注释", () => {
  assert.deepEqual(parseSurfaceOnlyCommands(GUARD), ["forge_import_prepare", "forge_oauth_start"]);
  assert.equal(parseSurfaceOnlyCommands("const OTHER: &[&str] = &[];"), null);
});

test("真实 guard.rs 能抽出 26 条 surface 命令", () => {
  const list = parseSurfaceOnlyCommands(read("src-tauri", "src", "plugin", "window", "guard.rs"));
  assert.deepEqual(list, [
    "forge_import_prepare",
    "forge_import_confirm",
    "forge_oauth_start",
    "forge_oauth_poll",
    "forge_oauth_cancel",
    "forge_gh_import",
    // 98e669af5：B5（Q-150）从 GitLab CLI 导入，读本人的 glab 登录，同样只许应用界面调用
    "forge_glab_import",
    // 474a56d0a：工作室预览、授权、开发版安装只许应用界面调用
    "plugin_studio_preview_start",
    "plugin_studio_grant_open",
    "plugin_studio_dev_install",
    // 5d75d07ff：Q-104 受信设备凭证
    "credential_device_trust_op",
    // Q459 窗口中继：主窗口代发端只许应用界面调用（实现里还要求 label 是 main）
    "plugin_window_relay_main",
    // 应用内更新：后台下载、查询已就绪的安装包、重启并更新（实现里还要求 label 是 main）
    "updates_background_download",
    "updates_staged_get",
    "updates_staged_install",
    // Linux 应用内更新：宿主查更新、读包类型和修订号（实现里还要求 label 是 main）
    "updates_check",
    "updates_package_identity",
    // 应用内更新 U2：登记退出时静默安装（实现里还要求 label 是 main）
    "update_exit_install_set",
    // 0.4.6 主题导出：写 .sdt 的路径只应来自系统保存对话框
    "ui_theme_export",
    // 0.4.6 输入框截图：整屏画面、截图结果和全局快捷键只给应用界面
    "screenshot_settings_get",
    "screenshot_settings_set",
    "screenshot_hotkey_suspend",
    "screenshot_start",
    "screenshot_result_take",
    // me 分支 D3b（d7a5f2f2d）：本地模型核心的重启、Key 增删、配置代调只许应用界面调用
    "me_core_restart",
    "me_core_key_set",
    "me_core_key_delete",
    "me_core_config_request",
    // me 分支组件化（对齐稿 v0.1 §9.2）：Key 来源信任表由宿主保管，同样只许应用界面调用
    "me_key_origins_list",
    "me_key_origins_trust",
    "me_key_origins_untrust",
  ]);
});

test("policy 无 caller 或 surface 子集时通过", () => {
  assert.deepEqual(rules([{ name: "fs_read_file" }]), []);
  assert.deepEqual(rules([{ name: "forge_oauth_start", caller: "surface" }]), []);
});

test("caller=surface 但不在 guard 名单时报错", () => {
  assert.deepEqual(rules([{ name: "fs_read_file", caller: "surface" }]), [
    RULE_SURFACE_NOT_IN_GUARD,
  ]);
});

test("caller 取值不是 surface 时报错", () => {
  assert.deepEqual(rules([{ name: "forge_oauth_start", caller: "plugin" }]), [RULE_CALLER_INVALID]);
  assert.deepEqual(rules([{ name: "x", caller: null }]), [RULE_CALLER_INVALID]);
});

test("guard 常量缺失时硬失败", () => {
  assert.deepEqual(rules([], "fn main() {}"), [RULE_SURFACE_GUARD_NOT_FOUND]);
});

test("仓库里的 command-policy.json 与 guard 一致", () => {
  const policy = JSON.parse(read("src-tauri", "command-policy.json"));
  const guard = read("src-tauri", "src", "plugin", "window", "guard.rs");
  assert.deepEqual(evaluateSurfacePolicy(policy.commands, guard), []);
  // 完整相等口径：以 policy 的命令名代替注册表（check:structure 另校验两者一致）。
  const names = policy.commands.map((c) => c.name);
  assert.deepEqual(evaluateSurfacePolicy(policy.commands, guard, names), []);
});

const FULL_GUARD = `
pub(crate) const SURFACE_ONLY_COMMANDS: &[&str] = &[
    "forge_import_prepare",
    "forge_import_confirm",
    "forge_oauth_start",
    "forge_gh_import",
];
`;
const fullRules = (commands, registered, src = FULL_GUARD) =>
  evaluateSurfacePolicy(commands, src, registered).map((p) => p.rule);
const SURFACE_POLICY = [
  { name: "fs_read_file" },
  { name: "forge_oauth_start", caller: "surface" },
  { name: "forge_gh_import", caller: "surface" },
];
const REGISTERED = ["fs_read_file", "forge_oauth_start", "forge_gh_import"];

test("预留名常量只含两条 forge_import_*", () => {
  assert.deepEqual(
    [...RESERVED_SURFACE_COMMANDS],
    ["forge_import_prepare", "forge_import_confirm"],
  );
});

test("已注册命令两边相等、guard 里未注册的只有预留名时通过", () => {
  assert.deepEqual(fullRules(SURFACE_POLICY, REGISTERED), []);
});

test("guard 有且已注册、policy 没标 caller 时报错", () => {
  const policy = [{ name: "forge_oauth_start", caller: "surface" }, { name: "forge_gh_import" }];
  assert.deepEqual(fullRules(policy, REGISTERED), [RULE_SURFACE_CALLER_MISSING]);
  // 只在注册表里出现（policy 漏登记）同样算已注册
  assert.deepEqual(fullRules([{ name: "forge_oauth_start", caller: "surface" }], REGISTERED), [
    RULE_SURFACE_CALLER_MISSING,
  ]);
});

test("policy 标了 caller、guard 名单没有时报错（完整口径）", () => {
  const policy = [...SURFACE_POLICY, { name: "forge_namespaces", caller: "surface" }];
  assert.deepEqual(fullRules(policy, [...REGISTERED, "forge_namespaces"]), [
    RULE_SURFACE_NOT_IN_GUARD,
  ]);
});

test("guard 名单里未注册且不在预留常量里的名字报错（防拼错）", () => {
  const typo = FULL_GUARD.replace('"forge_gh_import"', '"forge_gh_imprt"');
  const policy = [{ name: "forge_oauth_start", caller: "surface" }, { name: "forge_gh_import" }];
  assert.deepEqual(fullRules(policy, REGISTERED, typo), [RULE_SURFACE_GUARD_UNKNOWN]);
  // 预留名换掉常量后同样报错：放行只认显式常量
  const problems = evaluateSurfacePolicy(SURFACE_POLICY, FULL_GUARD, REGISTERED, []);
  assert.deepEqual(
    problems.map((p) => p.rule),
    [RULE_SURFACE_GUARD_UNKNOWN, RULE_SURFACE_GUARD_UNKNOWN],
  );
});

test("预留名一旦注册，policy 必须标 caller", () => {
  const registered = [...REGISTERED, "forge_import_prepare"];
  assert.deepEqual(fullRules(SURFACE_POLICY, registered), [RULE_SURFACE_CALLER_MISSING]);
});
