/**
 * 画布视口：滚轮缩放（以指针所在位置为锚点）与按住中键拖动平移。
 * 返回滚动容器和画布的 ref，由 `HumanOfficePptxEditor` 挂到对应节点上。
 */
import { useCallback, useEffect, useLayoutEffect, useRef } from "react";
import { SLIDE_ZOOM_MAX, SLIDE_ZOOM_MIN, SLIDE_ZOOM_STEP } from "../constants";

interface PptxCanvasViewportOptions {
  zoom: number;
  canvasWidth: number;
  canvasHeight: number;
  onZoomChange: (zoom: number) => void;
}

export function usePptxCanvasViewport({
  zoom,
  canvasWidth,
  canvasHeight,
  onZoomChange,
}: PptxCanvasViewportOptions) {
  const canvasScrollerRef = useRef<HTMLDivElement | null>(null);
  const canvasRef = useRef<HTMLDivElement | null>(null);
  const pendingZoomAnchorRef = useRef<{
    xRatio: number;
    yRatio: number;
    pointerX: number;
    pointerY: number;
  } | null>(null);
  const setClampedZoom = useCallback(
    (next: number) => {
      const clamped = Math.min(SLIDE_ZOOM_MAX, Math.max(SLIDE_ZOOM_MIN, next));
      onZoomChange(clamped);
    },
    [onZoomChange],
  );

  useLayoutEffect(() => {
    const anchor = pendingZoomAnchorRef.current;
    const scroller = canvasScrollerRef.current;
    const canvas = canvasRef.current;
    if (!anchor || !scroller || !canvas) return;

    pendingZoomAnchorRef.current = null;
    const scrollerRect = scroller.getBoundingClientRect();
    const canvasRect = canvas.getBoundingClientRect();
    const canvasLeft = canvasRect.left - scrollerRect.left + scroller.scrollLeft;
    const canvasTop = canvasRect.top - scrollerRect.top + scroller.scrollTop;

    scroller.scrollLeft = canvasLeft + canvasRect.width * anchor.xRatio - anchor.pointerX;
    scroller.scrollTop = canvasTop + canvasRect.height * anchor.yRatio - anchor.pointerY;
  }, [canvasHeight, canvasWidth, zoom]);

  useEffect(() => {
    const el = canvasScrollerRef.current;
    if (!el) return;
    const onWheel = (e: WheelEvent) => {
      e.preventDefault();
      const canvas = canvasRef.current;
      const scrollerRect = el.getBoundingClientRect();
      const canvasRect = canvas?.getBoundingClientRect();
      if (canvasRect && canvasRect.width > 0 && canvasRect.height > 0) {
        pendingZoomAnchorRef.current = {
          xRatio: Math.max(0, Math.min(1, (e.clientX - canvasRect.left) / canvasRect.width)),
          yRatio: Math.max(0, Math.min(1, (e.clientY - canvasRect.top) / canvasRect.height)),
          pointerX: e.clientX - scrollerRect.left,
          pointerY: e.clientY - scrollerRect.top,
        };
      }
      setClampedZoom(zoom + (e.deltaY < 0 ? SLIDE_ZOOM_STEP : -SLIDE_ZOOM_STEP));
    };
    el.addEventListener("wheel", onWheel, { passive: false });
    return () => el.removeEventListener("wheel", onWheel);
  }, [setClampedZoom, zoom]);

  useEffect(() => {
    const el = canvasScrollerRef.current;
    if (!el) return;

    const drag = {
      active: false,
      startX: 0,
      startY: 0,
      scrollLeft: 0,
      scrollTop: 0,
      cursor: "",
    };

    const onMouseDown = (e: MouseEvent) => {
      if (e.button !== 1) return;
      e.preventDefault();
      drag.active = true;
      drag.startX = e.clientX;
      drag.startY = e.clientY;
      drag.scrollLeft = el.scrollLeft;
      drag.scrollTop = el.scrollTop;
      drag.cursor = el.style.cursor;
      el.style.cursor = "grabbing";
    };
    const onMouseMove = (e: MouseEvent) => {
      if (!drag.active) return;
      e.preventDefault();
      el.scrollLeft = drag.scrollLeft - (e.clientX - drag.startX);
      el.scrollTop = drag.scrollTop - (e.clientY - drag.startY);
    };
    const onMouseUp = () => {
      if (!drag.active) return;
      drag.active = false;
      el.style.cursor = drag.cursor;
    };
    const onAuxClick = (e: MouseEvent) => {
      if (e.button === 1) e.preventDefault();
    };

    el.addEventListener("mousedown", onMouseDown);
    el.addEventListener("auxclick", onAuxClick);
    window.addEventListener("mousemove", onMouseMove);
    window.addEventListener("mouseup", onMouseUp);
    return () => {
      el.removeEventListener("mousedown", onMouseDown);
      el.removeEventListener("auxclick", onAuxClick);
      window.removeEventListener("mousemove", onMouseMove);
      window.removeEventListener("mouseup", onMouseUp);
    };
  }, []);

  return { canvasScrollerRef, canvasRef };
}
