/**
 * Canvas 网格（设计附录 A.4，批 1）。图层按 XLSX_CANVAS_Z 叠放：内容 / 叠加 / 对象 / 表头 / 编辑浮层；弹出层不进网格 DOM。
 * 滚动用原生滚动条（scroller + 整表大小的占位块），画布叠在上面不收指针事件；绘制见 canvas/gridRenderer.ts。
 * 0.4.5 不画浮动对象（对象层放 0.4.5.x，用户 11-20 定）。
 */
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useTranslation } from "react-i18next";

import type { XlsxSheetLayout, XlsxSpan } from "../../../generated/commands";
import { subscribePalette } from "../canvas/canvasTheme";
import { XLSX_CANVAS_Z } from "../canvas/constants";
import { XlsxGridRenderer } from "../canvas/gridRenderer";
import { XlsxSheetGeometry } from "../data/sheetLayout";
import { attachGridCopy } from "../interaction/clipboardCopy";
import { initialSelection, reduceSelection } from "../interaction/selectionModel";
import type {
  XlsxSelection,
  XlsxSelectionAction,
  XlsxSelectionContext,
} from "../interaction/selectionTypes";
import { handleGridNavKey, sessionEdgeQuery } from "../interaction/gridKeys";
import { createGridApi } from "./gridApi";
import { attachGridPointer } from "./gridPointer";
import type { XlsxCanvasGridProps, XlsxGridApi } from "./gridTypes";
import { XlsxCellEditor } from "./XlsxCellEditor";

const DEFAULT_ZOOM = 1;
const NO_DECORATIONS: never[] = [];

function selectionContext(
  renderer: XlsxGridRenderer,
  layout: XlsxSheetLayout | null,
): XlsxSelectionContext | null {
  const g = renderer.geometry;
  if (!g || !layout) return null;
  const main = renderer.view?.panes.find((pane) => pane.pane === "main");
  return {
    rowCount: g.rowCount,
    colCount: g.colCount,
    hiddenRows: layout.hiddenRows,
    hiddenCols: layout.hiddenCols,
    mergeAt: (pos) => g.mergeAt(pos.row, pos.col),
    edge: () => null,
    pageRows: main ? Math.max(1, main.rows.r1 - main.rows.r0) : 1,
    pageCols: main ? Math.max(1, main.cols.c1 - main.cols.c0) : 1,
  };
}

export function XlsxCanvasGrid(props: XlsxCanvasGridProps) {
  const { session, sheetId, readOnly, renderOverlay, apiRef } = props;
  const { t } = useTranslation("editor");
  const zoom = props.zoom ?? DEFAULT_ZOOM;
  const [selection, setSelection] = useState<XlsxSelection>(() => initialSelection());
  const [layout, setLayout] = useState<XlsxSheetLayout | null>(null);
  const [layoutError, setLayoutError] = useState<string | null>(null);
  const [spacer, setSpacer] = useState({ width: 0, height: 0 });
  const selectionRef = useRef(selection);
  const layoutRef = useRef(layout);
  const propsRef = useRef(props);
  propsRef.current = props;
  const rootRef = useRef<HTMLDivElement | null>(null);
  const scrollerRef = useRef<HTMLDivElement | null>(null);
  const contentRef = useRef<HTMLCanvasElement | null>(null);
  const overlayRef = useRef<HTMLCanvasElement | null>(null);
  const headersRef = useRef<HTMLCanvasElement | null>(null);
  const apiHolder = useRef<XlsxGridApi | null>(null);
  /** 各表各记一份选区（A.3）：切走时存，切回来时恢复。 */
  const selectionBySheet = useRef(new Map<string, XlsxSelection>());
  const shownSheet = useRef(sheetId);
  const sheetName = session.open.sheets.find((sheet) => sheet.sheetId === sheetId)?.name ?? sheetId;

  const renderer = useMemo(
    () =>
      new XlsxGridRenderer({
        session,
        sheetId,
        selection: () => selectionRef.current,
        clipboard: () => apiHolder.current?.clipboardMark() ?? null,
        decorations: () => propsRef.current.decorations ?? NO_DECORATIONS,
        cellSource: () => propsRef.current.cellSource,
        zoom: () => propsRef.current.zoom ?? DEFAULT_ZOOM,
        showGridLines: () => layoutRef.current?.showGridLines ?? true,
        filterButtons: () => !!propsRef.current.onFilterButton,
      }),
    [session, sheetId],
  );

  const dispatch = useCallback(
    (action: XlsxSelectionAction) => {
      const ctx = selectionContext(renderer, layoutRef.current);
      let next = selectionRef.current;
      if (action.type === "set") next = action.selection;
      else if (ctx) next = reduceSelection(selectionRef.current, action, ctx);
      if (next === selectionRef.current) return;
      selectionRef.current = next;
      setSelection(next);
      renderer.schedule();
    },
    [renderer],
  );

  const focusEditor = useCallback(() => {
    // XlsxCellEditor 固定是根元素的最后一个 textarea 子节点（renderOverlay 里的输入框不算）
    rootRef.current
      ?.querySelector<HTMLTextAreaElement>(":scope > textarea:last-of-type")
      ?.focus({ preventScroll: true });
  }, []);

  const applyGeometry = useCallback(
    (geometry: XlsxSheetGeometry | null) => {
      renderer.setGeometry(geometry);
      setSpacer(renderer.spacerSize());
    },
    [renderer],
  );

  const api = useMemo(() => {
    const created = createGridApi({
      session,
      sheetId,
      renderer,
      selection: () => selectionRef.current,
      dispatch,
      handleNavKey: (e) => {
        const ctx = selectionContext(renderer, layoutRef.current);
        return ctx
          ? handleGridNavKey(e, {
              selection: selectionRef.current,
              ctx,
              dispatch,
              api: apiHolder.current,
              current: () => selectionRef.current,
              queryEdge: sessionEdgeQuery(session, sheetId),
            })
          : false;
      },
      root: () => rootRef.current,
      setRowVisibility: (visibleRows: XlsxSpan[] | null) => {
        renderer.geometry?.setRowVisibility(visibleRows);
        applyGeometry(renderer.geometry);
      },
    });
    apiHolder.current = created;
    return created;
  }, [applyGeometry, dispatch, renderer, session, sheetId]);

  // 换表：存下旧表的选区，恢复新表的（没有就从 A1 开始）；复制虚线框只属于它那张表
  useEffect(() => {
    if (shownSheet.current === sheetId) return;
    selectionBySheet.current.set(shownSheet.current, selectionRef.current);
    shownSheet.current = sheetId;
    const next = selectionBySheet.current.get(sheetId) ?? initialSelection();
    selectionRef.current = next;
    setSelection(next);
  }, [sheetId]);

  useEffect(() => {
    const root = rootRef.current;
    if (!root) return undefined;
    return attachGridCopy(root, session, () => apiHolder.current);
  }, [session]);

  // 布局：换表、会话重开时重取；冻结的 topRow / leftCol 作为初始滚动位置
  useEffect(() => {
    let alive = true;
    setLayout(null);
    setLayoutError(null);
    const load = (initial: boolean) =>
      session
        .layout(sheetId)
        .then((next) => {
          if (!alive) return;
          layoutRef.current = next;
          setLayout(next);
          const geometry = new XlsxSheetGeometry(next);
          applyGeometry(geometry);
          if (initial && next.freeze) {
            renderer.scrollTo(
              geometry.colLeft(next.freeze.leftCol) - geometry.frozenWidth,
              geometry.rowTop(next.freeze.topRow) - geometry.frozenHeight,
            );
          }
        })
        .catch((error: unknown) => {
          if (alive) setLayoutError(error instanceof Error ? error.message : String(error));
        });
    void load(true);
    const stopReopen = session.onReopen(() => void load(false));
    const stopLayout = session.onLayoutInvalidate((sheetIds) => {
      if (sheetIds.includes(sheetId)) void load(false);
    });
    return () => {
      alive = false;
      stopReopen();
      stopLayout();
    };
  }, [applyGeometry, renderer, session, sheetId]);

  useEffect(() => {
    const scroller = scrollerRef.current;
    const [content, overlay, headers] = [
      contentRef.current,
      overlayRef.current,
      headersRef.current,
    ];
    if (!scroller || !content || !overlay || !headers) return undefined;
    renderer.attach(scroller, { content, overlay, headers });
    const onScroll = () => renderer.schedule();
    scroller.addEventListener("scroll", onScroll, { passive: true });
    const resize =
      typeof ResizeObserver === "undefined" ? null : new ResizeObserver(() => renderer.schedule());
    resize?.observe(scroller);
    const stopBlocks = session.blockCache.subscribe(() => renderer.schedule());
    const stopPalette = subscribePalette(() => renderer.schedule());
    const stopPointer = attachGridPointer(scroller, {
      renderer,
      root: () => rootRef.current,
      dispatch,
      focusEditor,
      handlers: () => propsRef.current,
    });
    return () => {
      scroller.removeEventListener("scroll", onScroll);
      resize?.disconnect();
      stopBlocks();
      stopPalette();
      stopPointer();
      renderer.detach();
    };
  }, [dispatch, focusEditor, renderer, session]);

  // 缩放变了：占位块跟着变（批 4 的 scrollTo 在同一帧套上）
  useEffect(() => {
    setSpacer(renderer.spacerSize());
    renderer.schedule();
  }, [renderer, zoom]);

  useEffect(() => {
    renderer.schedule();
  }, [renderer, props.decorations, props.cellSource?.version]);

  useEffect(() => {
    if (!apiRef) return undefined;
    apiRef.current = api;
    return () => {
      apiRef.current = null;
    };
  }, [api, apiRef]);

  // 对象选中被取消（Esc）时把焦点还给格子（A.8「11-20 16:1x」③）
  const hadObject = useRef(false);
  useEffect(() => {
    if (hadObject.current && !selection.object) focusEditor();
    hadObject.current = selection.object !== null;
    // 经 ref 调：父组件每次渲染给新函数时不重复通知
    propsRef.current.onSelectionChange?.(selection);
  }, [focusEditor, selection]);

  const canvasClass = "pointer-events-none absolute left-0 top-0";
  return (
    <div
      ref={rootRef}
      role="grid"
      aria-label={t("office.xlsxCanvas.grid", { name: sheetName })}
      aria-readonly={readOnly}
      aria-busy={!layout && !layoutError}
      className="relative min-h-0 flex-1 overflow-hidden bg-surface"
    >
      <div ref={scrollerRef} className="sd-pane-scroll absolute inset-0 overflow-auto">
        <div style={{ width: spacer.width, height: spacer.height }} />
      </div>
      <canvas
        ref={contentRef}
        aria-hidden
        className={canvasClass}
        style={{ zIndex: XLSX_CANVAS_Z.CONTENT }}
      />
      <canvas
        ref={overlayRef}
        aria-hidden
        className={canvasClass}
        style={{ zIndex: XLSX_CANVAS_Z.OVERLAY }}
      />
      <canvas
        ref={headersRef}
        aria-hidden
        className={canvasClass}
        style={{ zIndex: XLSX_CANVAS_Z.HEADERS }}
      />
      {layoutError ? (
        <p className="absolute inset-x-0 top-1/2 text-center text-body text-warning">
          {layoutError}
        </p>
      ) : null}
      {renderOverlay?.(api)}
      <XlsxCellEditor api={api} readOnly={readOnly} />
    </div>
  );
}
