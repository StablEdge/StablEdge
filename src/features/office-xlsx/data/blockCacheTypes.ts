/**
 * 块缓存接口（设计附录 A.2，批 1 实现 `blockCache.ts`）。各批只依赖这里的接口，不依赖实现。
 * 读格优先级：批 2 的前端乐观值（A.4 的 cellSource）> 块缓存；块缓存只存 worker 确认过的值。
 */
import type {
  XlsxBlock,
  XlsxBlockCell,
  XlsxBlockKey,
  XlsxCellPatch,
  XlsxDir,
  XlsxRange,
  XlsxSessionOpenResult,
} from "../../../generated/commands";

/** 块还没到：画占位、不当成空格。 */
export const BLOCK_PENDING: unique symbol = Symbol("xlsx.blockPending");
export type XlsxCellRead = XlsxBlockCell | null | typeof BLOCK_PENDING;

export type XlsxScrollDir = XlsxDir | "none";

/** edit 回包里的格子补丁（A.1），Rust `xlsx_session_edit_types.rs` 生成；`deleted` = 清空且没有样式。 */
export type { XlsxCellPatch };

/** 缓存上限（按格数算）、LRU，钉住的块不淘汰。 */
export const XLSX_BLOCK_CACHE_MAX_CELLS = 600_000;
/** 在途 readBlocks 请求最多 1 个。 */
export const XLSX_BLOCK_MAX_IN_FLIGHT = 1;
/** 拖滚动条时取块的防抖。 */
export const XLSX_SCROLLBAR_FETCH_DEBOUNCE_MS = 80;

export interface XlsxBlockCache {
  readonly rev: number;
  cell(sheetId: string, row: number, col: number): XlsxCellRead;
  block(key: XlsxBlockKey): XlsxBlock | undefined;
  /** 可见区 + 方向，按预取规则排队取块；返回是否全部就绪。 */
  ensure(sheetId: string, visible: XlsxRange, dir: XlsxScrollDir): boolean;
  /** 可见区和预取区钉住，不被淘汰。 */
  pin(keys: XlsxBlockKey[]): void;
  /** 同 cell，不触发取块。 */
  peekCell(sheetId: string, row: number, col: number): XlsxCellRead;
  /** 给 edit 请求的 cachedBlocks，可见区优先。 */
  cachedKeys(limit: number): XlsxBlockKey[];
  /** 批 2 调：写进已缓存的块并触发重画。 */
  applyPatches(patches: XlsxCellPatch[], rev: number): void;
  /** 标旧，下次可见时重取。 */
  invalidate(keys: XlsxBlockKey[]): void;
  /** layoutChanged 时。 */
  invalidateSheet(sheetId: string): void;
  /** 撤销到保存点、会话换文件。 */
  invalidateAll(): void;
  /** 重开会话、文件换了。 */
  reset(open: XlsxSessionOpenResult): void;
  /** 块到达 / 变化时通知重画；返回取消订阅。 */
  subscribe(listener: (changed: XlsxBlockKey[]) => void): () => void;
}
