import { AUTH_HTTP_STATUS, USER_BACKEND_CODE } from "../api/auth/constants";
import { SESSION_END_REASON, type SessionEndReason } from "../api/auth/passwordChanged";
import type { CompanyContext } from "../api/auth/userBackend";
import { UserBackendError } from "../api/auth/userBackend";
import type { UserProfile } from "../entities/auth/types";
import { TEAM_AUTH } from "../flavor/teamAuth";
import { tAuth } from "../i18n/t";
import { backendIdentityFromJwt } from "./authIdentity";
import { isSmsDailyLimit, smsDailyLimitMessage } from "./authRateLimit";

export const EMPTY_PROFILE: UserProfile = { realName: "", nickname: "", avatarUrl: "" };

export const CREDENTIALS_IDLE = {
  loginStage: "credentials" as const,
  loginCandidates: [] as CompanyContext[],
  selectingCompanyUserUuid: null as string | null,
  loading: false,
};

/**
 * 会话被结束后的登录页提示。他处改密（内测问题 0077）提示「密码已修改，请重新登录」，其余仍是
 * 「登录已过期」；`cleared` 为假（keyring 里的会话没清掉）时用带「未能清除」尾巴的变体。
 */
export function sessionEndMessage(reason: SessionEndReason | undefined, cleared: boolean): string {
  if (reason === SESSION_END_REASON.PASSWORD_CHANGED) {
    return cleared ? tAuth("error.passwordChanged") : tAuth("error.passwordChangedKeyringFailed");
  }
  return cleared ? tAuth("error.sessionExpired") : tAuth("error.sessionExpiredKeyringFailed");
}

export function loginErrorMessage(e: unknown): string {
  // 短信日限（4610 / 4611，HTTP 429）先于其余分支：不是凭据错误，也不进 4222 倒计时。
  if (isSmsDailyLimit(e)) return smsDailyLimitMessage(e);
  if (e instanceof UserBackendError) {
    // 未实名：统一提示（Q-99），登录页据此文案给出「去网页实名」。
    if (e.isRealNameRequired) return tAuth(TEAM_AUTH.realNameRequiredKey);
    if (e.isSessionCompromised) return tAuth("error.sessionCompromised");
    const badCredentials =
      e.httpStatus === AUTH_HTTP_STATUS.UNAUTHORIZED ||
      e.code === USER_BACKEND_CODE.INVALID_CREDENTIALS;
    if (badCredentials) return tAuth("error.badCredentials");
    if (e.code === -1 && e.httpStatus === 200) return tAuth("error.invalidResponse");
    if (e.code === 0 || e.httpStatus === 0) return tAuth("error.serverUnavailable");
    return tAuth("error.generic");
  }
  const rawMessage = String((e as { message?: string })?.message || e || "");
  if (rawMessage.includes("401")) return tAuth("error.badCredentials");
  return tAuth("error.serverUnavailable");
}

/** 选企（`switch_company`）之前的实名分支结论。 */
export const REAL_NAME_GATE = {
  PROCEED: "proceed",
} as const;
export type RealNameGate = (typeof REAL_NAME_GATE)[keyof typeof REAL_NAME_GATE];

/** 登录响应 `auth_status.real_person_verified` 的三种取值。 */
const REAL_NAME_STATUS = {
  VERIFIED: "verified",
  UNVERIFIED: "unverified",
  /** 字段缺失（旧服务端）：按未知处理，不拦。 */
  UNKNOWN: "unknown",
} as const;
type RealNameStatus = (typeof REAL_NAME_STATUS)[keyof typeof REAL_NAME_STATUS];

// 实名引导等用户定（Q-91，11-13）。定稿前三种状态都放行；要拦未实名时只改 UNVERIFIED 一项。
const REAL_NAME_GATE_BY_STATUS: Record<RealNameStatus, RealNameGate> = {
  [REAL_NAME_STATUS.VERIFIED]: REAL_NAME_GATE.PROCEED,
  [REAL_NAME_STATUS.UNVERIFIED]: REAL_NAME_GATE.PROCEED,
  [REAL_NAME_STATUS.UNKNOWN]: REAL_NAME_GATE.PROCEED,
};

/**
 * 登录后、选企之前的实名分支点（Q-91 实名留位）。企业能力侧的实名门禁（4501）已并入
 * `UserBackendError.isRealNameRequired`；这里只读登录响应里的状态，目前一律 `PROCEED`。
 */
export function realNameGateBeforeSwitch(realPersonVerified: boolean | null): RealNameGate {
  const status =
    realPersonVerified === null
      ? REAL_NAME_STATUS.UNKNOWN
      : realPersonVerified
        ? REAL_NAME_STATUS.VERIFIED
        : REAL_NAME_STATUS.UNVERIFIED;
  return REAL_NAME_GATE_BY_STATUS[status];
}

export function identityAfterCompany(
  userUuid: string,
  company: CompanyContext,
  enterpriseToken?: string,
) {
  const tokenIdentity = enterpriseToken ? backendIdentityFromJwt(enterpriseToken) : null;
  const tokenTenant =
    tokenIdentity?.tenantId && tokenIdentity.tenantId !== "default" ? tokenIdentity.tenantId : null;
  return {
    // 登录响应的 user.uuid 是账号稳定主键。企业 JWT 的 legacy sub/user_id
    // 只能用于兼容鉴权，不能参与本地数据目录寻址，否则后端 ID 升级会分裂历史。
    userId: userUuid.trim(),
    tenantId: tokenTenant ?? company.companyUuid,
  };
}

export function isPendingExpired(e: unknown): boolean {
  return (
    e instanceof UserBackendError &&
    (e.httpStatus === 401 || e.isRefreshRejected || e.isSessionCompromised)
  );
}
