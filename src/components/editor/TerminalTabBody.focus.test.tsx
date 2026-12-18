// @vitest-environment jsdom
import { act, render } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { TERMINAL_FOCUS_EVENT } from "../../features/terminal-workspace/constants";

type FakeTerminal = { focus: ReturnType<typeof vi.fn> };

const SHELL_ID = "shell-focus";

const mocks = vi.hoisted(() => ({
  invokeCmd: vi.fn(),
  // 组件的挂载 effect 依赖 setViewportGrid，每次渲染返回新引用会反复重建终端。
  store: { sessions: [] as never[], setViewportGrid: () => {} },
  terminals: [] as FakeTerminal[],
  frames: [] as FrameRequestCallback[],
}));

vi.mock("@xterm/xterm", () => ({
  Terminal: class {
    rows = 24;
    cols = 80;
    options: Record<string, unknown> = {};
    focus = vi.fn();
    write = vi.fn((_data: Uint8Array, callback?: () => void) => callback?.());

    constructor() {
      mocks.terminals.push(this);
    }

    loadAddon() {}
    attachCustomKeyEventHandler() {}
    open() {}
    blur() {}
    dispose() {}
    onData() {
      return { dispose() {} };
    }
  },
}));

vi.mock("@xterm/addon-fit", () => ({
  FitAddon: class {
    fit() {}
  },
}));

vi.mock("../../platform/invoke", () => ({
  invokeCmd: mocks.invokeCmd,
}));

vi.mock("../../stores/terminalStore", () => ({
  useTerminalStore: (
    selector: (state: { sessions: never[]; setViewportGrid: () => void }) => unknown,
  ) => selector(mocks.store),
}));

vi.mock("./TerminalSessionInfoPanel", () => ({
  TerminalSessionInfoPanel: () => null,
}));

import { TerminalTabBody } from "./TerminalTabBody";
import { isForeignEditableFocused } from "./terminalFocusGuard";

function flushFrames() {
  act(() => {
    while (mocks.frames.length > 0) mocks.frames.shift()?.(performance.now());
  });
}

function focusExternalEditor(): HTMLElement {
  const editor = document.createElement("div");
  editor.setAttribute("contenteditable", "true");
  editor.tabIndex = 0;
  document.body.appendChild(editor);
  editor.focus();
  return editor;
}

beforeEach(() => {
  mocks.invokeCmd.mockReset();
  // 读取永远挂起，让输出轮询停在第一次请求，测试只关心聚焦。
  mocks.invokeCmd.mockReturnValue(new Promise(() => {}));
  mocks.terminals.length = 0;
  mocks.frames.length = 0;
  const raf = (callback: FrameRequestCallback) => mocks.frames.push(callback);
  vi.stubGlobal("requestAnimationFrame", raf);
  vi.stubGlobal("cancelAnimationFrame", () => {});
  window.requestAnimationFrame = raf;
  window.cancelAnimationFrame = () => {};
  vi.stubGlobal(
    "ResizeObserver",
    class {
      observe() {}
      disconnect() {}
    },
  );
});

afterEach(() => {
  vi.unstubAllGlobals();
  document.body.innerHTML = "";
});

describe("isForeignEditableFocused", () => {
  it("终端外的输入控件或 contentEditable 持有焦点时返回 true", () => {
    const host = document.createElement("div");
    for (const tag of ["input", "textarea", "select"]) {
      expect(isForeignEditableFocused(document.createElement(tag), host)).toBe(true);
    }
    const editor = document.createElement("div");
    editor.setAttribute("contenteditable", "true");
    expect(isForeignEditableFocused(editor, host)).toBe(true);
  });

  it("焦点在终端内、body 或为空时返回 false", () => {
    const host = document.createElement("div");
    const xtermTextarea = document.createElement("textarea");
    host.appendChild(xtermTextarea);
    expect(isForeignEditableFocused(xtermTextarea, host)).toBe(false);
    expect(isForeignEditableFocused(document.body, host)).toBe(false);
    expect(isForeignEditableFocused(null, host)).toBe(false);
  });
});

describe("TerminalTabBody 被动聚焦", () => {
  it("外部 contentEditable 持有焦点时，active 被动切到 true 不抢焦点", () => {
    const view = render(<TerminalTabBody shellId={SHELL_ID} active={false} />);
    const editor = focusExternalEditor();
    expect(document.activeElement).toBe(editor);

    view.rerender(<TerminalTabBody shellId={SHELL_ID} active />);
    flushFrames();

    expect(mocks.terminals[0]?.focus).not.toHaveBeenCalled();
    view.unmount();
  });

  it("焦点在 body 上时，active 切到 true 会聚焦终端", () => {
    const view = render(<TerminalTabBody shellId={SHELL_ID} active={false} />);
    expect(document.activeElement).toBe(document.body);

    view.rerender(<TerminalTabBody shellId={SHELL_ID} active />);
    flushFrames();

    expect(mocks.terminals[0]?.focus).toHaveBeenCalled();
    view.unmount();
  });

  it("历史面板派发 TERMINAL_FOCUS_EVENT 时始终聚焦", () => {
    const view = render(<TerminalTabBody shellId={SHELL_ID} active={false} />);
    focusExternalEditor();

    act(() => {
      window.dispatchEvent(new CustomEvent(TERMINAL_FOCUS_EVENT, { detail: SHELL_ID }));
    });
    flushFrames();

    expect(mocks.terminals[0]?.focus).toHaveBeenCalled();
    view.unmount();
  });
});
