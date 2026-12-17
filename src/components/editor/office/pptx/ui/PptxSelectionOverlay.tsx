/**
 * 选中框与框选虚线框。放在画布最上层，自身不接收指针事件（点击、打字照常落到下面的对象上）。
 */
import type { RefObject } from "react";
import type { PptxRenderItem } from "../render/pptxShapeTreeRenderer";

/** 虚线框边框宽度（CSS 像素），与 HTML 预览里框选注释的虚线框一致。 */
const MARQUEE_BORDER_PX = 2;
/**
 * 选中框：品牌色外圈 + 紧贴对象的一圈白线。对象本身是蓝色（或压在蓝色底图上）时，
 * 只有品牌色一圈会和对象融在一起看不出来。
 */
const SELECTED_FRAME_CLASS =
  "pointer-events-none absolute rounded-sm ring-2 ring-brand-500 ring-offset-1 ring-offset-white";

interface PptxSelectionOverlayProps {
  /** 当前选中的渲染项。 */
  selectedItems: PptxRenderItem[];
  /** 虚线框节点；位置和显隐由 `usePptxObjectSelection` 在拖动时直接改。 */
  marqueeRef: RefObject<HTMLDivElement | null>;
}

export function PptxSelectionOverlay({ selectedItems, marqueeRef }: PptxSelectionOverlayProps) {
  return (
    <>
      {selectedItems.map((item) => (
        <div
          key={item.key}
          data-testid="pptx-selected-object"
          className={SELECTED_FRAME_CLASS}
          style={{
            left: item.box.leftPx,
            top: item.box.topPx,
            width: item.box.widthPx,
            height: item.box.heightPx,
          }}
        />
      ))}
      <div
        ref={marqueeRef}
        hidden
        data-testid="pptx-marquee"
        className="pointer-events-none absolute rounded-sm border-dashed border-brand-500 bg-brand-500/10"
        style={{ borderWidth: MARQUEE_BORDER_PX }}
      />
    </>
  );
}
