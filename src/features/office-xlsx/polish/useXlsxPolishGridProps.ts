/**
 * 批 4 接入网格的唯一入口（设计附录 A.6）：XlsxEditorBody 调本 hook，把返回值展开到 <XlsxCanvasGrid>。
 * 批 1 只建空实现（返回 {}），之后本文件归批 4，批 4 只改 hook 内容。
 */
import {
  createElement,
  useCallback,
  useLayoutEffect,
  useMemo,
  useRef,
  type ReactNode,
  type RefObject,
} from "react";

import type { XlsxSessionHandle } from "../data/xlsxSessionClient";
import type { XlsxSheetObject } from "../../../generated/commands";
import type {
  XlsxCanvasGridProps,
  XlsxGridApi,
  XlsxHit,
  XlsxPointerDrag,
  XlsxRect,
} from "../ui/gridTypes";
import type { XlsxInsertExtras } from "../tools/XlsxToolbar";
import { interceptCtrlSelect } from "./ctrlMultiSelect";
import { cutMovePlan, type XlsxMoveRangeOp, type XlsxPasteTarget } from "./cutMove";
import { selectionOfRange } from "./fillHandle";
import { gridAxes, type XlsxRunOps } from "./gridBridge";
import { insertImageFile } from "./insertImageFlow";
import { XlsxInsertImageButton } from "./XlsxInsertImageButton";
import { useXlsxFillHandle } from "./useXlsxFillHandle";
import { useXlsxFormulaPoint, type XlsxFormulaPoint } from "./useXlsxFormulaPoint";
import { XlsxFormulaUnderlay } from "./XlsxFormulaUnderlay";
import { XlsxObjectSelection } from "./XlsxObjectSelection";
import { useXlsxZoom } from "./useXlsxZoom";
import { XlsxZoomControl } from "./XlsxZoomControl";

export type XlsxPolishGridContext = {
  session: XlsxSessionHandle;
  sheetId: string;
  gridApiRef: RefObject<XlsxGridApi | null>;
  readOnly: boolean;
  /** 编辑浮层是否在编辑（批 4 的公式点选要知道）。 */
  isEditing(): boolean;
  /** 批 2 的提交入口（edit.run）；没传时对象选择框只读、不画填充柄。见 gridBridge.ts ②。 */
  runOps?: XlsxRunOps;
};

export type XlsxPolishGridProps = Partial<
  Pick<
    XlsxCanvasGridProps,
    "zoom" | "decorations" | "interceptPointerDown" | "renderObjectSelection"
  >
>;

/**
 * 不展开到网格上的部分，XlsxEditorBody 先解构出来：
 * - renderZoomControl：挂到底栏右端（A.8 11-19 16:3x）；
 * - formulaPoint：交给批 2 的编辑框 / 编辑栏（引用着色与点选，约定见 useXlsxFormulaPoint.ts）；
 * - renderFormulaUnderlay：编辑框底下的彩色字；
 * - onPasteCut：批 2 的画布粘贴先问它（剪切搬动，约定见 gridBridge.ts ⑤）；
 * - renderInsertExtras：经 SheetView 的 toolsCtx 交给批 3 工具栏（插入图片，定版 Q1）。
 */
export type XlsxPolishExtras = {
  renderZoomControl?: () => ReactNode;
  formulaPoint?: XlsxFormulaPoint;
  renderFormulaUnderlay?: (info: { text: string }) => ReactNode;
  onPasteCut?: (target: XlsxPasteTarget) => XlsxMoveRangeOp[] | null;
  renderInsertExtras?: XlsxInsertExtras;
};

const renderFormulaUnderlay = (info: { text: string }): ReactNode =>
  createElement(XlsxFormulaUnderlay, { text: info.text });

export function useXlsxPolishGridProps(
  ctx: XlsxPolishGridContext,
): XlsxPolishGridProps & XlsxPolishExtras {
  const { zoom, setZoom } = useXlsxZoom(ctx.session.path, ctx.sheetId, ctx.gridApiRef);
  const renderZoomControl = useCallback(
    () => createElement(XlsxZoomControl, { zoom, onZoom: (next: number) => setZoom(next) }),
    [setZoom, zoom],
  );
  const ctxRef = useRef(ctx);
  useLayoutEffect(() => {
    ctxRef.current = ctx;
  });
  const { interceptFill, fillDecoration } = useXlsxFillHandle(ctx);
  const { formulaPoint, interceptPoint, refDecoration } = useXlsxFormulaPoint(ctx);
  const decorations = useMemo(
    () => [fillDecoration, refDecoration],
    [fillDecoration, refDecoration],
  );
  /** 按顺序问各个接管者，第一个返回拖动处理器的接管这次按下：编辑公式时的点选最先，填充柄（可带 Ctrl）在 Ctrl 多选之前。 */
  const interceptPointerDown = useCallback(
    (hit: XlsxHit, e: PointerEvent): XlsxPointerDrag | null => {
      const current = ctxRef.current;
      const api = current.gridApiRef.current;
      if (!api) return null;
      return (
        interceptPoint(hit, e) ??
        interceptFill(hit, e) ??
        interceptCtrlSelect({ api, isEditing: () => current.isEditing() }, hit, e)
      );
    },
    [interceptFill, interceptPoint],
  );
  const renderObjectSelection = useCallback(
    (object: XlsxSheetObject, rect: XlsxRect, api: XlsxGridApi) => {
      const { readOnly, runOps } = ctxRef.current;
      const edit = readOnly || !runOps ? null : { axes: gridAxes(api), runOps };
      return createElement(XlsxObjectSelection, { key: object.id, object, rect, api, zoom, edit });
    },
    [zoom],
  );
  /** 剪切后粘贴：生成搬动 op，同时去掉虚线框、选中目标区；只读或没有剪切框返回 null。 */
  const onPasteCut = useCallback((target: XlsxPasteTarget): XlsxMoveRangeOp[] | null => {
    const { readOnly, gridApiRef } = ctxRef.current;
    const api = gridApiRef.current;
    if (readOnly || !api) return null;
    const plan = cutMovePlan(api.clipboardMark(), target);
    if (!plan) return null;
    api.setClipboardMark(null);
    if (api.sheetId === target.sheetId) {
      api.dispatch({ type: "set", selection: selectionOfRange(plan.select) });
    }
    return plan.ops;
  }, []);
  const renderInsertExtras = useCallback<XlsxInsertExtras>(
    (toolCtx, variant, close) =>
      createElement(XlsxInsertImageButton, {
        ctx: toolCtx,
        variant,
        onDone: close,
        onInsert: (file: File) => {
          const { gridApiRef, runOps } = ctxRef.current;
          const { session, sheetId, active } = toolCtx;
          const api = gridApiRef.current;
          return insertImageFile(file, { api, session, sheetId, active, zoom, runOps });
        },
      }),
    [zoom],
  );
  return {
    zoom,
    renderZoomControl,
    interceptPointerDown,
    renderObjectSelection,
    decorations,
    formulaPoint,
    renderFormulaUnderlay,
    onPasteCut,
    renderInsertExtras,
  };
}
