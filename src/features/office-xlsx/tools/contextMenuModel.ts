/**
 * 右键菜单的内容（稿 3、4）：按点在哪（格子 / 行号 / 列头）和选区算出菜单项，纯函数。
 * 文案只给 i18n 键和参数；行列范围由组件按语言拼成「5～8」「C～E」。
 * 快捷键提示按平台拼：Windows `Ctrl+C` / `Delete`（不变），macOS `⌘C` / `⌦`（清除内容认的是向前删除 Delete 键，
 * ⌫ 是清空后开始输入，见 interaction/editKeys）。
 */
import type { XlsxSpan } from "../../../generated/commands";
import { formatShortcutCombo } from "../../../i18n/modKey";
import { editShortcut } from "../../../shared/ui/editMenu/constants";
import type { XlsxCellPos } from "../interaction/selectionTypes";
import { colSpanOf, rowSpanOf, spanCount, type XlsxIndexSpan } from "./toolOps";
import {
  XLSX_MENU_DIVIDER,
  type XlsxMenuContext,
  type XlsxMenuEntry,
  type XlsxMenuItem,
  type XlsxMenuLabel,
  type XlsxToolAxis,
  type XlsxToolIcon,
} from "./toolTypes";

export * from "./toolTypes";

const K = "office.xlsxTools.menu.";
/** 剪贴板项的键位（主修饰键 + 字母，editKeymap 认 Ctrl / ⌘）。 */
const CLIPBOARD_KEY = { copy: "C", cut: "X", paste: "V" } as const;

export function item(
  id: string,
  icon: XlsxToolIcon | null,
  label: XlsxMenuLabel,
  extra: Partial<XlsxMenuItem> = {},
): XlsxMenuItem {
  return { id, icon, label, ...extra };
}

function clipboardItems(ctx: XlsxMenuContext): XlsxMenuEntry[] {
  const copy = item(
    "copy",
    "copy",
    { key: `${K}copy` },
    {
      shortcut: editShortcut(CLIPBOARD_KEY.copy),
      action: { type: "clipboard", command: "copy" },
    },
  );
  if (ctx.readOnly) return [copy];
  return [
    item(
      "cut",
      "cut",
      { key: `${K}cut` },
      {
        shortcut: editShortcut(CLIPBOARD_KEY.cut),
        action: { type: "clipboard", command: "cut" },
      },
    ),
    copy,
    item(
      "paste",
      "paste",
      { key: `${K}paste` },
      {
        shortcut: editShortcut(CLIPBOARD_KEY.paste),
        action: { type: "clipboard", command: "paste" },
      },
    ),
  ];
}

function pasteSpecial(ctx: XlsxMenuContext): XlsxMenuItem {
  return item(
    "pasteSpecial",
    "pasteSpecial",
    { key: `${K}pasteSpecial` },
    {
      children: [
        item(
          "pasteValues",
          null,
          { key: `${K}pasteValues` },
          {
            action: { type: "clipboard", command: "pasteValues" },
          },
        ),
        item(
          "pasteFormats",
          null,
          { key: `${K}pasteFormats` },
          {
            disabled: !ctx.hasCopySource,
            action: { type: "pasteFormats" },
          },
        ),
      ],
    },
  );
}

export function insertItem(axis: XlsxToolAxis, span: XlsxIndexSpan): XlsxMenuItem {
  return axis === "row"
    ? item(
        "insertRows",
        "insertRow",
        {
          key: `${K}insertRowsAbove`,
          params: { count: spanCount(span) },
        },
        { action: { type: "insert", axis, span } },
      )
    : item(
        "insertCols",
        "insertCol",
        {
          key: `${K}insertColsLeft`,
          params: { count: spanCount(span) },
        },
        { action: { type: "insert", axis, span } },
      );
}

export function deleteItem(axis: XlsxToolAxis, span: XlsxIndexSpan): XlsxMenuItem {
  return axis === "row"
    ? item(
        "deleteRows",
        "deleteRow",
        { key: `${K}deleteRows`, rows: span },
        {
          action: { type: "delete", axis, span },
        },
      )
    : item(
        "deleteCols",
        "deleteCol",
        { key: `${K}deleteCols`, cols: span },
        {
          action: { type: "delete", axis, span },
        },
      );
}

const clearItem = (): XlsxMenuItem =>
  item(
    "clear",
    "clear",
    { key: `${K}clearContents` },
    {
      shortcut: formatShortcutCombo({ key: "Delete" }),
      action: { type: "clearContents" },
    },
  );

/** 冻结窗格以活动格为界：冻结它上面的行和左边的列；活动格在 A1 时没有可冻结的。 */
export function freezePanesLabel(active: XlsxCellPos): XlsxMenuLabel {
  const rows = active.row > 0 ? { from: 0, to: active.row - 1 } : undefined;
  const cols = active.col > 0 ? { from: 0, to: active.col - 1 } : undefined;
  const key =
    rows && cols
      ? "freezePanesRowsCols"
      : rows
        ? "freezePanesRows"
        : cols
          ? "freezePanesCols"
          : "freezePanes";
  return { key: `${K}${key}`, rows, cols };
}

export function freezeItem(active: XlsxCellPos): XlsxMenuItem {
  return item("freezePanes", "freeze", freezePanesLabel(active), {
    disabled: active.row === 0 && active.col === 0,
    action: { type: "freeze", choice: "panes" },
  });
}

export function sortItem(): XlsxMenuItem {
  return item(
    "sort",
    "sortAsc",
    { key: `${K}sort` },
    {
      children: [
        item(
          "sortAsc",
          "sortAsc",
          { key: `${K}sortAsc` },
          { action: { type: "sort", descending: false } },
        ),
        item(
          "sortDesc",
          "sortDesc",
          { key: `${K}sortDesc` },
          { action: { type: "sort", descending: true } },
        ),
        item(
          "sortCustom",
          "sortCustom",
          { key: `${K}sortCustom` },
          { action: { type: "customSort" } },
        ),
      ],
    },
  );
}

function spansIntersect(spans: readonly XlsxSpan[], span: XlsxIndexSpan): boolean {
  return spans.some((s) => s.start <= span.to && s.end >= span.from);
}

function headerItems(ctx: XlsxMenuContext, axis: XlsxToolAxis): XlsxMenuEntry[] {
  const span = axis === "row" ? rowSpanOf(ctx.range) : colSpanOf(ctx.range);
  const hidden = axis === "row" ? ctx.hiddenRows : ctx.hiddenCols;
  return [
    ...clipboardItems(ctx),
    XLSX_MENU_DIVIDER,
    insertItem(axis, span),
    deleteItem(axis, span),
    clearItem(),
    XLSX_MENU_DIVIDER,
    axis === "row"
      ? item(
          "rowHeight",
          "height",
          { key: `${K}rowHeight` },
          { action: { type: "sizeEditor", axis, span } },
        )
      : item(
          "colWidth",
          "width",
          { key: `${K}colWidth` },
          { action: { type: "sizeEditor", axis, span } },
        ),
    item("hide", "hide", { key: `${K}hide` }, { action: { type: "hide", axis, span } }),
    item(
      "unhide",
      "unhide",
      { key: `${K}unhide` },
      {
        disabled: !spansIntersect(hidden, span),
        action: { type: "unhide", axis, span },
      },
    ),
  ];
}

function cellItems(ctx: XlsxMenuContext): XlsxMenuEntry[] {
  const rows = rowSpanOf(ctx.range);
  const cols = colSpanOf(ctx.range);
  return [
    ...clipboardItems(ctx),
    pasteSpecial(ctx),
    XLSX_MENU_DIVIDER,
    item(
      "insert",
      "insertRow",
      { key: `${K}insert` },
      {
        children: [insertItem("row", rows), insertItem("col", cols)],
      },
    ),
    item(
      "delete",
      "deleteRow",
      { key: `${K}delete` },
      {
        children: [deleteItem("row", rows), deleteItem("col", cols)],
      },
    ),
    clearItem(),
    XLSX_MENU_DIVIDER,
    sortItem(),
    freezeItem(ctx.active),
  ];
}

export function buildXlsxMenu(ctx: XlsxMenuContext): XlsxMenuEntry[] {
  if (ctx.readOnly) return clipboardItems(ctx);
  if (ctx.target === "rowHeader") return headerItems(ctx, "row");
  if (ctx.target === "colHeader") return headerItems(ctx, "col");
  return cellItems(ctx);
}
