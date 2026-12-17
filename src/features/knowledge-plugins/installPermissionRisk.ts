/**
 * 安装审阅框里敏感权限的风险说明（文案 key）。风险说明就近显示：权限列表里有这一行就挂在
 * 权限名下面（`PluginInstallPermissions`），没有就由「出现位置」兜底（`PluginInstallLocations`），
 * 保证任何一条都不会因为排版而消失。`ui.window.autostart` 已由「启动方式」取代，
 * `summarizeInstallLocations` 不把它列为敏感项，这里的 key 只是为了让映射覆盖全部敏感权限。
 */
import type { PluginSensitivePermission } from "../../entities/knowledge-plugin/constants";

export const SENSITIVE_RISK_KEY: Record<PluginSensitivePermission, string> = {
  "ui.window.always_on_top": "plugins.install.locations.risk.alwaysOnTop",
  "ui.window.hide_taskbar": "plugins.install.locations.risk.hideTaskbar",
  "ui.window.transparent": "plugins.install.locations.risk.transparent",
  "ui.window.position": "plugins.install.locations.risk.position",
  "ui.window.autostart": "plugins.install.locations.risk.autostart",
  "ui.window.web": "plugins.install.locations.risk.web",
  "ui.window.web_any": "plugins.install.locations.risk.webAny",
  "net.local": "plugins.install.locations.risk.netLocal",
  "agent.lite": "plugins.install.locations.risk.agentLite",
};

/** 来自窗口属性（不是权限）的风险：挂在「出现位置 → 窗口」那一行下面。 */
export const FRAMELESS_TRANSPARENT_RISK_KEY = "plugins.install.locations.risk.framelessTransparent";

/** 网页窗口两项：权限行不在列表里时，兜底挂在「出现位置 → 网页窗口」那一行下面。 */
const WEB_WINDOW_RISK_PERMISSIONS: ReadonlySet<PluginSensitivePermission> =
  new Set<PluginSensitivePermission>(["ui.window.web", "ui.window.web_any"]);

export function isWebWindowRisk(permission: PluginSensitivePermission): boolean {
  return WEB_WINDOW_RISK_PERMISSIONS.has(permission);
}
