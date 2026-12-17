/**
 * 启动恢复登录态失败时的脱敏日志（0003：重载工作区后退出登录卡死排查）。
 *
 * 只记失败阶段、错误码与错误类型名；绝不记 message（可能带账号、邮箱或服务端回显）、
 * token、用户名或任何凭据。错误码与类型名都先过白名单格式，格式不符就记占位值。
 */

export const AUTH_RESTORE_FAILED_LOG_KEY = "[auth] restore session failed";

/** 恢复流程的阶段，按执行顺序。 */
export const AUTH_RESTORE_STAGE = {
  INVALIDATED: "invalidated_check",
  ADOPT_HOST: "adopt_host_session",
  LOAD_SESSION: "load_session",
  MIGRATE_LEGACY: "migrate_legacy",
  IDENTITY: "identity",
  DEVICE_ID: "device_id",
  PROBE: "probe",
  PICK_COMPANY: "pick_company",
  SWITCH_COMPANY: "switch_company",
  PERSIST: "persist_session",
} as const;

export type AuthRestoreStage = (typeof AUTH_RESTORE_STAGE)[keyof typeof AUTH_RESTORE_STAGE];

/** 错误码形如 `SCOPE_STALE` / `AUTH.REFRESH_FAILED`。 */
const ERROR_CODE_PATTERN = /^[A-Z][A-Z0-9_.]{0,63}$/;
/** 错误类型名形如 `TypeError` / `CommandError`。 */
const ERROR_NAME_PATTERN = /^[A-Za-z][A-Za-z0-9_]{0,63}$/;
const UNKNOWN_FIELD = "unknown";
const NO_CODE = "none";

export interface AuthRestoreFailureFields {
  stage: AuthRestoreStage;
  errorCode: string;
  errorType: string;
}

function codeOf(error: unknown): string {
  if (typeof error !== "object" || error === null) return NO_CODE;
  const code = (error as { code?: unknown }).code;
  if (typeof code !== "string") return NO_CODE;
  return ERROR_CODE_PATTERN.test(code) ? code : UNKNOWN_FIELD;
}

function typeOf(error: unknown): string {
  if (error instanceof Error) {
    return ERROR_NAME_PATTERN.test(error.name) ? error.name : UNKNOWN_FIELD;
  }
  return typeof error;
}

export function restoreFailureFields(
  stage: AuthRestoreStage,
  error: unknown,
): AuthRestoreFailureFields {
  return { stage, errorCode: codeOf(error), errorType: typeOf(error) };
}
