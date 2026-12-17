/**
 * 开关关着时选新旧编辑器（设计 A.6，批 1，用户 11-18 定）：先开 Canvas 会话（只建行索引，很快），
 * 逐张表取 layout 累加已用范围 rowCount × colCount，超过 XLSX_CANVAS_READONLY_MIN_CELLS 就用 Canvas 只读，
 * 否则用旧编辑器（调用方卸掉会话组件，会话随之关闭）。探测出错一律回旧编辑器，不挡用户打开文件。
 */
import { useEffect, useState } from "react";

import { logger } from "../../../platform/log";
import { XLSX_CANVAS_READONLY_MIN_CELLS } from "../constants";
import type { XlsxSessionHandle } from "./xlsxSessionClient";

export type XlsxEditorChoice = "probe" | "canvas" | "legacy";

async function exceedsThreshold(handle: XlsxSessionHandle): Promise<boolean> {
  let cells = 0;
  for (const sheet of handle.open.sheets) {
    const layout = await handle.layout(sheet.sheetId);
    cells += layout.rowCount * layout.colCount;
    if (cells > XLSX_CANVAS_READONLY_MIN_CELLS) return true;
  }
  return false;
}

export function useXlsxCanvasChoice(
  handle: XlsxSessionHandle | null,
  openError: string | null,
): XlsxEditorChoice {
  const [choice, setChoice] = useState<XlsxEditorChoice>("probe");

  useEffect(() => {
    if (openError) {
      logger.warn(`Excel Canvas 探测失败，用旧编辑器: ${openError}`);
      setChoice("legacy");
      return undefined;
    }
    if (!handle) {
      setChoice("probe");
      return undefined;
    }
    let alive = true;
    exceedsThreshold(handle)
      .then((large) => {
        if (alive) setChoice(large ? "canvas" : "legacy");
      })
      .catch((error: unknown) => {
        logger.warn(
          `Excel Canvas 探测失败，用旧编辑器: ${error instanceof Error ? error.message : String(error)}`,
        );
        if (alive) setChoice("legacy");
      });
    return () => {
      alive = false;
    };
  }, [handle, openError]);

  return choice;
}
