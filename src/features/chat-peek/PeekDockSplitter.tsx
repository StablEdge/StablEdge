import type { PointerEvent, RefObject } from "react";
import { useTranslation } from "react-i18next";
import { SPLITTER_PLACEMENT } from "../../shared/ui/splitterMetrics";
import { SplitterHitArea } from "../../shared/ui/SplitterHitArea";
import {
  PEEK_RATIO_BADGE_CLASS,
  PEEK_SPLITTER_ATTR,
  PEEK_SPLITTER_CLASS,
  PERCENT_SCALE,
} from "./constants";
import { clampPeekDockRatio, type PeekDockSettings } from "./peekDockPrefs";
import { peekRatioAt, peekSplitterBoundaryX, type PeekDock } from "./peekGeometry";

export interface PeekDockSplitterProps {
  dock: PeekDock;
  settings: PeekDockSettings;
  conversationRef: RefObject<HTMLElement | null>;
  resizing: boolean;
  onResizeStart: () => void;
  onResize: (ratio: number) => void;
  onResizeEnd: () => void;
}

/**
 * 临时编辑器与对话之间的分隔条：拖动调整宽度（占对话区的比例），拖动时显示
 * 「临时编辑器 N%」。停靠和浮层都只占分界线右侧，停在左侧时不压临时编辑器的滚动条。
 */
export function PeekDockSplitter({
  dock,
  settings,
  conversationRef,
  resizing,
  onResizeStart,
  onResize,
  onResizeEnd,
}: PeekDockSplitterProps) {
  const { t } = useTranslation("workspace");
  const { region, overlay } = dock;
  const boundary = peekSplitterBoundaryX(region, settings);
  const percent = Math.round(settings.ratio * PERCENT_SCALE);

  const onPointerDown = (event: PointerEvent<HTMLDivElement>) => {
    if (event.button !== 0) return;
    event.preventDefault();
    onResizeStart();
  };

  const onPointerMove = (event: PointerEvent<HTMLDivElement>) => {
    const conversation = conversationRef.current;
    if (!resizing || !conversation) return;
    const rect = conversation.getBoundingClientRect();
    onResize(clampPeekDockRatio(peekRatioAt(event.clientX, rect, settings)));
  };

  const onPointerEnd = (event: PointerEvent<HTMLDivElement>) => {
    if (event.currentTarget.hasPointerCapture?.(event.pointerId)) {
      event.currentTarget.releasePointerCapture(event.pointerId);
    }
    if (resizing) onResizeEnd();
  };

  return (
    <SplitterHitArea
      {...{ [PEEK_SPLITTER_ATTR]: "" }}
      orientation="vertical"
      placement={SPLITTER_PLACEMENT.AFTER}
      boundary={`${boundary}px`}
      physical
      showLine={!overlay}
      role="separator"
      aria-orientation="vertical"
      aria-label={t("layoutEditor.peekWidth")}
      aria-valuenow={percent}
      onPointerDown={onPointerDown}
      onPointerMove={onPointerMove}
      onPointerUp={onPointerEnd}
      onPointerCancel={onPointerEnd}
      className={PEEK_SPLITTER_CLASS}
      style={{ top: region.top, height: region.height }}
    >
      {resizing && (
        <span className={PEEK_RATIO_BADGE_CLASS}>{t("layoutEditor.peekRatio", { percent })}</span>
      )}
    </SplitterHitArea>
  );
}
