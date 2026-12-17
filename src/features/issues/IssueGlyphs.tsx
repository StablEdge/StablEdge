/** 任务列表与详情共用的小图标：紧急程度、状态。颜色全走语义 token（`currentColor` / fill-*）。 */
import type { ReactNode } from "react";
import type { IssueStatus } from "../../generated/commands";
import {
  PRIORITY_BAR_COUNT,
  PRIORITY_GLYPH,
  STATUS_GLYPH,
  type PriorityGlyph as PriorityGlyphSpec,
} from "./constants";

/** 图标画布 14×14，几何参数取自样式稿 v4。 */
const SIZE = 14;
const CENTER = 7;
const RING_R = 5.6;
const DISC_R = 6.3;
const STROKE = 1.5;
const BAR_X0 = 1.8;
const BAR_STEP = 3.9;
const BAR_WIDTH = 2.6;
const BAR_BASE_Y = 12.3;
const BAR_MIN_H = 2.8;
const BAR_STEP_H = 3;
const BAR_RADIUS = 0.8;
const NONE_DASH_PATH = "M3 7h1.6M6.2 7h1.6M9.4 7H11";
const MARK_RECT = { x: 6.3, y: 3.4, width: 1.4, height: 4.6, radius: 0.7 };
const MARK_DOT = { cy: 10.2, r: 0.85 };
const HALF_PIE_PATH = "M7 3.6A3.4 3.4 0 0 1 7 10.4Z";
const DONE_CHECK_PATH = "M4.4 7.2l1.8 1.8 3.5-3.7";

const FALLBACK_GLYPH: PriorityGlyphSpec = { kind: "none" };

function Svg({ children, className }: { children: ReactNode; className?: string }) {
  return (
    <svg
      aria-hidden
      width={SIZE}
      height={SIZE}
      viewBox={`0 0 ${SIZE} ${SIZE}`}
      className={`shrink-0 ${className ?? ""}`}
    >
      {children}
    </svg>
  );
}

/** 感叹号：红色圆片里的白色记号。 */
function Mark({ className }: { className: string }) {
  return (
    <>
      <rect
        x={MARK_RECT.x}
        y={MARK_RECT.y}
        width={MARK_RECT.width}
        height={MARK_RECT.height}
        rx={MARK_RECT.radius}
        className={className}
      />
      <circle cx={CENTER} cy={MARK_DOT.cy} r={MARK_DOT.r} className={className} />
    </>
  );
}

export function PriorityGlyph({ priority }: { priority: number }) {
  const glyph = PRIORITY_GLYPH[priority] ?? FALLBACK_GLYPH;
  if (glyph.kind === "none") {
    return (
      <Svg className="text-fg-subtle">
        <path d={NONE_DASH_PATH} stroke="currentColor" strokeWidth={STROKE} strokeLinecap="round" />
      </Svg>
    );
  }
  const filledClass = glyph.high ? "fill-danger" : "fill-fg-secondary";
  return (
    <Svg>
      {Array.from({ length: PRIORITY_BAR_COUNT }, (_, i) => {
        const height = BAR_MIN_H + i * BAR_STEP_H;
        return (
          <rect
            key={i}
            x={BAR_X0 + i * BAR_STEP}
            y={BAR_BASE_Y - height}
            width={BAR_WIDTH}
            height={height}
            rx={BAR_RADIUS}
            data-filled={i < glyph.filled}
            className={i < glyph.filled ? filledClass : "fill-line-strong"}
          />
        );
      })}
    </Svg>
  );
}

export function StatusGlyph({ status }: { status: IssueStatus }) {
  const { shape, colorClass } = STATUS_GLYPH[status];
  return (
    <Svg className={colorClass}>
      {shape === "blocked" || shape === "done" ? (
        <circle cx={CENTER} cy={CENTER} r={DISC_R} fill="currentColor" />
      ) : (
        <circle
          cx={CENTER}
          cy={CENTER}
          r={RING_R}
          fill="none"
          stroke="currentColor"
          strokeWidth={STROKE}
        />
      )}
      {shape === "half" && <path d={HALF_PIE_PATH} fill="currentColor" />}
      {shape === "blocked" && <Mark className="fill-on-accent" />}
      {shape === "done" && (
        <path
          d={DONE_CHECK_PATH}
          fill="none"
          strokeWidth={STROKE}
          strokeLinecap="round"
          className="stroke-on-accent"
        />
      )}
    </Svg>
  );
}
