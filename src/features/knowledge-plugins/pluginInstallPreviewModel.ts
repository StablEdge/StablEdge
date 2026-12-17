/** 安装审阅框（`PluginInstallPreview`）用到的清单派生与授权键，纯函数。 */
import {
  isWindowAppearancePermission,
  isWorkspaceScopedPermission,
  PLUGIN_PERMISSION_UI_WINDOW_AUTOSTART,
} from "../../entities/knowledge-plugin/constants";
import type { PluginManifest } from "../../generated/commands";
import type { PluginInstallGrantSelection } from "../../platform/commands";

type RequestedPermission = NonNullable<PluginManifest["requested_permissions"]>[number];

export function manifestHasWorkspace(manifest: PluginManifest): boolean {
  const fromContributions = manifest.contributions?.workspaces ?? [];
  const fromTopLevel = manifest.workspaces ?? [];
  return fromContributions.length > 0 || fromTopLevel.length > 0;
}

export function declaredNetworkAccess(manifest: PluginManifest): string[] {
  const permissionOrigins = (manifest.requested_permissions ?? [])
    .filter((request) => request.permission === "net.fetch")
    .flatMap((request) => {
      const methods = request.scope?.methods?.join("/") || "GET";
      return (request.scope?.domains ?? []).map((domain) => `${methods} · ${domain}`);
    });
  const surfaceOrigins = [
    ...(manifest.contributions?.workspaces ?? []).flatMap((workspace) => workspace.connect ?? []),
    ...(manifest.contributions?.topbar_items ?? []).flatMap((item) => item.connect ?? []),
  ].filter(
    (origin) => !permissionOrigins.some((declaration) => declaration.endsWith(` · ${origin}`)),
  );
  return [...new Set([...permissionOrigins, ...surfaceOrigins])];
}

export function normalizedGrantWorker(permission: string, worker?: string): string | undefined {
  return worker === "host" && !isWorkspaceScopedPermission(permission) ? worker : undefined;
}

export function installGrantKey(permission: string, worker?: string): string {
  return `${normalizedGrantWorker(permission, worker) ?? ""}\u0000${permission}`;
}

/**
 * 审阅框不列出的权限。`ui.window.autostart` 已由「启动方式」取代（用户 11-14）；不列出即不勾选，
 * 提交时按未勾选处理，不是替用户授予。
 */
export function isHiddenInstallPermission(permission: string): boolean {
  return permission === PLUGIN_PERMISSION_UI_WINDOW_AUTOSTART;
}

/**
 * 可选权限的初始勾选：已授予的（重装 / 升级时由调用方传入）∪ 用户没拒绝过的窗口外观五项。
 * 外观项默认勾上是为了无边框窗口装完就是作者设计的样子，仍逐项列出、可取消；网页窗口两项不在
 * 其列。`declined` 是用户明确不授予的 workspace 权限名（设置里撤销过或安装时取消过），重装 /
 * 升级时不再替用户勾回去；它只对应不带 worker 的勾选键，不影响 `worker: "host"` 的项。
 */
export function initialOptionalGrantKeys(
  selectable: readonly RequestedPermission[],
  initialSelected: readonly PluginInstallGrantSelection[],
  declined: readonly string[] = [],
): Set<string> {
  const granted = new Set(
    initialSelected.map((selection) => installGrantKey(selection.permission, selection.worker)),
  );
  const declinedKeys = new Set(declined.map((permission) => installGrantKey(permission)));
  return new Set(
    selectable
      .map((request) => ({
        key: installGrantKey(request.permission, request.worker),
        appearance: isWindowAppearancePermission(request.permission),
      }))
      .filter(({ key, appearance }) => granted.has(key) || (appearance && !declinedKeys.has(key)))
      .map(({ key }) => key),
  );
}
