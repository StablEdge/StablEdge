import { useEffect, useRef, type RefObject } from "react";

const ESCAPE_KEY = "Escape";

/**
 * 原地展开浮层的收起规则（用户气泡展开、系统轮吸顶条展开共用）：展开期间按 Esc 或在
 * `rootRef` 之外按下指针就收起。指针按下在捕获阶段监听，浮层下面的元素自己拦截冒泡也收得起来。
 */
export function usePanelDismiss(
  rootRef: RefObject<HTMLElement | null>,
  open: boolean,
  onDismiss: () => void,
): void {
  // 回调走 ref：调用方每次渲染新建的闭包不会让监听反复解绑重挂。
  const dismissRef = useRef(onDismiss);
  useEffect(() => {
    dismissRef.current = onDismiss;
  });
  useEffect(() => {
    if (!open) return;
    const onPointerDown = (event: PointerEvent) => {
      if (!rootRef.current?.contains(event.target as Node)) dismissRef.current();
    };
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === ESCAPE_KEY) dismissRef.current();
    };
    document.addEventListener("pointerdown", onPointerDown, true);
    document.addEventListener("keydown", onKeyDown);
    return () => {
      document.removeEventListener("pointerdown", onPointerDown, true);
      document.removeEventListener("keydown", onKeyDown);
    };
  }, [open, rootRef]);
}
