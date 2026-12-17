import { useEffect, useState } from "react";
import { useSidebarFloatingStore } from "../../stores/sidebarFloatingStore";
import { SIDEBAR_DOCK, resolveSidebarPresentation, type SidebarDock } from "./sidebarDocking";

export interface SidebarPresentationState {
  dock: SidebarDock;
  /** 挂在图标栏上的指针事件；抽屉自己也绑同一对，指针在两者之间移动时不会收起。 */
  onFloatingPointerEnter: () => void;
  onFloatingPointerLeave: () => void;
}

/**
 * 窗口宽度是否达到阈值。
 *
 * 存的是布尔判定而不是宽度：拖窗口边框缩放时 `resize` 一秒几十次，若把宽度本身放进
 * state，侧栏连同会话列表会跟着每帧重渲；只在越过阈值时翻转，缩放过程中一次都不重渲。
 */
export function useSidebarDockAvailability(minWidth: number): boolean {
  const [fits, setFits] = useState(() => window.innerWidth >= minWidth);
  useEffect(() => {
    let raf = 0;
    const measure = () => setFits(window.innerWidth >= minWidth);
    measure();
    const onResize = () => {
      window.cancelAnimationFrame(raf);
      raf = window.requestAnimationFrame(measure);
    };
    window.addEventListener("resize", onResize);
    return () => {
      window.cancelAnimationFrame(raf);
      window.removeEventListener("resize", onResize);
    };
  }, [minWidth]);
  return fits;
}

/**
 * 侧栏当前该停靠展开还是退成图标栏，并把判定结果同步给悬浮抽屉。
 *
 * 判定规则见 {@link resolveSidebarPresentation}；抽屉的开合状态住在
 * `sidebarFloatingStore`，因为呈现方在对话工作区那棵子树里。
 */
export function useSidebarPresentation({
  sidebarOpen,
  expandedDockMinWidth,
}: {
  sidebarOpen: boolean;
  /** 展开侧栏停靠在流里时整窗需要的最小宽度；`0` 表示不受约束（非对话页）。 */
  expandedDockMinWidth: number;
}): SidebarPresentationState {
  const canDockExpanded = useSidebarDockAvailability(expandedDockMinWidth);
  const { dock, floatingPinned } = resolveSidebarPresentation({ sidebarOpen, canDockExpanded });

  const syncDock = useSidebarFloatingStore((s) => s.syncDock);
  const onFloatingPointerEnter = useSidebarFloatingStore((s) => s.hoverEnter);
  const onFloatingPointerLeave = useSidebarFloatingStore((s) => s.hoverLeave);

  const railVisible = dock === SIDEBAR_DOCK.RAIL;
  useEffect(() => {
    syncDock({ pinned: floatingPinned, railVisible });
  }, [floatingPinned, railVisible, syncDock]);

  return { dock, onFloatingPointerEnter, onFloatingPointerLeave };
}
