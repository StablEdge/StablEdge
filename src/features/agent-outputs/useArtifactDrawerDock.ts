import { useEffect, useLayoutEffect, useState, type RefObject } from "react";
import { useArtifactDrawerSavedWidth } from "./artifactDrawerWidthPrefs";
import { ARTIFACT_DRAWER_RESERVE_VAR } from "./drawerConstants";
import { artifactDrawerGeometry, type ArtifactDrawerGeometry } from "./drawerSizing";

export interface ArtifactDrawerDockState extends ArtifactDrawerGeometry {
  /** 对话区（窗口的定位参照）当前宽度。 */
  containerPx: number;
  /** 正在拖动分隔条：宽度来自本地值，偏好还没写。 */
  resizing: boolean;
  /** 拖动中更新本栏的本地宽度；传 null 结束拖动（回到偏好值）。 */
  setDragWidth: (width: number | null) => void;
}

/**
 * 量对话视图根节点（抽屉的父元素）的实际宽度，按保存的宽度决定窗口能否「常驻」、多宽。
 *
 * 窗口展开期间把它占掉的宽度写进根节点的 CSS 变量：常驻时 index.css 据此给同级的消息列表
 * 和输入框加右外边距；浮层时只把（RTL 下的）问题提纲挪到窗口边缘。拖动期间只改本栏的
 * 本地宽度并同步写变量，松手后由调用方写回偏好，其余栏通过偏好订阅同步。固定偏好保留在
 * store 里，对话区变窄时只是暂时退回浮层，变宽后自动恢复常驻。
 */
export function useArtifactDrawerDock(
  rootRef: RefObject<HTMLElement | null>,
  open: boolean,
  pinned: boolean,
): ArtifactDrawerDockState {
  const saved = useArtifactDrawerSavedWidth();
  const [dragWidth, setDragWidth] = useState<number | null>(null);
  const [containerPx, setContainerPx] = useState(0);

  // 布局阶段先量一次：展开首帧就按实际宽度定常驻与否，不闪一帧浮层。
  useLayoutEffect(() => {
    const host = rootRef.current?.parentElement;
    if (!open || !host) return;
    const measure = () => setContainerPx(host.clientWidth);
    measure();
    const observer = typeof ResizeObserver === "undefined" ? null : new ResizeObserver(measure);
    observer?.observe(host);
    return () => observer?.disconnect();
  }, [open, rootRef]);

  const geometry = artifactDrawerGeometry(containerPx, dragWidth ?? saved, pinned);
  const { reservePx } = geometry;

  // 布局阶段写变量：拖动时窗口宽度与正文让位在同一帧更新，不会先错开一帧。
  useLayoutEffect(() => {
    const host = rootRef.current?.parentElement;
    if (!open || !host) return;
    host.style.setProperty(ARTIFACT_DRAWER_RESERVE_VAR, `${reservePx}px`);
  }, [open, reservePx, rootRef]);

  useEffect(() => {
    const host = rootRef.current?.parentElement;
    if (!open || !host) return;
    return () => {
      host.style.removeProperty(ARTIFACT_DRAWER_RESERVE_VAR);
    };
  }, [open, rootRef]);

  return {
    ...geometry,
    docked: open && geometry.docked,
    containerPx,
    resizing: dragWidth !== null,
    setDragWidth,
  };
}
