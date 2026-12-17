import { SPLITTER_GAP_REM, SPLITTER_PLACEMENT } from "./splitterMetrics";
import { SplitterHitArea, type SplitterOrientation } from "./SplitterHitArea";

export type PaneSplitterOrientation = SplitterOrientation;

interface PaneSplitterProps {
  /** vertical = 左右分栏之间的竖边界；horizontal = 上下分栏之间的横边界。 */
  orientation?: PaneSplitterOrientation;
  /** 在命中区按下指针时开始拖拽调整两侧尺寸。 */
  onResizeStart: (e: React.PointerEvent) => void;
}

/**
 * 相邻分栏零间距边界：常驻 1px `bg-line` + 只占后一块的透明热区 + 跟随光标的悬停短条。
 *
 * 分隔条本身不占尺寸（`SPLITTER_GAP_REM` = 0），两侧分栏严丝合缝。热区从边界起向后一块
 * （右 / 下）伸 `SPLITTER_HIT_AFTER_REM`，前一块贴边的滚动条整条留给滚动条。
 *
 * 对话工作区三栏之间与编辑工作区分屏之间共用本组件，保证两处边界外观一致。
 */
export function PaneSplitter({ orientation = "vertical", onResizeStart }: PaneSplitterProps) {
  const vertical = orientation === "vertical";
  return (
    <div
      className="relative z-20 shrink-0"
      style={vertical ? { width: `${SPLITTER_GAP_REM}rem` } : { height: `${SPLITTER_GAP_REM}rem` }}
    >
      <SplitterHitArea
        orientation={orientation}
        placement={SPLITTER_PLACEMENT.AFTER}
        showLine
        onPointerDown={onResizeStart}
      />
    </div>
  );
}
