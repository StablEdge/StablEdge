import { useMemo, useRef, useState } from "react";
import { useXlsxCanvasSelectionToolbar } from "./annotate/useXlsxCanvasSelectionToolbar";
import { useXlsxSheets } from "./data/useXlsxSheets";
import type { XlsxSessionHandle } from "./data/xlsxSessionClient";
import { commitEdit } from "./interaction/editKeymap";
import type { XlsxSelection } from "./interaction/selectionTypes";
import { XlsxLiveRegion } from "./polish/XlsxLiveRegion";
import { useXlsxPolishGridProps } from "./polish/useXlsxPolishGridProps";
import { useXlsxHostTools } from "./tools/useXlsxHostTools";
import type { XlsxToolsAnnotate } from "./tools/useXlsxTools";
import { XlsxSelectionStats } from "./tools/XlsxSelectionStats";
import type { XlsxGridApi } from "./ui/gridTypes";
import { XlsxCanvasObjectLayer } from "./ui/XlsxCanvasObjectLayer";
import { XlsxCanvasEditFrame } from "./ui/XlsxCanvasEditFrame";
import { XlsxCanvasGrid } from "./ui/XlsxCanvasGrid";
import { useXlsxClipboard } from "./useXlsxClipboard";
import { useXlsxEditController } from "./useXlsxEditController";
import { useXlsxFilter } from "./useXlsxFilter";

/**
 * Canvas 表格视图（从 XlsxEditorBody 拆出，汇总分支 11-20）：批 2 的编辑外壳和编辑栏、批 3 的工具层、
 * 批 4 的 useXlsxPolishGridProps 都在这里汇合。readOnly 为 true（超过 4 万格的默认入口）时编辑、工具一律不挂。
 */
export function XlsxCanvasSheetView({
  session,
  readOnly,
  onUseLegacy,
}: {
  session: XlsxSessionHandle;
  readOnly: boolean;
  /** 可编辑视图编辑栏上的「切回旧编辑器」；不传就不出按钮。 */
  onUseLegacy?: () => void;
}) {
  // 切表（A.8 11-20 17:3x）：清单用 sheetNav.sheets；批 3 的标签动作、查找跨表切表请用下面的 selectSheet（先提交再切）
  const sheetNav = useXlsxSheets(session);
  const { sheets, activeSheetId: sheetId, selectSheet: setSheetId } = sheetNav;
  const gridApiRef = useRef<XlsxGridApi | null>(null);
  const [selection, setSelection] = useState<XlsxSelection | null>(null);
  const edit = useXlsxEditController(session.path, session, gridApiRef, !readOnly);
  // 批 2 筛选：{ onFilterButton, renderOverlay }；只改可见行不改文件，只读入口也能用
  const filter = useXlsxFilter(session, sheetId, gridApiRef);
  const { runOps } = edit.editing;
  const {
    renderZoomControl,
    onPasteCut,
    formulaPoint,
    renderFormulaUnderlay,
    renderInsertExtras,
    ...polishGridProps
  } = useXlsxPolishGridProps({
    session,
    sheetId,
    gridApiRef,
    readOnly,
    isEditing: () => edit.editing.draft.get() !== null,
    runOps: readOnly ? undefined : (ops) => runOps(ops).then(() => undefined),
  });
  // 批 4 公式点选和引用彩色字并进编辑 context，格内编辑框和编辑栏都从这里拿
  const editing = useMemo(
    () =>
      readOnly
        ? edit.editing
        : { ...edit.editing, formulaPoint, formulaUnderlay: renderFormulaUnderlay },
    [edit.editing, formulaPoint, readOnly, renderFormulaUnderlay],
  );
  // 批 2 剪贴板：Ctrl+V 监听 + 给批 3 右键菜单的 clipboard(command)；粘贴先问批 4 的 onPasteCut
  const clipboard = useXlsxClipboard({
    session,
    gridApiRef,
    editing: edit.editing,
    readOnly,
    onPasteCut,
  });
  // 切表前先提交正在编辑的格子（Excel 习惯）
  const selectSheet = (next: string) => {
    const api = gridApiRef.current;
    if (api && !readOnly) commitEdit({ api, editing: edit.editing }, null);
    setSheetId(next);
  };
  // 批 3 右键菜单末尾的引用五项交给选区工具栏；工具栏要用工具层的装饰、在下面才建，经 ref 转一手
  const annotateRef = useRef<XlsxToolsAnnotate>({ canQuote: () => false, run: () => undefined });
  const annotate = useMemo<XlsxToolsAnnotate>(
    () => ({
      canQuote: () => annotateRef.current.canQuote(),
      run: (command) => annotateRef.current.run(command),
    }),
    [],
  );
  // 批 3 工具与标签条（只读入口只给纯切表标签条）；编辑经批 2 的 runOps，切表一律走上面的 selectSheet
  const toolsCtx = {
    session,
    sheetId,
    gridApiRef,
    readOnly,
    polishGridProps,
    sheets,
    selectSheet,
    clipboard,
    annotate,
    // 批 4 插入图片按钮进工具栏「插入」组（不展开到网格上）；只读入口不出
    renderInsertExtras: readOnly ? undefined : renderInsertExtras,
  };
  const tools = useXlsxHostTools(toolsCtx, edit.editing);
  const sheetName = sheets.find((sheet) => sheet.sheetId === sheetId)?.name ?? "";
  // 选区工具栏（可编辑、只读都挂）：标注只在本次打开里，高亮追加在工具层装饰后面
  const selectionToolbar = useXlsxCanvasSelectionToolbar({
    session,
    sheetId,
    sheetName,
    gridApiRef,
    isEditing: () => edit.editing.draft.get() !== null,
    // 只读入口没有工具层（gridProps 为空），装饰直接用批 4 的
    baseDecorations: tools.gridProps?.decorations ?? polishGridProps.decorations,
  });
  const { canQuote } = selectionToolbar;
  annotateRef.current = { canQuote: () => canQuote, run: selectionToolbar.runCommand };
  // 浮动对象层（批 3 帮批 1，0.4.5.x）垫在筛选下拉下面，选中框用批 4 的 renderObjectSelection。
  // 只读入口（>4 万格）只显示、不接指针。对象清单来自 session.layout，句柄按 sheetId 缓存同一个
  // Promise（xlsxSessionHandle.ts），和探测（useXlsxCanvasChoice）、网格取的是同一次，不多发 worker 请求。
  const { renderObjectSelection, ...gridPolishProps } = polishGridProps;
  const renderOverlay = (api: XlsxGridApi) => (
    <>
      <XlsxCanvasObjectLayer
        api={api}
        session={session}
        sheetId={sheetId}
        selectable={!readOnly}
        renderObjectSelection={readOnly ? undefined : renderObjectSelection}
      />
      {filter.gridProps.renderOverlay()}
    </>
  );
  return (
    <XlsxCanvasEditFrame
      session={session}
      sheetId={sheetId}
      readOnly={readOnly}
      controller={{ ...edit, editing }}
      selection={selection}
      gridApiRef={gridApiRef}
      onUseLegacy={onUseLegacy}
    >
      {tools.header}
      {/* 待提交标注底栏绝对定位在表格区底部；不放进网格根元素，免得点它被当成点格子 */}
      <div className="relative flex min-h-0 flex-1 flex-col">
        <XlsxCanvasGrid
          session={session}
          sheetId={sheetId}
          readOnly={readOnly}
          apiRef={gridApiRef}
          onSelectionChange={setSelection}
          onFilterButton={filter.gridProps.onFilterButton}
          // 只读入口没有批 3 的菜单，右键弹选区工具栏的引用菜单；编辑视图由下面的 tools.gridProps 盖掉
          onContextMenu={selectionToolbar.onContextMenu}
          {...gridPolishProps}
          {...tools.gridProps}
          decorations={selectionToolbar.decorations}
          renderOverlay={renderOverlay}
        />
        {selectionToolbar.batchBar}
      </div>
      {selectionToolbar.toolbar}
      {selectionToolbar.menu}
      {/* 批 4 读屏播报（可编辑、只读都挂）：视觉隐藏的 live region，放在 role=grid 外面 */}
      <XlsxLiveRegion
        gridApiRef={gridApiRef}
        session={session}
        sheetId={sheetId}
        sheetName={sheetName}
        selection={selection}
        draft={edit.editing.draft}
      />
      {tools.layer}
      {/* 底栏：左边工作表标签（批 1，插口批 3），右端批 4 的缩放控件（A.8 11-19 16:3x）。 */}
      <div className="flex shrink-0 items-center gap-1 border-t border-line bg-surface-elevated px-2 py-1">
        {tools.tabs}
        {/* 批 3 选区统计（0.4.5.x）：只在可编辑视图，只读入口只取一次布局不挂；筛掉的行不计 */}
        <div className="ml-auto flex min-w-0 items-center">
          {readOnly ? null : (
            <XlsxSelectionStats
              session={session}
              sheetId={sheetId}
              selection={selection}
              visibleRows={filter.visibleRows}
            />
          )}
          <div className="flex shrink-0 items-center">{renderZoomControl?.()}</div>
        </div>
      </div>
    </XlsxCanvasEditFrame>
  );
}
