/**
 * 图表导出：CSV（由 spec 生成，防公式注入）与 PNG（渲染器句柄出图）。
 * 选路径与写盘都走 `src/platform`，不直连 Tauri。
 */
import { requireAccountScopeToken } from "../../../platform/accountScope";
import { CMD } from "../../../platform/commands";
import { pickSaveFilePath } from "../../../platform/dialog";
import { invokeCmd } from "../../../platform/invoke";
import { logger } from "../../../platform/log";
import { base64OfDataUrl } from "../../media/viewer/pngEncode";
import { TABLE_CSV_BOM, TABLE_CSV_EXTENSION } from "../markdown-table/constants";
import { csvFileName } from "../markdown-table/tableExport";
import type { ChartRendererHandle } from "./chartRenderer";
import type { ChartSpec } from "./chartSpec";
import { chartSpecToTable, tableToCsv } from "./chartTable";
import { CHART_FILE_PREFIX, CHART_PNG_EXTENSION } from "./constants";

export function chartCsv(spec: ChartSpec): string {
  return TABLE_CSV_BOM + tableToCsv(chartSpecToTable(spec));
}

/** 返回是否已写出；用户取消或失败为 false。 */
export async function downloadChartCsv(spec: ChartSpec): Promise<boolean> {
  try {
    const path = await pickSaveFilePath({
      defaultPath: csvFileName(CHART_FILE_PREFIX, TABLE_CSV_EXTENSION),
      filters: [{ name: "CSV", extensions: [TABLE_CSV_EXTENSION] }],
    });
    if (!path) return false;
    await invokeCmd(CMD.FS_WRITE_TEXT, { path, content: chartCsv(spec) });
    return true;
  } catch (error) {
    logger.warn("[chart] 导出 CSV 失败", error);
    return false;
  }
}

export async function downloadChartPng(handle: ChartRendererHandle): Promise<boolean> {
  try {
    const fileName = csvFileName(CHART_FILE_PREFIX, CHART_PNG_EXTENSION);
    const destPath = await pickSaveFilePath({
      defaultPath: fileName,
      filters: [{ name: "PNG", extensions: [CHART_PNG_EXTENSION] }],
    });
    if (!destPath) return false;
    await invokeCmd(CMD.MEDIA_WRITE_IMAGE, {
      base64Png: base64OfDataUrl(handle.toPngDataUrl()),
      srcPath: null,
      destPath,
      threadId: null,
      fileName,
      scopeToken: requireAccountScopeToken(),
    });
    return true;
  } catch (error) {
    logger.warn("[chart] 导出 PNG 失败", error);
    return false;
  }
}
