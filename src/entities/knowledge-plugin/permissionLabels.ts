import type { TFunction } from "i18next";
import type { PluginManifest } from "../../generated/commands";

/**
 * 展示用权限机器码：兼容 v2 `capabilities` 与 v3 `requested_permissions`
 * （v3 空 capabilities 会被 serde 省略，前端可能拿到 undefined）。
 */
export function pluginPermissionCodes(manifest: PluginManifest | null | undefined): string[] {
  if (!manifest) return [];
  const caps = Array.isArray(manifest.capabilities) ? manifest.capabilities : [];
  if (caps.length > 0) return [...caps];

  const requested = Array.isArray(manifest.requested_permissions)
    ? manifest.requested_permissions.map((item) => item.permission)
    : [];
  const workspaces =
    manifest.contributions?.workspaces ??
    (Array.isArray(manifest.workspaces) ? manifest.workspaces : []);
  if (workspaces.length > 0) requested.push("ui.workspace");

  return Array.from(new Set(requested)).sort();
}

/**
 * 权限机器码 → 宿主 i18n key。展示名属于**宿主词汇表**，
 * 不进插件 I18N（同一权限不该由每个插件各翻一遍）。
 */
const PERMISSION_I18N_KEY: Record<string, string> = {
  "ui.workspace": "plugins.permission.ui_workspace",
  "fs.source.read": "plugins.permission.fs_source_read",
  "net.fetch": "plugins.permission.net_fetch",
  "net.local": "plugins.permission.net_local",
  "storage.kv": "plugins.permission.storage_kv",
  "storage.blob": "plugins.permission.storage_blob",
  "files.dialog": "plugins.permission.files_dialog",
  "agent.context": "plugins.permission.agent_context",
  "agent.events": "plugins.permission.agent_events",
  "service.invoke": "plugins.permission.service_invoke",
  "system.metrics.read": "plugins.permission.system_metrics_read",
  knowledge_provider: "plugins.permission.knowledge_provider",
  "fs.read_source": "plugins.permission.fs_read_source",
  "net.request": "plugins.permission.net_request",
  "agent.request": "plugins.permission.agent_request",
  "ui.open_external": "plugins.permission.ui_open_external",
  "agent.trigger": "plugins.permission.agent_trigger",
  "agent.capture": "plugins.permission.agent_capture",
  "agent.lite": "plugins.permission.agent_lite",
  "account.balance": "plugins.permission.account_balance",
  "account.usage.models": "plugins.permission.account_usage_models",
  "account.usage": "plugins.permission.account_usage",
  "ui.window": "plugins.permission.ui_window",
  "ui.window.always_on_top": "plugins.permission.ui_window_always_on_top",
  "ui.window.hide_taskbar": "plugins.permission.ui_window_hide_taskbar",
  "ui.window.transparent": "plugins.permission.ui_window_transparent",
  "ui.window.position": "plugins.permission.ui_window_position",
  "ui.window.autostart": "plugins.permission.ui_window_autostart",
  "editor.write_document": "plugins.permission.editor_write_document",
  "ui.window.web": "plugins.permission.ui_window_web",
  "ui.window.web_any": "plugins.permission.ui_window_web_any",
};

export function formatPluginPermissionLabel(code: string, t: TFunction): string {
  const key = PERMISSION_I18N_KEY[code];
  if (!key) return code;
  const label = t(key, { defaultValue: "" });
  return label || code;
}

const PERMISSION_LABEL_PREFIX = "plugins.permission.";
const PERMISSION_HINT_PREFIX = "plugins.permissionHint.";

/**
 * 权限的一句大白话说明（插件详情的权限行用）。与展示名同一张映射表，键是
 * `plugins.permissionHint.<同名后缀>`；没有说明的权限返回 undefined，只显示名字。
 */
export function formatPluginPermissionHint(code: string, t: TFunction): string | undefined {
  const key = PERMISSION_I18N_KEY[code];
  if (!key?.startsWith(PERMISSION_LABEL_PREFIX)) return undefined;
  const hint = t(`${PERMISSION_HINT_PREFIX}${key.slice(PERMISSION_LABEL_PREFIX.length)}`, {
    defaultValue: "",
  });
  return hint || undefined;
}

export function formatPluginTypeLabel(pluginType: string, t: TFunction): string {
  const label = t(`plugins.type.${pluginType}`, { defaultValue: "" });
  return label || pluginType;
}
