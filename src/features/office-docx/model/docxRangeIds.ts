import type { DocxSection } from "../../../generated/commands";
import type { DocxBlockKey } from "../selection/docxSelectionTypes";
import type { DocxParagraphModel } from "../ui/review/docxReviewModel";
import { newBlockKey } from "./docxIdentity";
import type { DocxModel } from "./docxModel";

/**
 * 跨段替换的块身份与分节。已有块的 key 编辑后不变（接口 §1）；新拆出的段落用 newBlockKey 发 key，
 * 位置号只在保存时换算（docxRangeSave）。
 */

/** 给新拆出的 count 个段落发 key：逐个发，每发一个先占住，保证彼此、与 model 里已有的都不重复。 */
export function newBlockKeys(
  model: DocxModel,
  template: DocxParagraphModel,
  count: number,
): DocxBlockKey[] {
  const keys: DocxBlockKey[] = [];
  let taken = model;
  for (let i = 0; i < count; i += 1) {
    const key = newBlockKey(taken);
    keys.push(key);
    taken = { ...taken, blocks: [...taken.blocks, { ...template, id: key }] };
  }
  return keys;
}

/** 块下标 → 所在节的下标（sections 按 blockCount 依次覆盖 blocks）；没有分节信息时为 0。 */
export function sectionIndexOfBlock(sections: readonly DocxSection[], blockIndex: number): number {
  let end = 0;
  for (let i = 0; i < sections.length; i += 1) {
    end += sections[i].blockCount;
    if (blockIndex < end) return i;
  }
  return Math.max(0, sections.length - 1);
}

/** 块下标 [first, last) 里各节的最后一块（分节符所在的段落），按文档顺序。 */
export function sectionEndsWithin(
  sections: readonly DocxSection[],
  first: number,
  last: number,
): number[] {
  const ends: number[] = [];
  let end = 0;
  for (const section of sections) {
    end += section.blockCount;
    if (end - 1 >= first && end - 1 < last) ends.push(end - 1);
  }
  return ends;
}

/**
 * 块 [first, last] 换成 replacement 个块之后的分节：范围里结束的节（分节符在首段或中间段上）
 * 并进末段所在的节——那一节的分节符留在末段之后，它的页面设置作数。
 */
export function replaceBlocksInSections(
  sections: readonly DocxSection[] | undefined,
  first: number,
  last: number,
  replacement: number,
): DocxSection[] | undefined {
  if (!sections || sections.length === 0) return sections ? [...sections] : sections;
  const from = sectionIndexOfBlock(sections, first);
  const to = sectionIndexOfBlock(sections, last);
  const merged = sections.slice(from, to + 1).reduce((sum, item) => sum + item.blockCount, 0);
  const removed = last - first + 1;
  const kept = { ...sections[to], blockCount: merged - removed + replacement };
  return [...sections.slice(0, from), kept, ...sections.slice(to + 1)];
}
