import { PaneSplitter } from "../../../shared/ui/PaneSplitter";

interface PanelSplitterProps {
  /** 在间距上按下指针时开始拖拽调宽。 */
  onResizeStart: (e: React.PointerEvent) => void;
}

/** 三栏工作区之间的竖向分隔条；实现见共用的 `PaneSplitter`。 */
export function PanelSplitter({ onResizeStart }: PanelSplitterProps) {
  return <PaneSplitter orientation="vertical" onResizeStart={onResizeStart} />;
}
