/** CSS px of the icon slot; source art is 200×200 (legacy 256×256) (never CSS-upscaled). */
export const PLUGIN_ICON_DISPLAY_PX = 32;

export const PLUGIN_TYPE_WORKSPACE = "workspace";
export const PLUGIN_TYPE_KNOWLEDGE = "knowledge";
export const PLUGIN_TYPE_SKILL = "skill";
export const PLUGIN_TYPE_INTEGRATION = "integration";
export const PLUGIN_TYPE_UTILITY = "utility";

export const PLUGIN_TYPES = [
  PLUGIN_TYPE_WORKSPACE,
  PLUGIN_TYPE_KNOWLEDGE,
  PLUGIN_TYPE_SKILL,
  PLUGIN_TYPE_INTEGRATION,
  PLUGIN_TYPE_UTILITY,
] as const;

export type PluginType = (typeof PLUGIN_TYPES)[number];

/** 安装包随附的内置插件；与宿主 `plugin::installer::SOURCE_BUILTIN` 一致。 */
export const PLUGIN_SOURCE_BUILTIN = "builtin";

/**
 * Workspace 作用域权限。必须与宿主
 * `src-tauri/src/plugin/registry_permissions.rs` 的
 * `WORKSPACE_SCOPED_PERMISSIONS` 保持一致。
 */
export const PLUGIN_WORKSPACE_SCOPED_PERMISSIONS = [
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
  "editor.write_document",
  "ui.window.web",
  "ui.window.web_any",
] as const;

/** 独立窗口敏感能力：安装页逐项给风险提示；与宿主 `registry_permissions.rs` 一致。 */
export const PLUGIN_WINDOW_SENSITIVE_PERMISSIONS = [
  "ui.window.always_on_top",
  "ui.window.hide_taskbar",
  "ui.window.transparent",
  "ui.window.position",
  "ui.window.autostart",
  "ui.window.web",
  "ui.window.web_any",
] as const;

export type PluginWindowSensitivePermission = (typeof PLUGIN_WINDOW_SENSITIVE_PERMISSIONS)[number];

/**
 * 随应用启动打开 `open_on_startup` 窗口。用户 11-14 定：由安装页的「启动方式」取代，安装页与
 * 插件详情的权限列表都不再列出这一项（列出来也只是一个不起作用的勾选框）。
 */
export const PLUGIN_PERMISSION_UI_WINDOW_AUTOSTART = "ui.window.autostart";

/**
 * 窗口外观五项（开窗、透明、置顶、不占任务栏、自定位置）：安装对话框默认勾选（用户 11-14），
 * 否则无边框窗口会以不透明、不置顶的降级形态出现。网页窗口两项与 autostart 不在此列。
 * 宿主同一份清单：`src-tauri/src/plugin/registry_permissions/window_appearance.rs` 的
 * `WINDOW_APPEARANCE_PERMISSIONS`（调用方没给勾选结果时缺省授予），两边须一致。
 */
export const PLUGIN_WINDOW_APPEARANCE_PERMISSIONS = [
  "ui.window",
  "ui.window.transparent",
  "ui.window.always_on_top",
  "ui.window.hide_taskbar",
  "ui.window.position",
] as const;

const WINDOW_APPEARANCE_PERMISSION_SET = new Set<string>(PLUGIN_WINDOW_APPEARANCE_PERMISSIONS);

export function isWindowAppearancePermission(permission: string): boolean {
  return WINDOW_APPEARANCE_PERMISSION_SET.has(permission);
}

/** 局域网 / 本机访问（`net.local`）；与宿主 `host_permissions::HOST_PERMISSION_NET_LOCAL` 一致。 */
export const PLUGIN_PERMISSION_NET_LOCAL = "net.local";

/** 网络敏感能力：安装页给风险提示。云元数据地址即便授权也由宿主拒绝。 */
export const PLUGIN_NETWORK_SENSITIVE_PERMISSIONS = [PLUGIN_PERMISSION_NET_LOCAL] as const;

/** 以用户名义发起 Agent Lite 对话（Q459）。 */
export const PLUGIN_PERMISSION_AGENT_LITE = "agent.lite";

/**
 * Agent 敏感能力：安装页给风险提示。这项权限让插件不限次数地用用户的额度发起 Agent
 * （宿主不限频）。余额和用量三项 `account.*` 只读，不在此列（Q460）。
 */
export const PLUGIN_AGENT_SENSITIVE_PERMISSIONS = [PLUGIN_PERMISSION_AGENT_LITE] as const;

/** 安装页需要逐项给风险提示的全部敏感权限。 */
export const PLUGIN_SENSITIVE_PERMISSIONS = [
  ...PLUGIN_WINDOW_SENSITIVE_PERMISSIONS,
  ...PLUGIN_NETWORK_SENSITIVE_PERMISSIONS,
  ...PLUGIN_AGENT_SENSITIVE_PERMISSIONS,
] as const;

export type PluginSensitivePermission = (typeof PLUGIN_SENSITIVE_PERMISSIONS)[number];

/** manifest `contributions.windows[].chrome`；与宿主 `PluginWindowChrome` 一致。 */
export const PLUGIN_WINDOW_CHROMES = ["app", "none", "system"] as const;
export type PluginWindowChromeKind = (typeof PLUGIN_WINDOW_CHROMES)[number];
export const PLUGIN_WINDOW_CHROME_DEFAULT: PluginWindowChromeKind = "app";
export const PLUGIN_WINDOW_CHROME_FRAMELESS: PluginWindowChromeKind = "none";
/** 网页窗口必须显式声明的外壳（宿主写标题即域名提示）。 */
export const PLUGIN_WINDOW_CHROME_SYSTEM: PluginWindowChromeKind = "system";

/** manifest `contributions.windows[].content.kind`；与宿主 `PluginWindowWebKind` 一致。 */
export const PLUGIN_WINDOW_WEB_KINDS = ["web_allowlist", "web_any"] as const;
export type PluginWindowWebKindName = (typeof PLUGIN_WINDOW_WEB_KINDS)[number];

const WORKSPACE_SCOPED_PERMISSION_SET = new Set<string>(PLUGIN_WORKSPACE_SCOPED_PERMISSIONS);

export function isWorkspaceScopedPermission(permission: string): boolean {
  return WORKSPACE_SCOPED_PERMISSION_SET.has(permission);
}
