/**
 * 主对话的「网络」图标：中心一个节点，外圈六个节点呈六边形排列并与中心相连。
 * 线条随 currentColor，颜色由调用方用语义 token 控制。
 */
const VIEW_BOX = "0 0 16 16";
const STROKE_WIDTH = 1.4;
const LINK_STROKE_WIDTH = 1;
const CENTER = { cx: 8, cy: 8, r: 1.6 } as const;
const OUTER_RADIUS = 1.2;
const OUTER_NODES: ReadonlyArray<readonly [number, number]> = [
  [8, 2.4],
  [8, 13.6],
  [3.1, 5.2],
  [12.9, 5.2],
  [3.1, 10.8],
  [12.9, 10.8],
];
/** 中心到六个节点的连线 + 外圈六边形。 */
const LINKS_PATH =
  "M8 3.6v2.8M8 9.6v2.8M4.1 5.8l2.5 1.4M11.9 5.8L9.4 7.2M4.1 10.2l2.5-1.4M11.9 10.2L9.4 8.8M8 2.4l4.9 2.8v5.6L8 13.6l-4.9-2.8V5.2z";

/** 左栏主对话行、标签栏从对话按钮共用的尺寸。 */
export const NETWORK_ICON_SIZE = 14;

export interface NetworkIconProps {
  size?: number;
  className?: string;
}

export function NetworkIcon({ size = NETWORK_ICON_SIZE, className }: NetworkIconProps) {
  return (
    <svg
      width={size}
      height={size}
      viewBox={VIEW_BOX}
      fill="none"
      stroke="currentColor"
      strokeWidth={STROKE_WIDTH}
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
      data-testid="network-icon"
      className={`shrink-0 ${className ?? ""}`}
    >
      <circle cx={CENTER.cx} cy={CENTER.cy} r={CENTER.r} />
      {OUTER_NODES.map(([cx, cy]) => (
        <circle key={`${cx}-${cy}`} cx={cx} cy={cy} r={OUTER_RADIUS} />
      ))}
      <path d={LINKS_PATH} strokeWidth={LINK_STROKE_WIDTH} />
    </svg>
  );
}
