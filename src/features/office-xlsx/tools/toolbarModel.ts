/**
 * 样式工具栏（稿 1、6、9）的纯函数：按钮状态（按活动块取样，样式都一样才高亮 / 显示，否则留空）、数字格式、下拉菜单。
 */
import type {
  XlsxBorderPreset,
  XlsxCellStyle,
  XlsxDefaultFont,
  XlsxRange,
} from "../../../generated/commands";
import type { XlsxCellPos } from "../interaction/selectionTypes";
import { deleteItem, freezePanesLabel, insertItem, item, sortItem } from "./contextMenuModel";
import { colSpanOf, rowSpanOf, type XlsxFreezeChoice } from "./toolOps";
import {
  XLSX_MENU_DIVIDER,
  type XlsxMenuEntry,
  type XlsxMenuItem,
  type XlsxToolIcon,
} from "./toolTypes";

/** 编辑区窄于这个宽度时，排序 / 冻结 / 插入 / 删除收进「更多」（Q470）。 */
export const XLSX_TOOLBAR_NARROW_PX = 900;
/** 算按钮状态时活动块里最多看这么多格（只看已加载的块）。 */
export const XLSX_TOOLBAR_SAMPLE_CELLS = 400;

export type XlsxToolbarStyle = {
  bold: boolean;
  italic: boolean;
  underline: boolean;
  strike: boolean;
  /** null = 选区里不一致。 */
  fontName: string | null;
  fontSize: number | null;
  hAlign: string | null;
  wrap: boolean;
  /** "" = 常规；null = 不一致。 */
  numFmt: string | null;
};

function same<T>(values: readonly T[]): T | null {
  const first = values[0];
  if (first === undefined) return null;
  return values.every((v) => v === first) ? first : null;
}

function normalizeFmt(code: string | null | undefined): string {
  return !code || code === "General" ? "" : code;
}

export function toolbarStyleOf(
  styles: readonly XlsxCellStyle[],
  defaults: XlsxDefaultFont,
): XlsxToolbarStyle {
  const all = (pick: (s: XlsxCellStyle) => boolean | null) =>
    styles.length > 0 && styles.every((s) => pick(s) === true);
  return {
    bold: all((s) => s.bold),
    italic: all((s) => s.italic),
    underline: all((s) => s.underline),
    strike: all((s) => s.strike),
    fontName: same(styles.map((s) => s.fontFamily ?? defaults.family)),
    fontSize: same(styles.map((s) => s.fontSize ?? defaults.sizePt)),
    hAlign: same(styles.map((s) => s.horizontalAlign ?? "general")),
    wrap: all((s) => s.wrapText),
    numFmt: same(styles.map((s) => normalizeFmt(s.numberFormat))),
  };
}

/** 活动块里要取样的格子（从左上角按行走，最多 limit 个，活动格排第一）。 */
export function sampleCells(range: XlsxRange, active: XlsxCellPos, limit: number): XlsxCellPos[] {
  const out: XlsxCellPos[] = [active];
  for (let row = range.r0; row <= range.r1 && out.length < limit; row += 1) {
    for (let col = range.c0; col <= range.c1 && out.length < limit; col += 1) {
      if (row !== active.row || col !== active.col) out.push({ row, col });
    }
  }
  return out;
}

export function rangesCellCount(ranges: readonly XlsxRange[]): number {
  return ranges.reduce((sum, r) => sum + (r.r1 - r.r0 + 1) * (r.c1 - r.c0 + 1), 0);
}

// ---- 数字格式（稿 1-4） ----

export const XLSX_NUM_FMT_IDS = [
  "general",
  "number",
  "currency",
  "accounting",
  "date",
  "time",
  "percent",
  "text",
] as const;
export type XlsxNumFmtId = (typeof XLSX_NUM_FMT_IDS)[number];

/** 和语言无关的格式代码；货币、会计、日期随语言（见 localeNumFmt）。 */
const FIXED_NUM_FMT: Partial<Record<XlsxNumFmtId, string>> = {
  general: "General",
  number: "0.00",
  time: "h:mm:ss",
  percent: "0.00%",
  text: "@",
};
export const XLSX_PERCENT_FMT = "0%";
export const XLSX_THOUSANDS_FMT = "#,##0";
type LocaleNumFmtId = "currency" | "accounting" | "date";
/**
 * 随语言变的 Excel 格式代码（技术值，不进 i18n：会计格式的括号天然不成对）。
 * 简体中文照中文版 Excel 用 ¥ 和年/月/日，其余语言照英文版 Excel。
 */
const NUM_FMT_ZH_CN: Record<LocaleNumFmtId, string> = {
  currency: "¥#,##0.00",
  accounting: '_ ¥* #,##0.00_ ;_ ¥* -#,##0.00_ ;_ ¥* "-"??_ ;_ @_ ',
  date: "yyyy/m/d",
};
const NUM_FMT_DEFAULT: Record<LocaleNumFmtId, string> = {
  currency: "$#,##0.00",
  accounting: '_($* #,##0.00_);_($* (#,##0.00);_($* "-"??_);_(@_)',
  date: "m/d/yyyy",
};

/** 界面语言 → numFmtCode / numFmtIdOf 用的 localized。 */
export function localeNumFmt(language: string): (id: XlsxNumFmtId) => string {
  const table = language === "zh-CN" ? NUM_FMT_ZH_CN : NUM_FMT_DEFAULT;
  return (id) => table[id as LocaleNumFmtId] ?? "";
}

export function numFmtCode(id: XlsxNumFmtId, localized: (id: XlsxNumFmtId) => string): string {
  return FIXED_NUM_FMT[id] ?? localized(id);
}

/** 当前格式对应哪个预设；不是预设返回 null（下拉显示格式代码本身）。 */
export function numFmtIdOf(
  code: string,
  localized: (id: XlsxNumFmtId) => string,
): XlsxNumFmtId | null {
  const target = normalizeFmt(code);
  return XLSX_NUM_FMT_IDS.find((id) => normalizeFmt(numFmtCode(id, localized)) === target) ?? null;
}

// ---- 下拉菜单 ----

const T = "office.xlsxTools.toolbar.";

const BORDER_ICONS: Record<XlsxBorderPreset, XlsxToolIcon> = {
  all: "borderAll",
  outside: "borderOutside",
  top: "borderTop",
  bottom: "borderBottom",
  left: "borderLeft",
  right: "borderRight",
  none: "borderNone",
};

export function borderMenu(): XlsxMenuEntry[] {
  const preset = (p: XlsxBorderPreset) =>
    item(
      `border-${p}`,
      BORDER_ICONS[p],
      { key: `${T}borders.${p}` },
      {
        action: { type: "style", patch: { border: p } },
      },
    );
  return [
    preset("all"),
    preset("outside"),
    XLSX_MENU_DIVIDER,
    preset("top"),
    preset("bottom"),
    preset("left"),
    preset("right"),
    XLSX_MENU_DIVIDER,
    preset("none"),
  ];
}

export function sortMenu(): XlsxMenuEntry[] {
  return sortItem().children ?? [];
}

export function freezeMenu(active: XlsxCellPos, current: XlsxFreezeChoice): XlsxMenuEntry[] {
  const choice = (
    id: XlsxFreezeChoice,
    icon: XlsxToolIcon,
    label: XlsxMenuItem["label"],
    disabled = false,
  ) =>
    item(`freeze-${id}`, icon, label, {
      checked: current === id,
      disabled,
      action: { type: "freeze", choice: id },
    });
  return [
    choice("panes", "freeze", freezePanesLabel(active), active.row === 0 && active.col === 0),
    choice("firstRow", "freezeRow", { key: `${T}freezeFirstRow` }),
    choice("firstCol", "freezeCol", { key: `${T}freezeFirstCol` }),
    XLSX_MENU_DIVIDER,
    item(
      "freeze-none",
      "unfreeze",
      { key: `${T}unfreeze` },
      {
        disabled: current === "none",
        action: { type: "freeze", choice: "none" },
      },
    ),
  ];
}

export function insertMenu(range: XlsxRange): XlsxMenuEntry[] {
  return [insertItem("row", rowSpanOf(range)), insertItem("col", colSpanOf(range))];
}

export function deleteMenu(range: XlsxRange): XlsxMenuEntry[] {
  return [deleteItem("row", rowSpanOf(range)), deleteItem("col", colSpanOf(range))];
}

/** 窄屏「⋯ 更多」：四组各成一个二级菜单。 */
export function moreMenu(
  range: XlsxRange,
  active: XlsxCellPos,
  freeze: XlsxFreezeChoice,
): XlsxMenuEntry[] {
  const group = (id: string, icon: XlsxToolIcon, children: XlsxMenuEntry[]) =>
    item(`more-${id}`, icon, { key: `${T}${id}` }, { children });
  return [
    group("sort", "sortAsc", sortMenu()),
    group("freeze", "freeze", freezeMenu(active, freeze)),
    group("insert", "insertRow", insertMenu(range)),
    group("delete", "deleteRow", deleteMenu(range)),
  ];
}

// ---- 调色板（稿 1-3） ----

export const XLSX_THEME_COLORS = [
  "FFFFFF",
  "000000",
  "E7E6E6",
  "44546A",
  "4472C4",
  "ED7D31",
  "A5A5A5",
  "FFC000",
  "5B9BD5",
  "70AD47",
] as const;
export const XLSX_STANDARD_COLORS = [
  "C00000",
  "FF0000",
  "FFC000",
  "FFFF00",
  "92D050",
  "00B050",
  "00B0F0",
  "0070C0",
  "002060",
  "7030A0",
] as const;
export const XLSX_RECENT_COLORS_MAX = 8;

function mix(hex: string, f: number, to: number): string {
  const n = parseInt(hex, 16);
  return [n >> 16, (n >> 8) & 255, n & 255]
    .map((v) =>
      Math.round(v + (to - v) * f)
        .toString(16)
        .padStart(2, "0"),
    )
    .join("")
    .toUpperCase();
}

/** 主题色下面的 5 个深浅（同 Excel：浅色往暗调、深色往亮调、中间色上浅下深）。 */
export function themeShades(hex: string): string[] {
  const n = parseInt(hex, 16);
  const lum = ((n >> 16) + ((n >> 8) & 255) + (n & 255)) / 3;
  if (lum > 225) return [0.05, 0.15, 0.25, 0.35, 0.5].map((f) => mix(hex, f, 0));
  if (lum < 30) return [0.5, 0.35, 0.25, 0.15, 0.05].map((f) => mix(hex, f, 255));
  return [
    mix(hex, 0.8, 255),
    mix(hex, 0.6, 255),
    mix(hex, 0.4, 255),
    mix(hex, 0.25, 0),
    mix(hex, 0.5, 0),
  ];
}

/** "#aabbcc" / "aabbcc" → "AABBCC"；不合法返回 null。 */
export function normalizeHex(value: string): string | null {
  const hex = value.trim().replace(/^#/, "").toUpperCase();
  return /^[0-9A-F]{6}$/.test(hex) ? hex : null;
}

export function pushRecentColor(list: readonly string[], hex: string): string[] {
  return [hex, ...list.filter((c) => c !== hex)].slice(0, XLSX_RECENT_COLORS_MAX);
}
