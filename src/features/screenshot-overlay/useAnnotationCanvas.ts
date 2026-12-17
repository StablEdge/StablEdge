/**
 * 标注预览层的两件提速：
 * 1. `useStrokeBatcher`：拖动时的移动点先攒着，每个显示帧最多派发一次（高回报率鼠标一帧能来十几个
 *    pointermove，逐个派发会让整棵舞台每个事件重渲一遍）。松手前先把攒下的点冲掉，不丢点。
 * 2. `usePreviewLayer`：已落定的标注只在它们（或选区、冻结帧）变化时画进一张离屏底图；拖动中每帧
 *    只把底图贴回来再画正在画的这一笔，不随标注变多而越画越慢。框选马赛克的草稿另画虚线框。
 */
import { useCallback, useEffect, useRef, type RefObject } from "react";
import type { AnnotationAction, AnnotationState } from "./annotationModel";
import type { Point, Rect, Size } from "./geometry";
import type { MosaicColorCache, PixelSource } from "./mosaic";
import { drawMosaicBoxOutline, renderAnnotations } from "./renderAnnotations";

const ORIGIN: Point = { x: 0, y: 0 };

export interface StrokeBatcher {
  /** 攒一个移动点，下一帧统一派发。 */
  push: (point: Point) => void;
  /** 立即派发攒下的点（松手、切换前调用）。 */
  flush: () => void;
}

export function useStrokeBatcher(dispatch: (action: AnnotationAction) => void): StrokeBatcher {
  const pending = useRef<Point[]>([]);
  const frame = useRef<number | null>(null);

  const flush = useCallback(() => {
    if (frame.current !== null) {
      cancelAnimationFrame(frame.current);
      frame.current = null;
    }
    if (pending.current.length === 0) return;
    const points = pending.current;
    pending.current = [];
    dispatch({ type: "extendMany", points });
  }, [dispatch]);

  const push = useCallback(
    (point: Point) => {
      pending.current.push(point);
      if (frame.current !== null) return;
      frame.current = requestAnimationFrame(() => {
        frame.current = null;
        flush();
      });
    },
    [flush],
  );

  useEffect(
    () => () => {
      if (frame.current !== null) cancelAnimationFrame(frame.current);
    },
    [],
  );

  return { push, flush };
}

export interface PreviewLayerOptions {
  canvasRef: RefObject<HTMLCanvasElement | null>;
  annotations: AnnotationState;
  selection: Rect | null;
  frame: PixelSource;
  bounds: Size;
  cache: MosaicColorCache;
  /** 本屏缩放（虚线框线宽、段长换算用）。 */
  scale: number;
}

interface BaseLayer {
  canvas: HTMLCanvasElement;
  items: AnnotationState["items"];
  selection: Rect | null;
  frame: PixelSource;
}

function sameRect(a: Rect | null, b: Rect | null): boolean {
  if (a === b) return true;
  if (!a || !b) return false;
  return a.x === b.x && a.y === b.y && a.width === b.width && a.height === b.height;
}

export function usePreviewLayer(options: PreviewLayerOptions): void {
  const { canvasRef, annotations, selection, frame, bounds, cache, scale } = options;
  const base = useRef<BaseLayer | null>(null);

  useEffect(() => {
    const ctx = canvasRef.current?.getContext("2d");
    if (!ctx) return;
    ctx.clearRect(0, 0, bounds.width, bounds.height);
    if (!selection) return;
    const render = { source: frame, cache, origin: ORIGIN, clip: selection };

    const { items, draft } = annotations;
    let layer = base.current;
    if (
      !layer ||
      layer.items !== items ||
      layer.frame !== frame ||
      !sameRect(layer.selection, selection) ||
      layer.canvas.width !== bounds.width ||
      layer.canvas.height !== bounds.height
    ) {
      const canvas = layer?.canvas ?? document.createElement("canvas");
      canvas.width = bounds.width;
      canvas.height = bounds.height;
      const layerCtx = canvas.getContext("2d");
      if (layerCtx) {
        layerCtx.clearRect(0, 0, bounds.width, bounds.height);
        renderAnnotations(layerCtx, items, render);
      }
      layer = { canvas, items, selection, frame };
      base.current = layer;
    }
    if (items.length > 0) ctx.drawImage(layer.canvas, 0, 0);
    if (!draft) return;
    renderAnnotations(ctx, [draft], render);
    if (draft.kind === "mosaic-box") {
      ctx.save();
      ctx.beginPath();
      ctx.rect(selection.x, selection.y, selection.width, selection.height);
      ctx.clip();
      drawMosaicBoxOutline(ctx, draft, scale);
      ctx.restore();
    }
  }, [canvasRef, annotations, selection, frame, bounds, cache, scale]);
}
