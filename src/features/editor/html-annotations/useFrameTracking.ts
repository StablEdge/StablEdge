/**
 * 注释模式下跟踪预览 iframe：覆盖层坐标 → iframe 内命中元素，滚轮转发给 iframe，
 * iframe 滚动 / 尺寸变化 / 重新加载时递增 `tick`，让高亮框和编号圆点重新取位置。
 *
 * 覆盖层与 iframe 同在一个 `relative` 容器里且都铺满，所以覆盖层坐标就是 iframe 视口坐标。
 */
import { useCallback, useEffect, useState, type RefObject } from "react";
import { resolveTarget } from "./snapshot";

export interface FrameTracking {
  /** 递增计数；依赖它的位置计算会在滚动 / 缩放 / 重载后重算。 */
  tick: number;
  /** 覆盖层上的点 → 可注释元素（没有命中返回 null）。 */
  hitTest: (clientX: number, clientY: number, overlay: HTMLElement) => Element | null;
  /** 覆盖层吃掉了滚轮，转发给 iframe。 */
  forwardWheel: (deltaX: number, deltaY: number) => void;
}

export function frameDocument(iframe: HTMLIFrameElement | null): Document | null {
  try {
    return iframe?.contentDocument ?? null;
  } catch {
    return null;
  }
}

export function useFrameTracking(
  iframeRef: RefObject<HTMLIFrameElement | null>,
  active: boolean,
): FrameTracking {
  const [tick, setTick] = useState(0);

  useEffect(() => {
    const iframe = iframeRef.current;
    if (!active || !iframe) return;
    const bump = () => setTick((value) => value + 1);
    let win: Window | null = null;
    const attach = () => {
      win?.removeEventListener("scroll", bump);
      win = iframe.contentWindow;
      win?.addEventListener("scroll", bump, { passive: true });
      bump();
    };
    attach();
    iframe.addEventListener("load", attach);
    window.addEventListener("resize", bump);
    const observer = new ResizeObserver(bump);
    observer.observe(iframe);
    return () => {
      win?.removeEventListener("scroll", bump);
      iframe.removeEventListener("load", attach);
      window.removeEventListener("resize", bump);
      observer.disconnect();
    };
  }, [active, iframeRef]);

  const hitTest = useCallback(
    (clientX: number, clientY: number, overlay: HTMLElement) => {
      const doc = frameDocument(iframeRef.current);
      if (!doc) return null;
      const box = overlay.getBoundingClientRect();
      return resolveTarget(doc.elementFromPoint(clientX - box.left, clientY - box.top));
    },
    [iframeRef],
  );

  const forwardWheel = useCallback(
    (deltaX: number, deltaY: number) => {
      iframeRef.current?.contentWindow?.scrollBy(deltaX, deltaY);
    },
    [iframeRef],
  );

  return { tick, hitTest, forwardWheel };
}
