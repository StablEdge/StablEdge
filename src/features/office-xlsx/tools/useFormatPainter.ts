/**
 * 格式刷（稿 2）：先选源区域再点按钮，源区域画虚线框；拖选目标松手就刷（xlsx_copy_range_style，
 * 源按自己的大小平铺，可跨表）。单击只刷一次；双击锁定连续刷，Esc 或再点按钮退出。
 * 不接管网格的按下：选目标仍走网格自己的拖选，松手后下一帧读选区。
 */
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { XlsxRange } from "../../../generated/commands";
import type { XlsxGridApi, XlsxOverlayDecoration } from "../ui/gridTypes";
import { activeRangeOf } from "./toolActions";

export const XLSX_PAINTER_DECORATION_ID = "xlsx-tools-format-painter";
/** 叠在选区之上、查找命中之下。 */
const PAINTER_DECORATION_ORDER = 40;

export type XlsxPainterSource = { sheetId: string; range: XlsxRange };
export type XlsxPainterState = { source: XlsxPainterSource; locked: boolean };

export type XlsxFormatPainter = {
  state: XlsxPainterState | null;
  /** 工具栏按钮的单击 / 双击。 */
  toggle: (locked: boolean) => void;
  stop: () => void;
  decoration: XlsxOverlayDecoration | null;
};

function painterDecoration(range: XlsxRange): XlsxOverlayDecoration {
  return {
    id: XLSX_PAINTER_DECORATION_ID,
    order: PAINTER_DECORATION_ORDER,
    draw(ctx, view) {
      const dpr = window.devicePixelRatio || 1;
      ctx.save();
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      // 和复制虚线框同色（marquee），高对比下也跟着走。
      ctx.strokeStyle = view.palette.marquee;
      ctx.lineWidth = 1.5;
      ctx.setLineDash([4, 3]);
      for (const rect of view.rangeRects(range)) {
        ctx.strokeRect(rect.x + 0.75, rect.y + 0.75, rect.w - 1.5, rect.h - 1.5);
      }
      ctx.restore();
    },
  };
}

export function useFormatPainter({
  api,
  sheetId,
  enabled,
  onPaint,
}: {
  api: XlsxGridApi | null;
  sheetId: string;
  enabled: boolean;
  onPaint: (source: XlsxPainterSource, target: XlsxRange) => void;
}): XlsxFormatPainter {
  const [state, setState] = useState<XlsxPainterState | null>(null);
  const stop = useCallback(() => setState(null), []);
  // 按下和松手之间不能重挂监听（会丢掉「已按下」），回调走 ref。
  const onPaintRef = useRef(onPaint);
  useEffect(() => {
    onPaintRef.current = onPaint;
  }, [onPaint]);

  const toggle = useCallback(
    (locked: boolean) => {
      if (!api) return;
      setState((prev) => {
        // 双击时前两下单击已经开了又关，这里直接锁定。
        if (prev && !locked) return null;
        return { source: { sheetId, range: activeRangeOf(api.selection()) }, locked };
      });
    },
    [api, sheetId],
  );

  useEffect(() => {
    if (!enabled) setState(null);
  }, [enabled]);

  useEffect(() => {
    const root = api?.rootElement();
    if (!state || !api || !root) return undefined;
    let armed = false;
    let frame = 0;
    const onDown = (event: PointerEvent) => {
      armed = event.button === 0;
    };
    const onUp = () => {
      if (!armed) return;
      armed = false;
      // 网格的选区 dispatch 异步落地，等一帧再读。
      frame = window.requestAnimationFrame(() => {
        onPaintRef.current(state.source, activeRangeOf(api.selection()));
        if (!state.locked) setState(null);
      });
    };
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape") setState(null);
    };
    const previousCursor = root.style.cursor;
    root.style.cursor = "copy";
    root.addEventListener("pointerdown", onDown, true);
    window.addEventListener("pointerup", onUp);
    window.addEventListener("keydown", onKey, true);
    return () => {
      window.cancelAnimationFrame(frame);
      root.style.cursor = previousCursor;
      root.removeEventListener("pointerdown", onDown, true);
      window.removeEventListener("pointerup", onUp);
      window.removeEventListener("keydown", onKey, true);
    };
  }, [api, state]);

  const decoration = useMemo(
    () =>
      state && state.source.sheetId === sheetId ? painterDecoration(state.source.range) : null,
    [sheetId, state],
  );
  return { state, toggle, stop, decoration };
}
