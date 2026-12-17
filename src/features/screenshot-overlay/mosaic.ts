/**
 * 马赛克纯函数：画笔一笔盖到哪些格子、每格取冻结帧该格的平均色。
 *
 * 格子按整块屏的物理像素网格对齐（从屏左上角 0,0 起每 MOSAIC_BLOCK_PX 一格），不跟选区走：
 * 预览和导出算出来的格子完全相同，选区边上被截掉的那半格由绘制时的裁剪处理。
 * 平均色永远取原始冻结帧，不受其他标注影响。
 */
import type { Point, Rect, Size } from "./geometry";

/** 冻结帧像素（RGBA，按行排列）。ImageData 直接满足。 */
export interface PixelSource extends Size {
  data: Uint8ClampedArray | Uint8Array;
}

export interface MosaicCell {
  x: number;
  y: number;
  width: number;
  height: number;
  /** CSS 颜色串，如 `rgb(12, 34, 56)`。 */
  color: string;
}

/** 格子平均色缓存：同一冻结帧、同一格子只算一次。键是 `row * 列数 + col`。 */
export type MosaicColorCache = Map<number, string>;

const RGBA_STRIDE = 4;

export function blockColumns(width: number, block: number): number {
  return Math.ceil(width / block);
}

/** 第 (col, row) 格的平均色；屏边不足一格时只算屏内部分。冻结帧不透明，不看 alpha。 */
export function blockAverageColor(
  source: PixelSource,
  col: number,
  row: number,
  block: number,
): string {
  const x0 = col * block;
  const y0 = row * block;
  const x1 = Math.min(x0 + block, source.width);
  const y1 = Math.min(y0 + block, source.height);
  let r = 0;
  let g = 0;
  let b = 0;
  let count = 0;
  for (let y = y0; y < y1; y += 1) {
    let offset = (y * source.width + x0) * RGBA_STRIDE;
    for (let x = x0; x < x1; x += 1) {
      r += source.data[offset];
      g += source.data[offset + 1];
      b += source.data[offset + 2];
      count += 1;
      offset += RGBA_STRIDE;
    }
  }
  if (count === 0) return "rgb(0, 0, 0)";
  return `rgb(${Math.round(r / count)}, ${Math.round(g / count)}, ${Math.round(b / count)})`;
}

function circleTouchesBlock(
  center: Point,
  radius: number,
  x0: number,
  y0: number,
  block: number,
): boolean {
  const nearestX = Math.min(Math.max(center.x, x0), x0 + block);
  const nearestY = Math.min(Math.max(center.y, y0), y0 + block);
  const dx = nearestX - center.x;
  const dy = nearestY - center.y;
  return dx * dx + dy * dy <= radius * radius;
}

/** 把一笔的折线按步长插值成采样点（含首尾）。 */
export function sampleStroke(points: readonly Point[], step: number): Point[] {
  if (points.length === 0) return [];
  const samples: Point[] = [points[0]];
  for (let i = 1; i < points.length; i += 1) {
    const a = points[i - 1];
    const b = points[i];
    const length = Math.hypot(b.x - a.x, b.y - a.y);
    const segments = Math.max(1, Math.ceil(length / step));
    for (let s = 1; s <= segments; s += 1) {
      const t = s / segments;
      samples.push({ x: a.x + (b.x - a.x) * t, y: a.y + (b.y - a.y) * t });
    }
  }
  return samples;
}

/** 圆形画笔沿折线走一遍盖到的格子键（`row * 列数 + col`），按首次盖到的顺序。 */
export function strokeBlockKeys(
  points: readonly Point[],
  brush: number,
  block: number,
  bounds: Size,
): number[] {
  const radius = brush / 2;
  const cols = blockColumns(bounds.width, block);
  const rows = Math.ceil(bounds.height / block);
  if (cols === 0 || rows === 0 || radius <= 0) return [];
  const step = Math.max(1, Math.min(radius, block) / 2);
  const seen = new Set<number>();
  const keys: number[] = [];
  for (const center of sampleStroke(points, step)) {
    const colStart = Math.max(0, Math.floor((center.x - radius) / block));
    const colEnd = Math.min(cols - 1, Math.floor((center.x + radius) / block));
    const rowStart = Math.max(0, Math.floor((center.y - radius) / block));
    const rowEnd = Math.min(rows - 1, Math.floor((center.y + radius) / block));
    for (let row = rowStart; row <= rowEnd; row += 1) {
      for (let col = colStart; col <= colEnd; col += 1) {
        const key = row * cols + col;
        if (seen.has(key)) continue;
        if (!circleTouchesBlock(center, radius, col * block, row * block, block)) continue;
        seen.add(key);
        keys.push(key);
      }
    }
  }
  return keys;
}

/** 矩形（物理像素）盖到的格子键，按行先序；只算屏内部分。 */
export function rectBlockKeys(rect: Rect, block: number, bounds: Size): number[] {
  const cols = blockColumns(bounds.width, block);
  const rows = Math.ceil(bounds.height / block);
  if (cols === 0 || rows === 0 || rect.width <= 0 || rect.height <= 0) return [];
  const colStart = Math.max(0, Math.floor(rect.x / block));
  const colEnd = Math.min(cols - 1, Math.ceil((rect.x + rect.width) / block) - 1);
  const rowStart = Math.max(0, Math.floor(rect.y / block));
  const rowEnd = Math.min(rows - 1, Math.ceil((rect.y + rect.height) / block) - 1);
  const keys: number[] = [];
  for (let row = rowStart; row <= rowEnd; row += 1) {
    for (let col = colStart; col <= colEnd; col += 1) keys.push(row * cols + col);
  }
  return keys;
}

/** 一笔马赛克要画的格子（位置 + 平均色）。`cache` 跨笔、跨帧重绘复用。 */
export function mosaicCells(
  source: PixelSource,
  points: readonly Point[],
  brush: number,
  block: number,
  cache?: MosaicColorCache,
): MosaicCell[] {
  return cellsForKeys(source, strokeBlockKeys(points, brush, block, source), block, cache);
}

/** 框选马赛克要画的格子；画的时候再裁剪到矩形，框边上半格不出框。 */
export function mosaicRectCells(
  source: PixelSource,
  rect: Rect,
  block: number,
  cache?: MosaicColorCache,
): MosaicCell[] {
  return cellsForKeys(source, rectBlockKeys(rect, block, source), block, cache);
}

function cellsForKeys(
  source: PixelSource,
  keys: readonly number[],
  block: number,
  cache?: MosaicColorCache,
): MosaicCell[] {
  const cols = blockColumns(source.width, block);
  return keys.map((key) => {
    const col = key % cols;
    const row = Math.floor(key / cols);
    let color = cache?.get(key);
    if (color === undefined) {
      color = blockAverageColor(source, col, row, block);
      cache?.set(key, color);
    }
    const x = col * block;
    const y = row * block;
    return {
      x,
      y,
      width: Math.min(block, source.width - x),
      height: Math.min(block, source.height - y),
      color,
    };
  });
}
