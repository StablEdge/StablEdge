/**
 * 注释层的选中状态：选中目标（点选的一个或多个元素 / 框选的区域）、评论框开关与评论文字。
 *
 * - 换了选中目标就清空评论（B7），文字不带到新目标上；同一元素重新点选保留文字。
 *   Shift / Ctrl / ⌘ 多选增删元素时由调用方要求保留评论（还是同一条注释）。
 * - 预览刷新（srcDoc 替换）后按选中时记下的选择器重新绑定：第一个元素找不到就关评论框，
 *   其余元素找不到的直接去掉；区域以框为准，提示元素找不到只把提示清掉，评论照留。
 */
import { useCallback, useRef, useState, type RefObject } from "react";
import { boxOf, shiftBox, type BoxRect } from "./geometry";
import { uniqueSelector } from "./selector";
import { unionBox } from "./shotRegion";
import { toggleInSelection } from "./selectionNav";
import { useFrameRebind } from "./useFrameRebind";
import { frameDocument } from "./useFrameTracking";

/**
 * 点选的元素（多选时按选中顺序，第一个写进注释顶层字段，**至少一个**），
 * 或框选的区域（`region` 为页面坐标，`hint` 为区域里的元素提示）。
 * 从选区浮条进来的选中文字也按区域处理：`region` 为选区外框、`hint` 为公共祖先元素，
 * `text` 为选中的文字；脚本页拿不到元素引用时只给 `hintSelector`，冻结快照载入后按它重新绑定。
 */
export type LayerSelection =
  | { kind: "element"; elements: readonly Element[] }
  | {
      kind: "area";
      region: BoxRect;
      hint: Element | null;
      text?: string;
      hintSelector?: string;
    };

export function elementSelection(elements: readonly Element[]): LayerSelection | null {
  return elements.length > 0 ? { kind: "element", elements } : null;
}

/** 选中目标里用来反查选择器、行号与样式的元素；区域没有提示时为 null。 */
export function anchorOf(selection: LayerSelection | null): Element | null {
  if (!selection) return null;
  return selection.kind === "element" ? (selection.elements[0] ?? null) : selection.hint;
}

/** 选中的元素列表（区域为空列表）。 */
export function selectedElements(selection: LayerSelection | null): readonly Element[] {
  return selection?.kind === "element" ? selection.elements : [];
}

/** 选中目标在 iframe 视口里的框（多选为外接框）；`scroll` 为 iframe 当前滚动量。 */
export function selectionBox(
  selection: LayerSelection,
  scroll: { x: number; y: number },
): BoxRect | null {
  return selection.kind === "element"
    ? unionBox(selection.elements.map(boxOf))
    : shiftBox(selection.region, -scroll.x, -scroll.y);
}

export interface ClickResult {
  next: LayerSelection | null;
  /** 多选已到上限：选中不变，调用方提示用户。 */
  overflow: boolean;
  /** 多选增删：评论保留。 */
  keepComment: boolean;
}

/**
 * 一次点击之后的选中目标。`multi`（Shift / Ctrl / ⌘）时按 `toggleInSelection` 增删元素，
 * 框选区域不参与多选（从空列表开始）；否则单选命中的元素。
 */
export function clickSelection(
  current: LayerSelection | null,
  target: Element | null,
  multi: boolean,
): ClickResult {
  if (!multi || !target) {
    return {
      next: target ? elementSelection([target]) : null,
      overflow: false,
      keepComment: false,
    };
  }
  const base = current?.kind === "element";
  const { list, overflow } = toggleInSelection(selectedElements(current), target);
  if (overflow) return { next: current, overflow: true, keepComment: true };
  return { next: elementSelection(list), overflow: false, keepComment: base };
}

function sameTarget(a: LayerSelection | null, b: LayerSelection | null): boolean {
  if (a === b) return true;
  if (a?.kind !== "element" || b?.kind !== "element") return false;
  return (
    a.elements.length === b.elements.length && a.elements.every((el, i) => el === b.elements[i])
  );
}

export interface SelectOptions {
  /** 同时打开评论框（选中为空时不打开）。 */
  openComment?: boolean;
  /** 多选增删：仍是同一条注释，评论保留。 */
  keepComment?: boolean;
}

export interface AnnotationSelection {
  selection: LayerSelection | null;
  commentOpen: boolean;
  comment: string;
  setComment: (comment: string) => void;
  select: (next: LayerSelection | null, options?: SelectOptions) => void;
  closeComment: () => void;
}

function selectorsOf(selection: LayerSelection | null): string[] {
  if (selection?.kind === "element") return selection.elements.map(uniqueSelector);
  if (selection?.hint) return [uniqueSelector(selection.hint)];
  return selection?.hintSelector ? [selection.hintSelector] : [];
}

function queryOrNull(doc: Document | null, selector: string): Element | null {
  try {
    return doc?.querySelector(selector) ?? null;
  } catch {
    return null;
  }
}

export function useAnnotationSelection(
  iframeRef: RefObject<HTMLIFrameElement | null>,
  onReload: () => void,
): AnnotationSelection {
  const [selection, setSelection] = useState<LayerSelection | null>(null);
  const [selectors, setSelectors] = useState<string[]>([]);
  const [commentOpen, setCommentOpen] = useState(false);
  const [comment, setComment] = useState("");
  const selectionRef = useRef<LayerSelection | null>(null);
  selectionRef.current = selection;
  const selectorsRef = useRef<string[]>([]);
  selectorsRef.current = selectors;

  const closeComment = useCallback(() => {
    setCommentOpen(false);
    setComment("");
  }, []);

  const select = useCallback((next: LayerSelection | null, options: SelectOptions = {}) => {
    if (!options.keepComment && !sameTarget(next, selectionRef.current)) setComment("");
    setSelection(next);
    setSelectors(selectorsOf(next));
    setCommentOpen(Boolean(options.openComment) && next !== null);
  }, []);

  // 兜底：文档仍被替换时按选择器重新绑定（同一目标，不经过 select，评论不清）。
  useFrameRebind(iframeRef, selectors[0] ?? null, {
    onReload,
    onRebind: (element) => {
      const current = selectionRef.current;
      if (current?.kind === "area") {
        setSelection({ ...current, hint: element });
        if (!element) setSelectors([]);
        return;
      }
      if (!element) {
        setSelection(null);
        setSelectors([]);
        closeComment();
        return;
      }
      const doc = frameDocument(iframeRef.current);
      const rest = selectorsRef.current
        .slice(1)
        .map((selector) => [selector, queryOrNull(doc, selector)] as const)
        .filter((pair): pair is readonly [string, Element] => pair[1] !== null);
      setSelection({ kind: "element", elements: [element, ...rest.map(([, el]) => el)] });
      setSelectors([selectorsRef.current[0], ...rest.map(([selector]) => selector)]);
    },
  });

  return { selection, commentOpen, comment, setComment, select, closeComment };
}
