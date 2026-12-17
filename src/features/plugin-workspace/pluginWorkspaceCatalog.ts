import type { PluginI18n, PluginRecord, PluginWorkspaceManifest } from "../../generated/commands";
import type {
  PluginRequestedPermission,
  PluginRequiredService,
  PluginWorkerManifest,
} from "../../platform/pluginWorkers";
import { launchWindowIdFromManifest } from "./pluginLaunchWindow";

export interface AvailablePluginWorkspace {
  pluginId: string;
  pluginVersion: string;
  /** manifest `name`；展示时用 `pluginLabel` 解析后的名字。 */
  pluginName: string;
  /** 根级 `display_name`（语言无关兜底）。 */
  pluginDisplayName: string | null;
  /** 插件私有 I18N；用于解析展示名与工作区标题。 */
  i18n: PluginI18n | null;
  /** manifest 声明了图标且资源存在；图标走 `PluginIcon` 按 pluginId 取。 */
  hasIcon: boolean;
  capabilities: string[];
  agentIntegration: { skill_entrypoint: string } | null;
  workers: PluginWorkerManifest[];
  requestedPermissions: PluginRequestedPermission[];
  requiredServices: PluginRequiredService[];
  workspace: PluginWorkspaceManifest;
  /**
   * manifest 里锚定本 workspace 且 `launch = "window"` 的窗口 id；非空时这个 workspace 没有面板，
   * 用户入口改为开窗（见 `pluginLaunchWindow.ts`）。缺省等同 `null`。
   */
  launchWindowId?: string | null;
}

export function mapAvailablePluginWorkspaces(records: PluginRecord[]): AvailablePluginWorkspace[] {
  return records.flatMap<AvailablePluginWorkspace>((record) => {
    const manifest = record.manifest as typeof record.manifest & {
      contributions?: {
        workspaces?: PluginWorkspaceManifest[];
        skills?: Array<{ entrypoint: string }>;
        resources?: Array<{ id: string }>;
      } | null;
      requested_permissions?: Array<{ permission: string }>;
      workers?: PluginWorkerManifest[];
      required_services?: PluginRequiredService[];
      workspaces?: PluginWorkspaceManifest[];
      capabilities?: string[];
    };
    const workspaces = manifest.contributions?.workspaces ?? manifest.workspaces ?? [];
    const requestedPermissions = manifest.requested_permissions ?? [];
    const declaredCapabilities = new Set([
      ...(manifest.capabilities ?? []),
      ...requestedPermissions.map((item) => item.permission),
      ...(workspaces.length > 0 ? ["ui.workspace"] : []),
    ]);
    const hasWorkspaceMatrix = Array.isArray(record.workspace_permissions);
    const legacyGranted = new Set(record.granted_permissions ?? []);
    const v3Skill = manifest.contributions?.skills?.[0];
    const iconId = manifest.icon?.resource_id;
    const hasIcon = Boolean(
      iconId && (manifest.contributions?.resources ?? []).some((item) => item.id === iconId),
    );
    return workspaces.flatMap<AvailablePluginWorkspace>((workspace) => {
      // 新 Host 必须按 workspace 矩阵取 grant。只有字段完全缺失的旧 Host 才能
      // 回退到聚合 granted_permissions；无论哪条路径都不从 optional 声明推断授权。
      const granted = hasWorkspaceMatrix
        ? new Set(
            record.workspace_permissions
              ?.filter((state) => state.workspace_id === workspace.id && state.granted)
              .map((state) => state.permission) ?? [],
          )
        : legacyGranted;
      for (const hostGrant of record.host_permissions ?? []) {
        if (hostGrant.granted) granted.add(hostGrant.permission);
      }
      const capabilities = [...declaredCapabilities].filter((permission) =>
        granted.has(permission),
      );
      if (record.status !== "enabled" || !capabilities.includes("ui.workspace")) {
        return [];
      }
      return [
        {
          pluginId: record.plugin_id,
          pluginVersion: record.manifest.version,
          pluginName: record.manifest.name,
          pluginDisplayName: record.manifest.display_name ?? null,
          i18n: record.manifest.i18n ?? null,
          hasIcon,
          capabilities,
          agentIntegration:
            record.manifest.agent_integration ??
            (v3Skill ? { skill_entrypoint: v3Skill.entrypoint } : null),
          workers: manifest.workers ?? [],
          requestedPermissions: requestedPermissions as PluginRequestedPermission[],
          requiredServices: manifest.required_services ?? [],
          workspace,
          launchWindowId: launchWindowIdFromManifest(manifest, workspace.id),
        },
      ];
    });
  });
}
