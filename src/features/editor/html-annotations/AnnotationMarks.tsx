/**
 * 覆盖层上的高亮框（带 `tag#id.class · W×H` 标签）、拖拽框选的虚线框与编号圆点。
 * 纯展示，不吃指针事件。
 */
import { HIGHLIGHT_BORDER_PX, HIGHLIGHT_LABEL_GAP_PX, PIN_SIZE_PX } from "./constants";
import { shiftBox, type BoxRect } from "./geometry";
import type { HtmlAnnotationPin } from "./htmlAnnotationStore";

export interface HighlightBoxProps {
  box: BoxRect;
  label: string;
  /** 已点选（评论框打开中）时用实线，悬停时用虚线。 */
  selected: boolean;
}

export function HighlightBox({ box, label, selected }: HighlightBoxProps) {
  return (
    <>
      <div
        data-testid="html-annotation-highlight"
        className={`pointer-events-none absolute rounded-sm bg-brand-500/10 ${
          selected ? "border-brand-500" : "border-dashed border-brand-500"
        }`}
        style={{ ...box, borderWidth: HIGHLIGHT_BORDER_PX }}
      />
      {/* 与编号圆点一样按坐标定位：左对齐框的内缘，底边落在框上沿内缘之上 GAP 处。 */}
      <span
        data-testid="html-annotation-highlight-label"
        className="pointer-events-none absolute whitespace-nowrap rounded bg-brand-500 px-1.5 py-0.5 text-micro text-on-accent shadow"
        style={{
          left: box.left + HIGHLIGHT_BORDER_PX,
          top: box.top + HIGHLIGHT_BORDER_PX,
          transform: `translateY(calc(-100% - ${HIGHLIGHT_LABEL_GAP_PX}px))`,
        }}
      >
        {label}
      </span>
    </>
  );
}

/** 正在拖出的框选框（iframe 视口坐标）。 */
export function AreaBox({ box }: { box: BoxRect }) {
  return (
    <div
      data-testid="html-annotation-area"
      className="pointer-events-none absolute rounded-sm border-dashed border-brand-500 bg-brand-500/10"
      style={{ ...box, borderWidth: HIGHLIGHT_BORDER_PX }}
    />
  );
}

export interface PinMarkersProps {
  pins: readonly HtmlAnnotationPin[];
  /** 选择器 → 当前位置；元素不在了（文件改过）返回 null，不画这个点。 */
  locate: (selector: string) => BoxRect | null;
  /** iframe 当前滚动量：框选注释的区域是页面坐标，减去它才是覆盖层坐标。 */
  scroll: { x: number; y: number };
}

export function PinMarkers({ pins, locate, scroll }: PinMarkersProps) {
  return (
    <>
      {pins.map((pin) => {
        const box = pin.region ? shiftBox(pin.region, -scroll.x, -scroll.y) : locate(pin.selector);
        if (!box) return null;
        return (
          <span
            key={pin.id}
            data-testid="html-annotation-pin"
            title={pin.comment}
            className="pointer-events-none absolute flex items-center justify-center rounded-full bg-brand-500 text-micro font-medium text-on-accent shadow"
            style={{
              left: box.left - PIN_SIZE_PX / 2,
              top: box.top - PIN_SIZE_PX / 2,
              width: PIN_SIZE_PX,
              height: PIN_SIZE_PX,
            }}
          >
            {pin.id}
          </span>
        );
      })}
    </>
  );
}
