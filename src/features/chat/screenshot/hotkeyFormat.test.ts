import { describe, expect, it } from "vitest";
import { captureHotkey, formatHotkey, formatPendingHotkey, hotkeyMainKeyOf } from "./hotkeyFormat";

const NONE = { ctrlKey: false, altKey: false, shiftKey: false, metaKey: false };

describe("captureHotkey", () => {
  it("Alt+A 规范化成 Alt+A", () => {
    expect(captureHotkey({ ...NONE, altKey: true, code: "KeyA" })).toEqual({
      kind: "complete",
      hotkey: "Alt+A",
    });
  });

  it("修饰键按 Ctrl Alt Shift Win 排序", () => {
    const all = { ctrlKey: true, altKey: true, shiftKey: true, metaKey: true };
    expect(captureHotkey({ ...all, code: "KeyX" })).toEqual({
      kind: "complete",
      hotkey: "Ctrl+Alt+Shift+Win+X",
    });
  });

  it("数字与 F 键可用，主键按物理键取", () => {
    expect(captureHotkey({ ...NONE, ctrlKey: true, code: "Digit7" })).toEqual({
      kind: "complete",
      hotkey: "Ctrl+7",
    });
    expect(captureHotkey({ ...NONE, ctrlKey: true, shiftKey: true, code: "F12" })).toEqual({
      kind: "complete",
      hotkey: "Ctrl+Shift+F12",
    });
    expect(hotkeyMainKeyOf("F24")).toBe("F24");
    expect(hotkeyMainKeyOf("F25")).toBeNull();
  });

  it("只有 Shift 或没有修饰键时拒绝", () => {
    expect(captureHotkey({ ...NONE, shiftKey: true, code: "KeyA" })).toEqual({
      kind: "invalid",
      reason: "no_primary_modifier",
    });
    expect(captureHotkey({ ...NONE, code: "KeyA" })).toEqual({
      kind: "invalid",
      reason: "no_primary_modifier",
    });
  });

  it("不支持的主键拒绝", () => {
    expect(captureHotkey({ ...NONE, altKey: true, code: "Space" })).toEqual({
      kind: "invalid",
      reason: "unsupported_key",
    });
  });

  it("只按修饰键时继续等主键", () => {
    expect(captureHotkey({ ...NONE, ctrlKey: true, altKey: true, code: "AltLeft" })).toEqual({
      kind: "pending",
      modifiers: ["Ctrl", "Alt"],
    });
  });

  it("单独 Esc 取消、单独 Backspace / Delete 清除", () => {
    expect(captureHotkey({ ...NONE, code: "Escape" })).toEqual({ kind: "cancel" });
    expect(captureHotkey({ ...NONE, code: "Backspace" })).toEqual({ kind: "clear" });
    expect(captureHotkey({ ...NONE, code: "Delete" })).toEqual({ kind: "clear" });
  });
});

describe("formatHotkey", () => {
  it("显示时两边加空格，未设置为空串", () => {
    expect(formatHotkey("Ctrl+Alt+A")).toBe("Ctrl + Alt + A");
    expect(formatHotkey("")).toBe("");
    expect(formatPendingHotkey(["Ctrl", "Alt"])).toBe("Ctrl + Alt + …");
  });
});
