import { parseQuotaSnapshot } from "../../entities/quota/desktopEntitlement";
import { useEnterpriseEntitlementStore } from "../enterpriseEntitlementStore";

export function handleEnterpriseQuota(evt: Record<string, unknown>): void {
  const quota = parseQuotaSnapshot(evt.quota);
  if (!quota) return;
  useEnterpriseEntitlementStore.getState().applyQuota(quota);
}

const SETTLEMENT_EVENT_UUID_MAX_LEN = 128;

/**
 * `usage_accounting_pending`：本轮回答完整，只是用量未能同步落账（DAB outbox 后台补投）。
 * 只把结算事件 ID 交给 entitlement store 异步确认；不写错误条、不阻塞发送。
 */
export function handleUsageAccountingPending(evt: Record<string, unknown>): void {
  const raw = typeof evt.settlement_event_uuid === "string" ? evt.settlement_event_uuid.trim() : "";
  const eventUuid = raw && raw.length <= SETTLEMENT_EVENT_UUID_MAX_LEN ? raw : null;
  useEnterpriseEntitlementStore.getState().markAccountingPending(eventUuid);
}
