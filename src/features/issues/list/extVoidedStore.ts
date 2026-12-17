/**
 * 待接受「显示全部」下的两个外部子段（S08）的数据：`issue_intake_voided_list`（H4）给的近 7 天
 * 本人拒绝 / 宿主收起的行。只在「显示全部」打开时读，`issue_intake_changed` 时重读（见
 * `ExtVoidedSections`）。宿主收起的 `ext_decided` 行要分「你已同意 / 你已拒绝 / 已被他人处理」，
 * 列表里没带这个细分，按行懒读一次 `issue_ext_item_get` 的 `latestDecision`，结果缓存在这里。
 */
import { create } from "zustand";
import {
  DECIDED_BY,
  EXT_DECISION_STATE,
  EXT_VOID_REASON,
  extOf,
} from "../../../entities/issues/extSource";
import type { IntakeItem } from "../../../generated/commands";
import {
  currentAccountScopeGeneration,
  isCurrentAccountScopeGeneration,
} from "../../../platform/accountScope";
import { EXT_DECISION, issueExtApi } from "../../../platform/issueExt";
import { logger } from "../../../platform/log";

/** `ext_decided` 的细分：本人同意 / 本人拒绝 / 平台上别人先处理了。 */
export interface ExtDecidedDetail {
  kind: "approve" | "reject" | "other";
  /** 本人拒绝时写到平台上的原因。 */
  reason: string | null;
}

interface ExtVoidedState {
  items: IntakeItem[];
  /** intakeId → 细分；还没读到或读失败时没有这一项，标签和提示先不画细分。 */
  decided: Record<string, ExtDecidedDetail>;
  refresh: () => Promise<void>;
  loadDecided: (intakeId: string) => Promise<void>;
  reset: () => void;
}

const inflight = new Set<string>();

export const useExtVoidedStore = create<ExtVoidedState>()((set, get) => ({
  items: [],
  decided: {},
  refresh: async () => {
    const generation = currentAccountScopeGeneration();
    try {
      const items = await issueExtApi.voidedList();
      if (!isCurrentAccountScopeGeneration(generation)) return;
      set({ items: Array.isArray(items) ? items : [] });
    } catch (error: unknown) {
      if (!isCurrentAccountScopeGeneration(generation)) return;
      // 旧宿主没有这条命令：两个子段都不画，不影响主列表。
      logger.warn("[issues] intake voided list failed", error);
      set({ items: [] });
    }
  },
  loadDecided: async (intakeId) => {
    if (get().decided[intakeId] || inflight.has(intakeId)) return;
    inflight.add(intakeId);
    try {
      const detail = await issueExtApi.itemGet({ intakeId });
      const latest = detail?.latestDecision ?? null;
      const kind: ExtDecidedDetail["kind"] =
        latest?.state === EXT_DECISION_STATE.SUCCEEDED &&
        (latest.decision === EXT_DECISION.APPROVE || latest.decision === EXT_DECISION.REJECT)
          ? latest.decision
          : "other";
      const value: ExtDecidedDetail = { kind, reason: latest?.reason ?? null };
      set((state) => ({ decided: { ...state.decided, [intakeId]: value } }));
    } catch (error: unknown) {
      logger.warn("[issues] ext decided detail failed", error);
    } finally {
      inflight.delete(intakeId);
    }
  },
  reset: () => set({ items: [], decided: {} }),
}));

/** 本人拒绝的外部行（「我已拒绝」子段）。 */
export function isExtUserRejected(item: IntakeItem): boolean {
  return item.decidedBy === DECIDED_BY.USER && extOf(item) !== null;
}

/** 宿主收起的行（「自动收起」子段）。 */
export function isHostVoided(item: IntakeItem): boolean {
  return item.decidedBy === DECIDED_BY.HOST;
}

/** `ext_decided` 行要不要懒读细分。 */
export function needsDecidedDetail(item: IntakeItem): boolean {
  return isHostVoided(item) && item.decisionReason === EXT_VOID_REASON.EXT_DECIDED;
}
