/**
 * PPT 批注的前端模型：每页一组扁平批注（回复带 parentId），按根批注归并成批注串显示。
 */
import { PPTX_COMMENT_FORMAT, type PptxCommentFormat } from "./pptxCommentConstants";

export interface PptxCommentEntry {
  id: string;
  parentId: string | null;
  format: typeof PPTX_COMMENT_FORMAT.LEGACY | typeof PPTX_COMMENT_FORMAT.MODERN;
  author: string;
  initials: string;
  date: string | null;
  text: string;
  /** 已解决（只有新版格式会为 true；回复跟随根批注）。 */
  resolved: boolean;
  /** 相对幻灯片左上角的 EMU。 */
  xEmu: number;
  yEmu: number;
  /** 新版批注锚定的对象 shapeId；没有为 null。 */
  anchorShapeId: string | null;
}

export interface PptxComments {
  format: PptxCommentFormat;
  /** 与 PptxModel.slides 同序。 */
  slides: PptxCommentEntry[][];
}

export interface PptxCommentThread {
  id: string;
  slideIndex: number;
  root: PptxCommentEntry;
  replies: PptxCommentEntry[];
  resolved: boolean;
}

export const EMPTY_PPTX_COMMENTS: PptxComments = { format: PPTX_COMMENT_FORMAT.NONE, slides: [] };

/** 一页的批注 → 批注串（回复的回复也归到同一根批注下），保持文件里的顺序。 */
export function buildPptxCommentThreads(
  entries: readonly PptxCommentEntry[],
  slideIndex: number,
): PptxCommentThread[] {
  const byId = new Map(entries.map((entry) => [entry.id, entry]));
  const rootOf = (entry: PptxCommentEntry): PptxCommentEntry => {
    const seen = new Set([entry.id]);
    let current = entry;
    while (current.parentId && byId.has(current.parentId) && !seen.has(current.parentId)) {
      current = byId.get(current.parentId)!;
      seen.add(current.id);
    }
    return current;
  };
  const threads = new Map<string, PptxCommentThread>();
  for (const entry of entries) {
    if (rootOf(entry) !== entry) continue;
    threads.set(entry.id, {
      id: entry.id,
      slideIndex,
      root: entry,
      replies: [],
      resolved: entry.resolved,
    });
  }
  for (const entry of entries) {
    const root = rootOf(entry);
    if (root !== entry) threads.get(root.id)?.replies.push(entry);
  }
  return Array.from(threads.values());
}

/** 全文批注的作者（按文件顺序，给作者取色排序）。 */
export function commentAuthorsOf(comments: PptxComments): string[] {
  return comments.slides.flat().map((entry) => entry.author);
}
