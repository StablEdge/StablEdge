import type { TFunction } from "i18next";
import {
  classifyStorageError,
  isStorageConflict,
  type StorageErrorKind,
} from "../../api/storageErrors";
import { TEAM_AUTH } from "../../flavor/teamAuth";
import { ERROR_CODE } from "../../platform/errorCodes";
import { isErrorCode } from "../../platform/invoke";

/**
 * 失败分类 → 文案 key；网盘列表、上传、预览共用一份（清单 A5 / A6 / E2）。
 * 未实名用全局统一的「请先完成实名认证」（Q-99，auth 命名空间），提示条据此给出「去网页实名」。
 */
const CLOUD_ERROR_KEYS = {
  route_unavailable: "cloud.error.routeUnavailable",
  invalid_envelope: "cloud.error.invalidResponse",
  upload_timeout: "cloud.error.uploadTimeout",
  empty_file: "cloud.error.emptyFile",
  file_too_large: "cloud.error.fileTooLarge",
  too_many_parts: "cloud.error.tooManyParts",
  upload_cancelled: "cloud.error.uploadCancelled",
  enterprise_unauthorized: "cloud.error.permission",
  real_name_required: TEAM_AUTH.realNameRequiredQualifiedKey,
  unauthorized: "cloud.error.unauthorized",
  forbidden: "cloud.error.forbidden",
  not_found: "cloud.error.notFound",
  version_conflict: "cloud.error.versionConflict",
  name_conflict: "cloud.error.nameConflict",
  conflict: "cloud.error.conflict",
  quota: "cloud.error.quota",
  validation: "cloud.error.validation",
  provider: "cloud.error.provider",
  network: "cloud.error.network",
  generic: "cloud.error.generic",
} as const satisfies Record<StorageErrorKind, string>;

export function cloudErrorMessage(t: TFunction<"kb">, error: unknown): string {
  return t(CLOUD_ERROR_KEYS[classifyStorageError(error)]);
}

/** 改名的 403 有确定原因：系统入口目录或非创建人（§5.2 目录改名），给出明确提示。 */
export function renameErrorMessage(t: TFunction<"kb">, error: unknown): string {
  return classifyStorageError(error) === "forbidden"
    ? t("cloud.error.renameForbidden")
    : cloudErrorMessage(t, error);
}

/**
 * 拖入上传走宿主命令，失败是宿主错误码而不是 StorageApiError：超 5 GiB 给明确原因，
 * 服务端拒绝按参数不符，其余按通用分类。
 */
export function pathUploadErrorMessage(t: TFunction<"kb">, error: unknown): string {
  if (isErrorCode(error, ERROR_CODE.CLOUD_DRIVE_UPLOAD_TOO_LARGE)) {
    return t("cloud.error.fileTooLarge");
  }
  if (isErrorCode(error, ERROR_CODE.CLOUD_DRIVE_UPLOAD_REJECTED)) {
    return t("cloud.error.validation");
  }
  return cloudErrorMessage(t, error);
}

/** 同级排序的 409 只会是「对象位置已变化」（§5.2 op=reorder），提示刷新。 */
export function reorderErrorMessage(t: TFunction<"kb">, error: unknown): string {
  return isStorageConflict(error) ? t("cloud.error.reorderMoved") : cloudErrorMessage(t, error);
}
