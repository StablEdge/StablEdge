/**
 * 宿主（XlsxEditorBody 的 XlsxCanvasSheetView）挂批 3 工具用的一整包：工具栏、查找、右键菜单、拖表头、
 * 表标签增删改。编辑经批 2 的 editing.runOps，切表用宿主的 selectSheet（批 2 先提交再切），清单用批 1 的 sheetNav。
 * 只在可编辑入口（开发开关）出现；超过 4 万格的只读入口只给批 1 的纯切表标签条。
 * 标签条组件仍是批 1 的 ui/XlsxSheetTabs（宿主行数到 300 了，挂载行搬到这里）。
 */
import { useCallback } from "react";
import type { OfficeOp, XlsxSheetMeta } from "../../../generated/commands";
import type { XlsxOfficeOp } from "../data/editOps";
import type { XlsxEditing } from "../ui/xlsxEditContext";
import { XlsxSheetTabs } from "../ui/XlsxSheetTabs";
import { useXlsxTools, type XlsxToolsContext } from "./useXlsxTools";
import { XlsxSheetTools } from "./XlsxSheetTools";
import type { XlsxInsertExtras } from "./XlsxToolbar";
import { useXlsxSheetTabSlots } from "./XlsxSheetTabs";

export type XlsxHostToolsContext = Omit<XlsxToolsContext, "applyOps"> & {
  sheets: readonly XlsxSheetMeta[];
  selectSheet: (sheetId: string) => void;
  /** 批 4 插入图片按钮（useXlsxPolishGridProps 返回），放进工具栏「插入」组；不展开给 useXlsxTools。 */
  renderInsertExtras?: XlsxInsertExtras;
};

export function useXlsxHostTools(ctx: XlsxHostToolsContext, editing: XlsxEditing) {
  const { session, sheetId, readOnly, sheets, selectSheet, renderInsertExtras, ...rest } = ctx;
  const { runOps } = editing;
  // 批 3 只发 xlsx_* 的 op；失败时批 2 在编辑栏出提示，工具这边也会出（不支持的 op 说得更具体）。
  const applyOps = useCallback(
    (ops: OfficeOp[]) => runOps(ops as XlsxOfficeOp[]).then(() => undefined),
    [runOps],
  );
  // clipboard 由宿主传批 2 的 useXlsxClipboard（随 rest 展开）；没传时右键菜单里剪切 / 复制 / 粘贴置灰。
  const tools = useXlsxTools({
    ...rest,
    session,
    sheetId,
    readOnly,
    applyOps: readOnly ? undefined : applyOps,
  });
  const nav = { sheets, activeSheetId: sheetId, selectSheet };
  const tabSlots = useXlsxSheetTabSlots({ session, nav, toolbar: tools.toolbar });
  const tabs = (
    <XlsxSheetTabs
      sheets={sheets}
      activeSheetId={sheetId}
      onSelect={selectSheet}
      slots={readOnly ? undefined : tabSlots}
    />
  );
  if (readOnly) return { header: null, gridProps: undefined, layer: null, tabs };
  return {
    header: (
      <XlsxSheetTools
        tools={tools}
        sheets={sheets}
        onSelectSheet={selectSheet}
        renderInsertExtras={renderInsertExtras}
      />
    ),
    gridProps: tools.gridProps,
    layer: tools.renderToolsLayer(),
    tabs,
  };
}
