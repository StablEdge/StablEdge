/**
 * XlsxGridApi 的实现（设计附录 A.4）：全部经渲染器和 ref 读当前值，对象本身在网格存活期间不变，
 * 各批可以放心存起来用。
 */
import type { XlsxSpan } from "../../../generated/commands";
import { cellPaneRect } from "../canvas/viewport";
import type { XlsxGridRenderer } from "../canvas/gridRenderer";
import type { XlsxSessionHandle } from "../data/xlsxSessionClient";
import type { XlsxSelection, XlsxSelectionAction } from "../interaction/selectionTypes";
import type { XlsxAxis, XlsxClipboardMark, XlsxGridApi } from "./gridTypes";

export type XlsxGridApiDeps = {
  session: XlsxSessionHandle;
  sheetId: string;
  renderer: XlsxGridRenderer;
  selection(): XlsxSelection;
  dispatch(action: XlsxSelectionAction): void;
  handleNavKey(e: KeyboardEvent): boolean;
  root(): HTMLElement | null;
  setRowVisibility(visibleRows: XlsxSpan[] | null): void;
};

export function createGridApi(deps: XlsxGridApiDeps): XlsxGridApi {
  const { session, sheetId, renderer } = deps;
  let clipboard: XlsxClipboardMark | null = null;
  const singleCell = (row: number, col: number) => {
    const merge = renderer.geometry?.mergeAt(row, col);
    return merge ?? { r0: row, r1: row, c0: col, c1: col };
  };
  return {
    sheetId,
    selection: deps.selection,
    dispatch: deps.dispatch,
    cellRect: (pos) =>
      renderer.view ? cellPaneRect(renderer.view, singleCell(pos.row, pos.col)) : null,
    scrollIntoView: (pos) => renderer.scrollIntoView(singleCell(pos.row, pos.col)),
    handleNavKey: deps.handleNavKey,
    cellAt: (pos) => renderer.readCell(pos.row, pos.col),
    styleOf: (styleId) => session.styleOf(styleId),
    onFrame: (listener) => renderer.onFrame(listener),
    requestRepaint: () => renderer.schedule(),
    clipboardMark: () => clipboard,
    setClipboardMark: (mark) => {
      clipboard = mark;
      renderer.schedule();
    },
    setRowVisibility: deps.setRowVisibility,
    rootElement: deps.root,
    scrollPosition: () => renderer.scrollPosition(),
    scrollTo: (left, top) => renderer.scrollTo(left, top),
    bodyOrigin: () => {
      const view = renderer.view;
      if (!view) return { x: 0, y: 0 };
      return { x: view.headerWidth + view.frozenWidth, y: view.headerHeight + view.frozenHeight };
    },
    axes: () => {
      const g = renderer.geometry;
      if (!g) return null;
      const cols: XlsxAxis = {
        start: (i) => g.colLeft(i),
        size: (i) => g.colWidth(i),
        indexAt: (px) => g.colAt(px),
      };
      const rows: XlsxAxis = {
        start: (i) => g.rowTop(i),
        size: (i) => g.rowHeight(i),
        indexAt: (px) => g.rowAt(px),
      };
      return { cols, rows };
    },
    viewport: () => renderer.view,
  };
}
