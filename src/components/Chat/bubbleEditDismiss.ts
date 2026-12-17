import { useEffect, type RefObject } from "react";
import { BUBBLE_EDIT_OVERLAY_SELECTOR } from "./constants";

const ESCAPE_KEY = "Escape";

export function isInsideEditOverlay(target: EventTarget | null): boolean {
  return target instanceof Element && Boolean(target.closest(BUBBLE_EDIT_OVERLAY_SELECTOR));
}

/**
 * 编辑态的退出条件：在本气泡与其衍生浮层之外的任意位置按下鼠标，或按 Esc。
 * 窗口失焦不退出——切到别的应用再回来时草稿还在。
 */
export function useBubbleEditDismiss(
  active: boolean,
  bubbleRef: RefObject<HTMLElement | null>,
  onDismiss: () => void,
): void {
  useEffect(() => {
    if (!active) return;
    const handleMouseDown = (event: MouseEvent) => {
      const target = event.target;
      if (!(target instanceof Node)) return;
      if (bubbleRef.current?.contains(target)) return;
      if (isInsideEditOverlay(target)) return;
      onDismiss();
    };
    // 挂在 window 冒泡阶段：floating-ui 浮层在 document 上处理 Esc 并 stopPropagation，
    // 浮层开着时这次 Esc 只关浮层，到不了这里。
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key !== ESCAPE_KEY || event.isComposing || event.defaultPrevented) return;
      if (isInsideEditOverlay(event.target)) return;
      onDismiss();
    };
    document.addEventListener("mousedown", handleMouseDown);
    window.addEventListener("keydown", handleKeyDown);
    return () => {
      document.removeEventListener("mousedown", handleMouseDown);
      window.removeEventListener("keydown", handleKeyDown);
    };
  }, [active, bubbleRef, onDismiss]);
}
