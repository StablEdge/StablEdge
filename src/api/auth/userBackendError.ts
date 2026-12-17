/**
 * userbackend 返回的业务失败类型及其分流判定，从 `userBackend.ts` 拆出控制体积。
 *
 * 本文件不得 import `userBackend.ts`（避免循环依赖）；`userBackend.ts` 原样重导出本类。
 */
import {
  AUTH_HTTP_STATUS,
  LOGIN_LOCKED_ERROR,
  PASSWORD_CHANGE_REQUIRED_ERROR,
  USER_BACKEND_CODE,
} from "./constants";

/** 失败包络里除 `code` / `message` / `error` 之外的附带信息。 */
export interface UserBackendErrorExtras {
  /** 包络 `data.details`（如限频的 `retry_after_seconds`）；没有时为 `null`。 */
  details?: Record<string, unknown> | null;
  /** 原始 `Retry-After` 响应头；没有时为 `null`。 */
  retryAfterHeader?: string | null;
}

/**
 * userbackend 返回的业务失败。`code` 是分流依据，`httpStatus` 仅供日志；
 * `reason` 是包络 `data.error`（如 `PASSWORD_CHANGED`），没有时为 `null`。
 */
export class UserBackendError extends Error {
  readonly details: Record<string, unknown> | null;
  readonly retryAfterHeader: string | null;

  constructor(
    readonly code: number,
    readonly httpStatus: number,
    message: string,
    readonly reason: string | null = null,
    extras: UserBackendErrorExtras = {},
  ) {
    super(message);
    this.name = "UserBackendError";
    this.details = extras.details ?? null;
    this.retryAfterHeader = extras.retryAfterHeader ?? null;
  }

  /**
   * 未实名：客户端按业务码显示本地化提示，不得进主界面。`4506` 是旧版登录门禁，`4501` 是
   * 企业能力 Router 的实名门禁（Q-91 实名设计留位）。
   */
  get isRealNameRequired(): boolean {
    return (
      this.code === USER_BACKEND_CODE.REAL_NAME_REQUIRED ||
      this.code === USER_BACKEND_CODE.REAL_PERSON_REQUIRED
    );
  }

  /** refresh 凭据确定失效（含重放、改密），必须回登录页，不能退避重试。 */
  get isRefreshRejected(): boolean {
    return (
      this.code === USER_BACKEND_CODE.REFRESH_INVALID ||
      this.code === USER_BACKEND_CODE.REFRESH_REPLAYED ||
      this.code === USER_BACKEND_CODE.REFRESH_PASSWORD_CHANGED
    );
  }

  /** refresh 重放：视为会话被盗用，清本地 token 并重新登录。 */
  get isSessionCompromised(): boolean {
    return this.code === USER_BACKEND_CODE.REFRESH_REPLAYED;
  }

  /** 企业 token 误用在 `switch_company` / `refresh` 上（契约 §切换企业）。 */
  get isUserFirstTokenRequired(): boolean {
    return (
      this.httpStatus === AUTH_HTTP_STATUS.UNAUTHORIZED &&
      /user-first token required/i.test(this.message)
    );
  }

  /**
   * 首次登录强制改密门禁（Q-91）：HTTP 403 且 `code == 4223`，或 `data.error` 为原因标记。
   * 会话仍有效：不得 refresh、登出或清 keyring。
   */
  get isPasswordChangeRequired(): boolean {
    return (
      this.httpStatus === AUTH_HTTP_STATUS.FORBIDDEN &&
      (this.code === USER_BACKEND_CODE.PASSWORD_CHANGE_REQUIRED ||
        this.reason === PASSWORD_CHANGE_REQUIRED_ERROR)
    );
  }

  /**
   * 登录限频锁定（Q-92，HTTP 429）：`code == 4222` 为主，`data.error` 为原因标记时辅助命中。
   * 锁定期间密码正确也会被拒，不得显示成「密码错误」；剩余秒数见 `stores/authRateLimit.ts`。
   */
  get isLoginLocked(): boolean {
    return this.code === USER_BACKEND_CODE.LOGIN_LOCKED || this.reason === LOGIN_LOCKED_ERROR;
  }
}
