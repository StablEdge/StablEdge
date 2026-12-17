/**
 * 读出 PPT 当前的选区，交给选区工具栏：浮在哪（矩形）、标注记在哪（锚点）、复制和引用发什么（引用）。
 * 文本框里拖选了文字时以文字为准；否则看选中的对象；都没有就不出工具栏。
 */
import type { PptxSelection } from "../../../components/editor/office/pptx/editing/pptxSelection";
import type { PptxSlide } from "../../../components/editor/office/pptx/model/pptxModel";
import type { PptxRenderItem } from "../../../components/editor/office/pptx/render/pptxShapeTreeRenderer";
import { objectRefOf } from "../../../components/editor/office/pptx/editing/pptxMarquee";
import type { EditorSelectionSnapshot } from "../../editor/selection-toolbar";
import { PPTX_SELECTION_KIND } from "./constants";
import {
  clipRect,
  objectsRect,
  rangeRect,
  textAnchorOf,
  type PptxClientRect,
  type PptxSelectionAnchor,
} from "./pptxSelectionAnchor";
import {
  pptxSlideReference,
  pptxTextReference,
  type PptxBuiltReference,
  type PptxReferenceSource,
} from "./pptxSelectionReference";

export interface PptxSelectionTarget {
  anchor: PptxSelectionAnchor;
  rect: PptxClientRect;
  reference: PptxBuiltReference;
}

export interface PptxSelectionContext {
  canvas: HTMLElement | null;
  slide: PptxSlide | undefined;
  selectedItems: readonly PptxRenderItem[];
  source: PptxReferenceSource;
  /** 当前 DOM 选区；不传时读 `window.getSelection()`（测试可注入）。 */
  selection?: Selection | null;
  /** 编辑区可见范围（滚动容器的矩形）：矩形只留可见的部分，完全看不见就不出工具栏。 */
  visible?: PptxClientRect | null;
}

function textTarget(context: PptxSelectionContext): PptxSelectionTarget | null {
  const { canvas, slide, source } = context;
  const selection = context.selection === undefined ? window.getSelection() : context.selection;
  if (!canvas || !slide || !selection || selection.rangeCount === 0) return null;
  const range = selection.getRangeAt(0);
  const anchor = textAnchorOf(range, canvas, slide);
  if (!anchor) return null;
  return { anchor, rect: rangeRect(range), reference: pptxTextReference(source, anchor) };
}

function objectsTarget(context: PptxSelectionContext): PptxSelectionTarget | null {
  const { canvas, slide, selectedItems, source } = context;
  if (!canvas || !slide || selectedItems.length === 0) return null;
  const rect = objectsRect(selectedItems, canvas.getBoundingClientRect());
  if (!rect) return null;
  return {
    anchor: {
      kind: PPTX_SELECTION_KIND.OBJECTS,
      slideIndex: slide.index,
      shapeIds: selectedItems.map((item) => objectRefOf(item).shapeId),
    },
    rect,
    reference: pptxSlideReference(source, slide, selectedItems),
  };
}

export function readPptxSelection(context: PptxSelectionContext): PptxSelectionTarget | null {
  const target = textTarget(context) ?? objectsTarget(context);
  if (!target || !context.visible) return target;
  const rect = clipRect(target.rect, context.visible);
  return rect ? { ...target, rect } : null;
}

/**
 * 选中的是对象本身（点选 / 框选 / 加选），不是在文本框里打字：只有这时才按对象出工具栏。
 * 点进文本框打字时选区是段落 / run，光标闪着不该弹工具栏，拖选了文字才弹。
 */
export function isObjectLevelSelection(selection: PptxSelection): boolean {
  return selection.kind === "objects" || selection.kind === "shape";
}

export type PptxSelectionSnapshot = EditorSelectionSnapshot<PptxSelectionAnchor>;

/** 锚点的身份：同一页、同一批对象或同一段字算同一个选区。 */
export function anchorKey(anchor: PptxSelectionAnchor): string {
  return JSON.stringify(anchor);
}

/**
 * 交给工具栏的快照：选区没变就沿用原对象（工具栏按对象身份判断是不是新选区，被收起后
 * 同一个对象不会再弹），变了才换新的。`fresh` 是用户在编辑区里又选了一次（松开鼠标、
 * Shift 选字）：即使选的还是同一处也换新对象，收起后重选能再弹出来，和 Markdown 浮条一样。
 * 对象的「文字」写引用标签（第几页、几个对象）。
 */
export function nextSnapshot(
  previous: PptxSelectionSnapshot | null,
  target: PptxSelectionTarget | null,
  fresh = false,
): PptxSelectionSnapshot | null {
  if (!target) return null;
  const same = previous && anchorKey(previous.anchor) === anchorKey(target.anchor);
  if (same && !fresh) return previous;
  const { anchor, rect, reference } = target;
  return {
    rect,
    text: anchor.kind === PPTX_SELECTION_KIND.TEXT ? anchor.text : reference.ref.label,
    ref: reference.ref,
    anchor,
  };
}
