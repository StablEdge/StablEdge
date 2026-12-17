/**
 * 底栏左侧的工作表标签（设计 A.8「11-19 16:3x」，批 1）。隐藏 / 深度隐藏的表不出标签（照 Excel）。
 * 键盘：标签是一组按钮，Tab 进出；Ctrl+PageUp/PageDown 切表留给批 4 的快捷键表。
 *
 * 插口（A.8 11-20 17:3x，批 3 方案 A）：只读时不传 slots；可编辑时批 3 用 XlsxSheetTabParts 拼出 slots
 * （改名输入框替换标签、双击改名、右键菜单、末尾 ＋ / 菜单 / 确认框），标签条只此一份。
 */
import type { MouseEvent, ReactNode } from "react";
import { useTranslation } from "react-i18next";

import type { XlsxSheetMeta, XlsxSheetVisibility } from "../../../generated/commands";

const VISIBLE: XlsxSheetVisibility = "visible";

export function visibleSheets(sheets: readonly XlsxSheetMeta[]): XlsxSheetMeta[] {
  return sheets.filter((sheet) => sheet.visibility === VISIBLE);
}

export type XlsxSheetTabSlots = {
  /** 返回非 null 时用它替换这张标签（如改名输入框）。 */
  renderTab?(sheet: XlsxSheetMeta, active: boolean): ReactNode;
  onTabDoubleClick?(sheetId: string): void;
  onTabContextMenu?(sheetId: string, event: MouseEvent<HTMLButtonElement>): void;
  /** 额外标出的一张（如右键菜单开着的那张）。 */
  markedSheetId?: string | null;
  /** 标签后面的内容（＋ 按钮、菜单、确认框）。 */
  trailing?: ReactNode;
};

export function XlsxSheetTabs({
  sheets,
  activeSheetId,
  onSelect,
  slots,
}: {
  sheets: readonly XlsxSheetMeta[];
  activeSheetId: string;
  onSelect(sheetId: string): void;
  slots?: XlsxSheetTabSlots;
}) {
  const { t } = useTranslation("editor");
  return (
    <div
      role="tablist"
      aria-label={t("office.xlsxCanvas.sheetTabs")}
      className="flex min-w-0 items-center gap-1 overflow-x-auto"
    >
      {visibleSheets(sheets).map((sheet) => {
        const active = sheet.sheetId === activeSheetId;
        const replaced = slots?.renderTab?.(sheet, active);
        if (replaced != null) return <span key={sheet.sheetId}>{replaced}</span>;
        const marked = slots?.markedSheetId === sheet.sheetId;
        return (
          <button
            key={sheet.sheetId}
            type="button"
            role="tab"
            aria-selected={active}
            onClick={() => onSelect(sheet.sheetId)}
            onDoubleClick={
              slots?.onTabDoubleClick && (() => slots.onTabDoubleClick?.(sheet.sheetId))
            }
            onContextMenu={
              slots?.onTabContextMenu && ((event) => slots.onTabContextMenu?.(sheet.sheetId, event))
            }
            className={`shrink-0 rounded-md px-3 py-1 text-caption transition-colors ${
              active
                ? "bg-brand-100 text-brand-700"
                : "text-fg-secondary hover:bg-surface-hover hover:text-fg"
            } ${marked ? "ring-[1.5px] ring-brand-300" : ""}`}
          >
            {sheet.name}
          </button>
        );
      })}
      {slots?.trailing}
    </div>
  );
}
