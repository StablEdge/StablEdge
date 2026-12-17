import {
  EDITOR_SIDE_LEFT,
  EDITOR_TOGGLE_ICON_DIVIDER_INSET,
  EDITOR_TOGGLE_ICON_FRAME,
  EDITOR_TOGGLE_ICON_STROKE_WIDTH,
  EDITOR_TOGGLE_ICON_VIEWBOX,
  type EditorSide,
} from "./constants";

interface EditorPaneIconProps {
  size: number;
  /** 实心的那一侧，对应编辑器所在的一侧。 */
  side: EditorSide;
}

/**
 * 编辑器开关图标：圆角矩形 + 一条竖分隔线（lucide PanelLeftClose 的外形，去掉箭头），
 * 分隔出的窄侧实心填充，表示编辑器所在的一侧。颜色跟随 currentColor。
 */
export function EditorPaneIcon({ size, side }: EditorPaneIconProps) {
  const { x, y, size: frame, radius } = EDITOR_TOGGLE_ICON_FRAME;
  const left = side === EDITOR_SIDE_LEFT;
  const dividerX = left
    ? x + EDITOR_TOGGLE_ICON_DIVIDER_INSET
    : x + frame - EDITOR_TOGGLE_ICON_DIVIDER_INSET;
  // 实心区域：外框内这一侧的窄条，外侧两角沿用外框圆角。
  const fillX = left ? x : dividerX;
  return (
    <svg
      aria-hidden="true"
      data-editor-side={side}
      width={size}
      height={size}
      viewBox={`0 0 ${EDITOR_TOGGLE_ICON_VIEWBOX} ${EDITOR_TOGGLE_ICON_VIEWBOX}`}
      fill="none"
      stroke="currentColor"
      strokeWidth={EDITOR_TOGGLE_ICON_STROKE_WIDTH}
      strokeLinecap="round"
      strokeLinejoin="round"
      className="shrink-0"
    >
      <rect
        data-icon-part="fill"
        x={fillX}
        y={y}
        width={EDITOR_TOGGLE_ICON_DIVIDER_INSET}
        height={frame}
        rx={radius}
        fill="currentColor"
        stroke="none"
      />
      <rect data-icon-part="frame" x={x} y={y} width={frame} height={frame} rx={radius} />
      <path data-icon-part="divider" d={`M${dividerX} ${y}v${frame}`} />
    </svg>
  );
}
