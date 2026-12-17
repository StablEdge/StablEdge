/**
 * AI 搭建浮动面板避让内嵌浏览器（几何见 `taskBuilderBrowserAvoid`）。
 *
 * - 低频读取浏览器区域 / 画布可见区 / 视口；连续两次读数一致才算稳定并重算，
 *   覆盖浏览器面板开关、分隔条拖动、窗口缩放，拖分隔条过程中不逐帧吸附；
 * - 摆过的面板与浏览器相交 → 吸附到最近的不相交位置并写回（160ms 过渡）；
 * - 没摆过的面板每次按首次摆放规则取位，不写回（保持「未摆过」语义）；
 * - 实在放不下 → `blocked`，挂起浏览器（`BrowserTabBody` 显示现有截图占位），
 *   面板内由调用方显示一行说明。拖动 / 改尺寸过程中的挂起仍由 `FloatingWindowShell` 负责。
 */
import { useEffect, useRef, useState, type CSSProperties, type RefObject } from "react";
import { prefersReducedMotion } from "../../../../shared/ui/motion/prefersReducedMotion";
import {
  readFloatingWindowViewport,
  type FloatingWindowPoint,
  type FloatingWindowSize,
} from "../../../../shared/ui/overlay";
import { useOverlayBrowserAvoidance } from "../../../../shared/ui/overlay/browserAvoidance";
import {
  resolveBuilderPlacement,
  sameAvoidLayout,
  type AvoidBox,
  type BuilderAvoidLayout,
  type BuilderAvoidSpacing,
} from "../../builder/taskBuilderBrowserAvoid";
import {
  defaultTaskBuilderFloatingPosition,
  resolveTaskBuilderFloatingRect,
  TASK_BUILDER_FLOATING_INSETS,
} from "../../builder/taskBuilderFloating";
import { TASK_BUILDER_BROWSER_AVOID, TASK_BUILDER_FLOATING } from "../../constants";

const SPACING: BuilderAvoidSpacing = {
  margin: TASK_BUILDER_FLOATING.edgeMargin,
  gap: TASK_BUILDER_BROWSER_AVOID.browserGap,
};
const SNAP_TRANSITION = ["left", "top"]
  .map(
    (prop) =>
      `${prop} ${TASK_BUILDER_BROWSER_AVOID.snapMs}ms ${TASK_BUILDER_BROWSER_AVOID.snapEasing}`,
  )
  .join(", ");

function toBox(rect: DOMRect): AvoidBox | null {
  if (!(rect.width >= 1 && rect.height >= 1)) return null;
  return { x: rect.left, y: rect.top, width: rect.width, height: rect.height };
}

/** 读当前布局：可停放区、画布可见区（由 `anchor` 向上找）、显示中的浏览器区域。 */
export function readBuilderAvoidLayout(anchor: Element | null): BuilderAvoidLayout {
  const viewport = readFloatingWindowViewport();
  const insets = TASK_BUILDER_FLOATING_INSETS;
  const area: AvoidBox = {
    x: insets.left,
    y: insets.top,
    width: Math.max(0, viewport.width - insets.left - insets.right),
    height: Math.max(0, viewport.height - insets.top - insets.bottom),
  };
  const canvasEl = anchor?.closest(`[${TASK_BUILDER_BROWSER_AVOID.canvasAreaAttr}]`) ?? null;
  const obstacles = Array.from(
    document.querySelectorAll(TASK_BUILDER_BROWSER_AVOID.browserSurfaceSelector),
  )
    .map((el) => toBox(el.getBoundingClientRect()))
    .filter((box): box is AvoidBox => box !== null);
  return { area, canvas: canvasEl ? toBox(canvasEl.getBoundingClientRect()) : null, obstacles };
}

/** 布局读数：挂载时读一次，之后按周期读，稳定且有变化时才更新。 */
function useAvoidLayout(anchorRef: RefObject<Element | null>): BuilderAvoidLayout {
  const [layout, setLayout] = useState(() => readBuilderAvoidLayout(null));
  useEffect(() => {
    let applied: BuilderAvoidLayout | null = null;
    let previousRead: BuilderAvoidLayout | null = null;
    const apply = (next: BuilderAvoidLayout) => {
      applied = next;
      setLayout(next);
    };
    apply(readBuilderAvoidLayout(anchorRef.current));
    const timer = window.setInterval(() => {
      const read = readBuilderAvoidLayout(anchorRef.current);
      if (sameAvoidLayout(previousRead, read) && !sameAvoidLayout(applied, read)) apply(read);
      previousRead = read;
    }, TASK_BUILDER_BROWSER_AVOID.pollMs);
    return () => window.clearInterval(timer);
  }, [anchorRef]);
  return layout;
}

/** 由可停放区反推视口（左右下留白为 0，顶部是标题栏）。 */
function viewportOf(layout: BuilderAvoidLayout): FloatingWindowSize {
  const insets = TASK_BUILDER_FLOATING_INSETS;
  return {
    width: layout.area.x + layout.area.width + insets.right,
    height: layout.area.y + layout.area.height + insets.bottom,
  };
}

export interface BuilderBrowserAvoidance {
  /** 交给 `FloatingWindowShell` 的位置。 */
  position: FloatingWindowPoint;
  /** 吸附过渡期间的内联样式（其余时间为空，拖动不受影响）。 */
  style: CSSProperties | undefined;
  /** 放不下：浏览器已挂起，面板里应显示说明。 */
  blocked: boolean;
}

export function useBuilderBrowserAvoidance(
  anchorRef: RefObject<Element | null>,
  position: FloatingWindowPoint | null,
  size: FloatingWindowSize,
  onPositionChange: (position: FloatingWindowPoint) => void,
): BuilderBrowserAvoidance {
  const layout = useAvoidLayout(anchorRef);
  const viewport = viewportOf(layout);
  const shown = resolveTaskBuilderFloatingRect(position, size, viewport);
  const preferred = defaultTaskBuilderFloatingPosition(viewport, shown.size);
  const placement = resolveBuilderPlacement(position, preferred, shown.size, layout, SPACING);
  const [snapping, setSnapping] = useState(false);
  const commitRef = useRef(onPositionChange);
  commitRef.current = onPositionChange;
  const snapTimerRef = useRef<number | undefined>(undefined);
  useEffect(() => () => window.clearTimeout(snapTimerRef.current), []);

  // 显示位置：放得下就直接显示避让后的位置（不先在旧位置闪一帧）；放不下原地不动。
  const placed = position !== null;
  const display = placement.fits || !placed ? placement.position : shown.position;
  const displayX = display.x;
  const displayY = display.y;
  const shownX = shown.position.x;
  const shownY = shown.position.y;
  // 显示位置一变就在同一次渲染里带上过渡（渲染期调整 state 的写法），
  // 这样松手那一帧就从落点滑到避让位，而不是先跳过去再开过渡。
  const [lastDisplay, setLastDisplay] = useState(display);
  if (lastDisplay.x !== displayX || lastDisplay.y !== displayY) {
    setLastDisplay(display);
    if (!prefersReducedMotion()) setSnapping(true);
  }
  useEffect(() => {
    if (!snapping) return;
    window.clearTimeout(snapTimerRef.current);
    snapTimerRef.current = window.setTimeout(
      () => setSnapping(false),
      TASK_BUILDER_BROWSER_AVOID.snapMs,
    );
  }, [snapping, displayX, displayY]);

  // 摆过的面板被避让挪了位置：写回持久化（没摆过的保持 null）。
  useEffect(() => {
    if (placed && (displayX !== shownX || displayY !== shownY)) {
      commitRef.current({ x: displayX, y: displayY });
    }
  }, [placed, displayX, displayY, shownX, shownY]);

  useOverlayBrowserAvoidance(!placement.fits);

  return {
    position: display,
    style: snapping ? { transition: SNAP_TRANSITION } : undefined,
    blocked: !placement.fits,
  };
}
