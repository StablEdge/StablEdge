import { useLayoutEffect, useRef, useState, type RefObject } from "react";
import { CONVERSATION_MIN_WIDTH } from "../chat-workspace/project-files/constants";
import { CONVERSATION_PANE_SELECTOR, PEEK_DOCK_GAP_PX } from "./constants";
import { PEEK_DOCK_SIDE, type PeekDockSettings } from "./peekDockPrefs";
import { dockPeek, type PeekDock, type PeekRectLike } from "./peekGeometry";

interface Rects {
  frame: PeekRectLike;
  conversation: PeekRectLike | null;
}

function toRect(element: Element): PeekRectLike {
  const rect = element.getBoundingClientRect();
  return { left: rect.left, top: rect.top, width: rect.width, height: rect.height };
}

function sameRect(a: PeekRectLike | null, b: PeekRectLike | null): boolean {
  if (!a || !b) return a === b;
  return a.left === b.left && a.top === b.top && a.width === b.width && a.height === b.height;
}

export { prefersReducedMotion } from "../../shared/ui/motion/prefersReducedMotion";

export interface PeekDockState {
  dock: PeekDock | null;
  frame: PeekRectLike | null;
  /** 当前对话区元素（换算拖拽比例用）。 */
  conversationRef: RefObject<HTMLElement | null>;
}

/**
 * 跟踪工作区外框与对话区的几何，按设置算出临时编辑器的位置，并让对话区让位。
 *
 * 让位用的是对话区容器的内边距：容器本身的盒子不变（测量稳定、其它面板不动），只把里面
 * 的对话内容挤窄。内边距直接写 DOM，不走 React 状态，避免整棵布局树重渲。
 *
 * 内边距一次到位、不做过渡：padding 是布局属性，逐帧过渡会让长对话（工具卡、代码块、表格）
 * 在整个划入动画里每帧重排；一次到位只重排一次，之后只有临时编辑器自己在动。
 */
export function usePeekDock(
  hostRef: RefObject<HTMLElement | null>,
  settings: PeekDockSettings,
): PeekDockState {
  const [rects, setRects] = useState<Rects | null>(null);
  const conversationRef = useRef<HTMLElement | null>(null);

  useLayoutEffect(() => {
    const host = hostRef.current;
    const frame = host?.parentElement;
    if (!host || !frame) return;
    const conversation = frame.querySelector<HTMLElement>(CONVERSATION_PANE_SELECTOR);
    conversationRef.current = conversation;
    const update = () => {
      const next: Rects = {
        frame: toRect(host),
        conversation: conversation ? toRect(conversation) : null,
      };
      setRects((current) =>
        current &&
        sameRect(current.frame, next.frame) &&
        sameRect(current.conversation, next.conversation)
          ? current
          : next,
      );
    };
    update();
    const observer = typeof ResizeObserver === "undefined" ? null : new ResizeObserver(update);
    observer?.observe(host);
    if (conversation) observer?.observe(conversation);
    return () => {
      observer?.disconnect();
      if (conversation) {
        conversation.style.paddingLeft = "";
        conversation.style.paddingRight = "";
      }
      conversationRef.current = null;
    };
  }, [hostRef]);

  const dock = rects
    ? dockPeek(rects.frame, rects.conversation, settings, CONVERSATION_MIN_WIDTH, PEEK_DOCK_GAP_PX)
    : null;
  const reserve = dock?.reserve ?? 0;
  const isRight = settings.side === PEEK_DOCK_SIDE.RIGHT;

  useLayoutEffect(() => {
    const conversation = conversationRef.current;
    if (!conversation) return;
    const value = reserve > 0 ? `${reserve}px` : "";
    conversation.style.paddingLeft = isRight ? "" : value;
    conversation.style.paddingRight = isRight ? value : "";
  }, [reserve, isRight]);

  return { dock, frame: rects?.frame ?? null, conversationRef };
}
