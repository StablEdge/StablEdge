import {
  type PluginI18nBundle,
  type PluginManifest,
  type PluginRecord,
  type PluginWorkspaceBlobRef,
  type PluginWorkspaceCaptureAttachment,
  type PluginWorkspaceContextSnapshot,
  type PluginWorkspaceOpenRequest,
  type PluginWorkspaceSession,
  type PluginWorkspaceStorageUsage,
} from "../generated/commands";
import { CMD } from "./commands";
import { requireAccountScopeToken } from "./accountScope";
import { invokeCmd } from "./invoke";

export interface PluginWorkspaceContext extends Omit<
  PluginWorkspaceContextSnapshot,
  "context_json"
> {
  context: Record<string, unknown>;
}

export function listPluginRecords(): Promise<PluginRecord[]> {
  return invokeCmd(CMD.PLUGIN_LIST);
}

export function previewPluginPackage(packagePath: string): Promise<PluginManifest> {
  return invokeCmd(CMD.PLUGIN_INSTALL_PREVIEW, { packagePath });
}

/**
 * 包内 200×200（旧包 256×256）PNG 的受控 data URL；不合规或缺文件时为 `null`（展示期 fail-soft）。
 * 前端不得自行拼插件目录路径读图。
 */
export function fetchPluginIconDataUrl(pluginId: string): Promise<string | null> {
  return invokeCmd(CMD.PLUGIN_ICON_DATA_URL, { pluginId });
}

/**
 * 插件私有 UI 词条：只经 Bridge 下发给该插件 iframe，
 * **禁止**并入宿主 i18next 实例。
 */
export function fetchPluginI18nMessages(
  pluginId: string,
  locale: string,
): Promise<PluginI18nBundle> {
  return invokeCmd(CMD.PLUGIN_I18N_MESSAGES, { pluginId, locale });
}

export function openPluginWorkspace(
  request: PluginWorkspaceOpenRequest,
): Promise<PluginWorkspaceSession> {
  return invokeCmd(CMD.PLUGIN_WORKSPACE_OPEN, { request });
}

export function closePluginWorkspace(instanceId: string): Promise<void> {
  return invokeCmd(CMD.PLUGIN_WORKSPACE_CLOSE, { instanceId });
}

export async function publishPluginWorkspaceContext(
  instanceId: string,
  context: Record<string, unknown>,
): Promise<PluginWorkspaceContext> {
  const snapshot = await invokeCmd(CMD.PLUGIN_WORKSPACE_PUBLISH_CONTEXT, {
    request: { instance_id: instanceId, context_json: JSON.stringify(context) },
  });
  return parseContextSnapshot(snapshot);
}

export async function getPluginWorkspaceValue(instanceId: string, key: string): Promise<unknown> {
  const value = await invokeCmd(CMD.PLUGIN_WORKSPACE_KV_GET, {
    request: { instance_id: instanceId, key },
  });
  return value === null ? null : JSON.parse(value);
}

export async function setPluginWorkspaceValue(
  instanceId: string,
  key: string,
  value: unknown,
): Promise<void> {
  return invokeCmd(CMD.PLUGIN_WORKSPACE_KV_SET, {
    request: {
      instance_id: instanceId,
      key,
      value_json: JSON.stringify(value),
    },
    scopeToken: requireAccountScopeToken(),
  });
}

export async function deletePluginWorkspaceValue(instanceId: string, key: string): Promise<void> {
  return invokeCmd(CMD.PLUGIN_WORKSPACE_KV_DELETE, {
    request: { instance_id: instanceId, key },
    scopeToken: requireAccountScopeToken(),
  });
}

export function getPluginWorkspaceStorageUsage(
  instanceId: string,
): Promise<PluginWorkspaceStorageUsage> {
  return invokeCmd(CMD.PLUGIN_WORKSPACE_STORAGE_USAGE, {
    request: { instance_id: instanceId },
  });
}

export function beginPluginWorkspaceBlob(
  instanceId: string,
  mediaType: string,
  totalBytes: number,
  filename: string | null,
): Promise<string> {
  return invokeCmd(CMD.PLUGIN_WORKSPACE_BLOB_BEGIN, {
    request: {
      instance_id: instanceId,
      media_type: mediaType,
      total_bytes: totalBytes,
      filename,
    },
  });
}

export function appendPluginWorkspaceBlob(
  instanceId: string,
  uploadId: string,
  dataBase64: string,
): Promise<number> {
  return invokeCmd(CMD.PLUGIN_WORKSPACE_BLOB_CHUNK, {
    request: { instance_id: instanceId, upload_id: uploadId, data_base64: dataBase64 },
  });
}

export async function commitPluginWorkspaceBlob(
  instanceId: string,
  uploadId: string,
): Promise<PluginWorkspaceBlobRef> {
  return invokeCmd(CMD.PLUGIN_WORKSPACE_BLOB_COMMIT, {
    request: { instance_id: instanceId, upload_id: uploadId },
    scopeToken: requireAccountScopeToken(),
  });
}

export function abortPluginWorkspaceBlob(instanceId: string, uploadId: string): Promise<void> {
  return invokeCmd(CMD.PLUGIN_WORKSPACE_BLOB_ABORT, {
    request: { instance_id: instanceId, upload_id: uploadId },
  });
}

export async function deletePluginWorkspaceBlob(instanceId: string, blobId: string): Promise<void> {
  return invokeCmd(CMD.PLUGIN_WORKSPACE_BLOB_DELETE, {
    request: { instance_id: instanceId, blob_id: blobId },
    scopeToken: requireAccountScopeToken(),
  });
}

export function listPluginWorkspaceBlobs(instanceId: string): Promise<PluginWorkspaceBlobRef[]> {
  return invokeCmd(CMD.PLUGIN_WORKSPACE_BLOB_LIST, {
    request: { instance_id: instanceId },
  });
}

export function resolvePluginWorkspaceBlob(
  instanceId: string,
  blobId: string,
): Promise<PluginWorkspaceBlobRef> {
  return invokeCmd(CMD.PLUGIN_WORKSPACE_BLOB_RESOLVE, {
    request: { instance_id: instanceId, blob_id: blobId },
  });
}

export function openPluginWorkspaceExternal(
  instanceId: string,
  url: string,
  userActivated: boolean,
): Promise<void> {
  return invokeCmd(CMD.PLUGIN_WORKSPACE_OPEN_EXTERNAL, {
    request: { instance_id: instanceId, url, user_activated: userActivated },
  });
}

export function savePluginWorkspaceCaptureAttachment(
  instanceId: string,
  blobId: string,
  threadId: string,
  providerId: string,
  requestId?: string,
): Promise<PluginWorkspaceCaptureAttachment> {
  return invokeCmd(CMD.PLUGIN_WORKSPACE_CAPTURE_ATTACHMENT, {
    request: {
      instance_id: instanceId,
      blob_id: blobId,
      thread_id: threadId,
      provider_id: providerId,
      request_id: requestId ?? null,
    },
  });
}

export function auditPluginWorkspaceAgentTrigger(
  instanceId: string,
  triggerId: string,
  threadId: string,
  hasCapture: boolean,
): Promise<void> {
  return invokeCmd(CMD.PLUGIN_WORKSPACE_AGENT_TRIGGER_AUDIT, {
    request: {
      instance_id: instanceId,
      trigger_id: triggerId,
      thread_id: threadId,
      has_capture: hasCapture,
    },
  });
}

/**
 * 文件拖放摆渡：宿主读盘写进插件 blob 存储，整批成功或整批失败。
 * 只在拖放落点命中插件面板且清单声明了 `drops` 时调用；路径不进插件。
 */
export function ingestPluginWorkspaceDrop(
  instanceId: string,
  paths: string[],
): Promise<PluginWorkspaceBlobRef[]> {
  return invokeCmd(CMD.PLUGIN_WORKSPACE_DROP_INGEST, { instanceId, paths });
}

/** Phase 0：把 blob 写到宿主对话框选定的路径（路径由宿主产生）。 */
export function exportPluginWorkspaceBlobToPath(
  instanceId: string,
  blobId: string,
  destination: string,
): Promise<number> {
  return invokeCmd(CMD.PLUGIN_WORKSPACE_EXPORT_BLOB, {
    instanceId,
    blobId,
    destination,
  });
}

/** Phase 0：把宿主对话框选定的文件读入插件 blob。 */
export function openPluginWorkspaceFileFromPath(
  instanceId: string,
  path: string,
  extensions: string[],
  maxBytes: number,
): Promise<PluginWorkspaceBlobRef> {
  return invokeCmd(CMD.PLUGIN_WORKSPACE_OPEN_FILE, {
    instanceId,
    path,
    extensions,
    maxBytes,
  });
}

export async function invokePluginAiRuntime(
  instanceId: string,
  operation: string,
  input: unknown,
): Promise<unknown> {
  const result = await invokeCmd(CMD.PLUGIN_AI_RUNTIME_INVOKE, {
    request: {
      instance_id: instanceId,
      operation,
      input_json: JSON.stringify(input ?? null),
    },
    scopeToken: requireAccountScopeToken(),
  });
  return JSON.parse(result) as unknown;
}

function parseContextSnapshot(snapshot: PluginWorkspaceContextSnapshot): PluginWorkspaceContext {
  const { context_json: contextJson, ...metadata } = snapshot;
  return {
    ...metadata,
    context: JSON.parse(contextJson) as Record<string, unknown>,
  };
}
