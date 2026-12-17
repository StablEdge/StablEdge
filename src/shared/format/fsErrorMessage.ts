import { ERROR_CODE } from "../../platform/errorCodes";
import { isErrorCode } from "../../platform/invoke";
import { tNs } from "../../i18n/t";
import { formatBytes } from "./bytes";

const COMMON_NS = "common";
const FILE_TOO_LARGE_KEY = "errors.fileTooLarge";
const FILE_TOO_LARGE_NO_SIZE_KEY = "errors.fileTooLargeNoSize";

/**
 * 把 `FS_FILE_TOO_LARGE` 转成"文件过大（X / 上限 Y）"；不是该错误返回 `null`，
 * 由调用方继续走自己的兜底文案。宿主没带大小（旧版本）时退回不含数字的文案。
 */
export function describeFileTooLarge(err: unknown): string | null {
  if (!isErrorCode(err, ERROR_CODE.FS_FILE_TOO_LARGE)) return null;
  const size = err.details?.actualBytes;
  const limit = err.details?.limitBytes;
  if (typeof size !== "number" || typeof limit !== "number") {
    return tNs(COMMON_NS, FILE_TOO_LARGE_NO_SIZE_KEY);
  }
  return tNs(COMMON_NS, FILE_TOO_LARGE_KEY, {
    size: formatBytes(size),
    limit: formatBytes(limit),
  });
}
