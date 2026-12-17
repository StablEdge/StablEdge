import type { MouseEvent, ReactNode } from "react";
import { slideLabel, SLIDE_THUMB_WIDTH_PX } from "../constants";
import type { PptxModel } from "../model/pptxModel";
import { PptxSlidePreview } from "./PptxSlidePreview";

interface PptxSlideThumbProps {
  model: PptxModel;
  slideIndex: number;
  active: boolean;
  onSelect: () => void;
  /** 叠在预览图上的角标（例如批注数）。自己绝对定位；整个缩略图是按钮，角标里不要放可点的元素。 */
  badge?: ReactNode;
  /** 右键（右键菜单用）；不传时交给全局编辑菜单。 */
  onContextMenu?: (event: MouseEvent<HTMLButtonElement>) => void;
}

/** 左栏幻灯片缩略图：页码 + 本地生成的只读迷你预览。 */
export function PptxSlideThumb({
  model,
  slideIndex,
  active,
  onSelect,
  badge,
  onContextMenu,
}: PptxSlideThumbProps) {
  return (
    <button
      type="button"
      onClick={onSelect}
      onContextMenu={onContextMenu}
      aria-current={active ? "true" : undefined}
      className={`w-full rounded-md border px-2 py-2 text-left transition-colors ${
        active
          ? "border-brand-400 bg-surface-active"
          : "border-line bg-surface hover:bg-surface-hover"
      }`}
    >
      <div className="text-micro text-fg-muted">{slideLabel(slideIndex + 1)}</div>
      <div className="relative mt-1 overflow-hidden rounded-sm ring-1 ring-line">
        <PptxSlidePreview model={model} slideIndex={slideIndex} widthPx={SLIDE_THUMB_WIDTH_PX} />
        {badge}
      </div>
    </button>
  );
}
