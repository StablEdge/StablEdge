/**
 * 批 3 挂在网格和底栏之间的浮层：右键菜单、行高列宽浮层、确认框、自定义排序、提示。
 * 状态都在 useXlsxTools 里，本组件只负责画。
 */
import type { XlsxSortKeyChoice } from "./toolOps";
import type { XlsxToolAction } from "./toolTypes";
import { XlsxConfirmDialog, type XlsxConfirmState } from "./XlsxConfirmDialog";
import { XlsxContextMenu, type XlsxContextMenuState } from "./XlsxContextMenu";
import { XlsxSizePopover, type XlsxSizeEditorState } from "./XlsxSizePopover";
import { XlsxSortDialog, type XlsxSortDialogState } from "./XlsxSortDialog";
import { XlsxToolsNotice, type XlsxToolsNoticeState } from "./XlsxToolsNotice";

export type XlsxToolsLayerState = {
  menu: XlsxContextMenuState | null;
  sizeEditor: XlsxSizeEditorState | null;
  confirm: XlsxConfirmState | null;
  sortDialog: XlsxSortDialogState | null;
  notice: XlsxToolsNoticeState | null;
};

export const XLSX_TOOLS_LAYER_EMPTY: XlsxToolsLayerState = {
  menu: null,
  sizeEditor: null,
  confirm: null,
  sortDialog: null,
  notice: null,
};

export function XlsxToolsLayer({
  state,
  close,
  onMenuAction,
  onSizeSubmit,
  onSortSubmit,
  headerText,
}: {
  state: XlsxToolsLayerState;
  close: (part: keyof XlsxToolsLayerState) => void;
  onMenuAction: (action: XlsxToolAction) => void;
  onSizeSubmit: (state: XlsxSizeEditorState, value: number) => void;
  onSortSubmit: (state: XlsxSortDialogState, keys: XlsxSortKeyChoice[], hasHeader: boolean) => void;
  headerText: (row: number, col: number) => string;
}) {
  const sortRow = state.sortDialog?.range.r0 ?? 0;
  return (
    <>
      <XlsxContextMenu menu={state.menu} onClose={() => close("menu")} onRun={onMenuAction} />
      <XlsxSizePopover
        state={state.sizeEditor}
        onClose={() => close("sizeEditor")}
        onSubmit={onSizeSubmit}
      />
      <XlsxConfirmDialog state={state.confirm} onClose={() => close("confirm")} />
      <XlsxSortDialog
        state={state.sortDialog}
        headerText={(col) => headerText(sortRow, col)}
        onClose={() => close("sortDialog")}
        onSubmit={onSortSubmit}
      />
      <XlsxToolsNotice notice={state.notice} onDismiss={() => close("notice")} />
    </>
  );
}
