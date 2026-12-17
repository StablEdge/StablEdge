/**
 * 宿主的切表状态（批 1，A.8 11-20 17:3x）：跟着句柄的表清单走（refreshSheets / 会话重开都会更新），
 * 当前表被删或重开后不在了就落到第一张可见表。批 3 的标签动作、查找跨表都用这里给的 sheets / selectSheet。
 */
import { useCallback, useEffect, useState } from "react";

import type { XlsxSheetMeta, XlsxSheetVisibility } from "../../../generated/commands";
import type { XlsxSessionHandle } from "./xlsxSessionClient";

const VISIBLE: XlsxSheetVisibility = "visible";

/** 第一张可见表；都不可见就第一张；空清单给 ""。 */
export function firstSheetId(sheets: readonly XlsxSheetMeta[]): string {
  return (sheets.find((sheet) => sheet.visibility === VISIBLE) ?? sheets[0])?.sheetId ?? "";
}

export type XlsxSheetNav = {
  sheets: readonly XlsxSheetMeta[];
  /** 一定在 sheets 里（或清单为空时为 ""）。 */
  activeSheetId: string;
  selectSheet(sheetId: string): void;
};

export function useXlsxSheets(session: XlsxSessionHandle): XlsxSheetNav {
  const [sheets, setSheets] = useState<readonly XlsxSheetMeta[]>(() => session.open.sheets);
  const [picked, setPicked] = useState(() => firstSheetId(session.open.sheets));

  useEffect(() => {
    setSheets(session.open.sheets);
    const offSheets = session.onSheetsChange(setSheets);
    const offReopen = session.onReopen((open) => setSheets(open.sheets));
    return () => {
      offSheets();
      offReopen();
    };
  }, [session]);

  const selectSheet = useCallback((sheetId: string) => setPicked(sheetId), []);
  const activeSheetId = sheets.some((sheet) => sheet.sheetId === picked)
    ? picked
    : firstSheetId(sheets);
  return { sheets, activeSheetId, selectSheet };
}
