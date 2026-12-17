import { useEffect, useRef, type RefObject } from "react";
import { DOCK_BUBBLE_OVERLAY_SELECTOR } from "./constants";

const ESCAPE_KEY = "Escape";

function insideOverlay(target: EventTarget | null): boolean {
  return target instanceof Element && Boolean(target.closest(DOCK_BUBBLE_OVERLAY_SELECTOR));
}

/**
 * 泡泡打开期间的关闭条件：在胶囊和泡泡以外按下鼠标（泡泡衍生的 portal 浮层不算外面），
 * 或按 Esc（Esc 之后焦点回到胶囊，由调用方处理）。
 */
export function useDockDismiss(
  active: boolean,
  rootRef: RefObject<HTMLElement | null>,
  onDismiss: (reason: "outside" | "escape") => void,
): void {
  const dismissRef = useRef(onDismiss);
  useEffect(() => {
    dismissRef.current = onDismiss;
  }, [onDismiss]);

  useEffect(() => {
    if (!active) return;
    const handleMouseDown = (event: MouseEvent) => {
      const target = event.target;
      if (!(target instanceof Node)) return;
      if (rootRef.current?.contains(target) || insideOverlay(target)) return;
      dismissRef.current("outside");
    };
    // 挂在 window 冒泡阶段：浮层自己处理 Esc 并 stopPropagation 时，这次 Esc 只关浮层。
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key !== ESCAPE_KEY || event.isComposing || event.defaultPrevented) return;
      if (insideOverlay(event.target)) return;
      dismissRef.current("escape");
    };
    document.addEventListener("mousedown", handleMouseDown);
    window.addEventListener("keydown", handleKeyDown);
    return () => {
      document.removeEventListener("mousedown", handleMouseDown);
      window.removeEventListener("keydown", handleKeyDown);
    };
  }, [active, rootRef]);
}
