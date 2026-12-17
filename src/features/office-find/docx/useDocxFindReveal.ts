/**
 * Word 查找的跳转：revealNonce 变了就把当前命中滚进视口（放在视口上三分之一处）；
 * 命中在会自己滚动的批注栏里时，批注栏也一起滚。
 */
import { useEffect, useRef, type RefObject } from "react";
import { findScrollBehavior } from "../../conversation-find/findMotion";
import type { DocxFindMatch } from "./docxFindScan";

/** 跳到命中时把它放在视口上三分之一处。 */
const REVEAL_VIEWPORT_RATIO = 1 / 3;

function scrollToY(scroller: HTMLElement, y: number, height: number) {
  const top = scroller.scrollTop;
  if (y >= top && y + height <= top + scroller.clientHeight) return;
  const target = Math.max(0, y - scroller.clientHeight * REVEAL_VIEWPORT_RATIO);
  scroller.scrollTo?.({ top: target, behavior: findScrollBehavior() });
}

export function useDocxFindReveal(
  scrollRootRef: RefObject<HTMLElement | null>,
  current: DocxFindMatch | null,
  revealNonce: number,
): RefObject<DocxFindMatch | null> {
  const currentRef = useRef(current);
  currentRef.current = current;
  useEffect(() => {
    const scroller = scrollRootRef.current;
    const match = currentRef.current;
    if (revealNonce === 0 || !scroller || !match) return;
    if (match.kind === "dom") {
      const node = match.range.startContainer;
      const element = node instanceof Element ? node : node.parentElement;
      const rail = element?.closest<HTMLElement>("[data-docx-markup-rail]");
      if (rail) element?.scrollIntoView?.({ block: "nearest", behavior: findScrollBehavior() });
      const rect = match.range.getBoundingClientRect?.();
      const box = scroller.getBoundingClientRect();
      const y = rect ? rect.top - box.top + scroller.scrollTop : match.y;
      scrollToY(scroller, y, rect?.height ?? 0);
      return;
    }
    scrollToY(scroller, match.y, 0);
  }, [revealNonce, scrollRootRef]);
  return currentRef;
}
