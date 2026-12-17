import { PLUGIN_WORKSPACE_METHOD } from "../../generated/pluginWorkspaceProtocol";
import type { PluginWorkspaceSession } from "../../generated/commands";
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
  openPluginWorkspaceExternal,
  resolvePluginWorkspaceBlob,
  savePluginWorkspaceCaptureAttachment,
  setPluginWorkspaceValue,
} from "../../platform/pluginWorkspace";
import type { WorkspaceLeafId } from "../../stores/workspaceLayoutTree";
import { bridgeError, requiredString } from "./bridgeMessaging";
import type { BridgeEnvelope } from "./bridgeValidation";
import { runPluginFilesExportBlob, runPluginFilesOpenFile } from "./pluginFilesDialog";
import { triggerAgentFromPlugin } from "./pluginAgentTrigger";
import type { AvailablePluginWorkspace } from "./pluginWorkspaceStore";

export interface PendingPluginCapture {
  providerId: string;
  threadId: string;
  expiresAt: number;
}

interface Labels {
  exportTitle: string;
  openTitle: string;
  allowedFilesFilter: string;
}

export async function handlePluginDataBridge(
  envelope: BridgeEnvelope,
  leafId: WorkspaceLeafId,
  active: PluginWorkspaceSession,
  definition: AvailablePluginWorkspace,
  captures: Map<string, PendingPluginCapture>,
  labels: Labels,
): Promise<{ handled: boolean; result?: unknown }> {
  const result = async (): Promise<unknown> => {
    switch (envelope.method) {
      case PLUGIN_WORKSPACE_METHOD.STORAGE_GET:
        return getPluginWorkspaceValue(
          active.instance_id,
          requiredString(envelope.params.key, "key"),
        );
      case PLUGIN_WORKSPACE_METHOD.STORAGE_SET:
        await setPluginWorkspaceValue(
          active.instance_id,
          requiredString(envelope.params.key, "key"),
          envelope.params.value,
        );
        return null;
      case PLUGIN_WORKSPACE_METHOD.STORAGE_DELETE:
        await deletePluginWorkspaceValue(
          active.instance_id,
          requiredString(envelope.params.key, "key"),
        );
        return null;
      case PLUGIN_WORKSPACE_METHOD.STORAGE_USAGE:
        return getPluginWorkspaceStorageUsage(active.instance_id);
      case PLUGIN_WORKSPACE_METHOD.STORAGE_BLOB_BEGIN: {
        const totalBytes = envelope.params.total_bytes;
        if (typeof totalBytes !== "number" || !Number.isInteger(totalBytes) || totalBytes <= 0) {
          throw bridgeError(
            "PLUGIN_WORKSPACE_INVALID_REQUEST",
            "total_bytes must be a positive integer",
          );
        }
        return beginPluginWorkspaceBlob(
          active.instance_id,
          requiredString(envelope.params.media_type, "media_type"),
          totalBytes,
          typeof envelope.params.filename === "string" ? envelope.params.filename : null,
        );
      }
      case PLUGIN_WORKSPACE_METHOD.STORAGE_BLOB_CHUNK:
        return appendPluginWorkspaceBlob(
          active.instance_id,
          requiredString(envelope.params.upload_id, "upload_id"),
          requiredString(envelope.params.data_base64, "data_base64"),
        );
      case PLUGIN_WORKSPACE_METHOD.STORAGE_BLOB_COMMIT:
        return commitPluginWorkspaceBlob(
          active.instance_id,
          requiredString(envelope.params.upload_id, "upload_id"),
        );
      case PLUGIN_WORKSPACE_METHOD.STORAGE_BLOB_ABORT:
        await abortPluginWorkspaceBlob(
          active.instance_id,
          requiredString(envelope.params.upload_id, "upload_id"),
        );
        return null;
      case PLUGIN_WORKSPACE_METHOD.STORAGE_BLOB_DELETE:
        await deletePluginWorkspaceBlob(
          active.instance_id,
          requiredString(envelope.params.blob_id, "blob_id"),
        );
        return null;
      case PLUGIN_WORKSPACE_METHOD.STORAGE_BLOB_LIST:
        return listPluginWorkspaceBlobs(active.instance_id);
      case PLUGIN_WORKSPACE_METHOD.STORAGE_BLOB_RESOLVE:
        return resolvePluginWorkspaceBlob(
          active.instance_id,
          requiredString(envelope.params.blob_id, "blob_id"),
        );
      case PLUGIN_WORKSPACE_METHOD.FILES_EXPORT_BLOB:
      case PLUGIN_WORKSPACE_METHOD.FILES_OPEN_FILE:
        requireCapability(definition, "files.dialog");
        return envelope.method === PLUGIN_WORKSPACE_METHOD.FILES_EXPORT_BLOB
          ? runPluginFilesExportBlob(
              active.instance_id,
              requiredString(envelope.params.blob_id, "blob_id"),
              envelope.params.suggested_filename,
              labels,
            )
          : runPluginFilesOpenFile(
              active.instance_id,
              envelope.params.extensions,
              envelope.params.max_bytes,
              envelope.params.title,
              labels,
            );
      case PLUGIN_WORKSPACE_METHOD.UI_OPEN_EXTERNAL:
        requireCapability(definition, "ui.open_external");
        await openPluginWorkspaceExternal(
          active.instance_id,
          requiredString(envelope.params.url, "url"),
          envelope.params.user_activated === true,
        );
        return null;
      case PLUGIN_WORKSPACE_METHOD.AGENT_TRIGGER:
        requireCapability(definition, "agent.trigger");
        return triggerAgentFromPlugin(leafId, envelope.params);
      case PLUGIN_WORKSPACE_METHOD.UI_CAPTURE_COMPLETE:
        requireCapability(definition, "agent.capture");
        return completeCapture(envelope, active, captures);
      default:
        throw UNHANDLED;
    }
  };
  try {
    return { handled: true, result: await result() };
  } catch (error) {
    if (error === UNHANDLED) return { handled: false };
    throw error;
  }
}

const UNHANDLED = Symbol("unhandled-plugin-data-bridge");

function requireCapability(definition: AvailablePluginWorkspace, capability: string): void {
  if (!definition.capabilities.includes(capability)) {
    throw bridgeError(
      "PLUGIN_WORKSPACE_PERMISSION_DENIED",
      `${capability} capability is not granted`,
    );
  }
}

async function completeCapture(
  envelope: BridgeEnvelope,
  active: PluginWorkspaceSession,
  captures: Map<string, PendingPluginCapture>,
): Promise<unknown> {
  const requestId = requiredString(envelope.params.request_id, "request_id");
  const providerId = requiredString(envelope.params.provider_id, "provider_id");
  const threadId = requiredString(envelope.params.thread_id, "thread_id");
  const pending = captures.get(requestId);
  captures.delete(requestId);
  if (
    !pending ||
    pending.expiresAt < Date.now() ||
    pending.providerId !== providerId ||
    pending.threadId !== threadId
  ) {
    throw bridgeError(
      "PLUGIN_WORKSPACE_PERMISSION_DENIED",
      "capture completion does not match a host request",
    );
  }
  return savePluginWorkspaceCaptureAttachment(
    active.instance_id,
    requiredString(envelope.params.blob_id, "blob_id"),
    threadId,
    providerId,
    requestId,
  );
}
