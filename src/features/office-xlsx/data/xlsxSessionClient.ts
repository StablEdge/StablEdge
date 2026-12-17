/**
 * Excel Canvas 会话客户端（设计附录 A.2，批 1）。
 * 批 2 的 `edit(ops)` 在自己的 `data/xlsxSessionEdit.ts` 里实现，接收 XlsxSessionHandle，不改本文件。
 *
 * 骨架：命令薄封装可用（worker 侧在可运行版前返回 OFFICE_XLSX_NOT_IMPLEMENTED），句柄实现随可运行版（11-25）提交。
 */
import type {
  XlsxBlockKey,
  XlsxCellStyle,
  XlsxQuery,
  XlsxQueryResult,
  XlsxReadBlocksResult,
  XlsxSessionOpenResult,
  XlsxSheetLayout,
  XlsxSheetMeta,
} from "../../../generated/commands";
import { CMD } from "../../../platform/commands";
import { invokeCmd } from "../../../platform/invoke";
import type { XlsxBlockCache } from "./blockCacheTypes";

export interface XlsxSessionHandle {
  readonly sessionId: string;
  readonly path: string;
  readonly fileHash: string;
  /** worker 确认过的最新 rev。 */
  readonly rev: number;
  readonly open: XlsxSessionOpenResult;
  readonly blockCache: XlsxBlockCache;
  /** 样式号 → 样式（含批 2 经 newStyles 追加的）。 */
  styleOf(styleId: number): XlsxCellStyle;
  layout(sheetId: string): Promise<XlsxSheetLayout>;
  query(query: XlsxQuery): Promise<XlsxQueryResult>;
  /** 会话重开（SESSION_GONE 自动重开、原地换底稿）后通知；批 2 据此重放草稿日志。返回取消订阅。 */
  onReopen(listener: (open: XlsxSessionOpenResult) => void): () => void;
  /**
   * 强制重开（A.8 11-20 17:3x / 17:5x）。带会话号调 xlsx.session.open：worker 里这个会话还在就原地换底稿
   * （批 2 保存后用，id 不变、拿到新文件指纹），不在了（SESSION_GONE）就按路径新开。
   * goneSessionId 默认当前会话；传失败请求用的会话号时，已被别的请求重开过就不再重开。并发调用共用一次。
   * 清块缓存和布局缓存后通知 onReopen，返回的和通知里的是同一个打开结果对象（批 2 按对象去重）。句柄已关时拒绝。
   */
  reopen(goneSessionId?: string): Promise<XlsxSessionOpenResult>;
  /** 编辑回包 layoutChanged 里的表：丢掉布局缓存并通知（网格重取布局）。批 2 在 onResult 里调。 */
  invalidateLayouts(sheetIds: readonly string[]): void;
  /** 布局失效时通知；返回取消订阅。 */
  onLayoutInvalidate(listener: (sheetIds: readonly string[]) => void): () => void;
  /**
   * 重新取表清单（query kind "sheets"），更新 `open.sheets` 并通知 onSheetsChange。
   * 批 2 在编辑回包 sheetsChanged 为 true 时调（新建 / 改名 / 删表 / 撤销这些操作）。
   */
  refreshSheets(): Promise<readonly XlsxSheetMeta[]>;
  /** 表清单变了（refreshSheets）后通知；重开走 onReopen。返回取消订阅。 */
  onSheetsChange(listener: (sheets: readonly XlsxSheetMeta[]) => void): () => void;
  close(): Promise<void>;
}

export function xlsxSessionOpen(path: string, sessionId?: string): Promise<XlsxSessionOpenResult> {
  return invokeCmd(CMD.OFFICE_XLSX_OPEN, { request: { path, sessionId } });
}

export function xlsxSessionLayout(sessionId: string, sheetId: string): Promise<XlsxSheetLayout> {
  return invokeCmd(CMD.OFFICE_XLSX_LAYOUT, { request: { sessionId, sheetId } });
}

export function xlsxSessionReadBlocks(
  sessionId: string,
  blocks: XlsxBlockKey[],
): Promise<XlsxReadBlocksResult> {
  return invokeCmd(CMD.OFFICE_XLSX_READ_BLOCKS, { request: { sessionId, blocks } });
}

export function xlsxSessionQuery(sessionId: string, query: XlsxQuery): Promise<XlsxQueryResult> {
  return invokeCmd(CMD.OFFICE_XLSX_QUERY, { request: { sessionId, query } });
}

export function xlsxSessionClose(sessionId: string): Promise<void> {
  return invokeCmd(CMD.OFFICE_XLSX_CLOSE, { request: { sessionId } });
}
