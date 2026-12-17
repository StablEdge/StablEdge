/**
 * 折纸燕子按列拆好的路径：每一列、每一块一条，列号决定悬停扫色的延迟。
 * 坐标与落地说明第 3 节一致（x=列号 c，y=行，均从 0 起）；格子互不重叠，并集等于原单色燕子；
 * 同一列同一块里纵向相邻的格子合成一个矩形，结果就是说明里那 12 条 path。
 */
import { FOLD_GRID, FOLD_GRID_PART, FOLD_PARTS, type FoldPart } from "./foldSwallowConstants";

export interface FoldColumnPath {
  /** 列号 0..7，从左往右，决定扫色延迟。 */
  column: number;
  part: FoldPart;
  d: string;
}

function buildFoldPaths(): FoldColumnPath[] {
  const width = FOLD_GRID[0]?.length ?? 0;
  const paths: FoldColumnPath[] = [];
  for (let column = 0; column < width; column += 1) {
    for (const part of FOLD_PARTS) {
      const runs: string[] = [];
      let start = -1;
      for (let row = 0; row <= FOLD_GRID.length; row += 1) {
        const hit = FOLD_GRID_PART[FOLD_GRID[row]?.[column] ?? "."] === part;
        if (hit && start < 0) start = row;
        if (!hit && start >= 0) {
          runs.push(`M${column} ${start}h1v${row - start}h-1z`);
          start = -1;
        }
      }
      if (runs.length > 0) paths.push({ column, part, d: runs.join("") });
    }
  }
  return paths;
}

export const FOLD_PATHS: readonly FoldColumnPath[] = buildFoldPaths();

/** 最右一列的列号：它的动画最后结束，ENTRY 变体靠它的 animationend 判断一遍动画播完。 */
export const FOLD_LAST_COLUMN = Math.max(...FOLD_PATHS.map((path) => path.column));
