import type { TFunction } from "i18next";
import { useRef, useState, type PointerEvent } from "react";
import { useTranslation } from "react-i18next";
import {
  LAYOUT_BOARD_SPLITTER_PX,
  LAYOUT_RATIO_BADGE_CLASS,
  LAYOUT_SPLITTER_CLASS,
  LAYOUT_SPLITTER_GRIP_CLASS,
  PERCENT_SCALE,
} from "./constants";

/** 分隔条中间那道握把：只在悬停时淡淡浮现。 */
const SPLITTER_GRIP_LENGTH = "32%";
const SPLITTER_GRIP_THICKNESS_PX = 2;

export interface BoardSplitterProps {
  isRow: boolean;
  /** 读屏用的当前百分比。 */
  valueNow: number;
  /** 指针位置 → 已夹取的比例；无法换算时返回 null。 */
  ratioAt: (clientX: number, clientY: number) => number | null;
  onBegin: () => void;
  onChange: (ratio: number) => void;
  /** 拖动时浮出的比例标签。 */
  badge: (t: TFunction<"workspace">) => string;
  /** 拖动期间通知外层（例如暂停宽度过渡动画）。 */
  onActiveChange?: (active: boolean) => void;
}

/** 画布里的分隔条：拖动调比例，拖动期间显示比例标签。 */
export function BoardSplitter({
  isRow,
  valueNow,
  ratioAt,
  onBegin,
  onChange,
  badge,
  onActiveChange,
}: BoardSplitterProps) {
  const { t } = useTranslation("workspace");
  const [resizing, setResizing] = useState(false);
  const begunRef = useRef(false);

  const setActive = (active: boolean) => {
    setResizing(active);
    onActiveChange?.(active);
  };

  const onPointerDown = (event: PointerEvent<HTMLDivElement>) => {
    if (event.button !== 0) return;
    event.preventDefault();
    event.stopPropagation();
    event.currentTarget.setPointerCapture(event.pointerId);
    begunRef.current = false;
    setActive(true);
  };

  const onPointerMove = (event: PointerEvent<HTMLDivElement>) => {
    if (!resizing) return;
    const next = ratioAt(event.clientX, event.clientY);
    if (next === null) return;
    // 第一次真正移动时才记历史：只点一下分隔条不该多出一步撤销。
    if (!begunRef.current) {
      begunRef.current = true;
      onBegin();
    }
    onChange(next);
  };

  const onPointerEnd = (event: PointerEvent<HTMLDivElement>) => {
    if (event.currentTarget.hasPointerCapture(event.pointerId)) {
      event.currentTarget.releasePointerCapture(event.pointerId);
    }
    setActive(false);
  };

  return (
    <div
      role="separator"
      aria-orientation={isRow ? "vertical" : "horizontal"}
      aria-valuenow={valueNow}
      aria-valuemin={0}
      aria-valuemax={PERCENT_SCALE}
      onPointerDown={onPointerDown}
      onPointerMove={onPointerMove}
      onPointerUp={onPointerEnd}
      onPointerCancel={onPointerEnd}
      className={`${LAYOUT_SPLITTER_CLASS} ${isRow ? "cursor-col-resize" : "cursor-row-resize"}`}
      style={isRow ? { width: LAYOUT_BOARD_SPLITTER_PX } : { height: LAYOUT_BOARD_SPLITTER_PX }}
    >
      <div
        aria-hidden="true"
        className={LAYOUT_SPLITTER_GRIP_CLASS}
        style={
          isRow
            ? { width: SPLITTER_GRIP_THICKNESS_PX, height: SPLITTER_GRIP_LENGTH }
            : { height: SPLITTER_GRIP_THICKNESS_PX, width: SPLITTER_GRIP_LENGTH }
        }
      />
      {resizing && <span className={LAYOUT_RATIO_BADGE_CLASS}>{badge(t)}</span>}
    </div>
  );
}
