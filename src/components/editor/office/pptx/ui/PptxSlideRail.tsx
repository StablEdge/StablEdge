import { useEffect, useRef, type MouseEvent, type ReactNode } from "react";
import { useTranslation } from "react-i18next";
import type { PptxModel } from "../model/pptxModel";
import { PptxSlideThumb } from "./PptxSlideThumb";

interface PptxSlideRailProps {
  model: PptxModel;
  currentSlideIndex: number;
  onSelectSlide: (index: number) => void;
  /** 每页缩略图上的角标，见 `PptxSlideThumb` 的 `badge`。 */
  renderSlideBadge?: (slideIndex: number) => ReactNode;
  /** 右键某页缩略图（右键菜单用）；不传时交给全局编辑菜单。 */
  onSlideContextMenu?: (slideIndex: number, event: MouseEvent<HTMLElement>) => void;
}

const ACTIVE_THUMB_SELECTOR = '[aria-current="true"]';

/**
 * 左侧幻灯片缩略图栏。当前页变化（键盘翻页、ribbon 翻页、点缩略图）时把当前缩略图
 * 滚进可视范围，只滚最少的距离，已经看得见就不动。
 */
export function PptxSlideRail({
  model,
  currentSlideIndex,
  onSelectSlide,
  renderSlideBadge,
  onSlideContextMenu,
}: PptxSlideRailProps) {
  const { t } = useTranslation("editor");
  const railRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    const active = railRef.current?.querySelector<HTMLElement>(ACTIVE_THUMB_SELECTOR);
    active?.scrollIntoView?.({ block: "nearest" });
  }, [currentSlideIndex]);

  return (
    <div
      ref={railRef}
      data-testid="pptx-slide-rail"
      className="w-44 shrink-0 space-y-2 overflow-auto border-r border-line bg-surface-elevated p-2"
    >
      <div className="px-1 text-micro font-medium text-fg-muted">
        {t("office.pptx.slideListTitle")}
      </div>
      {model.slides.map((s) => (
        <PptxSlideThumb
          key={s.partName}
          model={model}
          slideIndex={s.index}
          active={s.index === currentSlideIndex}
          onSelect={() => onSelectSlide(s.index)}
          badge={renderSlideBadge?.(s.index)}
          onContextMenu={
            onSlideContextMenu ? (event) => onSlideContextMenu(s.index, event) : undefined
          }
        />
      ))}
    </div>
  );
}
