/**
 * 当前登录身份是个人还是企业（Q-305，对齐稿 §2.3）。
 *
 * 判断个人还是企业一律看 `authStore.principalKind`，不再拿「有没有企业 token」或
 * 「`activeCompany` 是不是 null」去推。取值与宿主 `PrincipalKind` 的线上值一致。
 */
import type { PrincipalKind as HostPrincipalKind } from "../generated/commands";

export const PRINCIPAL_KIND = {
  PERSONAL: "personal",
  ENTERPRISE: "enterprise",
} as const satisfies Record<string, HostPrincipalKind>;

export type PrincipalKind = (typeof PRINCIPAL_KIND)[keyof typeof PRINCIPAL_KIND];

/** 个人身份传给宿主 `AUTH_SET_ACTIVE_IDENTITY` 的 tenantId（宿主 `identity.rs` 要求 Personal 配它）。 */
export const PERSONAL_TENANT_ID = "personal";
