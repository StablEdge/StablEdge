/**
 * 改格后的依赖重算和回传（设计第 6 节第 2 条）。
 *
 * 1. 依赖索引找出所有直接、间接依赖改动的公式，全部标脏（先标完再算，懒求值才不会读到旧值）。
 * 2. 前端已缓存的块里的脏公式当场算完，连同被直接改到的格子一起作为补丁返回；
 *    不在缓存里的只回块号（invalidBlocks），读到时再算。
 * 3. 缓存块里的脏公式超过 MAX_SYNC_RECALC 个时不当场算：返回 partial，把这些块也列进
 *    invalidBlocks，后台按广度优先顺序分片补算。前端每隔一会发一次空的 edit（ops 为空）
 *    取后台算好的补丁，直到 partial 变成 false。
 *
 * 坐标：草稿内部行号 1 基（A1 坐标），会话协议行列都 0 基（附录 A.0）。补丁和块号在这里换算。
 * 格子编码（显示值、数字格式）由会话层的 view.encode 做，和 readBlocks 同一份。
 *
 * view = { blockRows, blockCols, encode(sheetId, base: { v, t, f, s }) -> 格子（不含 c） }
 */

import { keyCol, keyRow } from "./xlsx-deps.mjs";
import { CELL_TYPE } from "./xlsx-range-input.mjs";

/** 一次 edit 里当场重算的公式上限（设计第 6 节：牵连超过 5 万个公式时不当场算完）。 */
export const MAX_SYNC_RECALC = 50_000;
/** edit 一次最多认多少个前端已缓存的块（附录 A.1：可见区优先，最多 64 个）。 */
export const MAX_CACHED_BLOCKS_PER_EDIT = 64;
/** 后台补算每片的时长上限，片与片之间让出事件循环，读块请求能插进来。 */
const DRAIN_SLICE_MS = 20;

function blockId(sheetId, br, bc) {
  return `${sheetId}\u0001${br}\u0001${bc}`;
}

function blockOf(view, sheetId, key) {
  return {
    sheetId,
    br: Math.floor((keyRow(key) - 1) / view.blockRows),
    bc: Math.floor(keyCol(key) / view.blockCols),
  };
}

/** 草稿格子（可能为空）→ BaseCell 形状；清空且没有样式时为 null。 */
export function toBaseCell(cell) {
  if (!cell) return null;
  if (cell.t === CELL_TYPE.EMPTY && !cell.f && !cell.s) return null;
  return { v: cell.v ?? "", t: cell.t ?? CELL_TYPE.EMPTY, f: cell.f ?? null, s: cell.s ?? 0 };
}

function cachedSet(cachedBlocks) {
  const set = new Set();
  const list = Array.isArray(cachedBlocks) ? cachedBlocks.slice(0, MAX_CACHED_BLOCKS_PER_EDIT) : [];
  for (const block of list) set.add(blockId(String(block?.sheetId), Number(block?.br), Number(block?.bc)));
  return set;
}

/** 收集结果：补丁去重（同一格只回一次），失效块去重。 */
class EditOutput {
  constructor(draft, view, cachedBlocks) {
    this.draft = draft;
    this.view = view;
    this.cached = cachedSet(cachedBlocks);
    this.patchKeys = new Set();
    this.patches = [];
    this.invalid = new Map();
  }

  isCached(sheetId, key) {
    const { br, bc } = blockOf(this.view, sheetId, key);
    return this.cached.has(blockId(sheetId, br, bc));
  }

  invalidate(sheetId, key) {
    const block = blockOf(this.view, sheetId, key);
    this.invalid.set(blockId(sheetId, block.br, block.bc), block);
  }

  /**
   * 当前这一格完整的样子（草稿 > 公式结果 > 文件）。清空且没有样式时回 `deleted: true`。
   * 补丁的 r 是 0 基。
   */
  patch(sheetId, key) {
    const id = `${sheetId}:${key}`;
    if (this.patchKeys.has(id)) return;
    this.patchKeys.add(id);
    const r = keyRow(key);
    const c = keyCol(key);
    const base = toBaseCell(this.draft.cell(sheetId, r, c) ?? this.draft.adapter.baseCell(sheetId, r, c));
    const head = { sheetId, r: r - 1, c };
    if (!base) {
      this.patches.push({ ...head, s: 0, t: CELL_TYPE.STRING, v: "", deleted: true });
      return;
    }
    this.patches.push({ ...head, ...this.view.encode(sheetId, base) });
  }

  result(partial) {
    return {
      patches: this.patches,
      invalidBlocks: [...this.invalid.values()],
      layoutChanged: [],
      sheetsChanged: false,
      partial,
    };
  }
}

function changesByName(draft, changed) {
  const byName = new Map();
  for (const [sheetId, keys] of changed) byName.set(draft.nameById.get(sheetId), keys);
  return byName;
}

/**
 * 依赖改动的公式全部标脏（先标完再算，懒求值才不会读到旧值），返回 `[{ sheetId, key }]`（广度优先顺序）。
 * 编辑和按路径保存共用。
 */
export function markDirty(draft, changed) {
  const dirty = [];
  for (const { sheet, key } of draft.ensureDeps().collectDirty(changesByName(draft, changed))) {
    const sheetId = draft.sheetIdOfKey(sheet);
    if (sheetId === null) continue;
    draft.results.get(sheetId)?.delete(key);
    draft.markStale(sheetId, key);
    dirty.push({ sheetId, key });
  }
  return dirty;
}

/**
 * 改完草稿后调用。changed：Map<sheetId, 格子键数组>（applyDraftOps 的返回）。
 * 返回 `{ patches, invalidBlocks, layoutChanged, sheetsChanged, partial }`（会话协议字段用 camelCase；
 * op 内字段沿用 OfficeOp 的 snake_case）。
 */
export function recalcAfterEdit(draft, view, changed, cachedBlocks) {
  const output = new EditOutput(draft, view, cachedBlocks);
  const dirty = markDirty(draft, changed);
  const visibleDirty = dirty.filter(({ sheetId, key }) => output.isCached(sheetId, key));
  const partial = visibleDirty.length > MAX_SYNC_RECALC;
  for (const [sheetId, keys] of changed) {
    for (const key of keys) {
      if (output.isCached(sheetId, key)) output.patch(sheetId, key);
      else output.invalidate(sheetId, key);
    }
  }
  for (const { sheetId, key } of dirty) {
    if (!partial && output.isCached(sheetId, key)) output.patch(sheetId, key);
    else output.invalidate(sheetId, key);
  }
  if (partial) {
    draft.staleQueue.push(...dirty);
    scheduleDrain(draft);
  }
  return output.result(partial || draft.staleQueue.length > 0);
}

/** 空 edit（轮询）：把后台已经算好的格子交给前端。 */
export function collectDrained(draft, view, cachedBlocks) {
  const output = new EditOutput(draft, view, cachedBlocks);
  for (const [sheetId, keys] of draft.drained) {
    for (const key of keys) {
      if (output.isCached(sheetId, key)) output.patch(sheetId, key);
      else output.invalidate(sheetId, key);
    }
  }
  draft.drained.clear();
  return output.result(draft.staleQueue.length > 0);
}

/** 按队列顺序补算一片；还有剩的就排下一片。会话关了就停。 */
function drainSlice(draft) {
  if (draft.closed) return;
  const deadline = Date.now() + DRAIN_SLICE_MS;
  let index = 0;
  while (index < draft.staleQueue.length && Date.now() < deadline) {
    const { sheetId, key } = draft.staleQueue[index];
    index += 1;
    if (!draft.isStale(sheetId, key)) continue;
    draft.evaluate(sheetId, key);
    if (draft.isStale(sheetId, key)) {
      draft.staleQueue.push({ sheetId, key });
      continue;
    }
    if (!draft.drained.has(sheetId)) draft.drained.set(sheetId, new Set());
    draft.drained.get(sheetId).add(key);
  }
  draft.staleQueue.splice(0, index);
  if (draft.staleQueue.length > 0) scheduleDrain(draft);
}

function scheduleDrain(draft) {
  if (draft.drainScheduled) return;
  draft.drainScheduled = true;
  setImmediate(() => {
    draft.drainScheduled = false;
    drainSlice(draft);
  });
}
