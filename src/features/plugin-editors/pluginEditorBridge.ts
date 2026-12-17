/**
 * 编辑器标签（surfaceKind = editor）的 bridge 方法处理器。
 *
 * 只开放：`bridge.ready`、`editor.read_document`、`editor.save_document`（E4，宿主再校验授权与
 * 指纹）、`ui.set_dirty`（仅 readwrite）、本实例的 storage / blob 读写。
 * `window.*` 等由 surface 宿主的 method router 统一处理（不改 router）；其余一律拒绝。
 * 文档只以 blob 引用 + 显示名交给插件，绝不下发路径。
 */
import {
  PLUGIN_WORKSPACE_ERROR,
  PLUGIN_WORKSPACE_METHOD,
} from "../../generated/pluginWorkspaceProtocol";
import type { PluginEditorSession } from "../../generated/commands";
import { requireAccountScopeToken } from "../../platform/accountScope";
import { CMD } from "../../platform/commands";
import { invokeCmd } from "../../platform/invoke";
import { readPluginHostIdentity } from "../../platform/pluginIdentity";
import { markFileTabDirty } from "../../stores/editorFileDirty";
import {
  deletePluginWorkspaceValue,
  getPluginWorkspaceStorageUsage,
  getPluginWorkspaceValue,
  listPluginWorkspaceBlobs,
  resolvePluginWorkspaceBlob,
  setPluginWorkspaceValue,
} from "../../platform/pluginWorkspace";
import { bridgeError, requiredString } from "../plugin-workspace/bridgeMessaging";
import { loadPluginMessages } from "../plugin-workspace/pluginWorkspaceLabels";
import { pluginSurfaceTheme } from "../plugin-workspace/surface/pluginSurfaceConstants";
import type { PluginSurfaceRequestHandler } from "../plugin-workspace/surface/pluginSurfaceTypes";
import type { PluginEditorCandidate } from "./pluginEditorCatalog";
import { recordPluginDocumentStamp } from "./pluginEditorDiskWatch";
import { settlePluginEditorSave } from "./pluginEditorSaveChannel";

const PERMISSION_DENIED = PLUGIN_WORKSPACE_ERROR.PLUGIN_WORKSPACE_PERMISSION_DENIED;
const WRITE_DENIED = PLUGIN_WORKSPACE_ERROR.PLUGIN_EDITOR_WRITE_DENIED;
const EDITOR_MODE_READWRITE = "readwrite";

/**
 * 转交写回分片。只读编辑器在前端就拒绝（省一次 IPC），但权威校验在宿主：授权、
 * fs_guard、mtime / sha256 指纹都由 `plugin_editor_save` 判定。路径不由插件传入。
 */
async function saveDocumentChunk(
  deps: PluginEditorBridgeDeps,
  params: Record<string, unknown>,
): Promise<unknown> {
  if (deps.session.mode !== EDITOR_MODE_READWRITE) {
    throw bridgeError(WRITE_DENIED, "plugin editor is read-only");
  }
  const instanceId = deps.session.instance_id;
  try {
    const result = await invokeCmd(CMD.PLUGIN_EDITOR_SAVE, {
      request: {
        instance_id: instanceId,
        chunk_base64: requiredString(params.chunk_base64, "chunk_base64"),
        last: params.last === true,
      },
      scopeToken: requireAccountScopeToken(),
    });
    if (result.saved) {
      markFileTabDirty(deps.path, false);
      // 自己写的盘不算外部修改：更新指纹，避免下一次磁盘重载把插件重开一遍。
      await recordPluginDocumentStamp(deps.path);
      settlePluginEditorSave(instanceId, true);
    }
    return result;
  } catch (error) {
    // 离开确认框在等这次保存：失败要让它留在原标签，而不是一直等到超时。
    settlePluginEditorSave(instanceId, false);
    throw error;
  }
}

export interface PluginEditorBridgeDeps {
  session: PluginEditorSession;
  candidate: PluginEditorCandidate;
  /** 标签绑定的文件路径：只用于更新本标签的未保存标记，绝不下发插件。 */
  path: string;
  isDark: () => boolean;
  language: () => string;
}

/** `editor.read_document` 的结果（与 SDK `PluginEditorDocument` 一致）。 */
export function editorDocumentResult(session: PluginEditorSession) {
  return { document: session.document, display_name: session.display_name, mode: session.mode };
}

async function handleStorage(
  method: string,
  params: Record<string, unknown>,
  instanceId: string,
): Promise<{ handled: boolean; result?: unknown }> {
  switch (method) {
    case PLUGIN_WORKSPACE_METHOD.STORAGE_GET:
      return {
        handled: true,
        result: await getPluginWorkspaceValue(instanceId, requiredString(params.key, "key")),
      };
    case PLUGIN_WORKSPACE_METHOD.STORAGE_SET:
      await setPluginWorkspaceValue(instanceId, requiredString(params.key, "key"), params.value);
      return { handled: true, result: null };
    case PLUGIN_WORKSPACE_METHOD.STORAGE_DELETE:
      await deletePluginWorkspaceValue(instanceId, requiredString(params.key, "key"));
      return { handled: true, result: null };
    case PLUGIN_WORKSPACE_METHOD.STORAGE_USAGE:
      return { handled: true, result: await getPluginWorkspaceStorageUsage(instanceId) };
    case PLUGIN_WORKSPACE_METHOD.STORAGE_BLOB_LIST:
      return { handled: true, result: await listPluginWorkspaceBlobs(instanceId) };
    case PLUGIN_WORKSPACE_METHOD.STORAGE_BLOB_RESOLVE:
      return {
        handled: true,
        result: await resolvePluginWorkspaceBlob(
          instanceId,
          requiredString(params.blob_id, "blob_id"),
        ),
      };
    default:
      return { handled: false };
  }
}

export function createPluginEditorBridgeHandler(
  deps: PluginEditorBridgeDeps,
): PluginSurfaceRequestHandler {
  const { session, candidate } = deps;
  return async ({ envelope, context }) => {
    if (context.instanceId !== session.instance_id) {
      throw bridgeError(
        PLUGIN_WORKSPACE_ERROR.PLUGIN_WORKSPACE_NOT_ACTIVE,
        "plugin editor is no longer active",
      );
    }
    switch (envelope.method) {
      case PLUGIN_WORKSPACE_METHOD.BRIDGE_READY:
        return {
          plugin_id: session.plugin_id,
          workspace_id: session.workspace_id,
          instance_id: session.instance_id,
          granted_permissions: candidate.definition.capabilities,
          theme: pluginSurfaceTheme(deps.isDark()),
          user: await readPluginHostIdentity(),
          ...(await loadPluginMessages(candidate.definition, deps.language())),
        };
      case PLUGIN_WORKSPACE_METHOD.EDITOR_READ_DOCUMENT:
        return editorDocumentResult(session);
      case PLUGIN_WORKSPACE_METHOD.EDITOR_SAVE_DOCUMENT:
        return saveDocumentChunk(deps, envelope.params);
      case PLUGIN_WORKSPACE_METHOD.UI_SET_DIRTY:
        if (session.mode !== EDITOR_MODE_READWRITE) {
          throw bridgeError(WRITE_DENIED, "read-only plugin editor cannot become dirty");
        }
        markFileTabDirty(deps.path, envelope.params.dirty === true);
        return null;
      default: {
        const storage = await handleStorage(envelope.method, envelope.params, session.instance_id);
        if (storage.handled) return storage.result;
        throw bridgeError(PERMISSION_DENIED, "method is unavailable in an editor surface");
      }
    }
  };
}
