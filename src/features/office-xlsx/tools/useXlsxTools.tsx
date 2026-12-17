/**
 * 批 3 接入网格的入口（同 useXlsxPolishGridProps 的做法）：XlsxEditorBody 调本 hook，
 * 把 gridProps 展开到 <XlsxCanvasGrid>，renderToolsLayer 挂在网格下面，工具栏挂 <XlsxToolbar tools>。
 * 编辑一律经宿主注入的 applyOps 发出（批 2 的 xlsxSessionEdit）；没注入时按只读处理。
 */
import { useCallback, useMemo, useRef, type ReactNode, type RefObject } from "react";
import type { OfficeOp, XlsxRange } from "../../../generated/commands";
import { ERROR_CODE } from "../../../platform/errorCodes";
import { isErrorCode } from "../../../platform/invoke";
import { describeOfficeSaveError } from "../../office-save/officeSaveService";
import type { XlsxSessionHandle } from "../data/xlsxSessionClient";
import type { XlsxSelection } from "../interaction/selectionTypes";
import type { XlsxCanvasGridProps, XlsxGridApi } from "../ui/gridTypes";
import { withAnnotateItems } from "./annotateMenuModel";
import { buildXlsxMenu } from "./contextMenuModel";
import {
  cellKindOf,
  cellTextAt,
  colWidthPxAt,
  disableClipboard,
  menuSelectionForHit,
  menuSelectionOf,
  rowHeightPxAt,
} from "./hitSelection";
import {
  headerResizeOp,
  resolveToolAction,
  sizeEditorOp,
  type XlsxToolActionContext,
} from "./toolActions";
import { rangesCellCount } from "./toolbarModel";
import {
  copyStyleOp,
  currentFreezeChoice,
  sortOp,
  XLSX_TOOLS_CONFIRM_CELLS,
  type XlsxFreezeChoice,
} from "./toolOps";
import type { XlsxAnnotateCommand, XlsxToolAction, XlsxToolbarCtx } from "./toolTypes";
import { useFormatPainter, type XlsxFormatPainter } from "./useFormatPainter";
import { useToolbarSnapshot, type XlsxToolbarSnapshot } from "./useToolbarSnapshot";
import { useGridApi, useSheetLayout, useToolsLayerState } from "./useToolsState";
import { XlsxToolsLayer } from "./XlsxToolsLayer";

export type { XlsxToolbarCtx } from "./toolTypes";
export type XlsxApplyOps = (ops: OfficeOp[]) => Promise<void>;
export type XlsxClipboardCommand = "cut" | "copy" | "paste" | "pasteValues";

export type XlsxToolsContext = {
  session: XlsxSessionHandle;
  sheetId: string;
  gridApiRef: RefObject<XlsxGridApi | null>;
  readOnly: boolean;
  /** 批 2 的会话编辑；不传 = 只读。失败时 reject（OFFICE_OP_UNSUPPORTED 等）。 */
  applyOps?: XlsxApplyOps;
  /** 剪贴板（与 Ctrl+C / X / V 同一套，批 1 / 批 2）；不传时菜单里这几项置灰。 */
  clipboard?: (command: XlsxClipboardCommand) => void;
  /** 批 4 的 decorations，和格式刷的虚线框合在一起交给网格。 */
  polishGridProps?: Pick<XlsxCanvasGridProps, "decorations">;
  /** 批 1 选区工具栏：给了就在右键菜单末尾加引用五项，点了交给 run（按网格当前选区）。 */
  annotate?: XlsxToolsAnnotate;
};

export type XlsxToolsAnnotate = {
  /** 右键时才读：有对话分屏可引用。 */
  canQuote: () => boolean;
  run: (command: XlsxAnnotateCommand) => void;
};

export type XlsxToolsGridProps = Pick<
  XlsxCanvasGridProps,
  "onContextMenu" | "onHeaderResize" | "decorations"
>;
export type XlsxTools = {
  /** 展开到 <XlsxCanvasGrid>（放在 polishGridProps 后面）。 */
  gridProps: XlsxToolsGridProps;
  /** 右键菜单、尺寸浮层、确认框、排序框、提示；挂在网格和底栏之间。 */
  renderToolsLayer: () => ReactNode;
  /** 工具栏、快捷键共用。 */
  runToolAction: (action: XlsxToolAction) => void;
  toolbar: {
    editable: boolean;
    snapshot: XlsxToolbarSnapshot | null;
    freeze: XlsxFreezeChoice;
    painter: XlsxFormatPainter;
    ctx: XlsxToolbarCtx;
    api: XlsxGridApi | null;
    /** 发 op（查找替换、工作表增删改名用）；成功 true，失败已出提示。 */
    sendOps: (ops: OfficeOp[]) => Promise<boolean>;
  };
};

export function useXlsxTools(ctx: XlsxToolsContext): XlsxTools {
  const { session, sheetId, gridApiRef, applyOps, clipboard, polishGridProps, annotate } = ctx;
  const editable = !ctx.readOnly && Boolean(applyOps);
  const api = useGridApi(gridApiRef);
  const { layout, reload: reloadLayout } = useSheetLayout(session, sheetId, !ctx.readOnly);
  const { layer, patchLayer, closePart, showNotice } = useToolsLayerState();
  /** 菜单打开时定下的选区：网格的 dispatch 异步落地，菜单项执行时按它算。 */
  const menuSelection = useRef<XlsxSelection | null>(null);
  const menuPoint = useRef({ x: 0, y: 0 });

  /** 成功 resolve true；失败已出提示，resolve false。 */
  const sendOps = useCallback(
    (ops: OfficeOp[]): Promise<boolean> => {
      if (!applyOps || ops.length === 0) return Promise.resolve(false);
      return applyOps(ops).then(
        () => {
          reloadLayout();
          return true;
        },
        (error: unknown) => {
          if (isErrorCode(error, ERROR_CODE.OFFICE_OP_UNSUPPORTED)) {
            showNotice("error", "office.xlsxTools.notice.unsupported");
          } else {
            const detail = describeOfficeSaveError(error);
            showNotice("error", "office.xlsxTools.notice.failed", { detail });
          }
          return false;
        },
      );
    },
    [applyOps, reloadLayout, showNotice],
  );

  /** 样式类改动超过 10 万格先确认（稿 1-5）。 */
  const sendChecked = useCallback(
    (ops: OfficeOp[], cells: number | undefined) => {
      if (cells === undefined || cells <= XLSX_TOOLS_CONFIRM_CELLS) {
        sendOps(ops);
        return;
      }
      patchLayer({
        confirm: {
          titleKey: "office.xlsxTools.confirm.bigStyle.title",
          bodyKeys: ["office.xlsxTools.confirm.bigStyle.body"],
          confirmKey: "office.xlsxTools.confirm.bigStyle.ok",
          params: { count: cells.toLocaleString() },
          onConfirm: () => sendOps(ops),
        },
      });
    },
    [patchLayer, sendOps],
  );

  const actionContext = useCallback(
    (grid: XlsxGridApi, selection: XlsxSelection): XlsxToolActionContext => {
      const mark = grid.clipboardMark();
      return {
        sheetId,
        selection,
        copySource: mark ? { sheetId: mark.sheetId, range: mark.range } : null,
        cellKind: (row, col) => cellKindOf(grid, row, col),
        rowCount: layout?.rowCount ?? 0,
        colCount: layout?.colCount ?? 0,
      };
    },
    [layout, sheetId],
  );

  const runWith = useCallback(
    (action: XlsxToolAction, selection: XlsxSelection | null) => {
      const grid = gridApiRef.current;
      if (!grid) return;
      const current = selection ?? grid.selection();
      const effect = resolveToolAction(action, actionContext(grid, current));
      switch (effect.kind) {
        case "ops":
          if (!editable) return;
          sendChecked(effect.ops, effect.cells);
          if (effect.notice) showNotice("info", effect.notice.key, effect.notice.params);
          return;
        case "clipboard":
          clipboard?.(effect.command);
          return;
        case "sizeEditor": {
          if (!editable || !layout) return;
          const first = effect.span.from;
          const currentPx =
            effect.axis === "col" ? colWidthPxAt(layout, first) : rowHeightPxAt(layout, first);
          patchLayer({
            sizeEditor: { ...menuPoint.current, axis: effect.axis, span: effect.span, currentPx },
          });
          return;
        }
        case "sortDialog": {
          if (!editable) return;
          const { range, hasHeader } = effect;
          const initialCol = Math.min(range.c1, Math.max(range.c0, current.active.col));
          patchLayer({ sortDialog: { range, hasHeader, initialCol } });
          return;
        }
        case "annotate":
          annotate?.run(effect.command);
          return;
        case "none":
          return;
      }
    },
    [
      actionContext,
      annotate,
      clipboard,
      editable,
      gridApiRef,
      layout,
      patchLayer,
      sendChecked,
      showNotice,
    ],
  );

  const onContextMenu = useCallback<NonNullable<XlsxCanvasGridProps["onContextMenu"]>>(
    (hit, point) => {
      const grid = gridApiRef.current;
      if (!grid) return;
      const bounds = { rowCount: layout?.rowCount ?? 0, colCount: layout?.colCount ?? 0 };
      const picked = menuSelectionForHit(grid.selection(), hit, bounds);
      if (!picked) return;
      if (picked.dispatch) grid.dispatch(picked.dispatch);
      menuSelection.current = picked.dispatch ? menuSelectionOf(picked) : grid.selection();
      menuPoint.current = point;
      const base = buildXlsxMenu({
        target: picked.target,
        range: picked.range,
        active: picked.active,
        readOnly: !editable,
        hasCopySource: grid.clipboardMark() !== null,
        hiddenRows: layout?.hiddenRows ?? [],
        hiddenCols: layout?.hiddenCols ?? [],
      });
      const entries = annotate ? withAnnotateItems(base, annotate.canQuote()) : base;
      patchLayer({ menu: { ...point, entries: clipboard ? entries : disableClipboard(entries) } });
    },
    [annotate, clipboard, editable, gridApiRef, layout, patchLayer],
  );

  const onHeaderResize = useCallback<NonNullable<XlsxCanvasGridProps["onHeaderResize"]>>(
    (axis, index, sizePx) => {
      const grid = gridApiRef.current;
      if (!grid || !editable) return;
      sendOps([headerResizeOp(sheetId, grid.selection(), axis, index, sizePx)]);
    },
    [editable, gridApiRef, sendOps, sheetId],
  );

  const onPaint = useCallback(
    (source: { sheetId: string; range: XlsxRange }, target: XlsxRange) =>
      sendChecked([copyStyleOp(source, { sheetId, range: target })], rangesCellCount([target])),
    [sendChecked, sheetId],
  );
  const painter = useFormatPainter({ api, sheetId, enabled: editable, onPaint });
  const snapshot = useToolbarSnapshot(api, session.open.defaultFont);

  const runToolAction = useCallback((action: XlsxToolAction) => runWith(action, null), [runWith]);

  const renderToolsLayer = () => (
    <XlsxToolsLayer
      state={layer}
      close={closePart}
      onMenuAction={(action) => runWith(action, menuSelection.current)}
      onSizeSubmit={(state, value) =>
        sendOps([sizeEditorOp(sheetId, state.axis, state.span, value)])
      }
      onSortSubmit={(state, keys, hasHeader) =>
        sendOps([sortOp(sheetId, state.range, keys, hasHeader)])
      }
      headerText={(row, col) => (api ? cellTextAt(api, row, col) : "")}
    />
  );

  const baseDecorations = polishGridProps?.decorations;
  const decorations = useMemo(
    () => (painter.decoration ? [...(baseDecorations ?? []), painter.decoration] : baseDecorations),
    [baseDecorations, painter.decoration],
  );
  const gridProps = useMemo(
    () => ({ onContextMenu, onHeaderResize, decorations }),
    [decorations, onContextMenu, onHeaderResize],
  );
  const active = snapshot?.active ?? { row: 0, col: 0 };
  return {
    gridProps,
    renderToolsLayer,
    runToolAction,
    toolbar: {
      editable,
      snapshot,
      freeze: currentFreezeChoice(layout?.freeze ?? null),
      painter,
      ctx: { session, sheetId, readOnly: !editable, active: { r: active.row, c: active.col } },
      api,
      sendOps,
    },
  };
}
