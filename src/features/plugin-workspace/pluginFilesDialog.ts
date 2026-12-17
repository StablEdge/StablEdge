import type { PluginWorkspaceBlobRef } from "../../generated/commands";
import { pickFilePath, pickSaveFilePath } from "../../platform/dialog";
import hostOpenExtensions from "../../../plugin/protocol/v2/files-open-extensions.json";
import {
  exportPluginWorkspaceBlobToPath,
  openPluginWorkspaceFileFromPath,
} from "../../platform/pluginWorkspace";

const HOST_OPEN_EXTENSIONS = new Set<string>(hostOpenExtensions);

const DEFAULT_OPEN_MAX_BYTES = 64 * 1024 * 1024;
const BLOB_ID_PATTERN = /^[0-9a-f]{32}$/;

export interface PluginFilesDialogLabels {
  exportTitle: string;
  openTitle: string;
  allowedFilesFilter: string;
}

export type PluginFilesExportResult =
  | { cancelled: true }
  | { cancelled: false; bytes_written: number };

export type PluginFilesOpenResult =
  | { cancelled: true }
  | { cancelled: false; file: PluginWorkspaceBlobRef };

function invalidRequest(message: string): Error {
  return Object.assign(new Error(message), {
    code: "PLUGIN_WORKSPACE_INVALID_REQUEST",
    retryable: false,
  });
}

export function validateBlobId(value: unknown): string {
  if (typeof value !== "string" || !BLOB_ID_PATTERN.test(value)) {
    throw invalidRequest("blob_id must be 32 lowercase hexadecimal characters");
  }
  return value;
}

/** 仅保留文件名片段，拒绝路径穿越与空名。 */
export function sanitizeSuggestedFilename(value: unknown): string | null {
  if (typeof value !== "string" || value.length > 255 || /[/\\\0]/.test(value)) return null;
  const base = value.trim();
  if (!base || base === "." || base === ".." || base.includes("..")) return null;
  return base;
}

export function normalizeOpenExtensions(raw: unknown): string[] {
  if (!Array.isArray(raw)) return [];
  const out: string[] = [];
  for (const item of raw) {
    if (typeof item !== "string") continue;
    const ext = item.trim().toLowerCase().replace(/^\./, "");
    if (!HOST_OPEN_EXTENSIONS.has(ext)) continue;
    if (!out.includes(ext)) out.push(ext);
  }
  return out.slice(0, 16);
}

function validateOpenExtensions(raw: unknown): string[] {
  if (!Array.isArray(raw) || raw.length === 0 || raw.length > 16) {
    throw invalidRequest("extensions must contain 1 to 16 entries");
  }
  if (
    raw.some(
      (item) =>
        typeof item !== "string" ||
        !/^[a-z0-9]{1,16}$/.test(item) ||
        !HOST_OPEN_EXTENSIONS.has(item),
    ) ||
    new Set(raw).size !== raw.length
  ) {
    throw invalidRequest("extensions contains an invalid or duplicate entry");
  }
  return raw;
}

function validateMaxBytes(value: unknown): number {
  if (value === undefined) return DEFAULT_OPEN_MAX_BYTES;
  if (
    typeof value !== "number" ||
    !Number.isInteger(value) ||
    value < 1 ||
    value > DEFAULT_OPEN_MAX_BYTES
  ) {
    throw invalidRequest(`max_bytes must be an integer between 1 and ${DEFAULT_OPEN_MAX_BYTES}`);
  }
  return value;
}

/**
 * 宿主「另存为」导出 blob。路径永不回传插件。
 */
export async function runPluginFilesExportBlob(
  instanceId: string,
  blobId: string,
  suggestedFilename: unknown,
  labels: PluginFilesDialogLabels,
): Promise<PluginFilesExportResult> {
  const validBlobId = validateBlobId(blobId);
  const safeName =
    suggestedFilename === undefined ? "export.bin" : sanitizeSuggestedFilename(suggestedFilename);
  if (!safeName) throw invalidRequest("suggested_filename must be a safe file name");
  const destination = await pickSaveFilePath({
    title: labels.exportTitle,
    defaultPath: safeName,
  });
  if (!destination) return { cancelled: true };
  const bytesWritten = await exportPluginWorkspaceBlobToPath(instanceId, validBlobId, destination);
  return { cancelled: false, bytes_written: bytesWritten };
}

/**
 * 宿主「打开文件」→ 写入插件 blob，返回 `PluginWorkspaceBlobRef`。
 */
export async function runPluginFilesOpenFile(
  instanceId: string,
  extensions: unknown,
  maxBytes: unknown,
  title: unknown,
  labels: PluginFilesDialogLabels,
): Promise<PluginFilesOpenResult> {
  const allowed = validateOpenExtensions(extensions);
  const limit = validateMaxBytes(maxBytes);
  if (title !== undefined && typeof title !== "string") {
    throw invalidRequest("title must be a string");
  }
  if (typeof title === "string" && title.length > 120) {
    throw invalidRequest("title must not exceed 120 characters");
  }
  const dialogTitle = typeof title === "string" && title.trim() ? title.trim() : labels.openTitle;
  const path = await pickFilePath({
    title: dialogTitle,
    filters: [{ name: labels.allowedFilesFilter, extensions: allowed }],
  });
  if (!path) return { cancelled: true };
  const file = await openPluginWorkspaceFileFromPath(instanceId, path, allowed, limit);
  return { cancelled: false, file };
}
