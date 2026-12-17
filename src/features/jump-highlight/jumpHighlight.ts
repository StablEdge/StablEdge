/**
 * 跳转落点高亮的公共实现：各跳转入口只给出落点（段落根节点 / 气泡面板 / 分割线），
 * 这里决定闪哪一块、按哪种方式闪，并负责到时摘掉。
 */
import { useCallback, useEffect, useMemo, useRef } from "react";
import {
  MODEL_SWITCH_DIVIDER_ATTR,
  USER_BUBBLE_SURFACE_ATTR,
} from "../chat/question-nav/jumpTarget";
import {
  JUMP_HIGHLIGHT_ATTR,
  JUMP_HIGHLIGHT_DURATION_VAR,
  JUMP_HIGHLIGHT_KIND,
  JUMP_HIGHLIGHT_MS,
  type JumpHighlightKind,
} from "./constants";
import "./jumpHighlight.css";

/** 自带圆角底色、直接闪底色的面板。 */
const SURFACE_SELECTOR = `[${USER_BUBBLE_SURFACE_ATTR}],[${MODEL_SWITCH_DIVIDER_ATTR}]`;

export interface JumpHighlightTarget {
  element: HTMLElement;
  kind: JumpHighlightKind;
}

/**
 * 落点 → 实际闪现的元素与方式：本身是面板就闪它；用户气泡的段落根（外层还包着复制 / 分享行）
 * 闪里面的圆角面板；其余（Agent 回复、提示条、方案卡）按 block 垫底色。
 */
export function jumpHighlightTarget(landing: HTMLElement): JumpHighlightTarget {
  if (landing.matches(SURFACE_SELECTOR)) {
    return { element: landing, kind: JUMP_HIGHLIGHT_KIND.SURFACE };
  }
  const surface = landing.querySelector<HTMLElement>(`[${USER_BUBBLE_SURFACE_ATTR}]`);
  if (surface) return { element: surface, kind: JUMP_HIGHLIGHT_KIND.SURFACE };
  return { element: landing, kind: JUMP_HIGHLIGHT_KIND.BLOCK };
}

/** 打上高亮标记与动画时长，返回摘掉它们的函数。同一元素只标一次。 */
export function markJumpHighlight(landings: readonly HTMLElement[]): () => void {
  const marked = new Set<HTMLElement>();
  for (const landing of landings) {
    const { element, kind } = jumpHighlightTarget(landing);
    if (marked.has(element)) continue;
    marked.add(element);
    element.setAttribute(JUMP_HIGHLIGHT_ATTR, kind);
    element.style.setProperty(JUMP_HIGHLIGHT_DURATION_VAR, `${JUMP_HIGHLIGHT_MS}ms`);
  }
  return () => {
    for (const element of marked) {
      element.removeAttribute(JUMP_HIGHLIGHT_ATTR);
      element.style.removeProperty(JUMP_HIGHLIGHT_DURATION_VAR);
    }
  };
}

export interface JumpHighlightControls {
  /** 闪现这些落点；先摘掉上一次的，同一时刻只闪一处，JUMP_HIGHLIGHT_MS 后自动摘掉。 */
  flash: (landings: readonly HTMLElement[]) => void;
  /** 立即摘掉（切走对话、关闭查找、卸载）。 */
  stop: () => void;
}

export function useJumpHighlight(): JumpHighlightControls {
  const clearRef = useRef<(() => void) | null>(null);
  const timerRef = useRef(0);
  const stop = useCallback(() => {
    window.clearTimeout(timerRef.current);
    clearRef.current?.();
    clearRef.current = null;
  }, []);
  useEffect(() => stop, [stop]);
  const flash = useCallback(
    (landings: readonly HTMLElement[]) => {
      stop();
      if (landings.length === 0) return;
      clearRef.current = markJumpHighlight(landings);
      timerRef.current = window.setTimeout(stop, JUMP_HIGHLIGHT_MS);
    },
    [stop],
  );
  return useMemo(() => ({ flash, stop }), [flash, stop]);
}
