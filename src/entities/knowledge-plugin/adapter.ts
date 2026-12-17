import type { PluginWorkspacePermissionState } from "../../platform/commands";
import type { KnowledgePlugin } from "./model";
import { isWorkspaceScopedPermission } from "./constants";
import { listSupportedLanguageLabels, resolvePluginType, type PluginI18n } from "./i18n";
import { starterCardsSummary } from "./starterCards";
import { launchWindowIdFromManifest } from "./windowLaunch";

interface PluginWire {
  plugin_id: string;
  version: string;
  source: string;
  status: string;
  installed_at?: number;
  updated_at?: number;
  /** Host `PluginRecord.permissions`（已是 effective_permissions）。 */
  permissions?: string[];
  granted_permissions?: string[];
  workspace_permissions?: PluginWorkspacePermissionState[];
  host_permissions?: Array<{ permission: string; scope_json: string; granted: boolean }>;
  manifest: {
    name: string;
    display_name?: string | null;
    description?: string | null;
    plugin_type?: string | null;
    icon?: { resource_id: string } | null;
    i18n?: PluginI18n | null;
    publisher?: string;
    /** 安装时验过的发布者签名；内置插件和未签名包没有。 */
    signature?: string | null;
    minimum_app_version?: string;
    /** v2；v3 空数组会被 serde 省略。 */
    capabilities?: string[];
    credentials?: Array<{
      id: string;
      label: string;
      kind?: "static" | "oauth2";
      oauth2?: {
        client_auth?: "none" | "client_secret_post" | "client_secret_basic";
      } | null;
    }>;
    requested_permissions?: Array<{ permission: string; worker?: string; optional?: boolean }>;
    triggers?: Array<{ id: string }>;
    contributions?: {
      workspaces?: Array<{ id: string }>;
      knowledge_providers?: unknown[];
      skills?: unknown[];
      resources?: Array<{ id: string; path: string; media_type: string }>;
      windows?: Array<{ id: string; workspace: string; launch?: string }>;
    } | null;
    workspaces?: Array<{ id: string }>;
    workers?: Array<{ id: string; isolation?: string; execution_policy?: string }>;
    required_services?: Array<{ service_id: string; worker: string }>;
  };
}

function record(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null;
}

function stringList(value: unknown): string[] | null {
  if (!Array.isArray(value)) return null;
  if (!value.every((item) => typeof item === "string")) return null;
  return value;
}

function resolveCapabilities(value: PluginWire): string[] {
  const fromRecord = stringList(value.permissions);
  if (fromRecord && fromRecord.length > 0) return fromRecord;

  const caps = stringList(value.manifest.capabilities);
  if (caps && caps.length > 0) return caps;

  const requested = Array.isArray(value.manifest.requested_permissions)
    ? value.manifest.requested_permissions
        .map((item) =>
          record(item) && typeof item.permission === "string" ? item.permission : null,
        )
        .filter((item): item is string => Boolean(item))
    : [];
  const workspaces = value.manifest.contributions?.workspaces ?? value.manifest.workspaces ?? [];
  if (Array.isArray(workspaces) && workspaces.length > 0) {
    requested.push("ui.workspace");
  }
  return Array.from(new Set(requested)).sort();
}

function isWorkspacePermissionWire(value: unknown): value is PluginWorkspacePermissionState {
  return (
    record(value) &&
    typeof value.workspace_id === "string" &&
    typeof value.permission === "string" &&
    typeof value.granted === "boolean"
  );
}

/**
 * 至少在一个 workspace 上 `declined`、且在任何 workspace 上都没有授予的权限名。安装审阅框按权限名
 * 一个勾选框、不分 workspace：只要有一个 workspace 授予了，它已在已授予列表里，照常预勾。
 */
function resolveDeclinedWorkspacePermissions(states: unknown): string[] {
  if (!Array.isArray(states)) return [];
  const entries = states.filter(isWorkspacePermissionWire);
  const granted = new Set(entries.filter((item) => item.granted).map((item) => item.permission));
  const declined = entries
    .filter((item) => item.declined === true && !granted.has(item.permission))
    .map((item) => item.permission);
  return Array.from(new Set(declined)).sort();
}

/** 声明了 `icon` 且该资源可解析时为真；实际字节仍由 Host 受控读取。 */
function hasDeclaredIcon(value: PluginWire): boolean {
  const resourceId = value.manifest.icon?.resource_id;
  if (!resourceId) return false;
  const resources = value.manifest.contributions?.resources ?? [];
  return resources.some((item) => item.id === resourceId);
}

export function isPluginWire(value: unknown): value is PluginWire {
  if (
    !(
      record(value) &&
      typeof value.plugin_id === "string" &&
      typeof value.version === "string" &&
      typeof value.source === "string" &&
      typeof value.status === "string" &&
      record(value.manifest) &&
      typeof value.manifest.name === "string"
    )
  ) {
    return false;
  }
  if (value.permissions !== undefined && stringList(value.permissions) === null) {
    return false;
  }
  if (value.granted_permissions !== undefined && stringList(value.granted_permissions) === null) {
    return false;
  }
  if (
    value.manifest.capabilities !== undefined &&
    stringList(value.manifest.capabilities) === null
  ) {
    return false;
  }
  return true;
}

export function adaptPlugin(value: PluginWire): KnowledgePlugin {
  const manifest = value.manifest;
  const workspaces = manifest.contributions?.workspaces ?? manifest.workspaces ?? [];
  return {
    pluginId: value.plugin_id,
    name: manifest.name,
    displayName: manifest.display_name?.trim() || undefined,
    description: manifest.description?.trim() || undefined,
    pluginType: resolvePluginType({
      name: manifest.name,
      plugin_type: manifest.plugin_type,
      contributions: {
        workspaces: (manifest.contributions?.workspaces ?? []) as Array<{
          id: string;
          title: string;
        }>,
        knowledge_providers: manifest.contributions?.knowledge_providers ?? [],
        skills: manifest.contributions?.skills ?? [],
      },
      workspaces: (manifest.workspaces ?? []) as Array<{ id: string; title: string }>,
      requested_permissions: manifest.requested_permissions,
    }),
    hasIcon: hasDeclaredIcon(value),
    i18n: manifest.i18n ?? undefined,
    languageLabels: listSupportedLanguageLabels(manifest.i18n),
    publisher: manifest.publisher,
    // 只在有签名时带上字段：未签名是常态，省略后旧数据和测试夹具不受影响。
    ...(manifest.signature ? { signed: true } : {}),
    minimumAppVersion: manifest.minimum_app_version,
    installedAt: value.installed_at,
    updatedAt: value.updated_at,
    version: value.version,
    status: value.status,
    source: value.source,
    capabilities: resolveCapabilities(value),
    requestedPermissions: manifest.requested_permissions?.map((item) => item.permission),
    grantedPermissions: value.granted_permissions ?? [],
    declinedWorkspacePermissions: resolveDeclinedWorkspacePermissions(value.workspace_permissions),
    optionalWorkspacePermissions:
      manifest.requested_permissions
        ?.filter((item) => item.optional && isWorkspaceScopedPermission(item.permission))
        .map((item) => item.permission) ?? [],
    optionalHostPermissions:
      manifest.requested_permissions
        ?.filter(
          (item) =>
            item.optional &&
            item.worker === "host" &&
            !isWorkspaceScopedPermission(item.permission),
        )
        .map((item) => item.permission) ?? [],
    credentials:
      manifest.credentials?.map((credential) => ({
        id: credential.id,
        label: credential.label,
        kind: credential.kind ?? "static",
        clientAuth: credential.oauth2?.client_auth,
      })) ?? [],
    hostPermissions: value.host_permissions ?? [],
    hasBackgroundTasks: Boolean(manifest.triggers?.length),
    workspaceIds: workspaces.map((workspace) => workspace.id),
    launchWindowWorkspaceIds: workspaces
      .map((workspace) => workspace.id)
      .filter((id) => launchWindowIdFromManifest(manifest, id) !== null),
    hasWorkspaces: Boolean(workspaces.length),
    hasKnowledgeProviders: Boolean((manifest.contributions?.knowledge_providers ?? []).length),
    hasSkills: Boolean((manifest.contributions?.skills ?? []).length),
    starterCards: starterCardsSummary(manifest),
    workers: (manifest.workers ?? []).map((worker) => ({
      id: worker.id,
      isolation: worker.isolation === "dev_unrestricted" ? "dev_unrestricted" : "sandboxed_plugin",
      executionPolicy: worker.execution_policy === "trusted" ? "trusted" : "sandbox",
    })),
    requiredServices: (manifest.required_services ?? []).map((service) => ({
      serviceId: service.service_id,
      workerId: service.worker,
    })),
  };
}
