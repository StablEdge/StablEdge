/**
 * 准入快照 store：StablEdge Me 的实现（Me 没有账号、准入和额度，发送永远不因准入被拦）。
 * me 档构建时 vite.config.ts 把 `enterpriseEntitlementStore` 指到这里，导出开源树时替换团队版的同名文件。
 * 形状与初始值见 `enterpriseEntitlementTypes.ts`；动作全是空操作，`reset` 回到初始值。
 */
import { create } from "zustand";

import type { CompanyContext } from "../api/auth/userBackend";
import type { DesktopEntitlement } from "../entities/quota/desktopEntitlement";
import { ENTITLEMENT_INITIAL, type EnterpriseEntitlementState } from "./enterpriseEntitlementTypes";

export { ACCOUNTING_RECOVERY_DELAYS_MS, ENTITLEMENT_RECHECK_DELAYS_MS } from "./entitlementPolicy";
export type {
  EntitlementLoadStatus,
  EnterpriseEntitlementState,
} from "./enterpriseEntitlementTypes";

const noop = () => undefined;

export const useEnterpriseEntitlementStore = create<EnterpriseEntitlementState>()((set) => ({
  ...ENTITLEMENT_INITIAL,
  reset: () => set({ ...ENTITLEMENT_INITIAL }),
  bindScope: noop,
  applySwitchDepartment: noop,
  applyQuota: noop,
  applyExtensionOptions: noop,
  markAccountingPending: noop,
  markQuotaExhausted: noop,
  refresh: async () => undefined,
}));

export function primeEntitlementFromAdmission(
  _userUuid: string,
  _company: CompanyContext,
  _snapshot: DesktopEntitlement,
): void {}

export async function syncEntitlementFromCompany(_company: CompanyContext | null): Promise<void> {
  useEnterpriseEntitlementStore.getState().reset();
}
