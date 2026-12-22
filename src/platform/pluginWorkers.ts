import type {
  PluginThreadActivation,
  PluginWorkerLifecycleState,
  PluginWorkerPermissionGrant,
  PluginWorkerPolicyGrant,
} from "../generated/commands";
import { requireAccountScopeToken } from "./accountScope";
import { CMD } from "./commands";
import { invokeCmd } from "./invoke";
import { notifyLocalModeGranted } from "./systemPrivacy";
import type { PluginWorkerServicePolicyGrant } from "./pluginServicePolicyCommands";
import type {
  GlobalWorkerManifest,
  GlobalWorkerServiceRecord,
  PluginRequestedPermission,
  WorkerAuditRecord,
  WorkerExecutionPolicy,
  WorkerInvokeRequest,
  WorkerInvokeResult,
  WorkerPluginRecord,
  WorkerRuntimeRecord,
} from "./pluginWorkerTypes";

// DTO 类型定义在 `./pluginWorkerTypes`（避免与 commands 表成环，见该模块头注）；
// 这里统一 re-export，调用方只需 import 本模块。
export type * from "./pluginWorkerTypes";
export type { PluginWorkerServicePolicyGrant } from "./pluginServicePolicyCommands";
export type { PluginWorkerPermissionGrant } from "../generated/commands";

export function previewGlobalWorker(packagePath: string): Promise<GlobalWorkerManifest> {
  return invokeCmd(CMD.GLOBAL_WORKER_INSTALL_PREVIEW, { packagePath });
}

export function installGlobalWorker(
  packagePath: string,
  publisherPublicKeyBase64: string | null = null,
  developerMode = false,
): Promise<GlobalWorkerManifest> {
  return invokeCmd(CMD.GLOBAL_WORKER_INSTALL, {
    packagePath,
    publisherPublicKeyBase64,
    developerMode,
    scopeToken: requireAccountScopeToken(),
  });
}

export function listGlobalWorkers(): Promise<GlobalWorkerServiceRecord[]> {
  return invokeCmd(CMD.GLOBAL_WORKER_LIST);
}

export function setGlobalWorkerEnabled(
  serviceId: string,
  version: string,
  enabled: boolean,
): Promise<void> {
  return invokeCmd(CMD.GLOBAL_WORKER_SET_ENABLED, {
    serviceId,
    version,
    enabled,
    scopeToken: requireAccountScopeToken(),
  });
}

export function listWorkerAudits(
  pluginId: string | null = null,
  limit = 100,
): Promise<WorkerAuditRecord[]> {
  return invokeCmd(CMD.PLUGIN_WORKER_AUDIT_LIST, {
    pluginId,
    limit,
  });
}

export function grantWorkerPolicy(
  pluginId: string,
  workerId: string,
  policy: WorkerExecutionPolicy,
  granted: boolean,
): Promise<void> {
  return invokeCmd(CMD.PLUGIN_WORKER_GRANT_POLICY, {
    pluginId,
    workerId,
    policy,
    granted,
  }).then(() => {
    // macOS：本电脑模式还需要系统层的辅助功能 / 屏幕录制授权，见 systemPrivacy.ts。
    if (policy === "unrestricted" && granted) notifyLocalModeGranted(pluginId);
  });
}

export function listWorkerPolicyGrants(pluginId: string): Promise<PluginWorkerPolicyGrant[]> {
  return invokeCmd(CMD.PLUGIN_WORKER_POLICY_LIST, { pluginId });
}

/** 授予或撤销「插件 Worker 以本电脑模式调用某全局服务」（Q-60）。 */
export function grantWorkerServicePolicy(
  pluginId: string,
  workerId: string,
  serviceId: string,
  granted: boolean,
): Promise<void> {
  return invokeCmd(CMD.PLUGIN_WORKER_GRANT_SERVICE_POLICY, {
    pluginId,
    workerId,
    serviceId,
    granted,
  });
}

/** 已授权的「Worker → 本电脑模式服务」；`pluginId` 为 null 时列出全部插件。 */
export function listWorkerServicePolicyGrants(
  pluginId: string | null,
): Promise<PluginWorkerServicePolicyGrant[]> {
  return invokeCmd(CMD.PLUGIN_WORKER_SERVICE_POLICY_LIST, { pluginId });
}

/** 设为常驻的无界面插件；名单存在宿主，远程对话也按它签发。 */
export function listResidentPlugins(): Promise<string[]> {
  return invokeCmd(CMD.PLUGIN_RESIDENT_LIST);
}

export function setPluginResident(pluginId: string, resident: boolean): Promise<string[]> {
  return invokeCmd(CMD.PLUGIN_RESIDENT_SET, {
    pluginId,
    resident,
    scopeToken: requireAccountScopeToken(),
  });
}

/** Q314 卡片「接入」：宿主重复校验（可否接入 / 本电脑授权 / 手机放宽档）并登记，下一条消息起生效。 */
export function activatePluginForThread(
  threadId: string,
  pluginId: string,
): Promise<PluginThreadActivation> {
  return invokeCmd(CMD.PLUGIN_THREAD_ACTIVATE, {
    threadId,
    pluginId,
    scopeToken: requireAccountScopeToken(),
  });
}

export function grantWorkerPermission(
  pluginId: string,
  workerId: string,
  permission: string,
  scope: PluginRequestedPermission["scope"],
  granted: boolean,
): Promise<void> {
  return invokeCmd(CMD.PLUGIN_WORKER_GRANT_PERMISSION, {
    pluginId,
    workerId,
    permission,
    scopeJson: JSON.stringify(scope ?? {}),
    granted,
  });
}

/** 未撤销的 Worker 权限授权；`pluginId` 为 null 时列出全部插件（Q-169 需重新确认标记）。 */
export function listWorkerPermissionGrants(
  pluginId: string | null = null,
): Promise<PluginWorkerPermissionGrant[]> {
  return invokeCmd(CMD.PLUGIN_WORKER_PERMISSION_LIST, { pluginId });
}

export function invokePluginWorker(request: WorkerInvokeRequest): Promise<WorkerInvokeResult> {
  return invokeCmd(CMD.PLUGIN_WORKER_INVOKE, { request });
}

export function getPluginWorkerStatus(requestId: string): Promise<WorkerAuditRecord | null> {
  return invokeCmd(CMD.PLUGIN_WORKER_STATUS, { requestId });
}

export function cancelPluginWorker(requestId: string): Promise<boolean> {
  return invokeCmd(CMD.PLUGIN_WORKER_CANCEL, { requestId });
}

export function listPluginWorkerRuntime(): Promise<WorkerRuntimeRecord[]> {
  return invokeCmd(CMD.PLUGIN_WORKER_RUNTIME_LIST);
}

/** 界面 `bridge.ready` 应答后取本实例插件各 Worker 上次推出去的状态（#10b 补发）。 */
export function replayPluginWorkerLifecycle(
  instanceId: string,
): Promise<PluginWorkerLifecycleState[]> {
  return invokeCmd(CMD.PLUGIN_WORKER_LIFECYCLE_REPLAY, { instanceId });
}

export function uninstallGlobalWorker(serviceId: string, version: string): Promise<void> {
  return invokeCmd(CMD.GLOBAL_WORKER_UNINSTALL, {
    serviceId,
    version,
    scopeToken: requireAccountScopeToken(),
  });
}

export async function listWorkerPluginRecords(): Promise<WorkerPluginRecord[]> {
  const records = await invokeCmd(CMD.PLUGIN_LIST);
  return records as WorkerPluginRecord[];
}
