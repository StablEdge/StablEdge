import { adaptPlugin, isPluginWire } from "../../entities/knowledge-plugin/adapter";
import type { KnowledgePlugin } from "../../entities/knowledge-plugin/model";
import type {
  PluginCredentialStatus,
  PluginHostPermissionGrant,
  PluginScheduleStatus,
  PluginStorageOverview,
  PluginWorkspacePermissionGrant,
} from "../../generated/commands";
import { CMD, type PluginInstallGrantSelection } from "../../platform/commands";
import { requireAccountScopeToken } from "../../platform/accountScope";
import { invokeCmd } from "../../platform/invoke";

export async function listPlugins(): Promise<KnowledgePlugin[]> {
  const result = await invokeCmd(CMD.PLUGIN_LIST);
  const values: unknown[] = result;
  return values.filter(isPluginWire).map(adaptPlugin);
}

export async function setPluginEnabled(
  pluginId: string,
  enabled: boolean,
  replaceConflicts = false,
): Promise<void> {
  if (enabled)
    await invokeCmd(CMD.PLUGIN_ENABLE, {
      pluginId,
      replaceConflicts,
      scopeToken: requireAccountScopeToken(),
    });
  else await invokeCmd(CMD.PLUGIN_DISABLE, { pluginId, scopeToken: requireAccountScopeToken() });
}

export async function installPlugin(
  packagePath: string,
  developerMode = false,
  grantedOptionalPermissions: PluginInstallGrantSelection[] = [],
  approveTrustedWorkers = false,
): Promise<void> {
  await invokeCmd(CMD.PLUGIN_INSTALL, {
    packagePath,
    developerMode,
    grantedOptionalPermissions,
    approveTrustedWorkers,
    scopeToken: requireAccountScopeToken(),
  });
}

export function listPluginWorkspacePermissions(
  pluginId: string,
  workspaceId: string,
): Promise<PluginWorkspacePermissionGrant[]> {
  return invokeCmd(CMD.PLUGIN_WORKSPACE_PERMISSION_LIST, { pluginId, workspaceId });
}

export function setPluginWorkspacePermission(
  pluginId: string,
  workspaceId: string,
  permission: string,
  granted: boolean,
): Promise<PluginWorkspacePermissionGrant[]> {
  return invokeCmd(CMD.PLUGIN_WORKSPACE_PERMISSION_SET, {
    pluginId,
    workspaceId,
    permission,
    granted,
    scopeToken: requireAccountScopeToken(),
  });
}

export function listPluginHostPermissions(pluginId: string): Promise<PluginHostPermissionGrant[]> {
  return invokeCmd(CMD.PLUGIN_HOST_PERMISSION_LIST, { pluginId });
}

export function setPluginHostPermission(
  pluginId: string,
  permission: string,
  granted: boolean,
): Promise<PluginHostPermissionGrant[]> {
  return invokeCmd(CMD.PLUGIN_HOST_PERMISSION_SET, {
    pluginId,
    permission,
    granted,
    scopeToken: requireAccountScopeToken(),
  });
}

export function listPluginCredentials(pluginId: string): Promise<PluginCredentialStatus[]> {
  return invokeCmd(CMD.PLUGIN_CREDENTIALS_LIST, { pluginId });
}

export async function setPluginCredential(
  pluginId: string,
  credentialId: string,
  secret: string,
): Promise<void> {
  await invokeCmd(CMD.PLUGIN_CREDENTIAL_SET, {
    pluginId,
    credentialId,
    secret,
    scopeToken: requireAccountScopeToken(),
  });
}

export async function deletePluginCredential(
  pluginId: string,
  credentialId: string,
): Promise<void> {
  await invokeCmd(CMD.PLUGIN_CREDENTIAL_DELETE, {
    pluginId,
    credentialId,
    scopeToken: requireAccountScopeToken(),
  });
}

export async function setPluginOAuthClientSecret(
  pluginId: string,
  credentialId: string,
  secret: string,
): Promise<void> {
  await invokeCmd(CMD.PLUGIN_OAUTH_CLIENT_SECRET_SET, {
    pluginId,
    credentialId,
    secret,
    scopeToken: requireAccountScopeToken(),
  });
}

export async function deletePluginOAuthClientSecret(
  pluginId: string,
  credentialId: string,
): Promise<void> {
  await invokeCmd(CMD.PLUGIN_OAUTH_CLIENT_SECRET_DELETE, {
    pluginId,
    credentialId,
    scopeToken: requireAccountScopeToken(),
  });
}

export async function beginPluginOAuth(pluginId: string, credentialId: string): Promise<void> {
  await invokeCmd(CMD.PLUGIN_OAUTH_BEGIN, { pluginId, credentialId });
}

export async function disconnectPluginOAuth(pluginId: string, credentialId: string): Promise<void> {
  await invokeCmd(CMD.PLUGIN_OAUTH_DISCONNECT, {
    pluginId,
    credentialId,
    scopeToken: requireAccountScopeToken(),
  });
}

export function listPluginSchedules(pluginId: string): Promise<PluginScheduleStatus[]> {
  return invokeCmd(CMD.PLUGIN_SCHEDULE_LIST, { pluginId });
}

export async function setPluginScheduleEnabled(
  pluginId: string,
  triggerId: string,
  enabled: boolean,
): Promise<void> {
  await invokeCmd(CMD.PLUGIN_SCHEDULE_SET_ENABLED, {
    pluginId,
    triggerId,
    enabled,
    scopeToken: requireAccountScopeToken(),
  });
}

export async function setPluginSchedulePaused(
  pluginId: string,
  triggerId: string,
  paused: boolean,
): Promise<void> {
  await invokeCmd(CMD.PLUGIN_SCHEDULE_SET_PAUSED, {
    pluginId,
    triggerId,
    paused,
    scopeToken: requireAccountScopeToken(),
  });
}

export async function retryPluginSchedule(pluginId: string, triggerId: string): Promise<void> {
  await invokeCmd(CMD.PLUGIN_SCHEDULE_RETRY, { pluginId, triggerId });
}

export async function uninstallPlugin(pluginId: string, purgeData: boolean): Promise<void> {
  await invokeCmd(CMD.PLUGIN_UNINSTALL, {
    pluginId,
    purgeData,
    scopeToken: requireAccountScopeToken(),
  });
}

export function fetchPluginStorageOverview(): Promise<PluginStorageOverview> {
  return invokeCmd(CMD.PLUGIN_STORAGE_OVERVIEW, {});
}

/** 在系统文件管理器里打开插件数据目录（路径来自 `plugin_storage_overview`）。 */
export async function openPluginDataDir(path: string): Promise<void> {
  await invokeCmd(CMD.FS_OPEN_PATH, { path });
}
