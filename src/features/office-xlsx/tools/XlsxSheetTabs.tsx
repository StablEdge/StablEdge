/**
 * 批 3 接到批 1 标签条（ui/XlsxSheetTabs）上的插口（稿 7、8、10）：
 * 双击改名、右键菜单（新建 / 重命名 / 删除…）、末尾 ＋、删除确认。不可编辑时不给插口，就是纯切表。
 * 不做拖动排序、复制、隐藏（Q474）。
 */
import { useCallback, useState } from "react";
import type { OfficeOp } from "../../../generated/commands";
import type { XlsxSheetNav } from "../data/useXlsxSheets";
import type { XlsxSessionHandle } from "../data/xlsxSessionClient";
import type { XlsxSheetTabSlots } from "../ui/XlsxSheetTabs";
import { useXlsxSheetActions } from "./useXlsxSheetActions";
import { XlsxConfirmDialog } from "./XlsxConfirmDialog";
import {
  XlsxSheetAddButton,
  XlsxSheetRenameInput,
  XlsxSheetTabMenu,
  type XlsxSheetMenuState,
} from "./XlsxSheetTabParts";

/**
 * 表清单和切表用批 1 的 useXlsxSheets（nav）；改完表结构后补一次 refreshSheets
 * （批 2 的编辑回包 sheetsChanged 也会刷，重复刷没有副作用）。
 */
export function useXlsxSheetTabSlots({
  session,
  nav,
  toolbar,
}: {
  session: XlsxSessionHandle;
  nav: XlsxSheetNav;
  toolbar: { editable: boolean; sendOps: (ops: OfficeOp[]) => Promise<boolean> };
}): XlsxSheetTabSlots | undefined {
  const { sendOps } = toolbar;
  const sendAndRefresh = useCallback(
    (ops: OfficeOp[]) =>
      sendOps(ops).then((ok) => {
        if (ok) void session.refreshSheets().catch(() => undefined);
        return ok;
      }),
    [sendOps, session],
  );
  const actions = useXlsxSheetActions({
    session,
    sheets: nav.sheets,
    activeSheetId: nav.activeSheetId,
    onSelect: nav.selectSheet,
    editable: toolbar.editable,
    sendOps: sendAndRefresh,
  });
  const [menu, setMenu] = useState<XlsxSheetMenuState | null>(null);
  if (!toolbar.editable) return undefined;
  return {
    onTabDoubleClick: actions.startRename,
    onTabContextMenu: (sheetId, event) => {
      event.preventDefault();
      setMenu({ x: event.clientX, y: event.clientY, sheetId });
    },
    renderTab: (sheet) =>
      actions.renaming === sheet.sheetId ? (
        <XlsxSheetRenameInput sheetId={sheet.sheetId} initial={sheet.name} actions={actions} />
      ) : null,
    markedSheetId: menu?.sheetId ?? null,
    trailing: (
      <>
        <XlsxSheetAddButton actions={actions} />
        <XlsxSheetTabMenu menu={menu} actions={actions} onClose={() => setMenu(null)} />
        <XlsxConfirmDialog state={actions.confirm} onClose={actions.closeConfirm} />
      </>
    ),
  };
}
