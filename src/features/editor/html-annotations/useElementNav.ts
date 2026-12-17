/**
 * ↑ / ↓ 在选中元素的父 / 子之间切换（`selectionNav.ts` 的 navigateParent / navigateChild）。
 *
 * 响应条件（不满足就放行按键，不 preventDefault）：
 * - 只有单选一个元素时响应（多选、框选、没选中都不管）；
 * - 带 Shift / Ctrl / Alt / ⌘ 任一修饰键不响应；输入法组字中不响应；
 * - 焦点在评论框（或其他输入控件）里且评论 trim 后非空时不响应——方向键要留给光标移动；
 *   评论为空时照样切换。
 *
 * 切换后评论框锚点跟着新元素走（同一个评论框，焦点仍在里面）；换元素按 B7 清空评论。
 * ↑ 走过的子元素记在历史里，↓ 优先回到它；选中被别处改掉时历史作废。
 */
import { useCallback, useRef } from "react";
import { ARROW_DOWN_KEY, ARROW_UP_KEY } from "./constants";
import { isComposingEvent } from "./escapeScope";
import { navigateChild, navigateParent, type NavHistory } from "./selectionNav";
import {
  elementSelection,
  type LayerSelection,
  type SelectOptions,
} from "./useAnnotationSelection";
import { isTypingTarget } from "./useSpacePassThrough";

export interface ElementNavDeps {
  selection: LayerSelection | null;
  comment: string;
  commentOpen: boolean;
  select: (next: LayerSelection | null, options?: SelectOptions) => void;
}

function hasModifier(event: KeyboardEvent): boolean {
  return event.shiftKey || event.ctrlKey || event.altKey || event.metaKey;
}

/** 返回按键处理函数：处理了返回 true（调用方 preventDefault）。 */
export function useElementNav({
  selection,
  comment,
  commentOpen,
  select,
}: ElementNavDeps): (event: KeyboardEvent) => boolean {
  /** 历史只对「上次导航到的那个元素」有效。 */
  const historyRef = useRef<{ at: Element | null; history: NavHistory }>({
    at: null,
    history: [],
  });

  return useCallback(
    (event: KeyboardEvent) => {
      const up = event.key === ARROW_UP_KEY;
      if (!up && event.key !== ARROW_DOWN_KEY) return false;
      if (hasModifier(event) || isComposingEvent(event)) return false;
      if (selection?.kind !== "element" || selection.elements.length !== 1) return false;
      if (isTypingTarget(document.activeElement) && comment.trim() !== "") return false;
      const [current] = selection.elements;
      const saved = historyRef.current;
      const history = saved.at === current ? saved.history : [];
      const result = up ? navigateParent(current, history) : navigateChild(current, history);
      historyRef.current = { at: result.el, history: result.history };
      if (result.el !== current) {
        select(elementSelection([result.el]), { openComment: commentOpen });
      }
      return true;
    },
    [selection, comment, commentOpen, select],
  );
}
