import { useEffect } from "react";
import { create } from "zustand";

/**
 * 侧栏悬浮抽屉的开合状态。
 *
 * 触发方（左侧图标栏，住在 `AppLayout` 里）与呈现方（叠在对话工作区上的抽屉）分处两棵
 * 子树，中间隔着整个内容列，没法靠 props 串起来，所以状态放在这里。
 *
 * 两种打开方式语义不同：`pinned` 是「用户点开了侧栏，但窗口窄到放不下停靠态」，只有宽度
 * 回来才收；`hovering` 是鼠标停在图标栏或抽屉上的临时划出，移开就收。
 */

/**
 * 悬停划出的收起延时（ms）。
 *
 * 图标栏在工作区外、抽屉在工作区内，指针从一个移到另一个的途中两边都不 hover；没有这段
 * 宽限，抽屉会在鼠标移过去的路上先关掉。
 */
const HOVER_CLOSE_DELAY_MS = 160;

interface SidebarFloatingStore {
  /** 宽度不够停靠展开侧栏，抽屉常驻。 */
  pinned: boolean;
  /** 图标栏是否在位——只有收起态才谈得上「悬停划出」。 */
  railVisible: boolean;
  hovering: boolean;
  /**
   * 抽屉里的弹窗数。弹窗 portal 在抽屉卡片之外，系统对话框又会让指针离开 WebView，
   * 只靠 hovering 时抽屉会在弹窗还开着时收起，把弹窗连同它的回调一起卸掉。
   */
  holds: number;
  /** 由侧栏的停靠判定每次变化时同步进来。 */
  syncDock: (input: { pinned: boolean; railVisible: boolean }) => void;
  hoverEnter: () => void;
  hoverLeave: () => void;
  hold: () => void;
  release: () => void;
}

let closeTimer = 0;

export const useSidebarFloatingStore = create<SidebarFloatingStore>((set) => ({
  pinned: false,
  railVisible: false,
  hovering: false,
  holds: 0,

  syncDock: ({ pinned, railVisible }) =>
    set((state) =>
      state.pinned === pinned && state.railVisible === railVisible
        ? state
        : // 侧栏一旦回到停靠展开态，残留的 hovering 会让抽屉和它同时出现。
          { pinned, railVisible, hovering: railVisible ? state.hovering : false },
    ),

  hoverEnter: () => {
    window.clearTimeout(closeTimer);
    set({ hovering: true });
  },

  hoverLeave: () => {
    window.clearTimeout(closeTimer);
    closeTimer = window.setTimeout(
      () => useSidebarFloatingStore.setState({ hovering: false }),
      HOVER_CLOSE_DELAY_MS,
    );
  },

  hold: () => set((state) => ({ holds: state.holds + 1 })),
  release: () => set((state) => ({ holds: Math.max(0, state.holds - 1) })),
}));

/** 抽屉此刻是否应该显示。 */
export function useSidebarFloatingOpen(): boolean {
  return useSidebarFloatingStore((s) => s.pinned || (s.railVisible && (s.hovering || s.holds > 0)));
}

/** `active` 期间让悬浮抽屉保持打开；停靠态下无副作用。 */
export function useHoldSidebarFloating(active: boolean): void {
  useEffect(() => {
    if (!active) return undefined;
    const { hold, release } = useSidebarFloatingStore.getState();
    hold();
    return release;
  }, [active]);
}
