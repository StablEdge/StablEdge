/**
 * Auth 域领域类型真源（P6-3 第一批 entities 样板）。
 *
 * 仅承接领域 DTO（用户档案等），**不**承接：
 * - Store 接口本身（保留在 `src/stores/authStore.ts`）；
 * - 持久化序列化结构（保留在 `src/stores/authPersistence.ts`）；
 * - 错误码 / 命令名（仍以 `src/platform/*` 为真源）。
 *
 * 历史位置：`UserProfile` 此前作为 `src/stores/authStore.ts` 内部的
 * 局部 interface；P6-3 提升到 `entities/auth/`，与 `entities/chat/`
 * 一起作为第一批 entities 样板，并为后续 auth 域 DTO 扩张提供落点。
 */

import type { QuotaModelUsage } from "../quota/desktopEntitlement";

export interface UserProfile {
  realName: string;
  nickname: string;
  avatarUrl: string;
}

export type AccountQuota =
  | { status: "loading" }
  | { status: "unavailable" }
  | {
      status: "available";
      remaining: number | string;
      total?: number | string;
      used?: string;
      unit?: string;
      unlimited?: boolean;
      byModel?: QuotaModelUsage[];
    };

export type AccountAffiliation =
  | { kind: "personal" }
  | { kind: "unknown" }
  | {
      kind: "enterprise";
      companyName?: string;
      departmentName?: string;
    };

/** 账户菜单信息区视图模型（由适配器从 profile / 未来 API 映射）。 */
export interface AccountSummary {
  quota: AccountQuota;
  affiliation: AccountAffiliation;
}
