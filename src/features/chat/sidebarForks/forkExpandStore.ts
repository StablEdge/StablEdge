/**
 * 左栏 fork 分组的展开 / 收起（只在内存里）：悬浮侧栏每次悬停都会卸载重挂列表，
 * 放在组件 state 里会一碰就丢。没有记录时按「当前对话是这一组的子行就展开」。
 */
import { create } from "zustand";

interface ForkExpandState {
  open: Record<string, boolean>;
  set: (parentThreadId: string, open: boolean) => void;
}

export const useForkExpandStore = create<ForkExpandState>()((set) => ({
  open: {},
  set: (parentThreadId, open) =>
    set((state) => ({ open: { ...state.open, [parentThreadId]: open } })),
}));

export function isForkGroupOpen(record: boolean | undefined, activeIsKid: boolean): boolean {
  return record ?? activeIsKid;
}
