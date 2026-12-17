/**
 * 企业 / 个人准入快照 store 的形状。团队版实现在 `enterpriseEntitlementStore.ts`；
 * StablEdge Me 的 me 档构建与开源导出换成 `enterpriseEntitlementStore.me.ts`（没有账号就没有准入和额度）。
 * 只放类型，两份实现共用。
 */
import type {
  BudgetExtensionOption,
  OwnershipDepartment,
  PersonalEntitlement,
  QuotaSnapshot,
} from "../entities/quota/desktopEntitlement";

export type EntitlementLoadStatus = "idle" | "loading" | "ready" | "error";

export interface EnterpriseEntitlementState {
  scopeKey: string | null;
  ownershipDepartment: OwnershipDepartment | null;
  quota: QuotaSnapshot | null;
  extensionOptions: BudgetExtensionOption[];
  canUseAgent: boolean;
  canStartInference: boolean;
  evaluatedAt: string | null;
  loadStatus: EntitlementLoadStatus;
  lastErrorCode: string | null;
  accountingPending: boolean;
  /**
   * 触发 `accountingPending` 的 DAB 结算事件 ID。有值时自动恢复优先按事件查询
   * `GET /usage-settlements/{event_uuid}`（精确、便宜），没有时退回全量刷新准入。
   */
  pendingSettlementEventUuid: string | null;
  /** 个人账号权益里的钱包和实名状态（Q-305）；企业身份、或没拿到个人权益时为 null。 */
  personal: PersonalEntitlement | null;
  reset: () => void;
  bindScope: (userUuid: string, companyUuid: string) => void;
  applySwitchDepartment: (department: OwnershipDepartment | null) => void;
  applyQuota: (quota: QuotaSnapshot) => void;
  applyExtensionOptions: (options: BudgetExtensionOption[]) => void;
  markAccountingPending: (settlementEventUuid?: string | null) => void;
  markQuotaExhausted: (quota: QuotaSnapshot | null) => void;
  /**
   * 重新拉取准入快照。`background: true` 由后台重查使用：不切 `loadStatus` 到 `loading`
   * （避免每次静默重查都闪一次刷新按钮的加载态）。
   */
  refresh: (options?: { background?: boolean }) => Promise<void>;
}

/** 两份实现共用的初始值：没有作用域、不拦发送。 */
export const ENTITLEMENT_INITIAL: Pick<
  EnterpriseEntitlementState,
  | "scopeKey"
  | "ownershipDepartment"
  | "quota"
  | "extensionOptions"
  | "canUseAgent"
  | "canStartInference"
  | "evaluatedAt"
  | "loadStatus"
  | "lastErrorCode"
  | "accountingPending"
  | "pendingSettlementEventUuid"
  | "personal"
> = {
  scopeKey: null,
  ownershipDepartment: null,
  quota: null,
  extensionOptions: [],
  canUseAgent: true,
  canStartInference: true,
  evaluatedAt: null,
  loadStatus: "idle",
  lastErrorCode: null,
  accountingPending: false,
  pendingSettlementEventUuid: null,
  personal: null,
};
