import type React from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  hasSubmitModifier,
  IME_PROCESS_KEY_CODE,
  isComposingKey,
  isSubmitEnter,
  markCompositionEnd,
} from "./composerKeys";

interface KeyInit {
  key?: string;
  isComposing?: boolean;
  keyCode?: number;
  which?: number;
  shiftKey?: boolean;
  ctrlKey?: boolean;
  metaKey?: boolean;
}

function keyEvent(init: KeyInit = {}) {
  const { isComposing = false, key = "Enter", keyCode = 13, which = keyCode, ...mods } = init;
  return {
    key,
    keyCode,
    which,
    shiftKey: false,
    ctrlKey: false,
    metaKey: false,
    ...mods,
    nativeEvent: { isComposing },
  } as unknown as React.KeyboardEvent;
}

afterEach(() => {
  vi.useRealTimers();
});

describe("isComposingKey", () => {
  it("原生事件处于组合中或 compositionstart 已置位时，回车视为选词", () => {
    expect(isComposingKey(keyEvent({ isComposing: true }), { current: false })).toBe(true);
    expect(isComposingKey(keyEvent(), { current: true })).toBe(true);
  });

  it("isComposing 为 false 但 keyCode 或 which 是 229 时仍视为组字（0065）", () => {
    expect(isComposingKey(keyEvent({ keyCode: IME_PROCESS_KEY_CODE }), { current: false })).toBe(
      true,
    );
    expect(
      isComposingKey(keyEvent({ keyCode: 0, which: IME_PROCESS_KEY_CODE }), { current: false }),
    ).toBe(true);
    expect(isComposingKey(keyEvent({ keyCode: IME_PROCESS_KEY_CODE }))).toBe(true);
  });

  it("compositionend 之后同一拍的回车也吞掉，过了这一拍恢复（0065）", () => {
    vi.useFakeTimers();
    const ref = { current: true };
    markCompositionEnd(ref);
    expect(ref.current).toBe(false);
    expect(isComposingKey(keyEvent(), ref)).toBe(true);
    vi.runAllTimers();
    expect(isComposingKey(keyEvent(), ref)).toBe(false);
  });

  it("同一拍的标记只作用于结束组字的那个编辑区", () => {
    vi.useFakeTimers();
    const ended = { current: true };
    const other = { current: false };
    markCompositionEnd(ended);
    expect(isComposingKey(keyEvent(), other)).toBe(false);
  });

  it("都不在组合中时是普通按键", () => {
    expect(isComposingKey(keyEvent(), { current: false })).toBe(false);
    expect(isComposingKey(keyEvent())).toBe(false);
  });
});

describe("isSubmitEnter", () => {
  it("普通 Enter 与 Ctrl/⌘+Enter 都是发送键，Shift+Enter 换行", () => {
    const ref = { current: false };
    expect(isSubmitEnter(keyEvent(), ref)).toBe(true);
    expect(isSubmitEnter(keyEvent({ ctrlKey: true }), ref)).toBe(true);
    expect(isSubmitEnter(keyEvent({ metaKey: true }), ref)).toBe(true);
    expect(isSubmitEnter(keyEvent({ shiftKey: true }), ref)).toBe(false);
    expect(isSubmitEnter(keyEvent({ key: "a", keyCode: 65 }), ref)).toBe(false);
  });

  it("Ctrl / ⌘ 发送键带修饰（0046）", () => {
    expect(hasSubmitModifier(keyEvent({ ctrlKey: true }))).toBe(true);
    expect(hasSubmitModifier(keyEvent({ metaKey: true }))).toBe(true);
    expect(hasSubmitModifier(keyEvent())).toBe(false);
  });

  it("组字中的回车（含 229 兜底、组字结束同一拍）不发送", () => {
    vi.useFakeTimers();
    expect(isSubmitEnter(keyEvent({ isComposing: true }), { current: false })).toBe(false);
    expect(isSubmitEnter(keyEvent({ keyCode: IME_PROCESS_KEY_CODE }), { current: false })).toBe(
      false,
    );
    expect(
      isSubmitEnter(keyEvent({ ctrlKey: true, keyCode: IME_PROCESS_KEY_CODE }), { current: false }),
    ).toBe(false);
    const ref = { current: true };
    markCompositionEnd(ref);
    expect(isSubmitEnter(keyEvent(), ref)).toBe(false);
    vi.runAllTimers();
    expect(isSubmitEnter(keyEvent(), ref)).toBe(true);
  });
});
