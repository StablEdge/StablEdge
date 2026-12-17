import { useLayoutEffect, useState, type RefObject } from "react";
import { boardScale, IDENTITY_SCALE, type BoardScale, type BoardSize } from "./boardGeometry";

export interface BoardMetrics {
  /** 真实工作区外框尺寸（编辑页本身就铺满它）。 */
  frame: BoardSize;
  /** 画布可用尺寸。 */
  canvas: BoardSize;
  scale: BoardScale;
}

const EMPTY_SIZE: BoardSize = { width: 0, height: 0 };
const EMPTY_METRICS: BoardMetrics = {
  frame: EMPTY_SIZE,
  canvas: EMPTY_SIZE,
  scale: IDENTITY_SCALE,
};

function sizeOf(element: HTMLElement): BoardSize {
  const rect = element.getBoundingClientRect();
  return { width: rect.width, height: rect.height };
}

function sameSize(a: BoardSize, b: BoardSize): boolean {
  return a.width === b.width && a.height === b.height;
}

/** 跟踪工作区外框与画布的尺寸，算出两者的换算比例。 */
export function useBoardMetrics(
  frameRef: RefObject<HTMLElement | null>,
  canvasRef: RefObject<HTMLElement | null>,
): BoardMetrics {
  const [metrics, setMetrics] = useState<BoardMetrics>(EMPTY_METRICS);

  useLayoutEffect(() => {
    const frameEl = frameRef.current;
    const canvasEl = canvasRef.current;
    if (!frameEl || !canvasEl) return;
    const update = () => {
      const frame = sizeOf(frameEl);
      const canvas = sizeOf(canvasEl);
      setMetrics((current) =>
        sameSize(current.frame, frame) && sameSize(current.canvas, canvas)
          ? current
          : { frame, canvas, scale: boardScale(frame, canvas) },
      );
    };
    update();
    if (typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(update);
    observer.observe(frameEl);
    observer.observe(canvasEl);
    return () => observer.disconnect();
  }, [frameRef, canvasRef]);

  return metrics;
}
