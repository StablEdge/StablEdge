/**
 * 强制改密页（Q-91）的文案 key 与错误分流（纯函数），供 `authPasswordChange.ts` 与页面使用。
 */
import { AUTH_HTTP_STATUS, USER_BACKEND_CODE } from "../api/auth/constants";
import { UserBackendError } from "../api/auth/userBackendError";
import { tAuth } from "../i18n/t";
import { CommandError } from "../platform/invoke";

/** 文案 key（`auth` 命名空间）。 */
export const PASSWORD_CHANGE_TEXT_KEY = {
  /**
   * 登录页**提示**（不是错误）：登录阶段改密后旧 refresh 已被作废（401 / 4221）或当前会话未保留，
   * 这是改密生效的正常结果。
   */
  NOTICE_RELOGIN: "passwordChange.notice.reloginWithNewPassword",
  OLD_PASSWORD_WRONG: "passwordChange.error.oldPasswordWrong",
  MISMATCH: "passwordChange.error.mismatch",
  FIELDS_REQUIRED: "passwordChange.error.fieldsRequired",
  /** 改密成功但服务端仍要求改密（标志未清）。 */
  STILL_REQUIRED: "passwordChange.error.stillRequired",
  FAILED: "passwordChange.error.failed",
  /** 改密已生效，但重新确认标志失败；再次提交只重做确认。 */
  CONFIRM_FAILED: "passwordChange.error.confirmFailed",
  NETWORK: "passwordChange.error.network",
} as const;

/**
 * 登录阶段改密后，用 pending refresh 调 `op=refresh` 得到的「旧凭据已作废」结论：HTTP 401，或 UB
 * `4221`（改密后作废旧 refresh）。属于正常结果：清 pending、回登录页并显示 `NOTICE_RELOGIN`。
 */
export const REVOKED_AFTER_PASSWORD_CHANGE = {
  HTTP_STATUS: AUTH_HTTP_STATUS.UNAUTHORIZED,
  CODE: USER_BACKEND_CODE.REFRESH_PASSWORD_CHANGED,
} as const;

export function isRevokedAfterPasswordChange(error: unknown): boolean {
  return (
    error instanceof UserBackendError &&
    (error.httpStatus === REVOKED_AFTER_PASSWORD_CHANGE.HTTP_STATUS ||
      error.code === REVOKED_AFTER_PASSWORD_CHANGE.CODE)
  );
}

/** `UserBackendError` 用 `code=0` 表示请求没走到服务端。 */
const NETWORK_FAILURE_CODE = 0;

/**
 * `op=change_password` 的旧密码错误：UB 契约为 `4201` + HTTP 401。只看业务码——401 在这里不是
 * 会话过期，调用方须先于「401 即过期」的判定处理它，留在改密页、不丢会话。
 */
export function isOldPasswordWrong(error: unknown): boolean {
  return error instanceof UserBackendError && error.code === USER_BACKEND_CODE.INVALID_CREDENTIALS;
}

/** 认不出来源的异常：括号里只放这个占位码，不放异常原文。 */
export const CHANGE_PASSWORD_UNKNOWN_DETAIL = "UNKNOWN";

/**
 * `op=change_password` 失败的页面文案：旧密码错（4201）、缺字段（4209）、网络失败分别映射，
 * 其余只在通用文案的括号里带错误码。后端 / 宿主的原文（可能是英文）一律不上界面。
 */
export function changePasswordErrorMessage(error: unknown): string {
  if (error instanceof UserBackendError) {
    if (isOldPasswordWrong(error)) return tAuth(PASSWORD_CHANGE_TEXT_KEY.OLD_PASSWORD_WRONG);
    if (error.code === USER_BACKEND_CODE.CHANGE_PASSWORD_FIELDS_REQUIRED) {
      return tAuth(PASSWORD_CHANGE_TEXT_KEY.FIELDS_REQUIRED);
    }
    if (error.code === NETWORK_FAILURE_CODE) return tAuth(PASSWORD_CHANGE_TEXT_KEY.NETWORK);
    return tAuth(PASSWORD_CHANGE_TEXT_KEY.FAILED, { detail: String(error.code) });
  }
  const detail = CommandError.is(error) ? error.code : CHANGE_PASSWORD_UNKNOWN_DETAIL;
  return tAuth(PASSWORD_CHANGE_TEXT_KEY.FAILED, { detail });
}
