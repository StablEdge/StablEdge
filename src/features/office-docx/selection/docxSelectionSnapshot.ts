/**
 * Word 当前选区 → 选区工具栏的快照：跨段选区取自建选区，段内编辑时取原生选中。
 * 矩形只取视口里看得见的那部分（全选长文档时不会把浮条推出屏幕）。
 */
import type { EditorSelectionSnapshot, SelectionRect } from "../../editor/selection-toolbar";
import type { DocxModel } from "../model/docxModel";
import { buildDocxClipboard, type DocxClipboardContext } from "./docxSelectionClipboard";
import { activeEditingHost, nativeEnds } from "./docxSelectionEngine";
import { isCollapsedRange, orderedRange, samePoint } from "./docxSelectionModel";
import { selectionPaintRanges } from "./docxSelectionPaintRanges";
import type { DocxRange, DocxSelectionController } from "./docxSelectionTypes";

export type DocxSelectionSnapshot = EditorSelectionSnapshot<DocxRange>;

function intersects(rect: DOMRect, view: DOMRect): boolean {
  return (
    rect.width + rect.height > 0 &&
    rect.bottom > view.top &&
    rect.top < view.bottom &&
    rect.right > view.left &&
    rect.left < view.right
  );
}

/** 各段 Range 的行矩形里落在视口内的那些，合成一个外接矩形；一行都看不见时为 null。 */
export function visibleSelectionRect(
  ranges: readonly Range[],
  view: DOMRect,
): SelectionRect | null {
  let out: SelectionRect | null = null;
  for (const range of ranges) {
    for (const rect of Array.from(range.getClientRects())) {
      if (!intersects(rect, view)) continue;
      out = out
        ? {
            top: Math.min(out.top, rect.top),
            bottom: Math.max(out.bottom, rect.bottom),
            left: Math.min(out.left, rect.left),
            right: Math.max(out.right, rect.right),
          }
        : { top: rect.top, bottom: rect.bottom, left: rect.left, right: rect.right };
    }
  }
  return out;
}

/** 当前选区的范围：有跨段选区用它，否则看正在编辑的段落里有没有选中文字。 */
function currentRange(
  controller: DocxSelectionController,
  model: DocxModel,
  root: HTMLElement,
): { range: DocxRange; native: Selection | null } | null {
  const cross = controller.get();
  if (cross && !isCollapsedRange(cross)) return { range: cross, native: null };
  // 分屏打开多份文档时，只认本文档里正在编辑的段落。
  const host = activeEditingHost();
  const ends = host && root.contains(host) ? nativeEnds(host) : null;
  if (!ends || samePoint(ends.anchor, ends.focus)) return null;
  return { range: orderedRange(model, ends.anchor, ends.focus), native: window.getSelection() };
}

export function sameDocxRange(a: DocxRange, b: DocxRange): boolean {
  return samePoint(a.start, b.start) && samePoint(a.end, b.end);
}

export function readDocxSelectionSnapshot(input: {
  controller: DocxSelectionController;
  model: DocxModel;
  root: HTMLElement;
  clipboard: DocxClipboardContext;
}): DocxSelectionSnapshot | null {
  const { controller, model, root, clipboard } = input;
  const current = currentRange(controller, model, root);
  if (!current) return null;
  const view = root.getBoundingClientRect();
  const native = current.native?.rangeCount ? current.native.getRangeAt(0) : null;
  const rect = visibleSelectionRect(
    native ? [native] : selectionPaintRanges(root, model, current.range),
    view,
  );
  if (!rect) return null;
  const payload = buildDocxClipboard(model, current.range, clipboard);
  // 段内编辑时 DOM 可能比 model 新（还没提交），文字以屏幕上的为准。
  const text = current.native ? current.native.toString() : payload.plain;
  return { rect, text, ref: payload.officeRef, anchor: current.range };
}
