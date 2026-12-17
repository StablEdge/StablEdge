/**
 * 重定位失败时给用户看的话（错误码见 `docs/error-codes.md` §64，契约 §4）。
 *
 * 纯函数：只把宿主错误翻成文案和后续动作，提示本身由 `relocateFlow` 弹。
 */
import { ERROR_CODE } from "../../platform/errorCodes";
import { CommandError, isErrorCode } from "../../platform/invoke";

export interface RelocateFailure {
  /** i18n 键（workspace 命名空间）与参数。 */
  key: string;
  params?: Record<string, unknown>;
  /** 目录状态变了：提示里带「重新选择」。 */
  retry?: boolean;
  /** 项目已不存在：提示后刷新项目清单。 */
  refresh?: boolean;
}

type NameLookup = (uuid: string) => string | undefined;

function errorText(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

/** 运行中的对话数；宿主没给 ids 时至少算 1 个。 */
function runningCount(error: CommandError): number {
  const ids = error.details?.runningThreadIds;
  return ids && ids.length > 0 ? ids.length : 1;
}

export function relocateFailure(error: unknown, nameOf: NameLookup): RelocateFailure {
  if (isErrorCode(error, ERROR_CODE.WORKSPACE_RELOCATE_TARGET_NOT_FOUND)) {
    return { key: "relocate.error.targetNotFound", refresh: true };
  }
  if (isErrorCode(error, ERROR_CODE.WORKSPACE_RELOCATE_NOT_DIRECTORY)) {
    return { key: "relocate.error.notDirectory" };
  }
  if (isErrorCode(error, ERROR_CODE.WORKSPACE_RELOCATE_KIND_UNSUPPORTED)) {
    return { key: "relocate.error.kindUnsupported" };
  }
  if (isErrorCode(error, ERROR_CODE.WORKSPACE_RELOCATE_MARKER_MISMATCH)) {
    const details = error.details;
    const name =
      details?.markerWorkspaceName ??
      (details?.markerUuid ? nameOf(details.markerUuid) : undefined);
    return name
      ? { key: "relocate.error.markerMismatchNamed", params: { name } }
      : { key: "relocate.error.markerMismatch" };
  }
  if (isErrorCode(error, ERROR_CODE.WORKSPACE_RELOCATE_PATH_CLAIMED)) {
    const uuid = error.details?.conflictUuids?.[0];
    const name = uuid ? nameOf(uuid) : undefined;
    return name
      ? { key: "relocate.error.pathClaimedNamed", params: { name } }
      : { key: "relocate.error.pathClaimed" };
  }
  if (isErrorCode(error, ERROR_CODE.WORKSPACE_RELOCATE_THREAD_RUNNING)) {
    return { key: "relocate.error.threadRunning", params: { count: runningCount(error) } };
  }
  if (isErrorCode(error, ERROR_CODE.WORKSPACE_RELOCATE_PLAN_STALE)) {
    return { key: "relocate.error.planStale", retry: true };
  }
  return { key: "relocate.error.failed", params: { error: errorText(error) } };
}
