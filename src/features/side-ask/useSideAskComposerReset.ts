import { useEffect, useRef, type RefObject } from "react";
import { clearSideAskThread, useIsSideAskThread } from "./sideAsk";
import { EXCERPT_REF_ATTR } from "./excerptReference";

/**
 * 空态标题只在引用还在输入框里时才用「围绕这段话探讨」。
 * 引用 chip 或文字被删空后清除标记，标题退回默认欢迎语（走原有的删字 + 打字机切换）。
 * 用 MutationObserver 盯 DOM：chip 不是文字，删掉它 rawText 可能一直是空串。
 */
export function useSideAskComposerReset(
  threadId: string | null,
  editableRef: RefObject<HTMLDivElement | null>,
  rawText: string,
): void {
  const sideAsk = useIsSideAskThread(threadId);
  const hadContentRef = useRef(false);
  const rawTextRef = useRef(rawText);
  rawTextRef.current = rawText;

  useEffect(() => {
    if (!threadId || !sideAsk) {
      hadContentRef.current = false;
      return;
    }
    const el = editableRef.current;
    if (!el) return;
    const evaluate = () => {
      const hasChip = Boolean(el.querySelector(`[${EXCERPT_REF_ATTR}]`));
      const hasContent = hasChip || rawTextRef.current.trim().length > 0;
      if (hasContent) {
        hadContentRef.current = true;
        return;
      }
      // 输入框曾经有过引用内容、现在被删空了：撤销 side-ask 标记。
      if (hadContentRef.current) {
        hadContentRef.current = false;
        clearSideAskThread(threadId);
      }
    };
    evaluate();
    const observer = new MutationObserver(evaluate);
    observer.observe(el, { childList: true, subtree: true });
    return () => observer.disconnect();
  }, [editableRef, sideAsk, threadId]);

  // 纯文字 seed（没有 chip）：文字被改到空时同样退回默认标题。
  useEffect(() => {
    if (!threadId || !sideAsk) return;
    if (editableRef.current?.querySelector(`[${EXCERPT_REF_ATTR}]`)) return;
    if (rawText.trim().length > 0) {
      hadContentRef.current = true;
      return;
    }
    if (hadContentRef.current) {
      hadContentRef.current = false;
      clearSideAskThread(threadId);
    }
  }, [editableRef, rawText, sideAsk, threadId]);
}
