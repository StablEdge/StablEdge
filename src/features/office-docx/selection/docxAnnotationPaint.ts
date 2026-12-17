/**
 * 选区工具栏攒下的标注在 Word 里的高亮：CSS Custom Highlight，按颜色各一层，压在查找命中和选区之下。
 * Highlight 名是全局的：分屏打开多份文档时按 owner 合并后统一写入（同 docxSelectionPaint）。
 */
import "./docxSelection.css";
import {
  ANNOTATION_COLORS,
  type AnnotationColor,
} from "../../editor/markdown-annotations/constants";

/** 与 docxSelection.css 里的 `::highlight(docx-annotation-*)` 一致。 */
export const DOCX_ANNOTATION_HIGHLIGHT_PREFIX = "docx-annotation-";
/** 低于查找命中（FIND_CURRENT_PRIORITY）和选区：选中标注过的字时仍显示选区色。 */
const DOCX_ANNOTATION_PRIORITY = 0;

interface HighlightLike {
  priority?: number;
}
interface HighlightRegistryLike {
  set: (name: string, highlight: HighlightLike) => void;
  delete: (name: string) => void;
}
type HighlightCtor = new (...ranges: Range[]) => HighlightLike;

export type DocxAnnotationRanges = ReadonlyMap<AnnotationColor, Range[]>;

const byOwner = new Map<string, DocxAnnotationRanges>();

function registry(): { highlights: HighlightRegistryLike; Highlight: HighlightCtor } | null {
  const css = globalThis.CSS as unknown as { highlights?: HighlightRegistryLike } | undefined;
  const Highlight = (globalThis as unknown as { Highlight?: HighlightCtor }).Highlight;
  return css?.highlights && Highlight ? { highlights: css.highlights, Highlight } : null;
}

function repaint() {
  const api = registry();
  if (!api) return;
  for (const color of ANNOTATION_COLORS) {
    const name = DOCX_ANNOTATION_HIGHLIGHT_PREFIX + color;
    const ranges = Array.from(byOwner.values()).flatMap((entry) => entry.get(color) ?? []);
    if (ranges.length === 0) {
      api.highlights.delete(name);
      continue;
    }
    const highlight = new api.Highlight(...ranges);
    highlight.priority = DOCX_ANNOTATION_PRIORITY;
    api.highlights.set(name, highlight);
  }
}

export function paintDocxAnnotations(owner: string, ranges: DocxAnnotationRanges): void {
  if (Array.from(ranges.values()).every((list) => list.length === 0)) {
    clearDocxAnnotationPaint(owner);
    return;
  }
  byOwner.set(owner, ranges);
  repaint();
}

export function clearDocxAnnotationPaint(owner: string): void {
  if (!byOwner.delete(owner)) return;
  repaint();
}
