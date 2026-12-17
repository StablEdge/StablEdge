/**
 * 块里的条件格式命中（0.4.5.x）：worker 读块时已逐格判定好 `block.cf`，块缓存原样保存
 * （补丁重建块时 `...entry.block` 带着 cf；编辑后 worker 把规则区域内的已缓存块标旧，重取后换新）。
 * 这里按块建一次 行 → 列 → 命中 的索引（块对象换了索引自然作废），绘制时按格查。
 */
import type { XlsxBlock, XlsxCfHit, XlsxDxfStyle } from "../../../generated/commands";
import type { XlsxBlockCache } from "./blockCacheTypes";
import { blockKeyOf } from "./blockKeys";

type CfIndex = Map<number, Map<number, XlsxCfHit>>;

const indexes = new WeakMap<XlsxBlock, CfIndex>();

function indexOf(block: XlsxBlock): CfIndex {
  let index = indexes.get(block);
  if (!index) {
    index = new Map();
    for (const hit of block.cf) {
      const row = index.get(hit.r) ?? new Map<number, XlsxCfHit>();
      row.set(hit.c, hit);
      index.set(hit.r, row);
    }
    indexes.set(block, index);
  }
  return index;
}

/** 一格的命中；块没到、没有命中给 null。 */
export function cfHitAt(
  cache: XlsxBlockCache,
  sheetId: string,
  row: number,
  col: number,
): XlsxCfHit | null {
  const block = cache.block(blockKeyOf(sheetId, row, col));
  if (!block || block.cf.length === 0) return null;
  return indexOf(block).get(row)?.get(col) ?? null;
}

/** 绘制用的查表：命中 + 工作簿的 dxfs（会话打开时给）。 */
export type XlsxCfLookup = {
  hitAt(row: number, col: number): XlsxCfHit | null;
  dxfs: XlsxDxfStyle[];
};

export function cfLookup(
  cache: XlsxBlockCache,
  sheetId: string,
  dxfs: XlsxDxfStyle[],
): XlsxCfLookup {
  return { hitAt: (row, col) => cfHitAt(cache, sheetId, row, col), dxfs };
}
