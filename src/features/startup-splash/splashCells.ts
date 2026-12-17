/**
 * 新标志的 31 个格子和时间曲线。格子位置、哪格是哪块折纸直接取 `foldSwallowConstants` 的
 * FOLD_GRID / FOLD_GRID_PART（与标题栏、新建对话页同一份），不另抄一份。
 */
import { FOLD_GRID, FOLD_GRID_PART, type FoldPart } from "../../shared/ui/foldSwallowConstants";
import {
  SPLASH_FILL_LEVELS,
  SPLASH_FILL_ROW_WEIGHT,
  SPLASH_LEVEL_EPSILON,
  SPLASH_MARK_CELLS,
  SPLASH_TIMELINE,
  SPLASH_WAVE_ROW_WEIGHT,
  SPLASH_WAVE_STEP_MS,
} from "./splashConstants";

export type SplashCell = {
  row: number;
  col: number;
  part: FoldPart;
  /** 填格扫过去的位置 0..1（左上到右下）。 */
  sweep: number;
  /** 流光延迟（毫秒）。 */
  delayMs: number;
};

const LAST_INDEX = SPLASH_MARK_CELLS - 1;
const SWEEP_SPAN = LAST_INDEX + SPLASH_FILL_ROW_WEIGHT * LAST_INDEX;

function buildCells(): SplashCell[] {
  const cells: SplashCell[] = [];
  FOLD_GRID.forEach((line, row) => {
    for (let col = 0; col < line.length; col++) {
      const part = FOLD_GRID_PART[line[col]];
      if (!part) continue;
      cells.push({
        row,
        col,
        part,
        sweep: (col + SPLASH_FILL_ROW_WEIGHT * row) / SWEEP_SPAN,
        delayMs: (col + SPLASH_WAVE_ROW_WEIGHT * row) * SPLASH_WAVE_STEP_MS,
      });
    }
  });
  return cells;
}

export const SPLASH_CELLS: readonly SplashCell[] = buildCells();

export function clamp01(x: number): number {
  return x < 0 ? 0 : x > 1 ? 1 : x;
}

/** 三次缓入缓出。 */
export function ease(x: number): number {
  const v = clamp01(x);
  return v < 0.5 ? 4 * v * v * v : 1 - Math.pow(-2 * v + 2, 3) / 2;
}

/** 时间表里一段 [a, b] 在 t 时刻走到几成（缓入缓出）。 */
export function seg(range: readonly [number, number], t: number): number {
  return ease((t - range[0]) / (range[1] - range[0]));
}

/** 某一格在 t 时刻的档位 0..SPLASH_FILL_LEVELS（每格自己用 fillEach 秒由透明跳到实）。 */
export function cellLevel(cell: SplashCell, t: number): number {
  const { fillStart, fillSpread, fillEach } = SPLASH_TIMELINE;
  const a = ease((t - fillStart - cell.sweep * fillSpread) / fillEach);
  return Math.max(0, Math.ceil(a * SPLASH_FILL_LEVELS - SPLASH_LEVEL_EPSILON));
}
