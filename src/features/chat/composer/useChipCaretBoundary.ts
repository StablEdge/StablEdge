/**
 * 让编辑区一直满足 chip 光标边界规则（见 `chipBoundary`）：
 *
 * - DOM 变化（插入 / 粘贴 / 拖动 / 删除 / 回填，不管走哪条路径）后补锚点；
 * - 选区变化后把落在 chip 内部或紧挨 chip 元素级位置的光标挪进文本节点（鼠标点在 chip 右侧、
 *   方向键、程序设置光标都经过这里）；
 * - 输入法组字期间（compositionstart 到 compositionend）什么都不做：不改 DOM、不重设选区，
 *   组字结束后再补一次。
 */
import { useEffect, useRef } from "react";
import type React from "react";
import { ensureChipAnchors, normalizeChipBoundaries } from "./chipBoundary";

const OBSERVE_OPTIONS: MutationObserverInit = {
  childList: true,
  subtree: true,
  characterData: true,
};

export function useChipCaretBoundary(
  editableRef: React.RefObject<HTMLElement | null>,
  composingRef: React.MutableRefObject<boolean>,
  disabled = false,
): void {
  // 自己记组字状态：compositionend 的原生监听先于 React 的处理跑，那时共享标记还没清；
  // 放在 ref 里，组字中途重新订阅（依赖变化）也不丢。
  const composing = useRef(false);
  useEffect(() => {
    const el = editableRef.current;
    if (!el || disabled) return undefined;
    const busy = () => composing.current || composingRef.current;
    const caretInside = () => {
      const sel = window.getSelection();
      return !!sel && sel.rangeCount > 0 && el.contains(sel.getRangeAt(0).startContainer);
    };
    const onMutations = () => {
      if (busy()) return;
      if (ensureChipAnchors(el) && caretInside()) normalizeChipBoundaries(el);
    };
    const onSelectionChange = () => {
      if (!busy() && caretInside()) normalizeChipBoundaries(el);
    };
    const onCompositionStart = () => {
      composing.current = true;
    };
    const onCompositionEnd = () => {
      composing.current = false;
      ensureChipAnchors(el);
      if (caretInside()) normalizeChipBoundaries(el);
    };
    const observer = new MutationObserver(onMutations);
    observer.observe(el, OBSERVE_OPTIONS);
    ensureChipAnchors(el);
    document.addEventListener("selectionchange", onSelectionChange);
    el.addEventListener("compositionstart", onCompositionStart);
    el.addEventListener("compositionend", onCompositionEnd);
    return () => {
      observer.disconnect();
      document.removeEventListener("selectionchange", onSelectionChange);
      el.removeEventListener("compositionstart", onCompositionStart);
      el.removeEventListener("compositionend", onCompositionEnd);
    };
  }, [editableRef, composingRef, disabled]);
}
