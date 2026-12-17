import {
  PLUGIN_WORKSPACE_ERROR,
  PLUGIN_WORKSPACE_METHOD,
} from "../../generated/pluginWorkspaceProtocol";
import {
  abortPluginWorkspaceBlob,
  appendPluginWorkspaceBlob,
  beginPluginWorkspaceBlob,
  commitPluginWorkspaceBlob,
  deletePluginWorkspaceBlob,
  deletePluginWorkspaceValue,
  getPluginWorkspaceStorageUsage,
  getPluginWorkspaceValue,
  listPluginWorkspaceBlobs,
  resolvePluginWorkspaceBlob,
  setPluginWorkspaceValue,
} from "../../platform/pluginWorkspace";
import { bridgeError, requiredString } from "../plugin-workspace/bridgeMessaging";

/**
 * 预览界面的 `storage.*`：参数解析与正式路径（`plugin-workspace/pluginDataBridge.ts`）一致，
 * 调同一组宿主命令，实例 id 用预览会话的。宿主按预览登记把数据放进预览专用的存储区，
 * 停止预览时清掉；能力是否授予由调用方先判定。
 */

type StorageCall = (params: Record<string, unknown>, instanceId: string) => Promise<unknown>;

function blobTotalBytes(params: Record<string, unknown>): number {
  const totalBytes = params.total_bytes;
  if (typeof totalBytes !== "number" || !Number.isInteger(totalBytes) || totalBytes <= 0) {
    throw bridgeError(
      PLUGIN_WORKSPACE_ERROR.PLUGIN_WORKSPACE_INVALID_REQUEST,
      "total_bytes must be a positive integer",
    );
  }
  return totalBytes;
}

const KV_CALLS: Readonly<Record<string, StorageCall>> = {
  [PLUGIN_WORKSPACE_METHOD.STORAGE_GET]: (params, id) =>
    getPluginWorkspaceValue(id, requiredString(params.key, "key")),
  [PLUGIN_WORKSPACE_METHOD.STORAGE_SET]: async (params, id) => {
    await setPluginWorkspaceValue(id, requiredString(params.key, "key"), params.value);
    return null;
  },
  [PLUGIN_WORKSPACE_METHOD.STORAGE_DELETE]: async (params, id) => {
    await deletePluginWorkspaceValue(id, requiredString(params.key, "key"));
    return null;
  },
  [PLUGIN_WORKSPACE_METHOD.STORAGE_USAGE]: (_params, id) => getPluginWorkspaceStorageUsage(id),
};

const BLOB_CALLS: Readonly<Record<string, StorageCall>> = {
  [PLUGIN_WORKSPACE_METHOD.STORAGE_BLOB_BEGIN]: (params, id) =>
    beginPluginWorkspaceBlob(
      id,
      requiredString(params.media_type, "media_type"),
      blobTotalBytes(params),
      typeof params.filename === "string" ? params.filename : null,
    ),
  [PLUGIN_WORKSPACE_METHOD.STORAGE_BLOB_CHUNK]: (params, id) =>
    appendPluginWorkspaceBlob(
      id,
      requiredString(params.upload_id, "upload_id"),
      requiredString(params.data_base64, "data_base64"),
    ),
  [PLUGIN_WORKSPACE_METHOD.STORAGE_BLOB_COMMIT]: (params, id) =>
    commitPluginWorkspaceBlob(id, requiredString(params.upload_id, "upload_id")),
  [PLUGIN_WORKSPACE_METHOD.STORAGE_BLOB_ABORT]: async (params, id) => {
    await abortPluginWorkspaceBlob(id, requiredString(params.upload_id, "upload_id"));
    return null;
  },
  [PLUGIN_WORKSPACE_METHOD.STORAGE_BLOB_DELETE]: async (params, id) => {
    await deletePluginWorkspaceBlob(id, requiredString(params.blob_id, "blob_id"));
    return null;
  },
  [PLUGIN_WORKSPACE_METHOD.STORAGE_BLOB_LIST]: (_params, id) => listPluginWorkspaceBlobs(id),
  [PLUGIN_WORKSPACE_METHOD.STORAGE_BLOB_RESOLVE]: (params, id) =>
    resolvePluginWorkspaceBlob(id, requiredString(params.blob_id, "blob_id")),
};

/** 键值存储方法；不是时返回 null。 */
export function studioPreviewKvCall(method: string): StorageCall | null {
  return Object.hasOwn(KV_CALLS, method) ? KV_CALLS[method] : null;
}

/** 大对象存储方法；不是时返回 null。 */
export function studioPreviewBlobCall(method: string): StorageCall | null {
  return Object.hasOwn(BLOB_CALLS, method) ? BLOB_CALLS[method] : null;
}
