import { useEffect, useRef } from "react";

export interface LayoutEditorKeyHandlers {
  /** 弹出命名框等子弹层时关掉，免得 Esc 连编辑页一起关。 */
  enabled: boolean;
  onEscape: () => void;
  onUndo: () => void;
  onRedo: () => void;
}

const UNDO_KEY = "z";
const REDO_ALT_KEY = "y";

/** 输入框里的 Ctrl+Z 归输入框自己。 */
function isTextInput(target: EventTarget | null): boolean {
  if (!(target instanceof HTMLElement)) return false;
  return target.isContentEditable || target.tagName === "INPUT" || target.tagName === "TEXTAREA";
}

/**
 * 编辑页快捷键：Esc 取消，Ctrl/⌘+Z 撤销，Ctrl/⌘+Shift+Z 或 Ctrl/⌘+Y 重做。
 */
export function useLayoutEditorKeys(handlers: LayoutEditorKeyHandlers) {
  const ref = useRef(handlers);
  useEffect(() => {
    ref.current = handlers;
  }, [handlers]);

  const { enabled } = handlers;
  useEffect(() => {
    if (!enabled) return;
    const onKeyDown = (event: KeyboardEvent) => {
      const current = ref.current;
      if (event.key === "Escape") {
        current.onEscape();
        return;
      }
      if (!(event.ctrlKey || event.metaKey) || isTextInput(event.target)) return;
      const key = event.key.toLowerCase();
      if (key === UNDO_KEY) {
        event.preventDefault();
        if (event.shiftKey) current.onRedo();
        else current.onUndo();
      } else if (key === REDO_ALT_KEY) {
        event.preventDefault();
        current.onRedo();
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [enabled]);
}
