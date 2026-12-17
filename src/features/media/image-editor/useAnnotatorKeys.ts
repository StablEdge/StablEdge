import { useEffect, useRef } from "react";
import {
  ANNOTATOR_TOOL_SHORTCUTS,
  ANNOTATOR_TOOLS,
  DELETE_KEYS,
  ESCAPE_KEY,
  REDO_ALT_KEY,
  UNDO_KEY,
  type AnnotatorTool,
} from "./annotatorConstants";

export type AnnotatorKeyAction =
  | { kind: "tool"; tool: AnnotatorTool }
  | { kind: "undo" }
  | { kind: "redo" }
  | { kind: "delete" }
  | { kind: "escape" };

export interface AnnotatorKeyEventLike {
  key: string;
  ctrlKey: boolean;
  metaKey: boolean;
  shiftKey: boolean;
  altKey: boolean;
  target: EventTarget | null;
}

/** 输入框里的按键（含 Ctrl+Z）归输入框自己。 */
export function isTextInputTarget(target: EventTarget | null): boolean {
  if (!(target instanceof HTMLElement)) return false;
  return target.isContentEditable || target.tagName === "INPUT" || target.tagName === "TEXTAREA";
}

const SHORTCUT_TO_TOOL = new Map<string, AnnotatorTool>(
  ANNOTATOR_TOOLS.map((tool) => [ANNOTATOR_TOOL_SHORTCUTS[tool], tool]),
);

/** 纯函数：把按键翻译成编辑器动作；正在编辑文字或焦点在输入框里时一律不处理。 */
export function resolveAnnotatorKeyAction(
  event: AnnotatorKeyEventLike,
  editingText: boolean,
): AnnotatorKeyAction | null {
  if (editingText || isTextInputTarget(event.target)) return null;
  if (event.key === ESCAPE_KEY) return { kind: "escape" };
  const key = event.key.toLowerCase();
  if (event.ctrlKey || event.metaKey) {
    if (event.altKey) return null;
    if (key === UNDO_KEY) return event.shiftKey ? { kind: "redo" } : { kind: "undo" };
    if (key === REDO_ALT_KEY) return { kind: "redo" };
    return null;
  }
  if (event.altKey) return null;
  if (DELETE_KEYS.includes(event.key)) return { kind: "delete" };
  const tool = SHORTCUT_TO_TOOL.get(key);
  return tool ? { kind: "tool", tool } : null;
}

export interface AnnotatorKeyHandlers {
  /** 外层弹出确认框等子弹层时关掉。 */
  enabled: boolean;
  /** 文字框浮层打开时为 true：字母快捷键、Ctrl+Z 交给 textarea。 */
  editingText: boolean;
  onTool: (tool: AnnotatorTool) => void;
  onUndo: () => void;
  onRedo: () => void;
  onDelete: () => void;
  /** 不传时 Esc 不被消费，继续冒泡给外层（查看器用它退出编辑模式）。 */
  onEscape?: () => void;
}

/**
 * 编辑器快捷键。挂在 window 的捕获阶段，抢在输入框 / Monaco 的监听之前处理，
 * 处理了的键 `preventDefault + stopPropagation`，不漏到下层。
 */
export function useAnnotatorKeys(handlers: AnnotatorKeyHandlers) {
  const ref = useRef(handlers);
  useEffect(() => {
    ref.current = handlers;
  }, [handlers]);

  const { enabled } = handlers;
  useEffect(() => {
    if (!enabled) return;
    const onKeyDown = (event: KeyboardEvent) => {
      const current = ref.current;
      const action = resolveAnnotatorKeyAction(event, current.editingText);
      if (!action) return;
      if (action.kind === "escape" && !current.onEscape) return;
      event.preventDefault();
      event.stopPropagation();
      switch (action.kind) {
        case "tool":
          current.onTool(action.tool);
          break;
        case "undo":
          current.onUndo();
          break;
        case "redo":
          current.onRedo();
          break;
        case "delete":
          current.onDelete();
          break;
        case "escape":
          current.onEscape?.();
          break;
      }
    };
    window.addEventListener("keydown", onKeyDown, true);
    return () => window.removeEventListener("keydown", onKeyDown, true);
  }, [enabled]);
}
