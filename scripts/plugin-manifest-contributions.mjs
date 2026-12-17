/**
 * manifest v3 `contributions` 的签名规范化：与 Rust `PluginContributions` 的 serde
 * 序列化逐字节一致（默认值补齐、空数组 / 缺省可选字段整字段省略）。
 * 由 scripts/package-plugin.mjs 使用；夹具 scripts/fixtures/plugin-surface-contributions.json
 * 同时被 Rust 测试 `surface_serialization_matches_node_packer_fixture` 校验。
 */

import { canonicalWindowLaunch } from "./plugin-manifest-window-launch.mjs";

/** contributions 里所有数组键；同时供 validate-plugin-workspace.mjs 计数。 */
export const CONTRIBUTION_KEYS = [
  "knowledge_providers",
  "workspaces",
  "skills",
  "resources",
  "topbar_items",
  "windows",
  "pages",
  "profile_items",
  "editors",
  "starter_cards",
  "chat_chips",
];

/** contributions 里的单对象键（缺省或 null 时不进签名字节）。 */
export const CONTRIBUTION_OBJECT_KEYS = ["starter_provider"];

/** contributions 是否至少声明了一项（与 Rust 安装校验的「不能为空」一致）。 */
export function contributionCount(value = {}) {
  return (
    CONTRIBUTION_KEYS.reduce((sum, key) => sum + (value[key]?.length ?? 0), 0) +
    CONTRIBUTION_OBJECT_KEYS.filter((key) => value[key] != null).length
  );
}

/** 与 Rust `registry_permissions::WINDOW_PERMISSIONS` 一致。 */
export const WINDOW_PERMISSIONS = [
  "ui.window",
  "ui.window.always_on_top",
  "ui.window.hide_taskbar",
  "ui.window.transparent",
  "ui.window.position",
  "ui.window.autostart",
  "ui.window.web",
  "ui.window.web_any",
];

/** 与 Rust `registry_permissions::PERMISSION_EDITOR_WRITE_DOCUMENT` 一致；同为 `worker: "host"`。 */
export const EDITOR_WRITE_PERMISSION = "editor.write_document";

/**
 * 与 Rust `host_permissions::SUPPORTED_HOST_PERMISSIONS` 逐项一致（顺序也相同）。
 * 由 scripts/plugin-manifest-contributions.test.mjs 解析 Rust 源码比对。
 */
export const SUPPORTED_HOST_PERMISSIONS = ["net.fetch", "net.local", "system.metrics.read"];

/**
 * 与 Rust `registry_permissions::WORKSPACE_SCOPED_PERMISSIONS` 逐项一致（顺序也相同）。
 * 由 scripts/plugin-manifest-contributions.test.mjs 解析 Rust 源码比对。
 */
export const WORKSPACE_SCOPED_PERMISSIONS = [
  "ui.workspace",
  "agent.events",
  "agent.context",
  "storage.kv",
  "storage.blob",
  "files.dialog",
  "runtime.ai",
  "ui.open_external",
  "agent.trigger",
  "agent.capture",
  "agent.lite",
  "account.balance",
  "account.usage.models",
  "account.usage",
  "ui.window",
  "ui.window.always_on_top",
  "ui.window.hide_taskbar",
  "ui.window.transparent",
  "ui.window.position",
  "ui.window.autostart",
  "ui.window.web",
  EDITOR_WRITE_PERMISSION,
  "ui.window.web_any",
];

/** 与 Rust `host_permissions::can_target_host` 一致：该权限可声明 `worker: "host"`。 */
export function canTargetHost(permission) {
  return (
    SUPPORTED_HOST_PERMISSIONS.includes(permission) ||
    WORKSPACE_SCOPED_PERMISSIONS.includes(permission)
  );
}

const TOPBAR_DEFAULTS = { priority: 0, min_width: 48, max_width: 280, refresh_seconds: 15 };

/** 与 Rust `PluginWindowContribution` 的 serde 默认值一致。 */
const WINDOW_DEFAULTS = {
  chrome: "app",
  resizable: true,
  taskbar: true,
  always_on_top: false,
  transparent: false,
  shadow: true,
  position: "cascade",
  remember_bounds: true,
  single_instance: true,
  open_on_startup: false,
};

/**
 * 示例卡、对话包裹字段全是可选、无默认值：Rust 端 `Option` + `skip_serializing_if`，
 * 缺省和显式 `null` 都不出现在签名字节里，这里递归去掉 `null`。
 */
function withoutNull(value) {
  if (Array.isArray(value)) return value.map(withoutNull);
  if (value === null || typeof value !== "object") return value;
  return Object.fromEntries(
    Object.entries(value)
      .filter(([, item]) => item != null)
      .map(([key, item]) => [key, withoutNull(item)]),
  );
}

function withoutEmpty(value, keys) {
  const next = { ...value };
  for (const key of keys) {
    if (next[key] == null || (Array.isArray(next[key]) && next[key].length === 0)) {
      delete next[key];
    }
  }
  return next;
}

function canonicalWorkspace(item) {
  const workspace = {
    id: item.id,
    title: item.title,
    entrypoint: item.entrypoint,
    bridge_version: item.bridge_version,
    allowed_placements: item.allowed_placements,
    default_placement: item.default_placement,
  };
  if (item.worker != null) workspace.worker = item.worker;
  // 拖放声明进签名字节：它决定宿主会把哪些文件摆渡给插件。
  if (item.drops != null) workspace.drops = item.drops;
  if (item.connect?.length) workspace.connect = item.connect;
  return workspace;
}

/**
 * 网页窗口 `content`：与 Rust `PluginWindowWebContent` 一致，空白名单整字段省略。
 * `launch` 缺省或为默认值 `workspace` 时整字段省略（不进签名字节）。
 */
function canonicalWindow(item) {
  const window = withoutEmpty(
    canonicalWindowLaunch({ ...item, ...pickDefaults(item, WINDOW_DEFAULTS) }),
    ["min_size", "max_size", "layouts", "content"],
  );
  if (window.content != null) {
    window.content = withoutEmpty(window.content, ["allowed_origins"]);
  }
  return window;
}

const canonicalItem = {
  topbar_items: (item) =>
    withoutEmpty({ ...item, ...pickDefaults(item, TOPBAR_DEFAULTS) }, ["connect"]),
  workspaces: canonicalWorkspace,
  windows: canonicalWindow,
  pages: (item) => withoutEmpty(item, ["icon"]),
  profile_items: (item) => withoutEmpty(item, ["icon", "menu"]),
  starter_cards: withoutNull,
  chat_chips: withoutNull,
};

function pickDefaults(item, defaults) {
  return Object.fromEntries(
    Object.entries(defaults).map(([key, fallback]) => [key, item[key] ?? fallback]),
  );
}

export function canonicalContributions(value) {
  const contributions = {};
  for (const key of CONTRIBUTION_KEYS) {
    if (!value[key]?.length) continue;
    const normalize = canonicalItem[key] ?? ((item) => item);
    contributions[key] = value[key].map(normalize);
  }
  for (const key of CONTRIBUTION_OBJECT_KEYS) {
    if (value[key] != null) contributions[key] = withoutNull(value[key]);
  }
  return contributions;
}
