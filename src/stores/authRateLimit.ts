/**
 * 登录锁定（Q-92，4222）与短信日限（4610 / 4611）的剩余时长换算与文案（纯函数）。
 *
 * 两者都是 HTTP 429，但处理方式不同：
 * - 4222：`op=login` 限频锁定，锁定期间密码正确也会被拒；登录页禁用按钮并倒计时到解锁。
 * - 4610 / 4611：短信验证码当日次数用完（按手机号 / 按 IP），只给「约 N 小时后再试」的提示，
 *   不进 4222 倒计时，也不按 401 处理。桌面暂无短信入口，等短信入口上线时接入。
 */
import { USER_BACKEND_CODE, USER_BACKEND_FIELD } from "../api/auth/constants";
import { UserBackendError } from "../api/auth/userBackendError";
import { tAuth } from "../i18n/t";

/** 服务端既没给 `details.retry_after_seconds` 也没给 `Retry-After` 头时的锁定兜底秒数。 */
export const LOGIN_LOCK_FALLBACK_SECONDS = 60;

/** 锁定文案里分钟数的下限：剩余不足 1 分钟也写「1 分钟」，不出现「0 分钟」。 */
export const LOGIN_LOCK_MIN_MINUTES = 1;

const MS_PER_SECOND = 1000;
const SECONDS_PER_MINUTE = 60;
const SECONDS_PER_HOUR = 3600;
/** `Retry-After` 的整数秒形态（另一种是 HTTP 日期）。 */
const RETRY_AFTER_DELTA_SECONDS = /^\d+$/;

/** 文案 key（`auth` 命名空间）。 */
export const RATE_LIMIT_TEXT_KEY = {
  /** `{{minutes}}` 为剩余分钟数（见 `lockMinutesFromSeconds`）。 */
  LOGIN_LOCKED: "error.loginLockedMinutes",
  SMS_PHONE_PLAIN: "error.smsDailyLimit.phone.plain",
  /** `{{hours}}` 为四舍五入后的小时数。 */
  SMS_PHONE_HOURS: "error.smsDailyLimit.phone.hours",
  SMS_PHONE_UNDER_HOUR: "error.smsDailyLimit.phone.underHour",
  SMS_IP_PLAIN: "error.smsDailyLimit.ip.plain",
  SMS_IP_HOURS: "error.smsDailyLimit.ip.hours",
  SMS_IP_UNDER_HOUR: "error.smsDailyLimit.ip.underHour",
} as const;

function positiveSeconds(value: unknown): number | null {
  return typeof value === "number" && Number.isFinite(value) && value > 0 ? Math.ceil(value) : null;
}

function detailsSeconds(error: UserBackendError): number | null {
  return positiveSeconds(error.details?.[USER_BACKEND_FIELD.RETRY_AFTER_SECONDS]);
}

function headerSeconds(header: string | null, now: number): number | null {
  const value = header?.trim() ?? "";
  if (!value) return null;
  if (RETRY_AFTER_DELTA_SECONDS.test(value)) return positiveSeconds(Number(value));
  const at = Date.parse(value);
  return Number.isFinite(at) ? positiveSeconds((at - now) / MS_PER_SECOND) : null;
}

/** 剩余秒数：`details.retry_after_seconds` → `Retry-After` 头（秒数或 HTTP 日期）→ `fallback`。 */
export function retryAfterSecondsOf(
  error: UserBackendError,
  fallback = LOGIN_LOCK_FALLBACK_SECONDS,
  now = Date.now(),
): number {
  return detailsSeconds(error) ?? headerSeconds(error.retryAfterHeader, now) ?? fallback;
}

/** 4222 的解锁时刻（毫秒时间戳）。 */
export function loginLockedUntilOf(error: UserBackendError, now = Date.now()): number {
  return now + retryAfterSecondsOf(error, LOGIN_LOCK_FALLBACK_SECONDS, now) * MS_PER_SECOND;
}

/** 距解锁还剩的整秒数（向上取整，不小于 0）。 */
export function lockRemainingSeconds(lockedUntil: number, now = Date.now()): number {
  return Math.max(0, Math.ceil((lockedUntil - now) / MS_PER_SECOND));
}

/** 剩余秒数换成文案里的分钟数：向上取整，至少 1（1s → 1、60s → 1、61s → 2、900s → 15）。 */
export function lockMinutesFromSeconds(seconds: number): number {
  return Math.max(LOGIN_LOCK_MIN_MINUTES, Math.ceil(seconds / SECONDS_PER_MINUTE));
}

/** 锁定提示（Q-106）：倒计时仍按秒走，文案只显示向上取整后的分钟数，与网页端一致。 */
export function loginLockedMessage(seconds: number): string {
  return tAuth(RATE_LIMIT_TEXT_KEY.LOGIN_LOCKED, { minutes: lockMinutesFromSeconds(seconds) });
}

export function isSmsDailyLimit(error: unknown): error is UserBackendError {
  return (
    error instanceof UserBackendError &&
    (error.code === USER_BACKEND_CODE.SMS_DAILY_LIMIT_PHONE ||
      error.code === USER_BACKEND_CODE.SMS_DAILY_LIMIT_IP)
  );
}

/**
 * 短信日限文案：`details` 给了剩余秒数时带「约 N 小时后」，不足 1 小时为「预计 1 小时内恢复」；
 * 缺 `details` 时回落到不带时长的文案。
 */
export function smsDailyLimitMessage(error: UserBackendError): string {
  const byPhone = error.code === USER_BACKEND_CODE.SMS_DAILY_LIMIT_PHONE;
  const seconds = detailsSeconds(error);
  if (seconds === null) {
    return tAuth(byPhone ? RATE_LIMIT_TEXT_KEY.SMS_PHONE_PLAIN : RATE_LIMIT_TEXT_KEY.SMS_IP_PLAIN);
  }
  if (seconds < SECONDS_PER_HOUR) {
    return tAuth(
      byPhone ? RATE_LIMIT_TEXT_KEY.SMS_PHONE_UNDER_HOUR : RATE_LIMIT_TEXT_KEY.SMS_IP_UNDER_HOUR,
    );
  }
  const hours = Math.round(seconds / SECONDS_PER_HOUR);
  return tAuth(byPhone ? RATE_LIMIT_TEXT_KEY.SMS_PHONE_HOURS : RATE_LIMIT_TEXT_KEY.SMS_IP_HOURS, {
    hours,
  });
}
