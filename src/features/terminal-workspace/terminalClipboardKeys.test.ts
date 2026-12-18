// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const { copyTextToClipboard } = vi.hoisted(() => ({
  copyTextToClipboard: vi.fn(() => Promise.resolve()),
}));
vi.mock("../../components/Layout/projectFiles/fileActions", () => ({ copyTextToClipboard }));

const { handleTerminalClipboardKey } = await import("./terminalClipboardKeys");

function fakeTerminal(selection = "") {
  return {
    hasSelection: vi.fn(() => selection.length > 0),
    getSelection: vi.fn(() => selection),
    paste: vi.fn(),
  };
}

function key(code: string, init: KeyboardEventInit = {}, type = "keydown") {
  return new KeyboardEvent(type, {
    code,
    ctrlKey: true,
    shiftKey: true,
    cancelable: true,
    ...init,
  });
}

describe("终端 Ctrl+Shift+C / V", () => {
  const readText = vi.fn(() => Promise.resolve("ls -la"));

  beforeEach(() => {
    copyTextToClipboard.mockClear();
    readText.mockClear();
    vi.stubGlobal("navigator", { clipboard: { readText } });
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("Ctrl+Shift+C 复制选区，拦下浏览器默认动作，xterm 不再处理", () => {
    const term = fakeTerminal("echo hi");
    const event = key("KeyC");

    expect(handleTerminalClipboardKey(term, event)).toBe(false);
    expect(event.defaultPrevented).toBe(true);
    expect(copyTextToClipboard).toHaveBeenCalledWith("echo hi");
  });

  it("没有选区时 Ctrl+Shift+C 什么也不复制，但照样拦下（不弹检查元素）", () => {
    const event = key("KeyC");

    expect(handleTerminalClipboardKey(fakeTerminal(), event)).toBe(false);
    expect(event.defaultPrevented).toBe(true);
    expect(copyTextToClipboard).not.toHaveBeenCalled();
  });

  it("Ctrl+Shift+V 读剪贴板经 term.paste 粘贴", async () => {
    const term = fakeTerminal();

    expect(handleTerminalClipboardKey(term, key("KeyV"))).toBe(false);
    await vi.waitFor(() => expect(term.paste).toHaveBeenCalledWith("ls -la"));
  });

  it("同一组合键的 keyup 和按住重复只拦不重复执行", () => {
    const term = fakeTerminal("x");

    expect(handleTerminalClipboardKey(term, key("KeyC", {}, "keyup"))).toBe(false);
    expect(handleTerminalClipboardKey(term, key("KeyC", { repeat: true }))).toBe(false);
    expect(copyTextToClipboard).not.toHaveBeenCalled();
  });

  it("其它按键照常交给 xterm：Ctrl+C、Ctrl+Alt+Shift+C、F12", () => {
    const term = fakeTerminal("x");
    const cases = [
      key("KeyC", { shiftKey: false }),
      key("KeyC", { altKey: true }),
      new KeyboardEvent("keydown", { code: "F12", cancelable: true }),
    ];

    for (const event of cases) {
      expect(handleTerminalClipboardKey(term, event)).toBe(true);
      expect(event.defaultPrevented).toBe(false);
    }
    expect(copyTextToClipboard).not.toHaveBeenCalled();
  });
});
