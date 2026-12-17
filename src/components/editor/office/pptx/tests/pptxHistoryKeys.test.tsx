/** 撤销 / 重做快捷键与原生 beforeinput 的判定（要用到 DOM 元素，放在 jsdom 这一组）。 */
import { describe, expect, it } from "vitest";
import { pptxHistoryInputOf, pptxHistoryShortcutOf } from "../history/pptxHistoryKeys";
import { PPTX_HISTORY_DIRECTION } from "../history/pptxHistoryStore";

const { UNDO, REDO } = PPTX_HISTORY_DIRECTION;

function key(init: KeyboardEventInit, target: EventTarget | null = document.body) {
  return {
    key: init.key ?? "",
    ctrlKey: init.ctrlKey ?? false,
    metaKey: init.metaKey ?? false,
    shiftKey: init.shiftKey ?? false,
    altKey: init.altKey ?? false,
    isComposing: init.isComposing ?? false,
    target,
  };
}

function input(type: string): HTMLInputElement {
  const el = document.createElement("input");
  el.type = type;
  return el;
}

describe("pptxHistoryShortcutOf", () => {
  it("Ctrl+Z 撤销；Ctrl+Y、Ctrl+Shift+Z 重做；⌘ 同 Ctrl", () => {
    expect(pptxHistoryShortcutOf(key({ key: "z", ctrlKey: true }))).toBe(UNDO);
    expect(pptxHistoryShortcutOf(key({ key: "Z", ctrlKey: true, shiftKey: true }))).toBe(REDO);
    expect(pptxHistoryShortcutOf(key({ key: "y", ctrlKey: true }))).toBe(REDO);
    expect(pptxHistoryShortcutOf(key({ key: "z", metaKey: true }))).toBe(UNDO);
  });

  it("没按 Ctrl、带 Alt、输入法组字中都不算", () => {
    expect(pptxHistoryShortcutOf(key({ key: "z" }))).toBeNull();
    expect(pptxHistoryShortcutOf(key({ key: "z", ctrlKey: true, altKey: true }))).toBeNull();
    expect(pptxHistoryShortcutOf(key({ key: "z", ctrlKey: true, isComposing: true }))).toBeNull();
  });

  it("焦点在文字输入框里留给它自己撤销；在取色器上照样走统一撤销栈", () => {
    const undo = { key: "z", ctrlKey: true };
    expect(pptxHistoryShortcutOf(key(undo, input("text")))).toBeNull();
    expect(pptxHistoryShortcutOf(key(undo, document.createElement("textarea")))).toBeNull();
    expect(pptxHistoryShortcutOf(key(undo, input("color")))).toBe(UNDO);
  });
});

describe("pptxHistoryInputOf", () => {
  it("原生撤销 / 重做的 beforeinput 转成方向，其他输入不管", () => {
    const target = document.createElement("div");
    expect(pptxHistoryInputOf({ inputType: "historyUndo", target })).toBe(UNDO);
    expect(pptxHistoryInputOf({ inputType: "historyRedo", target })).toBe(REDO);
    expect(pptxHistoryInputOf({ inputType: "insertText", target })).toBeNull();
    const field = document.createElement("textarea");
    expect(pptxHistoryInputOf({ inputType: "historyUndo", target: field })).toBeNull();
  });
});
