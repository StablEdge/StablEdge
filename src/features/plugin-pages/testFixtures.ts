import type { PluginRecord } from "../../generated/commands";

/** 测试用：只填目录映射会读到的字段，其余按 unknown 收窄成插件记录。 */
export interface FixtureOptions {
  pluginId: string;
  status?: string;
  workspaceGranted?: boolean;
  pages?: Array<{ id: string; title: string; workspace: string }>;
  profileItems?: Array<{
    id: string;
    label: string;
    menu: Array<{ id: string; label: string; opens: { kind: string; id: string } }>;
  }>;
  windows?: Array<{ id: string; workspace?: string; launch?: string; single_instance?: boolean }>;
}

export const FIXTURE_WORKSPACE_ID = "main";

export function pluginRecordFixture(options: FixtureOptions): PluginRecord {
  const workspace = {
    id: FIXTURE_WORKSPACE_ID,
    title: "Main",
    entrypoint: "payload/ui/index.html",
    bridge_version: "1.0",
    allowed_placements: ["replace_files"],
    default_placement: "replace_files",
    connect: [],
  };
  return {
    plugin_id: options.pluginId,
    version: "1.0.0",
    source: "local",
    status: options.status ?? "enabled",
    manifest: {
      schema_version: 3,
      plugin_id: options.pluginId,
      name: `${options.pluginId}-name`,
      version: "1.0.0",
      capabilities: [],
      workspaces: [],
      workers: [],
      contributions: {
        workspaces: [workspace],
        pages: options.pages ?? [],
        profile_items: options.profileItems ?? [],
        windows: options.windows ?? [],
      },
    },
    permissions: [],
    granted_permissions: [],
    workspace_permissions: [
      {
        workspace_id: FIXTURE_WORKSPACE_ID,
        permission: "ui.workspace",
        granted: options.workspaceGranted ?? true,
      },
    ],
    host_permissions: [],
  } as unknown as PluginRecord;
}
