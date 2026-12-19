/**
 * 填充柄接入网格（批 4）：画手柄和拖动预览（叠加装饰）、按中手柄时接管这次拖动、悬停时换十字光标。
 * 只在可编辑（不是只读入口、批 2 给了 runOps、没在编辑格子）时出现。规则见 fillHandle.ts。
 * 提交走批 2 的 runOps（撤销、保存、报错都在批 2）；成功后选区收到填好的整块，失败保持原选区。
 * 松手时按着「切换键」就在复制 / 序列之间切换：Windows 是 Ctrl；macOS 是 ⌥（同 Mac 版 Excel；⌃+拖动在 macOS
 * 上会触发右键），所以 macOS 上按下时带 ⌥ 也接管。
 */
import { useEffect, useLayoutEffect, useMemo, useRef, type RefObject } from "react";

import { isMacOS } from "../../../platform/os";

import type {
  XlsxGridApi,
  XlsxHit,
  XlsxOverlayDecoration,
  XlsxPointerDrag,
  XlsxRect,
  XlsxViewportHelpers,
} from "../ui/gridTypes";
import {
  XLSX_FILL_CURSOR,
  XLSX_FILL_DECORATION_ORDER,
  XLSX_FILL_HANDLE_HIT_PX,
  XLSX_FILL_HANDLE_PX,
  XLSX_FILL_PREVIEW_DASH,
  XLSX_FILL_PREVIEW_WIDTH_PX,
  XLSX_PRIMARY_BUTTON,
} from "./constants";
import {
  fillDragAt,
  fillHandleRect,
  fillPlan,
  fillSource,
  rectContainsPoint,
  selectionOfRange,
  type XlsxFillDrag,
} from "./fillHandle";
import type { XlsxRunOps } from "./gridBridge";
import type { XlsxRangeLike } from "./rangeTypes";

export type XlsxFillHandleContext = {
  sheetId: string;
  gridApiRef: RefObject<XlsxGridApi | null>;
  readOnly: boolean;
  isEditing(): boolean;
  runOps?: XlsxRunOps;
};

type FillDragState = { source: XlsxRangeLike; drag: XlsxFillDrag };

const HALF_PX = 0.5;

/** 松手时是否按着填充柄的「复制 / 序列」切换键：Windows Ctrl，macOS ⌥。 */
export function isFillToggleModifier(
  e: Pick<MouseEvent, "ctrlKey" | "altKey">,
  mac: boolean = isMacOS(),
): boolean {
  return mac ? e.altKey : e.ctrlKey;
}
const NO_DRAG: XlsxFillDrag = { kind: "none" };

function editableApi(ctx: XlsxFillHandleContext): { api: XlsxGridApi; runOps: XlsxRunOps } | null {
  const api = ctx.gridApiRef.current;
  if (!api || ctx.readOnly || !ctx.runOps || ctx.isEditing()) return null;
  return { api, runOps: ctx.runOps };
}

/** 当前选区的手柄（size 是边长）；选区不能填或右下角不在可见区时 null。 */
function handleAt(
  api: XlsxGridApi,
  size: number,
): { source: XlsxRangeLike; rect: XlsxRect } | null {
  const source = fillSource(api.selection());
  if (!source) return null;
  const corner = api.cellRect({ row: source.r1, col: source.c1 });
  return corner ? { source, rect: fillHandleRect(corner, size) } : null;
}

/** 指针在网格根元素里的 CSS 像素坐标（和 cellRect 同一坐标系）。 */
function pointerIn(api: XlsxGridApi, e: PointerEvent): { x: number; y: number } | null {
  const box = api.rootElement()?.getBoundingClientRect();
  return box ? { x: e.clientX - box.left, y: e.clientY - box.top } : null;
}

function overHandle(api: XlsxGridApi, e: PointerEvent): ReturnType<typeof handleAt> {
  const handle = handleAt(api, XLSX_FILL_HANDLE_HIT_PX);
  const point = pointerIn(api, e);
  return handle && point && rectContainsPoint(handle.rect, point.x, point.y) ? handle : null;
}

function drawPreview(
  ctx: CanvasRenderingContext2D,
  view: XlsxViewportHelpers,
  drag: XlsxFillDrag,
): void {
  if (drag.kind === "extend") {
    ctx.strokeStyle = view.palette.activeBorder;
    ctx.lineWidth = XLSX_FILL_PREVIEW_WIDTH_PX;
    ctx.setLineDash(XLSX_FILL_PREVIEW_DASH);
    for (const r of view.rangeRects(drag.target)) {
      ctx.strokeRect(
        Math.round(r.x) + HALF_PX,
        Math.round(r.y) + HALF_PX,
        Math.round(r.w) - 1,
        Math.round(r.h) - 1,
      );
    }
  } else if (drag.kind === "clear") {
    ctx.fillStyle = view.palette.selectionFill;
    for (const r of view.rangeRects(drag.clear)) ctx.fillRect(r.x, r.y, r.w, r.h);
  }
}

export function useXlsxFillHandle(ctx: XlsxFillHandleContext): {
  interceptFill: (hit: XlsxHit, e: PointerEvent) => XlsxPointerDrag | null;
  fillDecoration: XlsxOverlayDecoration;
} {
  const ctxRef = useRef(ctx);
  useLayoutEffect(() => {
    ctxRef.current = ctx;
  });
  const dragRef = useRef<FillDragState | null>(null);

  const fillDecoration = useMemo<XlsxOverlayDecoration>(
    () => ({
      id: "xlsx-polish-fill-handle",
      order: XLSX_FILL_DECORATION_ORDER,
      draw(canvas, view) {
        const editable = editableApi(ctxRef.current);
        if (!editable) return;
        const state = dragRef.current;
        if (state) drawPreview(canvas, view, state.drag);
        const handle = handleAt(editable.api, XLSX_FILL_HANDLE_PX);
        if (!handle) return;
        const { x, y, w, h } = handle.rect;
        canvas.setLineDash([]);
        canvas.fillStyle = view.palette.fillHandle;
        canvas.fillRect(x, y, w, h);
        canvas.strokeStyle = view.palette.background;
        canvas.lineWidth = 1;
        canvas.strokeRect(x - HALF_PX, y - HALF_PX, w + 1, h + 1);
      },
    }),
    [],
  );

  const interceptFill = useMemo(
    () =>
      (hit: XlsxHit, e: PointerEvent): XlsxPointerDrag | null => {
        // macOS 的 ⌥ 是填充切换键，按下时带着照样接管；Windows 口径不变。
        const altBlocks = e.altKey && !isMacOS();
        if (e.button !== XLSX_PRIMARY_BUTTON || e.shiftKey || altBlocks || hit.area !== "cell")
          return null;
        const current = ctxRef.current;
        const editable = editableApi(current);
        const handle = editable ? overHandle(editable.api, e) : null;
        if (!editable || !handle) return null;
        const { api, runOps } = editable;
        const state: FillDragState = { source: handle.source, drag: NO_DRAG };
        dragRef.current = state;
        api.requestRepaint();
        const track = (next: XlsxHit | null) => {
          if (!next || next.area !== "cell") return;
          state.drag = fillDragAt(state.source, { row: next.row, col: next.col });
          api.scrollIntoView({ row: next.row, col: next.col });
          api.requestRepaint();
        };
        const stop = () => {
          dragRef.current = null;
          api.requestRepaint();
        };
        return {
          move: (next) => track(next),
          end: (next, ev) => {
            track(next);
            stop();
            const plan = fillPlan(
              current.sheetId,
              state.source,
              state.drag,
              isFillToggleModifier(ev),
            );
            if (!plan) return;
            runOps(plan.ops).then(
              () => api.dispatch({ type: "set", selection: selectionOfRange(plan.select) }),
              () => undefined, // 批 2 已提示错误，选区不动
            );
          },
          cancel: stop,
        };
      },
    [],
  );

  // 悬停到手柄上换十字光标；只还原自己设过的光标，不碰别人的
  useEffect(() => {
    const api = ctx.gridApiRef.current;
    const root = api?.rootElement();
    if (!api || !root) return undefined;
    let ours = false;
    const onMove = (e: PointerEvent) => {
      const editable = editableApi(ctxRef.current);
      const want = Boolean(dragRef.current) || Boolean(editable && overHandle(editable.api, e));
      if (want === ours) return;
      ours = want;
      root.style.cursor = want ? XLSX_FILL_CURSOR : "";
    };
    root.addEventListener("pointermove", onMove);
    return () => {
      root.removeEventListener("pointermove", onMove);
      if (ours) root.style.cursor = "";
    };
  }, [ctx.gridApiRef, ctx.sheetId]);

  return { interceptFill, fillDecoration };
}
