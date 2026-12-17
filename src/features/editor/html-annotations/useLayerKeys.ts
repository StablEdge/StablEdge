/**
 * 注释模式的键盘处理（捕获阶段挂在 window 上），只管焦点位于预览区域内的按键。
 *
 * - Esc：不在输入法组字时处理（B4，见 `escapeScope.ts`）；具体退哪一级由 `onEscape` 决定
 *   （拖拽中 → 评论框 → 选中 → 注释模式）。
 * - 其他按键交给 `onKey`（如 ↑ / ↓ 切父子元素），它返回 true 才拦下事件。
 */
import { useEffect, useRef, type RefObject } from "react";
import { focusInPreview, isPreviewEscape } from "./escapeScope";

export interface LayerKeyHandlers {
  onEscape: () => void;
  /** 处理了返回 true：拦下事件（preventDefault + stopPropagation）。 */
  onKey?: (event: KeyboardEvent) => boolean;
}

export function useLayerKeys(
  iframeRef: RefObject<HTMLIFrameElement | null>,
  active: boolean,
  handlers: LayerKeyHandlers,
): void {
  const handlersRef = useRef(handlers);
  handlersRef.current = handlers;

  useEffect(() => {
    if (!active) return;
    const onKey = (event: KeyboardEvent) => {
      const iframe = iframeRef.current;
      if (isPreviewEscape(event, iframe)) {
        event.preventDefault();
        event.stopPropagation();
        handlersRef.current.onEscape();
        return;
      }
      if (!focusInPreview(iframe) || !handlersRef.current.onKey?.(event)) return;
      event.preventDefault();
      event.stopPropagation();
    };
    window.addEventListener("keydown", onKey, true);
    return () => window.removeEventListener("keydown", onKey, true);
  }, [active, iframeRef]);
}
