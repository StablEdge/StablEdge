import { useRef, type KeyboardEvent, type PointerEvent } from "react";
import { useTranslation } from "react-i18next";
import { SPLITTER_HIT_TARGET_REM, SPLITTER_PLACEMENT } from "../../shared/ui/splitterMetrics";
import { SplitterHitArea } from "../../shared/ui/SplitterHitArea";
import {
  ARTIFACT_DRAWER_MIN_WIDTH_PX,
  ARTIFACT_DRAWER_SPLITTER_GAP_CENTER_PX,
  artifactDrawerDragWidth,
  artifactDrawerKeyWidth,
  artifactDrawerWidthPercent,
} from "./drawerSizing";

/** 热区、常驻边线和悬停短条由 `SplitterHitArea` 给（与其它分隔条同款），这里只管层级和键盘焦点。 */
const SPLITTER_CLASS =
  "absolute z-30 flex items-center justify-center focus:outline-none focus-visible:ring-2 focus-visible:ring-focus";
const WIDTH_BADGE_CLASS =
  "pointer-events-none absolute right-full top-[40%] z-10 mr-1 whitespace-nowrap rounded-md bg-surface-overlay px-2 py-0.5 text-caption text-fg shadow-lg";

export interface ArtifactDrawerSplitterProps {
  /** 当前窗口宽度（拖动中为本地值）。 */
  widthPx: number;
  maxPx: number;
  containerPx: number;
  resizing: boolean;
  /** 与窗口同样的上 / 下边。分隔条居中在窗口左缘与正文之间的间隔里。 */
  top: number;
  bottom: number;
  onDrag: (width: number) => void;
  onCommit: (width: number) => void;
  onReset: () => void;
}

/**
 * 常驻产物窗口左缘的分隔条：拖动调宽，只改本栏本地宽度并显示占对话区的百分比，松手才写偏好；
 * 双击恢复默认；可聚焦，←/→ 每次 16、Home/End 到最小/最大（窗口在屏幕右侧，方向跟屏幕走）。
 */
export function ArtifactDrawerSplitter({
  widthPx,
  maxPx,
  containerPx,
  resizing,
  top,
  bottom,
  onDrag,
  onCommit,
  onReset,
}: ArtifactDrawerSplitterProps) {
  const { t } = useTranslation("artifacts");
  const { t: tWorkspace } = useTranslation("workspace");
  const start = useRef<{ x: number; width: number } | null>(null);
  const latest = useRef(widthPx);
  latest.current = widthPx;
  const percent = artifactDrawerWidthPercent(widthPx, containerPx);

  const onPointerDown = (event: PointerEvent<HTMLDivElement>) => {
    if (event.button > 0) return;
    event.preventDefault();
    start.current = { x: event.clientX, width: widthPx };
    onDrag(widthPx);
  };

  const onPointerMove = (event: PointerEvent<HTMLDivElement>) => {
    const origin = start.current;
    if (!origin) return;
    onDrag(artifactDrawerDragWidth(origin.width, origin.x, event.clientX, maxPx));
  };

  const onPointerEnd = (event: PointerEvent<HTMLDivElement>) => {
    if (event.currentTarget.hasPointerCapture?.(event.pointerId)) {
      event.currentTarget.releasePointerCapture(event.pointerId);
    }
    if (!start.current) return;
    start.current = null;
    onCommit(latest.current);
  };

  const onKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    const next = artifactDrawerKeyWidth(event.key, widthPx, maxPx);
    if (next === null) return;
    event.preventDefault();
    onCommit(next);
  };

  return (
    <SplitterHitArea
      orientation="vertical"
      placement={SPLITTER_PLACEMENT.GAP}
      showLine
      role="separator"
      tabIndex={0}
      aria-orientation="vertical"
      aria-label={t("panel.resize")}
      aria-valuenow={widthPx}
      aria-valuemin={ARTIFACT_DRAWER_MIN_WIDTH_PX}
      aria-valuemax={maxPx}
      aria-valuetext={tWorkspace("layoutEditor.percent", { percent })}
      data-testid="artifact-drawer-splitter"
      className={SPLITTER_CLASS}
      style={{
        top,
        bottom,
        right: `calc(${widthPx + ARTIFACT_DRAWER_SPLITTER_GAP_CENTER_PX}px - ${SPLITTER_HIT_TARGET_REM / 2}rem)`,
        width: `${SPLITTER_HIT_TARGET_REM}rem`,
      }}
      onPointerDown={onPointerDown}
      onPointerMove={onPointerMove}
      onPointerUp={onPointerEnd}
      onPointerCancel={onPointerEnd}
      onDoubleClick={onReset}
      onKeyDown={onKeyDown}
    >
      {resizing && (
        <span data-testid="artifact-drawer-width-badge" className={WIDTH_BADGE_CLASS}>
          {tWorkspace("layoutEditor.percent", { percent })}
        </span>
      )}
    </SplitterHitArea>
  );
}
