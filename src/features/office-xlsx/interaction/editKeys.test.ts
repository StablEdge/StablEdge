import { describe, expect, it } from "vitest";
import { decideEditKey, type EditKeyInput } from "./editKeys";

const key = (k: string, extra: Partial<EditKeyInput> = {}): EditKeyInput => ({
  key: k,
  ctrlKey: false,
  metaKey: false,
  shiftKey: false,
  altKey: false,
  isComposing: false,
  ...extra,
});

describe("decideEditKey", () => {
  it("Windows：Alt 组合不算打字（原口径）", () => {
    expect(decideEditKey(key("c", { altKey: true }), "ready", false)).toBeNull();
    expect(decideEditKey(key("@", { altKey: true, ctrlKey: true }), "ready", false)).toBeNull();
  });

  it("macOS：⌥ 打出的单个字符（不带 ⌘ / ⌃）开始编辑并放行字符", () => {
    const begin = { type: "begin", keep: false, preventDefault: false };
    expect(decideEditKey(key("@", { altKey: true }), "ready", true)).toEqual(begin);
    expect(decideEditKey(key("ç", { altKey: true }), "ready", true)).toEqual(begin);
    expect(decideEditKey(key("ç", { altKey: true, metaKey: true }), "ready", true)).toBeNull();
    expect(decideEditKey(key("c", { altKey: true, ctrlKey: true }), "ready", true)).toBeNull();
    expect(decideEditKey(key("ArrowDown", { altKey: true }), "ready", true)).toBeNull();
    expect(decideEditKey(key("Dead", { altKey: true }), "ready", true)).toBeNull();
  });

  it("组字期间什么都不拦", () => {
    expect(decideEditKey(key("Enter", { isComposing: true }), "enter")).toBeNull();
    expect(decideEditKey(key("a", { keyCode: 229 }), "ready")).toBeNull();
  });

  it("就绪：打字进入输入且放行字符，Delete 清空，F2 带原值编辑，撤销重做", () => {
    expect(decideEditKey(key("中"), "ready")).toEqual({
      type: "begin",
      keep: false,
      preventDefault: false,
    });
    expect(decideEditKey(key("Delete"), "ready")).toEqual({ type: "clear" });
    expect(decideEditKey(key("F2"), "ready")).toEqual({
      type: "begin",
      keep: true,
      preventDefault: true,
    });
    expect(decideEditKey(key("z", { ctrlKey: true }), "ready")).toEqual({ type: "undo" });
    expect(decideEditKey(key("Z", { ctrlKey: true, shiftKey: true }), "ready")).toEqual({
      type: "redo",
    });
    expect(decideEditKey(key("y", { metaKey: true }), "ready")).toEqual({ type: "redo" });
    expect(decideEditKey(key("ArrowDown"), "ready")).toBeNull();
    expect(decideEditKey(key(" ", { shiftKey: true }), "ready")).toBeNull();
    expect(decideEditKey(key("c", { ctrlKey: true }), "ready")).toBeNull();
  });

  it("输入 / 编辑：回车、Tab 提交并移动，Ctrl+Enter 填满选区，Alt+Enter 换行，Esc 放弃", () => {
    expect(decideEditKey(key("Enter", { shiftKey: true }), "edit")).toEqual({
      type: "commit",
      move: "up",
      fillSelection: false,
    });
    expect(decideEditKey(key("Tab"), "enter")).toEqual({
      type: "commit",
      move: "right",
      fillSelection: false,
    });
    expect(decideEditKey(key("Enter", { ctrlKey: true }), "enter")).toEqual({
      type: "commit",
      move: null,
      fillSelection: true,
    });
    expect(decideEditKey(key("Enter", { altKey: true }), "edit")).toEqual({ type: "newline" });
    expect(decideEditKey(key("Escape"), "edit")).toEqual({ type: "cancel" });
  });

  it("方向键只在「输入」状态提交，「编辑」状态留给光标", () => {
    expect(decideEditKey(key("ArrowLeft"), "enter")).toEqual({
      type: "commit",
      move: "left",
      fillSelection: false,
    });
    expect(decideEditKey(key("ArrowLeft"), "edit")).toBeNull();
  });
});
