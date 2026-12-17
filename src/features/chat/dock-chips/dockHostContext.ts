import { createContext, useContext, type RefObject } from "react";
import type { DockChipKind } from "./constants";
import type { DockChipMetrics, DockChipSlot } from "./dockLayout";

/** 宿主交给胶囊的登记、布局与开合接口。没有宿主时（单独渲染某一行）胶囊按普通流排布。 */
export interface DockHostContextValue {
  hostRef: RefObject<HTMLDivElement | null>;
  /** 停靠条宽度；0 表示还没量到（jsdom、首帧），胶囊按普通流排布、内容全部露出。 */
  width: number;
  /** 胶囊位置变化要不要走伸缩过渡：只因对话列变宽变窄时为 false，胶囊同一帧直接跟上。 */
  animate: boolean;
  openKind: DockChipKind | null;
  register: (kind: DockChipKind) => void;
  unregister: (kind: DockChipKind) => void;
  /** 胶囊转为隐身占位或恢复显示：占位时让出行内位置，只保留停靠条高度。 */
  setReserved: (kind: DockChipKind, reserved: boolean) => void;
  report: (kind: DockChipKind, metrics: DockChipMetrics) => void;
  slotOf: (kind: DockChipKind) => DockChipSlot | undefined;
  setHover: (kind: DockChipKind | null) => void;
  setOpen: (kind: DockChipKind | null) => void;
}

export const DockHostContext = createContext<DockHostContextValue | null>(null);

export function useDockHost(): DockHostContextValue | null {
  return useContext(DockHostContext);
}
