import type { CompanyContext } from "../api/auth/userBackend";

export type LoginStage = "credentials" | "company_selection" | "establishing_company";

export type SubmitCredentialsResult =
  | "authenticated"
  | "selection_required"
  | "password_change_required"
  | "failed";

/** 强制改密页（Q-91）的两种来源，决定改密用哪份 token、成功后怎么重判标志。 */
export const PASSWORD_CHANGE_MODE = {
  /**
   * 登录 / keyring 恢复拿到强制改密：pending token 只在内存，宿主不知道它；改密后由前端调
   * `op=refresh` 重判，通过后才选企 → 移交宿主。
   */
  PENDING_LOGIN: "pending_login",
  /** 宿主已持有会话且标志为真（运行期 403 / 宿主事件 / 接管别的窗口装的会话）。 */
  HOST_SESSION: "host_session",
} as const;
export type PasswordChangeMode = (typeof PASSWORD_CHANGE_MODE)[keyof typeof PASSWORD_CHANGE_MODE];

export type PendingLoginSession = {
  attempt: number;
  accessToken: string;
  refreshToken: string;
  refreshExpiresAt: string | null;
  userUuid: string;
  username: string;
  /** 登录应答的 `user.real_name`（Q-315）；恢复会话等手里没有时不带，提交后补拉。 */
  realName?: string;
  companies: CompanyContext[];
  /** 来自 keyring 恢复：放弃或作废时还要清 keyring 里的旧会话。 */
  restored?: boolean;
};

/** 明确停用的成员/企业不可选；未下发状态时仍允许选择。 */
export function isSelectableCompany(company: CompanyContext): boolean {
  if (!company.companyUuid || !company.companyUserUuid) return false;
  if (company.status !== null && company.status !== 1) return false;
  if (company.companyStatus !== null && company.companyStatus !== 1) return false;
  return true;
}

export function selectableCompanies(companies: CompanyContext[]): CompanyContext[] {
  const seenCompanyUuids = new Set<string>();
  return companies.filter((company) => {
    if (!isSelectableCompany(company) || seenCompanyUuids.has(company.companyUuid)) return false;
    // 登录身份按企业归属计数。同一 user/company 理论上只能有一条有效成员关系；
    // 服务端偶发重复行不能把单归属账号误判成多归属并触发身份选择。
    seenCompanyUuids.add(company.companyUuid);
    return true;
  });
}
