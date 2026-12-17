/**
 * 编辑公式时的引用着色和点选（批 4）。编辑框（批 2 的 XlsxCellEditor / 编辑栏）经 formulaPoint 告诉这里
 * 当前文本和光标，这里负责：
 * - 表格上给每个引用画同色框（叠加装饰，引用色取画布配色 refColors，高对比不画底色）；
 * - 光标停在运算符、括号、逗号后面时，点格子 / 行号 / 列号或拖选 = 把引用插进公式（再点替换刚插的那个），
 *   回车模式下方向键同理；活动格不动。
 * 和批 2 的约定（见 gridBridge.ts ④）：
 * - 编辑框每次文本或光标变了调 update(draft)，退出编辑调 update(null)；
 * - draft.apply(text, caret)：编辑框写回文本、拿回焦点、把光标放到 caret；
 * - 编辑框失焦时先问 isActive()，为 true 说明是点选按下引起的失焦，不要提交。
 */
import { useLayoutEffect, useMemo, useRef, type RefObject } from "react";

import type { XlsxSessionHandle } from "../data/xlsxSessionClient";
import type {
  XlsxGridApi,
  XlsxHit,
  XlsxOverlayDecoration,
  XlsxPointerDrag,
  XlsxViewportHelpers,
} from "../ui/gridTypes";
import {
  XLSX_MAX_COL_INDEX,
  XLSX_MAX_ROW_INDEX,
  XLSX_PRIMARY_BUTTON,
  XLSX_REF_BORDER_PX,
  XLSX_REF_DECORATION_ORDER,
  XLSX_REF_FILL_ALPHA,
} from "./constants";
import { pointAnchorOf, pointRange, pointSheetName, refsOnShownSheet } from "./formulaRefOverlay";
import {
  XLSX_POINT_MODE_IDLE,
  applyPointRef,
  isPointModeActive,
  type XlsxPointModeState,
} from "./formulaPointMode";
import type { XlsxCellPosLike, XlsxRangeLike } from "./rangeTypes";

export type XlsxFormulaDraft = {
  text: string;
  caret: number;
  /** 正在编辑的格所在的表和位置（0 基）。 */
  sheetId: string;
  row: number;
  col: number;
  /** 回车模式（打字进入）：方向键点选；F2 / 双击进入时方向键移光标，传 false。 */
  arrowKeys: boolean;
  apply(text: string, caret: number): void;
};

export type XlsxFormulaPoint = {
  update(draft: XlsxFormulaDraft | null): void;
  /** 点选按下进行中（编辑框失焦时问，为 true 不提交）。 */
  isActive(): boolean;
  /** 编辑框 keydown 先给它；返回 true 表示已处理（调用方 preventDefault，不再按导航 / 提交处理）。 */
  handleKey(e: KeyboardEvent): boolean;
};

export type XlsxFormulaPointContext = {
  session: XlsxSessionHandle;
  sheetId: string;
  gridApiRef: RefObject<XlsxGridApi | null>;
};

export type XlsxFormulaPointController = {
  formulaPoint: XlsxFormulaPoint;
  interceptPoint: (hit: XlsxHit, e: PointerEvent) => XlsxPointerDrag | null;
  refDecoration: XlsxOverlayDecoration;
};

const ARROW_STEP: Readonly<Record<string, readonly [number, number]>> = {
  ArrowUp: [-1, 0],
  ArrowDown: [1, 0],
  ArrowLeft: [0, -1],
  ArrowRight: [0, 1],
};
const HALF_PX = 0.5;

function sheetNameOf(session: XlsxSessionHandle, sheetId: string): string {
  return session.open.sheets.find((sheet) => sheet.sheetId === sheetId)?.name ?? sheetId;
}

function clamp(value: number, max: number): number {
  return Math.min(Math.max(value, 0), max);
}

function drawRefBox(
  canvas: CanvasRenderingContext2D,
  view: XlsxViewportHelpers,
  range: XlsxRangeLike,
  color: string,
) {
  const inset = XLSX_REF_BORDER_PX / 2;
  for (const r of view.rangeRects(range)) {
    if (view.palette.drawCellFills) {
      canvas.globalAlpha = XLSX_REF_FILL_ALPHA;
      canvas.fillStyle = color;
      canvas.fillRect(r.x, r.y, r.w, r.h);
      canvas.globalAlpha = 1;
    }
    canvas.strokeStyle = color;
    canvas.lineWidth = XLSX_REF_BORDER_PX;
    canvas.strokeRect(
      r.x + inset - HALF_PX,
      r.y + inset - HALF_PX,
      r.w - XLSX_REF_BORDER_PX + 1,
      r.h - XLSX_REF_BORDER_PX + 1,
    );
  }
}

/** 不依赖 React 的控制器（测试直接用）；getCtx 每次取最新的上下文。 */
export function createFormulaPointController(
  getCtx: () => XlsxFormulaPointContext,
): XlsxFormulaPointController {
  let draft: XlsxFormulaDraft | null = null;
  let state: XlsxPointModeState = XLSX_POINT_MODE_IDLE;
  /** 上次点选写回的文本：编辑框回报的文本和它不同，说明用户自己改过，这次点选结束。 */
  let applied: string | null = null;
  /** 方向键点选时的「点选光标」。 */
  let cursor: XlsxCellPosLike | null = null;
  let pressing = false;

  const names = () => {
    const { session, sheetId } = getCtx();
    return {
      editing: draft ? sheetNameOf(session, draft.sheetId) : "",
      shown: sheetNameOf(session, sheetId),
    };
  };

  /** 把区间插进 / 替换进公式；不在点选状态返回 false。 */
  const pointTo = (range: XlsxRangeLike): boolean => {
    if (!draft) return false;
    const { editing, shown } = names();
    const edit = applyPointRef(
      draft.text,
      draft.caret,
      state,
      range,
      pointSheetName(editing, shown),
    );
    if (!edit) return false;
    state = edit.state;
    applied = edit.text;
    const target = draft;
    draft = { ...target, text: edit.text, caret: edit.caret };
    target.apply(edit.text, edit.caret);
    return true;
  };

  const formulaPoint: XlsxFormulaPoint = {
    update(next) {
      if (!next || next.text !== applied) {
        state = XLSX_POINT_MODE_IDLE;
        applied = null;
        cursor = null;
      }
      draft = next;
      getCtx().gridApiRef.current?.requestRepaint();
    },
    isActive: () => pressing,
    handleKey(e) {
      const step = ARROW_STEP[e.key];
      if (!draft || !step || !draft.arrowKeys || e.ctrlKey || e.altKey || e.metaKey || e.shiftKey)
        return false;
      if (!isPointModeActive(draft.text, draft.caret, state)) return false;
      const base = cursor ?? { row: draft.row, col: draft.col };
      const next = {
        row: clamp(base.row + step[0], XLSX_MAX_ROW_INDEX),
        col: clamp(base.col + step[1], XLSX_MAX_COL_INDEX),
      };
      if (!pointTo({ r0: next.row, c0: next.col, r1: next.row, c1: next.col })) return false;
      cursor = next;
      getCtx().gridApiRef.current?.scrollIntoView(next);
      return true;
    },
  };

  const interceptPoint = (hit: XlsxHit, e: PointerEvent): XlsxPointerDrag | null => {
    if (!draft || e.button !== XLSX_PRIMARY_BUTTON) return null;
    if (!isPointModeActive(draft.text, draft.caret, state)) return null;
    const anchor = pointAnchorOf(hit);
    if (!anchor) return null;
    pressing = true;
    if (!pointTo(pointRange(anchor.pos, anchor.pos, anchor.axis))) {
      pressing = false;
      return null;
    }
    cursor = anchor.pos;
    const track = (next: XlsxHit | null) => {
      const to = next ? pointAnchorOf(next) : null;
      if (!to) return;
      cursor = to.pos;
      pointTo(pointRange(anchor.pos, to.pos, anchor.axis));
    };
    const release = () => {
      pressing = false;
      draft?.apply(draft.text, draft.caret); // 拿回焦点
    };
    return {
      move: (next) => track(next),
      end: (next) => {
        track(next);
        release();
      },
      cancel: release,
    };
  };

  const refDecoration: XlsxOverlayDecoration = {
    id: "xlsx-polish-formula-refs",
    order: XLSX_REF_DECORATION_ORDER,
    draw(canvas, view) {
      const colors = view.palette.refColors;
      if (!draft || colors.length === 0) return;
      const { editing, shown } = names();
      for (const token of refsOnShownSheet(draft.text, editing, shown)) {
        drawRefBox(
          canvas,
          view,
          token.range,
          colors[token.colorIndex % colors.length] ?? colors[0] ?? "",
        );
      }
    },
  };

  return { formulaPoint, interceptPoint, refDecoration };
}

export function useXlsxFormulaPoint(ctx: XlsxFormulaPointContext): XlsxFormulaPointController {
  const ctxRef = useRef(ctx);
  useLayoutEffect(() => {
    ctxRef.current = ctx;
  });
  return useMemo(() => createFormulaPointController(() => ctxRef.current), []);
}
