// Q-92 登录锁定（4222）、短信日限（4610 / 4611）与实名留位（4501）的纯函数口径。
import { beforeAll, describe, expect, it } from "vitest";
import { initI18n } from "../i18n";
import { UserBackendError, unwrapEnvelope } from "../api/auth/userBackend";
import {
  LOGIN_LOCK_FALLBACK_SECONDS,
  isSmsDailyLimit,
  lockMinutesFromSeconds,
  loginLockedMessage,
  loginLockedUntilOf,
  retryAfterSecondsOf,
  smsDailyLimitMessage,
} from "./authRateLimit";
import { loginErrorMessage, REAL_NAME_GATE, realNameGateBeforeSwitch } from "./authStoreSupport";

const NOW = Date.UTC(2026, 10, 12, 8, 0, 0);
const LOCK_SECONDS = 900;
const LOCK_MINUTES = 15;
const BAD_CREDENTIALS_ZH = "用户名或密码错误";
const REAL_NAME_REQUIRED_ZH = "请先完成实名认证";
/** 剩余秒数 → 文案分钟数：向上取整，至少 1。 */
const MINUTES_CASES: ReadonlyArray<readonly [seconds: number, minutes: number]> = [
  [1, 1],
  [60, 1],
  [61, 2],
  [900, 15],
];

function locked(details: Record<string, unknown> | null, header: string | null = null) {
  return new UserBackendError(4222, 429, "too many attempts", "LOGIN_TOO_MANY_ATTEMPTS", {
    details,
    retryAfterHeader: header,
  });
}

function smsLimit(code: number, details: Record<string, unknown> | null) {
  return new UserBackendError(code, 429, "sms daily limit", null, { details });
}

/** 走一遍真实解包，确认 `details` 与 `Retry-After` 头随错误保留下来。 */
function unwrapFailure(body: unknown, header: string | null): UserBackendError {
  try {
    unwrapEnvelope(429, body, header);
  } catch (e) {
    if (e instanceof UserBackendError) return e;
  }
  throw new Error("expected UserBackendError");
}

describe("登录锁定 4222 的剩余秒数", () => {
  beforeAll(async () => {
    await initI18n("zh-CN");
  });

  it("unwrapEnvelope 保留 details 与 Retry-After，按 details 的 900s 计算而非 60s 兜底", () => {
    const error = unwrapFailure(
      {
        code: 4222,
        message: "too many",
        data: { error: "LOGIN_TOO_MANY_ATTEMPTS", details: { retry_after_seconds: LOCK_SECONDS } },
      },
      String(LOCK_SECONDS),
    );
    expect(error.isLoginLocked).toBe(true);
    expect(error.details).toEqual({ retry_after_seconds: LOCK_SECONDS });
    expect(error.retryAfterHeader).toBe(String(LOCK_SECONDS));
    expect(retryAfterSecondsOf(error)).toBe(LOCK_SECONDS);
    expect(retryAfterSecondsOf(error)).not.toBe(LOGIN_LOCK_FALLBACK_SECONDS);
    expect(loginLockedUntilOf(error, NOW)).toBe(NOW + LOCK_SECONDS * 1000);
    expect(loginLockedMessage(LOCK_SECONDS)).toContain(`请 ${LOCK_MINUTES} 分钟后再试`);
  });

  it("缺 details 时取 Retry-After 头（整数秒或 HTTP 日期）", () => {
    expect(retryAfterSecondsOf(locked(null, "120"), LOGIN_LOCK_FALLBACK_SECONDS, NOW)).toBe(120);
    const date = new Date(NOW + 300_000).toUTCString();
    expect(retryAfterSecondsOf(locked(null, date), LOGIN_LOCK_FALLBACK_SECONDS, NOW)).toBe(300);
  });

  it("details 与头都没有（或非法）时用 60s 兜底", () => {
    expect(retryAfterSecondsOf(locked(null), LOGIN_LOCK_FALLBACK_SECONDS, NOW)).toBe(60);
    expect(retryAfterSecondsOf(locked({ retry_after_seconds: "x" }, "soon"))).toBe(60);
  });

  it("只带 error 原因标记（code 缺失兜底）也判为锁定；锁定文案不是「密码错误」", () => {
    const tagged = new UserBackendError(-429, 429, "locked", "LOGIN_TOO_MANY_ATTEMPTS");
    expect(tagged.isLoginLocked).toBe(true);
    expect(loginLockedMessage(LOCK_SECONDS)).not.toBe(BAD_CREDENTIALS_ZH);
  });
});

describe("Q-106 锁定文案按分钟显示", () => {
  beforeAll(async () => {
    await initI18n("zh-CN");
  });

  it.each(MINUTES_CASES)("%is → %i 分钟，文案带上分钟数", (seconds, minutes) => {
    expect(lockMinutesFromSeconds(seconds)).toBe(minutes);
    expect(loginLockedMessage(seconds)).toBe(
      `登录失败次数过多，账号已暂时锁定，请 ${minutes} 分钟后再试。如非本人操作，请联系管理员。`,
    );
  });

  it("倒计时走到 0 秒也不显示「0 分钟」", () => {
    expect(lockMinutesFromSeconds(0)).toBe(1);
  });

  it("en-US 与网页端同文，带上分钟数", async () => {
    await initI18n("en-US");
    try {
      expect(loginLockedMessage(LOCK_SECONDS)).toBe(
        `Too many failed sign-in attempts. Your account is temporarily locked. Please try again in ${LOCK_MINUTES} minutes. If this wasn't you, please contact your administrator.`,
      );
    } finally {
      await initI18n("zh-CN");
    }
  });
});

describe("短信日限 4610 / 4611", () => {
  beforeAll(async () => {
    await initI18n("zh-CN");
  });

  it("按码分文案，带「约 N 小时后」", () => {
    expect(smsDailyLimitMessage(smsLimit(4610, { retry_after_seconds: 7200 }))).toContain(
      "该手机号",
    );
    expect(smsDailyLimitMessage(smsLimit(4610, { retry_after_seconds: 7200 }))).toContain(
      "约 2 小时后",
    );
    expect(smsDailyLimitMessage(smsLimit(4611, { retry_after_seconds: 5 * 3600 }))).toContain(
      "当前网络",
    );
    expect(smsDailyLimitMessage(smsLimit(4611, { retry_after_seconds: 5 * 3600 }))).toContain(
      "约 5 小时后",
    );
  });

  it("不足 1 小时显示「预计 1 小时内恢复」，缺 details 回落到不带时长的文案", () => {
    expect(smsDailyLimitMessage(smsLimit(4610, { retry_after_seconds: 1800 }))).toContain(
      "预计 1 小时内恢复",
    );
    const plain = smsDailyLimitMessage(smsLimit(4611, null));
    expect(plain).toContain("当前网络");
    expect(plain).not.toMatch(/小时/);
  });

  it("不进 4222 锁定、不按 401 处理：loginErrorMessage 给日限文案", () => {
    const error = smsLimit(4610, { retry_after_seconds: 7200 });
    expect(isSmsDailyLimit(error)).toBe(true);
    expect(error.isLoginLocked).toBe(false);
    expect(loginErrorMessage(error)).toBe(smsDailyLimitMessage(error));
    expect(loginErrorMessage(error)).not.toBe(BAD_CREDENTIALS_ZH);
  });
});

describe("实名留位", () => {
  beforeAll(async () => {
    await initI18n("zh-CN");
  });

  it("4501（企业能力 Router 实名门禁）并入 isRealNameRequired", () => {
    expect(new UserBackendError(4501, 403, "real person required").isRealNameRequired).toBe(true);
    expect(new UserBackendError(4506, 403, "real name required").isRealNameRequired).toBe(true);
    expect(new UserBackendError(4223, 403, "password change").isRealNameRequired).toBe(false);
  });

  it("登录被拒（4506 / 4501）给统一的「请先完成实名认证」（Q-99）", () => {
    for (const code of [4506, 4501]) {
      expect(loginErrorMessage(new UserBackendError(code, 403, "real name"))).toBe(
        REAL_NAME_REQUIRED_ZH,
      );
    }
  });

  it("选企前的分支点：已实名、未实名、未知（null）目前都放行", () => {
    expect(realNameGateBeforeSwitch(true)).toBe(REAL_NAME_GATE.PROCEED);
    expect(realNameGateBeforeSwitch(false)).toBe(REAL_NAME_GATE.PROCEED);
    expect(realNameGateBeforeSwitch(null)).toBe(REAL_NAME_GATE.PROCEED);
  });
});
