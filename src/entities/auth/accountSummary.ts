/**
 * 账户菜单摘要适配器。
 *
 * 额度来自 DAB entitlement / 聊天结算 quota；无快照时显示暂不可用。
 * 有公司名才算企业归属；没有则视为个人，菜单不展示归属栏。
 */

import type { QuotaSnapshot } from "../quota/desktopEntitlement";
import type { AccountQuota, AccountSummary, UserProfile } from "./types";

export interface AccountSummarySource {
  profile: UserProfile;
  username: string;
  companyName?: string | null;
  departmentName?: string | null;
  quota?: QuotaSnapshot | null;
  quotaLoading?: boolean;
}

export function buildAccountSummary(source: AccountSummarySource): AccountSummary {
  const companyName = source.companyName?.trim();
  const departmentName = source.departmentName?.trim();
  return {
    quota: mapQuota(source),
    affiliation: companyName
      ? { kind: "enterprise", companyName, departmentName: departmentName || undefined }
      : { kind: "personal" },
  };
}

function mapQuota(source: AccountSummarySource): AccountQuota {
  if (source.quota) {
    return {
      status: "available",
      remaining: source.quota.remaining,
      total: source.quota.budget,
      used: source.quota.used,
      unlimited: source.quota.unlimited,
      byModel: source.quota.byModel,
    };
  }
  if (source.quotaLoading) return { status: "loading" };
  return { status: "unavailable" };
}
