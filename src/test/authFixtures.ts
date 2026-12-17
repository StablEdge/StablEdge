/**
 * authStore 测试共用的数据替身（JWT、企业、登录响应、准入结论）。只放数据与纯函数；
 * `vi.mock` 必须留在各测试文件里（vitest 按文件提升）。
 */
import type { CompanyContext, LoginResult } from "../api/auth/userBackend";
import type { AuthState } from "../stores/authStoreTypes";

export function fakeJwt(payload: Record<string, unknown>): string {
  const encoded = btoa(JSON.stringify(payload))
    .replace(/\+/g, "-")
    .replace(/\//g, "_")
    .replace(/=+$/, "");
  return `header.${encoded}.signature`;
}

export const FIXTURE_USER_UUID = "user-b";
export const FIXTURE_USERNAME = "account-b";

export const fixtureCompany: CompanyContext = {
  companyUuid: "co-1",
  companyUserUuid: "mem-1",
  companyName: "Acme",
  shortName: "AC",
  logoUrl: "",
  status: 1,
  companyStatus: 1,
  ownershipDepartment: null,
};

export const fixtureUserAccess = fakeJwt({ user_uuid: FIXTURE_USER_UUID, token_type: "access" });

export const fixtureEnterpriseToken = fakeJwt({
  user_uuid: FIXTURE_USER_UUID,
  company_uuid: fixtureCompany.companyUuid,
  token_type: "enterprise_access",
});

export const fixtureEntitlementOk = {
  canUseAgent: true,
  canStartInference: true,
  denialCodes: [],
  ownershipDepartment: null,
  quota: null,
  extensionOptions: [],
  evaluatedAt: null,
};

export function fixtureLoginResult(overrides: Partial<LoginResult> = {}): LoginResult {
  return {
    accessToken: fixtureUserAccess,
    refreshToken: "refresh-login",
    expiresIn: 3600,
    refreshExpiresAt: "",
    refreshExpiresIn: 0,
    refreshTtlDays: 7,
    companies: [fixtureCompany],
    userUuid: FIXTURE_USER_UUID,
    username: FIXTURE_USERNAME,
    realPersonVerified: true,
    mustChangePassword: false,
    ...overrides,
  };
}

/** 组件测试 fake store 里登录页提示字段（改密提示、4222 锁定）的类型与空闲态。 */
export type LoginAlertsFixtureState = Pick<
  AuthState,
  "notice" | "loginLockedUntil" | "clearLoginLock"
>;

export function loginAlertsIdle(): LoginAlertsFixtureState {
  return { notice: "", loginLockedUntil: null, clearLoginLock: () => undefined };
}
