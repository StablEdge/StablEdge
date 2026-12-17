import { describe, expect, it, vi } from "vitest";
import { renderHook } from "@testing-library/react";
import {
  resolveAnnotatorKeyAction,
  useAnnotatorKeys,
  type AnnotatorKeyEventLike,
  type AnnotatorKeyHandlers,
} from "./useAnnotatorKeys";

function keyEvent(partial: Partial<AnnotatorKeyEventLike>): AnnotatorKeyEventLike {
  return {
    key: "",
    ctrlKey: false,
    metaKey: false,
    shiftKey: false,
    altKey: false,
    target: null,
    ...partial,
  };
}

function resolve(partial: Partial<AnnotatorKeyEventLike>, editingText = false) {
  return resolveAnnotatorKeyAction(keyEvent(partial), editingText);
}

describe("resolveAnnotatorKeyAction", () => {
  it("字母切工具", () => {
    expect(resolve({ key: "v" })).toEqual({ kind: "tool", tool: "select" });
    expect(resolve({ key: "R" })).toEqual({ kind: "tool", tool: "rect" });
    expect(resolve({ key: "a" })).toEqual({ kind: "tool", tool: "arrow" });
    expect(resolve({ key: "x" })).toBeNull();
  });

  it("撤销重做：Ctrl/⌘+Z、Ctrl/⌘+Shift+Z、Ctrl+Y", () => {
    expect(resolve({ key: "z", ctrlKey: true })).toEqual({ kind: "undo" });
    expect(resolve({ key: "z", metaKey: true })).toEqual({ kind: "undo" });
    expect(resolve({ key: "Z", ctrlKey: true, shiftKey: true })).toEqual({ kind: "redo" });
    expect(resolve({ key: "y", ctrlKey: true })).toEqual({ kind: "redo" });
  });

  it("Ctrl+字母不切工具", () => {
    expect(resolve({ key: "r", ctrlKey: true })).toBeNull();
  });

  it("Delete / Backspace 删除，Esc 透出", () => {
    expect(resolve({ key: "Delete" })).toEqual({ kind: "delete" });
    expect(resolve({ key: "Backspace" })).toEqual({ kind: "delete" });
    expect(resolve({ key: "Escape" })).toEqual({ kind: "escape" });
  });

  it("正在编辑文字时一律不处理", () => {
    for (const ev of [
      keyEvent({ key: "r" }),
      keyEvent({ key: "z", ctrlKey: true }),
      keyEvent({ key: "Backspace" }),
      keyEvent({ key: "Escape" }),
    ]) {
      expect(resolveAnnotatorKeyAction(ev, true)).toBeNull();
    }
  });

  it("焦点在 textarea / input 里时不处理", () => {
    const textarea = document.createElement("textarea");
    const input = document.createElement("input");
    expect(resolve({ key: "p", target: textarea })).toBeNull();
    expect(resolve({ key: "z", ctrlKey: true, target: input })).toBeNull();
  });
});

function setup(overrides: Partial<AnnotatorKeyHandlers> = {}) {
  const handlers: AnnotatorKeyHandlers = {
    enabled: true,
    editingText: false,
    onTool: vi.fn(),
    onUndo: vi.fn(),
    onRedo: vi.fn(),
    onDelete: vi.fn(),
    ...overrides,
  };
  const hook = renderHook((props: AnnotatorKeyHandlers) => useAnnotatorKeys(props), {
    initialProps: handlers,
  });
  return { handlers, hook };
}

function press(init: KeyboardEventInit, target: EventTarget = window) {
  const event = new KeyboardEvent("keydown", { bubbles: true, cancelable: true, ...init });
  target.dispatchEvent(event);
  return event;
}

describe("useAnnotatorKeys", () => {
  it("处理快捷键并阻止默认行为", () => {
    const { handlers } = setup();
    const event = press({ key: "z", ctrlKey: true });
    expect(handlers.onUndo).toHaveBeenCalledTimes(1);
    expect(event.defaultPrevented).toBe(true);
    press({ key: "o" });
    expect(handlers.onTool).toHaveBeenCalledWith("ellipse");
  });

  it("编辑文字时 Ctrl+Z 和字母留给 textarea", () => {
    const { handlers } = setup({ editingText: true });
    const textarea = document.createElement("textarea");
    document.body.appendChild(textarea);
    const undo = press({ key: "z", ctrlKey: true }, textarea);
    press({ key: "r" }, textarea);
    expect(handlers.onUndo).not.toHaveBeenCalled();
    expect(handlers.onTool).not.toHaveBeenCalled();
    expect(undo.defaultPrevented).toBe(false);
    textarea.remove();
  });

  it("没有 onEscape 时 Esc 不被消费", () => {
    setup();
    expect(press({ key: "Escape" }).defaultPrevented).toBe(false);
  });

  it("有 onEscape 时调用", () => {
    const onEscape = vi.fn();
    setup({ onEscape });
    press({ key: "Escape" });
    expect(onEscape).toHaveBeenCalledTimes(1);
  });

  it("enabled=false 时不监听", () => {
    const { handlers } = setup({ enabled: false });
    press({ key: "Delete" });
    expect(handlers.onDelete).not.toHaveBeenCalled();
  });
});
