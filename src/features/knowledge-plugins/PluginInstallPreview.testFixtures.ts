/** 安装审阅框组件测试共用的清单夹具。 */
import type { PluginManifest } from "../../generated/commands";

type RequestedPermission = NonNullable<PluginManifest["requested_permissions"]>[number];

export const FIXTURE_PLUGIN_ID = "com.example.local";
export const FIXTURE_WORKSPACE_ID = "main";
export const HOST_WORKER = "host";

/** 未签名、不带 Workspace、什么权限都没申请的最小清单。 */
export function baseManifest(): PluginManifest {
  return {
    schema_version: 3,
    plugin_id: FIXTURE_PLUGIN_ID,
    name: "Local Plugin",
    display_name: null,
    description: null,
    plugin_type: "utility",
    icon: null,
    i18n: null,
    version: "1.0.0",
    entrypoint: null,
    protocol_version: null,
    minimum_app_version: "0.3.8",
    capabilities: [],
    network_domains: [],
    resource_limits: null,
    workspaces: [],
    agent_integration: null,
    contributions: {
      knowledge_providers: [],
      workspaces: [],
      skills: [],
      resources: [],
      topbar_items: [],
      windows: [],
      pages: [],
      profile_items: [],
      editors: [],
      starter_cards: [],
      chat_chips: [],
    },
    workers: [],
    triggers: [],
    event_channels: [],
    credentials: [],
    requested_permissions: [],
    required_services: [],
    ai_runtime: null,
    platforms: ["windows-x86_64"],
    files: {},
    publisher: "Local user",
    publisher_key_id: null,
    signature: null,
  };
}

export function permissionRequest(
  permission: string,
  worker: string,
  optional: boolean,
): RequestedPermission {
  return { permission, worker, optional, scope: null };
}

/** 给清单加一个 Workspace（及可选的窗口）。带 Workspace 的已签名包会多出外链图片确认项。 */
export function withWorkspace(
  manifest: PluginManifest,
  windows: Record<string, unknown>[] = [],
): PluginManifest {
  return {
    ...manifest,
    contributions: {
      ...manifest.contributions,
      workspaces: [
        { id: FIXTURE_WORKSPACE_ID, title: "Main", entrypoint: "payload/ui/index.html" },
      ],
      windows,
    },
  } as unknown as PluginManifest;
}
