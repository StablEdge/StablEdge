/**
 * 浮层避让内置浏览器的**唯一入口**。
 *
 * 内置浏览器是原生子 WebView，永远画在主 WebView 之上，DOM 浮层的 z-index 盖不过它。
 * 修法分两层（用户 02:40 定）：
 * 1. 主修法：浮层限制在所属面板内（`within="panel"`，见 `panelBoundary`），正常情况下根本碰不到浏览器。
 * 2. 兜底：浮层的矩形真的压到显示中的浏览器时，才把浏览器换成快照，关上再恢复
 *    （实现见 `stores/browserOverlaySuspend`）。不重叠就不动浏览器，免得浏览器闪、点不动。
 *    右键菜单、模态框这种本来就盖全屏的传 `fullscreen`，一打开就让位。
 *
 * 规则（`browserAvoidance.architecture.test.ts` 静态检查）：
 * - 下拉、菜单、级联、弹窗、浮动窗口用 `OverlayShell` 系列、`ModalShell`、`FloatingWindowShell`；
 *   antd 的 Popover 用 `PopoverShell`。这些壳已经接好。
 * - 自己画的浮层（portal、`role="dialog"`、`useFloating`）调本文件的 hook；非 React 代码用 acquire。
 * - 只有本文件可以引入挂起原语；确实不需要避让的浮层写进测试白名单，并注明理由。
 * - 对话区的浮层必须声明 `within="panel"`，或进面板白名单并注明理由。
 */
import { useLayoutEffect, useRef, type RefObject } from "react";
import {
  resumeBrowserViewsForOverlay,
  suspendBrowserViewsForOverlay,
  useSuspendBrowserViewsForOverlay,
} from "../../../stores/browserOverlaySuspend";

export {
  OVERLAY_PANEL_ATTR,
  OVERLAY_PANEL_MARGIN_PX,
  overlayMaxWidthWithin,
  overlayPanelBounds,
  overlayPanelProps,
  resolveOverlayPanel,
  type OverlayBounds,
  type OverlayWithin,
} from "./panelBoundary";

/** 内置浏览器在 DOM 里的占位容器（`BrowserTabBody`）；原生视图贴在它上面，挂起后这里显示快照。 */
export const BROWSER_NATIVE_SURFACE_SELECTOR = "[data-browser-native-surface]";

/** 打开后前这么多帧每帧量一次，盖住异步定位和展开动画；之后只在尺寸、滚动变化时量，不轮询。 */
const OVERLAP_FAST_FRAMES = 30;

export interface OverlayBrowserAvoidanceOptions {
  /** 浮层根元素：给了就按重叠判断（默认），没给就拿不到矩形，按让位处理。 */
  overlayRef?: RefObject<Element | null>;
  /** 本来就盖全屏的浮层（右键菜单、模态框）：一打开就让位，不量矩形。 */
  fullscreen?: boolean;
}

interface Box {
  left: number;
  top: number;
  right: number;
  bottom: number;
}

function hasArea(box: Box): boolean {
  return box.right - box.left >= 1 && box.bottom - box.top >= 1;
}

/** 两个矩形是否有面积大于零的交集（只贴边不算）。 */
export function boxesOverlap(a: Box, b: Box): boolean {
  return a.left < b.right && b.left < a.right && a.top < b.bottom && b.top < a.bottom;
}

/** 显示中的浏览器占位容器（隐藏标签尺寸为零，不算）。 */
function visibleBrowserSurfaces(): Element[] {
  return Array.from(document.querySelectorAll(BROWSER_NATIVE_SURFACE_SELECTOR)).filter((element) =>
    hasArea(element.getBoundingClientRect()),
  );
}

/**
 * 浮层是否压到了显示中的浏览器。页面上没有显示中的浏览器 → false（没东西可让）；
 * 有浏览器但拿不到浮层矩形（元素不在、尺寸为零）→ true，按让位处理。
 */
export function overlayOverlapsBrowser(overlay: Element | null): boolean {
  const surfaces = visibleBrowserSurfaces().map((element) => element.getBoundingClientRect());
  if (surfaces.length === 0) return false;
  const rect = overlay?.getBoundingClientRect();
  if (!rect || !hasArea(rect)) return true;
  return surfaces.some((surface) => boxesOverlap(rect, surface));
}

/**
 * 重叠判断：每次渲染后在布局阶段量一次；重叠就取凭据、不重叠就放。
 * 不经 state，第一帧不会先挂起再恢复。
 * 页面上有显示中的浏览器时才跟踪渲染之后的变化（异步定位、展开动画、拖动面板、滚动）：
 * 前 30 帧逐帧量，之后靠 resize / scroll / ResizeObserver。没有浏览器就不挂任何定时器和监听。
 */
function useOverlapAvoidance(active: boolean, overlayRef: RefObject<Element | null> | null): void {
  const releaseRef = useRef<(() => void) | null>(null);
  const checkRef = useRef<() => void>(() => undefined);
  checkRef.current = () => {
    const want = active && overlayRef !== null && overlayOverlapsBrowser(overlayRef.current);
    if (want && !releaseRef.current) {
      releaseRef.current = acquireOverlayBrowserAvoidance();
    } else if (!want && releaseRef.current) {
      releaseRef.current();
      releaseRef.current = null;
    }
  };
  useLayoutEffect(() => checkRef.current());
  const watching = active && overlayRef !== null;
  useLayoutEffect(() => {
    const surfaces = watching ? visibleBrowserSurfaces() : [];
    if (surfaces.length === 0) return undefined;
    const check = () => checkRef.current();
    let frames = 0;
    let frame = 0;
    const tick = () => {
      check();
      frames += 1;
      if (frames < OVERLAP_FAST_FRAMES) frame = window.requestAnimationFrame(tick);
    };
    frame = window.requestAnimationFrame(tick);
    window.addEventListener("resize", check);
    window.addEventListener("scroll", check, true);
    const observer = typeof ResizeObserver === "undefined" ? null : new ResizeObserver(check);
    for (const surface of surfaces) observer?.observe(surface);
    if (overlayRef?.current) observer?.observe(overlayRef.current);
    return () => {
      window.cancelAnimationFrame(frame);
      window.removeEventListener("resize", check);
      window.removeEventListener("scroll", check, true);
      observer?.disconnect();
    };
  }, [watching, overlayRef]);
  useLayoutEffect(
    () => () => {
      releaseRef.current?.();
      releaseRef.current = null;
    },
    [],
  );
}

/**
 * 浮层 `active` 期间避让内置浏览器，关闭或卸载时恢复。须在条件 return 之前无条件调用。
 * - 给了 `overlayRef`：只在浮层压到浏览器时让位（默认做法）。
 * - `fullscreen` 或没给 `overlayRef`：一打开就让位。
 */
export function useOverlayBrowserAvoidance(
  active: boolean,
  options?: OverlayBrowserAvoidanceOptions,
): void {
  const overlayRef = options?.fullscreen ? null : (options?.overlayRef ?? null);
  useSuspendBrowserViewsForOverlay(active && overlayRef === null);
  useOverlapAvoidance(active && overlayRef !== null, overlayRef);
}

/**
 * 非 React 代码用：立即让位，返回释放函数。释放函数可以重复调用，只生效一次，
 * 免得多减一次、把别的浮层的挂起也提前放掉。
 */
export function acquireOverlayBrowserAvoidance(): () => void {
  suspendBrowserViewsForOverlay();
  let released = false;
  return () => {
    if (released) return;
    released = true;
    resumeBrowserViewsForOverlay();
  };
}
