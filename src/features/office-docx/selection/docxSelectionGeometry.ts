/**
 * 选区端点的几何：光标矩形、按行移动、行首行尾、滚进视口。
 * 跨页段落在两页各有一份副本，裁剪窗口（data-docx-clip）只露出本页那几行：
 * 被裁掉的行照样量得出矩形，所以要挑「这一行露在窗口里」的那份副本。
 */
import {
  DOCX_CLIP_SELECTOR,
  DOCX_SELECTION_EDGE_INSET_PX,
  DOCX_SELECTION_LINE_PROBE_MAX,
  type DocxSnapBias,
} from "./docxSelectionConstants";
import {
  caretAt,
  domRangeIn,
  paragraphCopies,
  pointFromClient,
  pointFromDom,
} from "./docxSelectionDom";
import type { DocxPoint } from "./docxSelectionTypes";

interface CaretBox {
  rect: DOMRect;
  paragraph: HTMLElement;
}

function shownInClip(paragraph: HTMLElement, rect: DOMRect): boolean {
  const clip = paragraph.closest(DOCX_CLIP_SELECTOR);
  if (!clip) return true;
  const box = clip.getBoundingClientRect();
  const middle = rect.top + rect.height / 2;
  return middle >= box.top && middle <= box.bottom;
}

function caretBox(root: ParentNode, point: DocxPoint): CaretBox | null {
  let fallback: CaretBox | null = null;
  for (const paragraph of paragraphCopies(root, point.paragraphId)) {
    const range = domRangeIn(paragraph, point.offset, point.offset);
    const rect = range.getClientRects()[0] ?? paragraph.getClientRects()[0] ?? null;
    if (!rect || rect.height <= 0) continue;
    if (shownInClip(paragraph, rect)) return { rect, paragraph };
    fallback ??= { rect, paragraph };
  }
  return fallback;
}

/** 端点所在行露在页面上的那份段落副本（编辑后落光标用）。 */
export function caretParagraph(root: ParentNode, point: DocxPoint): HTMLElement | null {
  return caretBox(root, point)?.paragraph ?? paragraphCopies(root, point.paragraphId)[0] ?? null;
}

/** 端点所在行的矩形；取这一行露在页面上的那份副本。 */
export function caretRect(root: ParentNode, point: DocxPoint): DOMRect | null {
  return caretBox(root, point)?.rect ?? null;
}

/** y 不在滚动区里时先滚过去；返回滚动后的 y。 */
function scrollToY(root: HTMLElement, y: number): number {
  const box = root.getBoundingClientRect();
  const inset = DOCX_SELECTION_EDGE_INSET_PX;
  const over =
    y < box.top + inset
      ? y - (box.top + inset)
      : y > box.bottom - inset
        ? y - (box.bottom - inset)
        : 0;
  if (over === 0) return y;
  const before = root.scrollTop;
  root.scrollBy(0, over);
  return y - (root.scrollTop - before);
}

/**
 * 按行移动：在上一行 / 下一行同一水平位置取字。落在页间空白、页眉页脚里取不到时，
 * 按行高继续往前探（跨过页底边距和页间距），探到头返回 null。
 */
export function pointByLine(
  root: HTMLElement,
  point: DocxPoint,
  direction: number,
  bias: DocxSnapBias,
): DocxPoint | null {
  const rect = caretRect(root, point);
  if (!rect) return null;
  const step = rect.height;
  let y = direction < 0 ? rect.top - step / 2 : rect.bottom + step / 2;
  for (let probe = 0; probe < DOCX_SELECTION_LINE_PROBE_MAX; probe += 1) {
    y = scrollToY(root, y);
    const hit = pointFromClient(root, rect.left, y, bias);
    if (hit && (hit.paragraphId !== point.paragraphId || hit.offset !== point.offset)) return hit;
    y += direction * step;
  }
  return null;
}

/** 本行行首 / 行尾：在端点所在行、段落左右边缘取字。 */
export function pointAtLineEdge(
  root: HTMLElement,
  point: DocxPoint,
  toEnd: boolean,
): DocxPoint | null {
  const found = caretBox(root, point);
  if (!found) return null;
  const box = found.paragraph.getBoundingClientRect();
  const y = found.rect.top + found.rect.height / 2;
  const inset = DOCX_SELECTION_EDGE_INSET_PX;
  const caret = caretAt(toEnd ? box.right - inset : box.left + inset, y);
  const edge = caret ? pointFromDom(caret[0], caret[1]) : null;
  return edge && edge.paragraphId === point.paragraphId ? edge : null;
}

/** 把端点所在行滚进视口（键盘扩选、set({reveal}) 用）。 */
export function revealPoint(root: HTMLElement, point: DocxPoint): void {
  const rect = caretRect(root, point);
  if (!rect) return;
  scrollToY(root, rect.top);
  scrollToY(root, rect.bottom);
}
