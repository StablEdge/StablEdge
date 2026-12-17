import {
  HTTP_CONFLICT,
  HTTP_FORBIDDEN,
  HTTP_NOT_FOUND,
  HTTP_PAYLOAD_TOO_LARGE,
  HTTP_SERVER_ERROR_MIN,
  HTTP_UNAUTHORIZED,
  HTTP_UNPROCESSABLE,
  STORAGE_CODE_ENTERPRISE_UNAUTHORIZED,
  STORAGE_CODE_NAME_CONFLICT,
  STORAGE_CODE_REAL_NAME_ALT,
  STORAGE_CODE_REAL_NAME_REQUIRED,
  STORAGE_CODE_VERSION_CONFLICT,
  STORAGE_ERROR_VERSION_CONFLICT,
} from "./storageConstants";

/** 客户端自己判定的失败原因（不来自后端 envelope）。 */
export type StorageErrorReason =
  | "route_unavailable"
  | "invalid_envelope"
  | "upload_timeout"
  | "empty_file"
  | "file_too_large"
  | "too_many_parts"
  /** 用户主动取消上传（AbortSignal），不是失败。 */
  | "upload_cancelled";

export class StorageApiError extends Error {
  constructor(
    readonly code: number,
    readonly httpStatus: number,
    message: string,
    readonly reason?: StorageErrorReason,
    /** 错误信封 `data.error`（如 `STORAGE_VERSION_CONFLICT`）；没有时为 undefined。 */
    readonly errorTag?: string,
  ) {
    super(message);
    this.name = "StorageApiError";
  }
}

/**
 * 面向界面的失败分类。网盘与文本知识库共用，组件只按分类取文案，
 * 不再各自判断业务码与 HTTP 状态。
 */
export type StorageErrorKind =
  | StorageErrorReason
  | "enterprise_unauthorized"
  | "real_name_required"
  | "unauthorized"
  | "forbidden"
  | "not_found"
  /** 写入前提不成立（HTTP 409 + code=5502 / STORAGE_VERSION_CONFLICT），走冲突处理界面。 */
  | "version_conflict"
  /** 同名冲突（HTTP 409 + code=409）。 */
  | "name_conflict"
  /** 其余 409（如上传会话状态冲突），只给通用提示。 */
  | "conflict"
  | "quota"
  | "validation"
  | "provider"
  | "network"
  | "generic";

function matches(error: StorageApiError, status: number): boolean {
  return error.httpStatus === status || error.code === status;
}

/** 409 按 `code` / `data.error` 细分：不能把所有 409 都当作版本过期（Storage API §5.2）。 */
function classifyConflict(error: StorageApiError): StorageErrorKind {
  if (
    error.code === STORAGE_CODE_VERSION_CONFLICT ||
    error.errorTag === STORAGE_ERROR_VERSION_CONFLICT
  ) {
    return "version_conflict";
  }
  if (error.code === STORAGE_CODE_NAME_CONFLICT) return "name_conflict";
  return "conflict";
}

export function classifyStorageError(error: unknown): StorageErrorKind {
  if (!(error instanceof StorageApiError)) return "network";
  if (error.reason) return error.reason;
  if (error.httpStatus === HTTP_CONFLICT) return classifyConflict(error);
  if (error.code === STORAGE_CODE_ENTERPRISE_UNAUTHORIZED) return "enterprise_unauthorized";
  if (error.code === STORAGE_CODE_REAL_NAME_REQUIRED || error.code === STORAGE_CODE_REAL_NAME_ALT) {
    return "real_name_required";
  }
  if (matches(error, HTTP_UNAUTHORIZED)) return "unauthorized";
  if (matches(error, HTTP_FORBIDDEN)) return "forbidden";
  if (matches(error, HTTP_NOT_FOUND)) return "not_found";
  if (matches(error, HTTP_CONFLICT)) return classifyConflict(error);
  if (matches(error, HTTP_PAYLOAD_TOO_LARGE)) return "quota";
  if (matches(error, HTTP_UNPROCESSABLE)) return "validation";
  if (error.httpStatus >= HTTP_SERVER_ERROR_MIN) return "provider";
  return "generic";
}

/** 任何 409（版本 / 同名 / 位置变化等）；按场景给提示时用。 */
export function isStorageConflict(error: unknown): boolean {
  return error instanceof StorageApiError && !error.reason && matches(error, HTTP_CONFLICT);
}

/**
 * 是否值得用同一请求重发：响应前的网络失败，或服务端 5xx（含反向代理返回的非 JSON 5xx）。
 * 4xx 是确定性的拒绝，重发只会得到同样结果。
 */
export function isTransientStorageError(error: unknown): boolean {
  if (!(error instanceof StorageApiError)) return true;
  if (error.reason && error.reason !== "invalid_envelope") return false;
  return error.httpStatus >= HTTP_SERVER_ERROR_MIN;
}
