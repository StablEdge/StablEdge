import type { PluginI18n, PluginRecord } from "../../generated/commands";
import type { WorkerExecutionPolicy } from "../../platform/pluginWorkerTypes";
import { resolveWorkerPolicy } from "../plugin-workspace/workerPolicy";

/** 工作区插件顶栏分区；`full` 独占整行，其余最多形成左/中/右三区。 */
export type PluginTopbarSide = "left" | "center" | "right" | "full";
export type PluginTopbarTone = "neutral" | "info" | "success" | "warning" | "danger";

export interface PluginTopbarContribution {
  id: string;
  side: PluginTopbarSide;
  label: string;
  tooltip?: string | null;
  priority: number;
  workspace?: string | null;
  worker?: string | null;
  method?: string | null;
  entrypoint?: string | null;
  bridge_version?: string | null;
  min_width: number;
  max_width: number;
  refresh_seconds: number;
  connect?: string[];
}

export interface PluginTopbarSnapshot {
  text: string;
  tooltip?: string | null;
  tone?: PluginTopbarTone | null;
}

export interface PluginTopbarItemDefinition {
  pluginId: string;
  pluginVersion: string;
  pluginName: string;
  hasIcon: boolean;
  /** manifest 声明的语言条目；BRIDGE_READY 时按它解析插件实际语言并加载词条。 */
  i18n: PluginI18n | null;
  capabilities: string[];
  contribution: PluginTopbarContribution;
  workerPolicy: WorkerExecutionPolicy;
}

type RecordWithHostGrants = PluginRecord & {
  host_permissions?: Array<{ permission: string; granted: boolean }>;
};

type ManifestWithTopbar = PluginRecord["manifest"] & {
  contributions?: {
    topbar_items?: PluginTopbarContribution[];
  } | null;
};

export function mapPluginTopbarItems(
  records: RecordWithHostGrants[] | null | undefined,
  side: PluginTopbarSide,
): PluginTopbarItemDefinition[] {
  return (records ?? [])
    .filter((record) => record.status === "enabled")
    .flatMap((record) => {
      const manifest = record.manifest as ManifestWithTopbar;
      return (manifest.contributions?.topbar_items ?? [])
        .filter((item) => item.side === side)
        .map((item) => ({
          pluginId: record.plugin_id,
          pluginVersion: record.version,
          pluginName: manifest.display_name ?? manifest.name,
          hasIcon: Boolean(manifest.icon),
          i18n: manifest.i18n ?? null,
          capabilities:
            record.host_permissions
              ?.filter((grant) => grant.granted)
              .map((grant) => grant.permission) ?? [],
          workerPolicy: resolveWorkerPolicy(manifest, item.worker),
          contribution: {
            ...item,
            priority: item.priority ?? 0,
            min_width: item.min_width ?? 48,
            max_width: item.max_width ?? 280,
            refresh_seconds: item.refresh_seconds ?? 15,
          },
        }));
    })
    .sort(
      (a, b) =>
        b.contribution.priority - a.contribution.priority ||
        a.pluginId.localeCompare(b.pluginId) ||
        a.contribution.id.localeCompare(b.contribution.id),
    );
}
