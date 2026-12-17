/**
 * 会话 edit 回包落到句柄上的后续（XlsxSessionEdit 的 onResult，批 2）：
 * - newStyles：追加到 open.styles（句柄的 styleOf 直接按下标读它）。from 小于现有长度时覆盖尾部
 *   （重开后重放，worker 按新会话重新编号）；from 大于现有长度说明中间漏了，不追加，等重开补齐。
 * - layoutChanged：句柄 invalidateLayouts，网格重取当前表布局（块缓存已由 XlsxSessionEdit 整表作废）。
 * - sheetsChanged：句柄 refreshSheets，标签条和查找跟着刷新；失败只记日志，下一次回包或重开会再取。
 */
import type { XlsxCellStyle, XlsxEditResult, XlsxNewStyles } from "../../../generated/commands";
import { logger } from "../../../platform/log";
import type { XlsxSessionHandle } from "./xlsxSessionClient";

type EffectTarget = Pick<XlsxSessionHandle, "open" | "invalidateLayouts" | "refreshSheets">;

/** 返回是否追加了。 */
export function appendNewStyles(styles: XlsxCellStyle[], added: XlsxNewStyles | null): boolean {
  if (!added || added.items.length === 0 || added.from > styles.length) return false;
  styles.splice(added.from, styles.length - added.from, ...added.items);
  return true;
}

export function applyEditResult(session: EffectTarget, result: XlsxEditResult): void {
  appendNewStyles(session.open.styles, result.newStyles);
  if (result.layoutChanged.length > 0) session.invalidateLayouts(result.layoutChanged);
  if (result.sheetsChanged) {
    session.refreshSheets().catch((error: unknown) => {
      logger.warn(
        `Excel 表清单刷新失败: ${error instanceof Error ? error.message : String(error)}`,
      );
    });
  }
}
