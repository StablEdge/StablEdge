/**
 * 列表项的显示层级与序号：按连续列表项的缩进推算层级。
 *
 * 与阅读模式（CommonMark）一致：同一层里有序 / 无序切换即开始一个新列表；
 * 有序列表的起始号取该列表首项标记里的数字（如 `3.`），后续项依次递增。
 */
import type { DocBlock, ListBlock } from "./blockTypes";

export interface ListPosition {
  depth: number;
  /** 同一层所在列表内的序号（只对有序列表有意义）。 */
  number: number;
}

/** 没有明确起始号（无序列表、新建项）时有序列表从 1 开始。 */
export const DEFAULT_LIST_START = 1;
const ORDERED_START_RE = /^\d+/;
const DECIMAL_RADIX = 10;

interface ListLevel {
  indent: number;
  ordered: boolean;
  number: number;
}

/** 列表首项决定的起始号：读取原标记里的数字，没有时取默认值。 */
export function listStartNumber(block: ListBlock): number {
  if (!block.ordered) return DEFAULT_LIST_START;
  const digits = ORDERED_START_RE.exec(block.marker);
  return digits ? Number.parseInt(digits[0], DECIMAL_RADIX) : DEFAULT_LIST_START;
}

function startLevel(block: ListBlock): ListLevel {
  return { indent: block.indent, ordered: block.ordered, number: listStartNumber(block) };
}

export function computeListLayout(blocks: readonly DocBlock[]): Map<string, ListPosition> {
  const layout = new Map<string, ListPosition>();
  let levels: ListLevel[] = [];
  for (const block of blocks) {
    if (block.kind !== "list") {
      levels = [];
      continue;
    }
    while (levels.length > 0 && (levels.at(-1) as ListLevel).indent > block.indent) {
      levels.pop();
    }
    const current = levels.at(-1);
    if (!current || current.indent < block.indent) {
      levels.push(startLevel(block));
    } else if (current.ordered !== block.ordered) {
      // 同层换了列表类型：Markdown 里这是一个新列表，编号重新起算。
      levels[levels.length - 1] = startLevel(block);
    } else {
      current.number += 1;
    }
    const level = levels.at(-1) as ListLevel;
    layout.set(block.id, { depth: levels.length - 1, number: level.number });
  }
  return layout;
}
