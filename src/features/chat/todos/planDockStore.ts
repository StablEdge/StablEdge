import { create } from "zustand";

/** 停靠卡片里计划行的展开状态；正文原位的提示行点击后也要能展开它，所以放在 store。 */
interface PlanDockState {
  expandedPlanId: string | null;
  setExpanded: (planId: string, expanded: boolean) => void;
}

export const usePlanDockStore = create<PlanDockState>((set) => ({
  expandedPlanId: null,
  setExpanded: (planId, expanded) =>
    set((state) => ({
      expandedPlanId: expanded
        ? planId
        : state.expandedPlanId === planId
          ? null
          : state.expandedPlanId,
    })),
}));
