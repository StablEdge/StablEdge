/**
 * XlsxSessionHandle 的实现（设计附录 A.2）：包住命令、块缓存和布局缓存。
 * 会话丢了（OFFICE_XLSX_SESSION_GONE：worker 重启、空闲被关）时自动按路径重开一次，清块缓存和布局缓存、
 * 通知 onReopen（批 2 重放草稿日志），再重试原请求；并发的请求共用同一次重开。
 * 批 2 自己的编辑命令经 reopen(goneSessionId) 走同一条路；表清单经 refreshSheets 刷新。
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
import { ERROR_CODE } from "../../../platform/errorCodes";
import { isErrorCode } from "../../../platform/invoke";
import { XlsxBlockCacheImpl } from "./blockCache";
import {
  type XlsxSessionHandle,
  xlsxSessionClose,
  xlsxSessionLayout,
  xlsxSessionOpen,
  xlsxSessionQuery,
  xlsxSessionReadBlocks,
} from "./xlsxSessionClient";

/** 文件一个样式都没有时的兜底（worker 已保证至少 1 个，这里只防空表）。 */
const EMPTY_STYLE: XlsxCellStyle = {
  numberFormat: null,
  wrapText: null,
  horizontalAlign: null,
  verticalAlign: null,
  bold: null,
  italic: null,
  underline: null,
  strike: null,
  fontFamily: null,
  fontSize: null,
  color: null,
  backgroundColor: null,
  border: null,
};

class XlsxSessionHandleImpl implements XlsxSessionHandle {
  open: XlsxSessionOpenResult;
  readonly blockCache: XlsxBlockCacheImpl;
  private layouts = new Map<string, Promise<XlsxSheetLayout>>();
  private reopenListeners = new Set<(open: XlsxSessionOpenResult) => void>();
  private sheetsListeners = new Set<(sheets: readonly XlsxSheetMeta[]) => void>();
  private layoutListeners = new Set<(sheetIds: readonly string[]) => void>();
  private reopening: Promise<void> | null = null;
  private closed = false;

  constructor(
    readonly path: string,
    open: XlsxSessionOpenResult,
    onError: (error: unknown) => void,
  ) {
    this.open = open;
    this.blockCache = new XlsxBlockCacheImpl(open, (keys) => this.readBlocks(keys), onError);
  }

  get sessionId(): string {
    return this.open.sessionId;
  }
  get fileHash(): string {
    return this.open.fileHash;
  }
  get rev(): number {
    return Math.max(this.open.rev, this.blockCache.rev);
  }

  styleOf(styleId: number): XlsxCellStyle {
    return this.open.styles[styleId] ?? this.open.styles[0] ?? EMPTY_STYLE;
  }

  layout(sheetId: string): Promise<XlsxSheetLayout> {
    let pending = this.layouts.get(sheetId);
    if (!pending) {
      pending = this.call((id) => xlsxSessionLayout(id, sheetId));
      // 取失败不留在缓存里，下次重试
      void pending.catch(() => {
        this.layouts.delete(sheetId);
      });
      this.layouts.set(sheetId, pending);
    }
    return pending;
  }

  query(query: XlsxQuery): Promise<XlsxQueryResult> {
    return this.call((id) => xlsxSessionQuery(id, query));
  }

  onReopen(listener: (open: XlsxSessionOpenResult) => void): () => void {
    this.reopenListeners.add(listener);
    return () => {
      this.reopenListeners.delete(listener);
    };
  }

  async reopen(goneSessionId: string = this.sessionId): Promise<XlsxSessionOpenResult> {
    if (this.closed) throw new Error(`xlsx session handle for ${this.path} is closed`);
    await this.reopenOnce(goneSessionId);
    return this.open;
  }

  async refreshSheets(): Promise<readonly XlsxSheetMeta[]> {
    const result = await this.query({ kind: "sheets" });
    if (result.kind !== "sheets") return this.open.sheets;
    this.open = { ...this.open, sheets: result.sheets };
    for (const listener of [...this.sheetsListeners]) listener(result.sheets);
    return result.sheets;
  }

  invalidateLayouts(sheetIds: readonly string[]): void {
    if (sheetIds.length === 0) return;
    for (const sheetId of sheetIds) this.layouts.delete(sheetId);
    for (const listener of [...this.layoutListeners]) listener(sheetIds);
  }

  onLayoutInvalidate(listener: (sheetIds: readonly string[]) => void): () => void {
    this.layoutListeners.add(listener);
    return () => {
      this.layoutListeners.delete(listener);
    };
  }

  onSheetsChange(listener: (sheets: readonly XlsxSheetMeta[]) => void): () => void {
    this.sheetsListeners.add(listener);
    return () => {
      this.sheetsListeners.delete(listener);
    };
  }

  async close(): Promise<void> {
    if (this.closed) return;
    this.closed = true;
    this.reopenListeners.clear();
    this.sheetsListeners.clear();
    this.layoutListeners.clear();
    await xlsxSessionClose(this.sessionId).catch(() => undefined);
  }

  private readBlocks(keys: XlsxBlockKey[]): Promise<XlsxReadBlocksResult> {
    return this.call((id) => xlsxSessionReadBlocks(id, keys));
  }

  /** 带会话号调命令；SESSION_GONE 时重开一次再试。 */
  private async call<T>(run: (sessionId: string) => Promise<T>): Promise<T> {
    const sessionId = this.sessionId;
    try {
      return await run(sessionId);
    } catch (error) {
      if (this.closed || !isErrorCode(error, ERROR_CODE.OFFICE_XLSX_SESSION_GONE)) throw error;
      await this.reopenOnce(sessionId);
      return run(this.sessionId);
    }
  }

  private reopenOnce(goneId: string): Promise<void> {
    if (this.sessionId !== goneId) return Promise.resolve();
    // 带会话号：还在就原地换底稿（保存后），不在了就新开（SESSION_GONE）
    this.reopening ??= xlsxSessionOpen(this.path, goneId)
      .then((open) => {
        this.open = open;
        this.layouts.clear();
        this.blockCache.reset(open);
        for (const listener of [...this.reopenListeners]) listener(open);
      })
      .finally(() => {
        this.reopening = null;
      });
    return this.reopening;
  }
}

/** 按路径开会话。onError：取块连着失败时报给界面（会话已在内部重开过）。 */
export async function openXlsxSessionHandle(
  path: string,
  onError: (error: unknown) => void,
): Promise<XlsxSessionHandle> {
  const open = await xlsxSessionOpen(path);
  return new XlsxSessionHandleImpl(path, open, onError);
}
