/**
 * 菜单 / 工具栏文案：把 XlsxMenuLabel 里的行列范围按语言拼好再交给 i18n。
 * 行是 1 基数字、列是字母；一行（列）只写一个，多行写「5～8」「C～E」（分隔符走 i18n）。
 */
import { useCallback } from "react";
import { useTranslation } from "react-i18next";
import { columnLabel } from "../model/xlsxModel";
import type { XlsxMenuLabel } from "./contextMenuModel";
import type { XlsxIndexSpan } from "./toolOps";

export function spanText(axis: "row" | "col", span: XlsxIndexSpan, rangeSep: string): string {
  const name = (i: number) => (axis === "row" ? String(i + 1) : columnLabel(i));
  return span.from === span.to ? name(span.from) : `${name(span.from)}${rangeSep}${name(span.to)}`;
}

export function useMenuLabel(): (label: XlsxMenuLabel) => string {
  const { t } = useTranslation("editor");
  return useCallback(
    (label: XlsxMenuLabel) => {
      const sep = t("office.xlsxTools.rangeSep");
      const params: Record<string, string | number> = { ...label.params };
      if (label.rows) params.rows = spanText("row", label.rows, sep);
      if (label.cols) params.cols = spanText("col", label.cols, sep);
      return t(label.key, params);
    },
    [t],
  );
}
