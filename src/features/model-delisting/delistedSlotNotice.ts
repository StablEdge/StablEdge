/**
 * 因引用的模型已下架、被自动改成「跟随默认」（清槽）的角色槽位，只在内存里记，不持久化。
 *
 * 写入方：`stores/modelAssignmentCommit.ts`（改别的槽时顺带清掉的旁槽、对账推送时清掉的槽、
 * 读回 sidecar 时被宿主恢复推送剔掉的槽）。读取方：下架弹窗（显示「已改为跟随默认」行，用户仍可
 * 改选）和设置页角色行（一句提示）。记下的 key 只是候选：显示前按目录再判一次是否真的下架，
 * 目录没就绪或 key 还在目录里就不显示。
 */
import { create } from "zustand";
import type { AgentSlot } from "../../stores/modelAssignments";
import { DAB_ERROR_CODE } from "../../entities/errors";

export interface ClearedSlot {
  slot: AgentSlot;
  /** 清槽之前引用的（已下架）模型 key。 */
  modelKey: string;
}

interface DelistedSlotNoticeState {
  /** 槽位 → 被清掉之前的 key。 */
  cleared: Partial<Record<AgentSlot, string>>;
  report: (slots: readonly ClearedSlot[]) => void;
  /** 用户给这个槽重新选了（或主动清了）：不再提示。 */
  settle: (slot: AgentSlot) => void;
}

export const useDelistedSlotNoticeStore = create<DelistedSlotNoticeState>()((set) => ({
  cleared: {},
  report: (slots) => {
    if (slots.length === 0) return;
    set((state) => ({
      cleared: {
        ...state.cleared,
        ...Object.fromEntries(slots.map((item) => [item.slot, item.modelKey])),
      },
    }));
  },
  settle: (slot) =>
    set((state) => {
      if (!(slot in state.cleared)) return {};
      const { [slot]: _settled, ...rest } = state.cleared;
      return { cleared: rest };
    }),
}));

/** 设置页 / 下架弹窗保存失败时的文案 key：目录里没有这个模型时给准确说法，其余用调用方的通用文案。 */
export function assignmentSaveErrorKey(error: unknown, fallbackKey: string): string {
  const code = error && typeof error === "object" ? (error as { code?: unknown }).code : undefined;
  return code === DAB_ERROR_CODE.MODEL_NOT_FOUND ? "chat:errors.codes.modelNotFound" : fallbackKey;
}
