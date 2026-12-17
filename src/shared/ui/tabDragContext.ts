import { createContext, useContext, type PointerEvent } from "react";
import type { TabReorderPlacement } from "./tabDropGeometry";
import type { WorkspaceTabItem } from "./WorkspaceTabView";

/**
 * 标签栏之外的拖拽源（如标签组下拉里的一行）：借用所在标签栏的同一个拖拽会话，
 * 插入线、影子、Esc 取消、标签栏外的 onExternalDragMove / onExternalDrop 都与拖标签一致。
 */
export interface ExternalTabDragSource {
  /** 影子显示的标签外观。 */
  item: WorkspaceTabItem;
  /** 越过拖拽阈值、真正开始拖时。 */
  onStart?: () => void;
  /** 拖拽结束（松手或取消）。 */
  onEnd?: () => void;
  /** 落在标签栏上：targetId=null 表示追加到该栏末尾。 */
  onBarDrop?: (targetId: string | null, placement: TabReorderPlacement) => void;
  /** 落在标签栏之外且标签栏的 onExternalDrop 没有消费时。 */
  onUnhandledDrop?: (clientX: number, clientY: number) => void;
}

export interface TabBarDragApi {
  /** 在拖拽源的 pointerdown 里调用；超过阈值才开始拖，未开始前松手不影响点击。 */
  beginDrag: (id: string, event: PointerEvent<HTMLElement>, source: ExternalTabDragSource) => void;
  /** 点击前调用：拖拽或 Esc 取消后紧随的那次 click 要吞掉。 */
  consumeSuppressedClick: () => boolean;
}

export const TabBarDragContext = createContext<TabBarDragApi | null>(null);

/** 所在标签栏的拖拽入口；不在标签栏里时为 null。 */
export function useTabBarDrag(): TabBarDragApi | null {
  return useContext(TabBarDragContext);
}
