/**
 * 云盘写动作（drive_mkdir / drive_upload / drive_replace / drive_favorite）的确认卡载荷。
 * 字段与 `python/app/knowledge/drive_writing.py::drive_write_preview` 一致。
 */

export const DRIVE_ACTION_MKDIR = "drive_mkdir";
export const DRIVE_ACTION_UPLOAD = "drive_upload";
export const DRIVE_ACTION_REPLACE = "drive_replace";
export const DRIVE_ACTION_FAVORITE = "drive_favorite";

export interface DriveMkdirApproval {
  action: typeof DRIVE_ACTION_MKDIR;
  parentName: string;
  name: string;
}

export interface DriveUploadApproval {
  action: typeof DRIVE_ACTION_UPLOAD;
  localPath: string;
  fileName: string;
  sizeBytes: number | null;
  parentName: string;
}

export interface DriveReplaceApproval {
  action: typeof DRIVE_ACTION_REPLACE;
  name: string;
  localPath: string;
  oldSizeBytes: number | null;
  newSizeBytes: number | null;
  /** 毫秒时间戳；后端没给或解析失败时为 null。 */
  oldUpdatedAtMs: number | null;
}

export interface DriveFavoriteApproval {
  action: typeof DRIVE_ACTION_FAVORITE;
  name: string;
  favorited: boolean;
}

export type DriveApprovalPayload =
  | DriveMkdirApproval
  | DriveUploadApproval
  | DriveReplaceApproval
  | DriveFavoriteApproval;

function str(value: unknown): string {
  return typeof value === "string" ? value : "";
}

function size(value: unknown): number | null {
  return typeof value === "number" && Number.isFinite(value) && value >= 0 ? value : null;
}

function timestamp(value: unknown): number | null {
  if (typeof value !== "string" || !value) return null;
  const ms = Date.parse(value);
  return Number.isNaN(ms) ? null : ms;
}

export function parseDriveApproval(input: Record<string, unknown>): DriveApprovalPayload | null {
  switch (input.action) {
    case DRIVE_ACTION_MKDIR:
      return {
        action: DRIVE_ACTION_MKDIR,
        parentName: str(input.parent_name),
        name: str(input.name),
      };
    case DRIVE_ACTION_UPLOAD:
      return {
        action: DRIVE_ACTION_UPLOAD,
        localPath: str(input.local_path),
        fileName: str(input.file_name),
        sizeBytes: size(input.size_bytes),
        parentName: str(input.parent_name),
      };
    case DRIVE_ACTION_REPLACE:
      return {
        action: DRIVE_ACTION_REPLACE,
        name: str(input.name),
        localPath: str(input.local_path),
        oldSizeBytes: size(input.old_size_bytes),
        newSizeBytes: size(input.new_size_bytes),
        oldUpdatedAtMs: timestamp(input.old_updated_at),
      };
    case DRIVE_ACTION_FAVORITE:
      if (typeof input.favorited !== "boolean") return null;
      return { action: DRIVE_ACTION_FAVORITE, name: str(input.name), favorited: input.favorited };
    default:
      return null;
  }
}
