/**
 * 预览选区浮条的选区读取与摆放：从当前选区算出浮条要显示的内容和位置，以及哪些滚动会让它失位。
 * 只依赖 DOM，不含 React，供 `AnnotationSelectionBar` 使用。
 */
import type { CodeReference } from "../../../entities/chat";
import { placeSelectionBar } from "../selection-toolbar/selectionBarPlacement";
import { anchorFromRange, type TextAnchor } from "./annotationAnchor";

export interface BarState {
  anchor: TextAnchor;
  /** 浏览器给出的选区文字（保留段落换行），用于复制与发送。 */
  text: string;
  /** 对应的源文件行范围引用；对不上行号时为 null，退回纯文字。 */
  ref: CodeReference | null;
  top: number;
  left: number;
}

export type ReferenceFor = (range: Range, text: string) => CodeReference | null;

/** 当前选区若在正文里，返回它的 Range 与文字。 */
export function articleSelection(article: HTMLElement): { range: Range; text: string } | null {
  const selection = window.getSelection();
  if (!selection || selection.isCollapsed || selection.rangeCount === 0) return null;
  const range = selection.getRangeAt(0);
  if (!article.contains(range.startContainer) || !article.contains(range.endContainer)) {
    return null;
  }
  return { range, text: selection.toString() };
}

/** 按当前选区算出浮条内容与位置（默认在选区下方，放不下时翻到上方）。 */
export function readBar(article: HTMLElement, referenceFor?: ReferenceFor): BarState | null {
  const selection = window.getSelection();
  if (!selection || selection.isCollapsed || selection.rangeCount === 0) return null;
  const range = selection.getRangeAt(0);
  const anchor = anchorFromRange(article, range);
  if (!anchor) return null;
  const rect = range.getBoundingClientRect();
  const { top, left } = placeSelectionBar({
    top: rect.top,
    bottom: rect.bottom,
    left: rect.left,
    right: rect.left + rect.width,
  });
  const text = selection.toString();
  const ref = referenceFor?.(range, text) ?? null;
  return { anchor, text, ref, top, left };
}

/**
 * 这次滚动是不是预览自己（`article` 的祖先容器）在滚。
 *
 * `window` 上的滚动捕获能收到页面里所有滚动（包括对话区出工具卡时自动滚到底）；
 * 浮条锚在正文的某个字符上，只有它脚下的容器动了才会失位，别的地方滚动不该收掉它。
 */
export function isPreviewScroll(target: EventTarget | null, article: HTMLElement | null): boolean {
  if (!article || !(target instanceof Node)) return false;
  return target.contains(article);
}
