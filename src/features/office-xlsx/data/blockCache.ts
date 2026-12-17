/**
 * 块缓存（设计附录 A.2、§3.4）：按块取 worker 的格子，LRU 按格数淘汰，钉住的块不淘汰。
 * - 同时只有 XLSX_BLOCK_MAX_IN_FLIGHT 个 readBlocks 在途；每次 ensure 用最新可见区重排队列，
 *   滚得快时旧位置的块不再取（拖滚动条也只取最后停下的位置）。
 * - 块的 rev 比缓存已知的 rev 旧（取块途中批 2 打了补丁）就记为旧块，照常显示、下次可见时重取。
 * - 取块失败：这批块留在缺失状态，下次 ensure 再排；连着失败由 onError 报给句柄。
 */
import type {
  XlsxBlock,
  XlsxBlockCell,
  XlsxBlockKey,
  XlsxRange,
  XlsxReadBlocksResult,
  XlsxSessionOpenResult,
} from "../../../generated/commands";
import {
  BLOCK_PENDING,
  XLSX_BLOCK_CACHE_MAX_CELLS,
  XLSX_BLOCK_MAX_IN_FLIGHT,
  type XlsxBlockCache,
  type XlsxCellPatch,
  type XlsxCellRead,
  type XlsxScrollDir,
} from "./blockCacheTypes";
import {
  XLSX_BLOCK_COLS,
  XLSX_BLOCK_ROWS,
  XLSX_MAX_BLOCKS_PER_READ,
  blockKeyOf,
  blockKeyString,
  blockKeysForRange,
} from "./blockKeys";

/** 沿滚动方向多取几块；不动时四周各多一块。 */
const PREFETCH_AHEAD_BLOCKS = 2;
const PREFETCH_AROUND_BLOCKS = 1;
/** 空块也算这么多格，避免几万个空块不计成本。 */
const EMPTY_BLOCK_COST = 1;

export type XlsxBlockFetcher = (keys: XlsxBlockKey[]) => Promise<XlsxReadBlocksResult>;

type Entry = {
  key: XlsxBlockKey;
  block: XlsxBlock;
  rows: Map<number, Map<number, XlsxBlockCell>>;
  cost: number;
  stale: boolean;
};

function indexRows(block: XlsxBlock): Entry["rows"] {
  const rows = new Map<number, Map<number, XlsxBlockCell>>();
  for (const row of block.rows) rows.set(row.r, new Map(row.cells.map((cell) => [cell.c, cell])));
  return rows;
}

function costOf(block: XlsxBlock): number {
  let cells = 0;
  for (const row of block.rows) cells += row.cells.length;
  return Math.max(EMPTY_BLOCK_COST, cells);
}

function rebuildBlock(entry: Entry): void {
  entry.block = {
    ...entry.block,
    rows: [...entry.rows.entries()]
      .sort((a, b) => a[0] - b[0])
      .map(([r, cells]) => ({ r, cells: [...cells.values()].sort((a, b) => a.c - b.c) }))
      .filter((row) => row.cells.length > 0),
  };
  entry.cost = costOf(entry.block);
}

/** 可见区按滚动方向外扩的预取区（块对齐）。 */
export function prefetchRange(visible: XlsxRange, dir: XlsxScrollDir): XlsxRange {
  const rows = XLSX_BLOCK_ROWS;
  const cols = XLSX_BLOCK_COLS;
  const around = PREFETCH_AROUND_BLOCKS;
  const ahead = PREFETCH_AHEAD_BLOCKS;
  const out = {
    r0: visible.r0 - rows * (dir === "up" ? ahead : dir === "none" ? around : 0),
    r1: visible.r1 + rows * (dir === "down" ? ahead : dir === "none" ? around : 0),
    c0: visible.c0 - cols * (dir === "left" ? ahead : dir === "none" ? around : 0),
    c1: visible.c1 + cols * (dir === "right" ? ahead : dir === "none" ? around : 0),
  };
  return {
    r0: Math.max(0, out.r0),
    c0: Math.max(0, out.c0),
    r1: Math.max(0, out.r1),
    c1: Math.max(0, out.c1),
  };
}

export class XlsxBlockCacheImpl implements XlsxBlockCache {
  private entries = new Map<string, Entry>();
  private pinned = new Set<string>();
  private queue: XlsxBlockKey[] = [];
  private inFlight = new Set<string>();
  private requests = 0;
  private totalCost = 0;
  private visibleKeys: XlsxBlockKey[] = [];
  private listeners = new Set<(changed: XlsxBlockKey[]) => void>();
  private generation = 0;
  private knownRev: number;

  constructor(
    open: XlsxSessionOpenResult,
    private readonly fetcher: XlsxBlockFetcher,
    private readonly onError: (error: unknown) => void = () => undefined,
  ) {
    this.knownRev = open.rev;
  }

  get rev(): number {
    return this.knownRev;
  }

  cell(sheetId: string, row: number, col: number): XlsxCellRead {
    const read = this.peekCell(sheetId, row, col);
    if (read === BLOCK_PENDING) this.request([blockKeyOf(sheetId, row, col)]);
    return read;
  }

  peekCell(sheetId: string, row: number, col: number): XlsxCellRead {
    const entry = this.entries.get(blockKeyString(blockKeyOf(sheetId, row, col)));
    if (!entry) return BLOCK_PENDING;
    return entry.rows.get(row)?.get(col) ?? null;
  }

  block(key: XlsxBlockKey): XlsxBlock | undefined {
    return this.entries.get(blockKeyString(key))?.block;
  }

  ensure(sheetId: string, visible: XlsxRange, dir: XlsxScrollDir): boolean {
    const visibleKeys = blockKeysForRange(sheetId, visible);
    const prefetch = blockKeysForRange(sheetId, prefetchRange(visible, dir));
    this.visibleKeys = visibleKeys;
    this.pin([...visibleKeys, ...prefetch]);
    const seen = new Set<string>();
    this.queue = [];
    for (const key of [...visibleKeys, ...prefetch]) {
      const id = blockKeyString(key);
      if (seen.has(id)) continue;
      seen.add(id);
      const entry = this.entries.get(id);
      if ((!entry || entry.stale) && !this.inFlight.has(id)) this.queue.push(key);
    }
    this.pump();
    return visibleKeys.every((key) => {
      const entry = this.entries.get(blockKeyString(key));
      return entry !== undefined && !entry.stale;
    });
  }

  pin(keys: XlsxBlockKey[]): void {
    this.pinned = new Set(keys.map(blockKeyString));
  }

  cachedKeys(limit: number): XlsxBlockKey[] {
    const visible = new Set(this.visibleKeys.map(blockKeyString));
    const ordered = [
      ...this.visibleKeys.filter((key) => this.entries.has(blockKeyString(key))),
      ...[...this.entries.values()]
        .map((entry) => entry.key)
        .filter((key) => !visible.has(blockKeyString(key))),
    ];
    return ordered.slice(0, Math.max(0, limit));
  }

  applyPatches(patches: XlsxCellPatch[], rev: number): void {
    const changed = new Map<string, XlsxBlockKey>();
    for (const patch of patches) {
      const key = blockKeyOf(patch.sheetId, patch.r, patch.c);
      const id = blockKeyString(key);
      const entry = this.entries.get(id);
      if (!entry) continue;
      const row = entry.rows.get(patch.r) ?? new Map<number, XlsxBlockCell>();
      const { sheetId: _sheetId, r: _r, deleted, ...cell } = patch;
      if (deleted) row.delete(patch.c);
      else row.set(patch.c, cell);
      entry.rows.set(patch.r, row);
      changed.set(id, key);
    }
    for (const id of changed.keys()) {
      const entry = this.entries.get(id);
      if (!entry) continue;
      this.totalCost -= entry.cost;
      rebuildBlock(entry);
      entry.block.rev = Math.max(entry.block.rev, rev);
      this.totalCost += entry.cost;
    }
    this.knownRev = Math.max(this.knownRev, rev);
    if (changed.size) this.emit([...changed.values()]);
  }

  invalidate(keys: XlsxBlockKey[]): void {
    for (const key of keys) {
      const entry = this.entries.get(blockKeyString(key));
      if (entry) entry.stale = true;
    }
    this.emit(keys);
  }

  invalidateSheet(sheetId: string): void {
    this.invalidate(
      [...this.entries.values()].map((entry) => entry.key).filter((key) => key.sheetId === sheetId),
    );
  }

  invalidateAll(): void {
    this.invalidate([...this.entries.values()].map((entry) => entry.key));
  }

  reset(open: XlsxSessionOpenResult): void {
    const keys = [...this.entries.values()].map((entry) => entry.key);
    this.generation += 1;
    this.entries.clear();
    this.queue = [];
    this.inFlight.clear();
    this.requests = 0;
    this.totalCost = 0;
    this.knownRev = open.rev;
    this.emit(keys);
  }

  subscribe(listener: (changed: XlsxBlockKey[]) => void): () => void {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }

  private emit(keys: XlsxBlockKey[]): void {
    for (const listener of [...this.listeners]) listener(keys);
  }

  /** cell() 碰到缺块时补排（不在可见区预算里，例如复制取值）。 */
  private request(keys: XlsxBlockKey[]): void {
    for (const key of keys) {
      const id = blockKeyString(key);
      if (this.inFlight.has(id) || this.queue.some((item) => blockKeyString(item) === id)) continue;
      this.queue.push(key);
    }
    this.pump();
  }

  private pump(): void {
    if (this.requests >= XLSX_BLOCK_MAX_IN_FLIGHT || this.queue.length === 0) return;
    const batch = this.queue.splice(0, XLSX_MAX_BLOCKS_PER_READ);
    const ids = batch.map(blockKeyString);
    for (const id of ids) this.inFlight.add(id);
    this.requests += 1;
    const generation = this.generation;
    this.fetcher(batch)
      .then((result) => {
        if (generation !== this.generation) return;
        this.store(result);
      })
      .catch((error: unknown) => {
        if (generation === this.generation) this.onError(error);
      })
      .finally(() => {
        if (generation !== this.generation) return;
        for (const id of ids) this.inFlight.delete(id);
        this.requests -= 1;
        this.pump();
      });
  }

  private store(result: XlsxReadBlocksResult): void {
    const stale = result.rev < this.knownRev;
    for (const block of result.blocks) {
      const id = blockKeyString(block.key);
      const old = this.entries.get(id);
      if (old) {
        this.totalCost -= old.cost;
        this.entries.delete(id);
      }
      const entry: Entry = {
        key: block.key,
        block,
        rows: indexRows(block),
        cost: costOf(block),
        stale,
      };
      this.entries.set(id, entry);
      this.totalCost += entry.cost;
    }
    this.knownRev = Math.max(this.knownRev, result.rev);
    this.evict();
    this.emit(result.blocks.map((block) => block.key));
  }

  /** Map 按插入顺序迭代：最早插入（最久没取）的先淘汰，钉住的跳过。 */
  private evict(): void {
    if (this.totalCost <= XLSX_BLOCK_CACHE_MAX_CELLS) return;
    for (const [id, entry] of this.entries) {
      if (this.totalCost <= XLSX_BLOCK_CACHE_MAX_CELLS) break;
      if (this.pinned.has(id)) continue;
      this.entries.delete(id);
      this.totalCost -= entry.cost;
    }
  }
}
