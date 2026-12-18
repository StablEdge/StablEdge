import { act, render } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { CMD } from "../../platform/commands";
import { useThemeStore } from "../../stores/themeStore";
import { PANE_TERMINAL_CLASS } from "../../shared/ui/paneScrollbarMetrics";

type FakeTerminal = {
  options: {
    allowTransparency?: boolean;
    cursorBlink?: boolean;
    theme?: { background?: string; foreground?: string };
    overviewRuler?: { width?: number };
    windowsPty?: { backend?: string };
  };
  write: ReturnType<typeof vi.fn>;
};

const mocks = vi.hoisted(() => ({
  invokeCmd: vi.fn(),
  setViewportGrid: vi.fn(),
  sessions: [] as Array<{ shell_id: string; kind: string; cwd: string }>,
  terminals: [] as FakeTerminal[],
}));

vi.mock("@xterm/xterm", () => ({
  Terminal: class {
    rows = 24;
    cols = 80;
    options: {
      allowTransparency?: boolean;
      cursorBlink?: boolean;
      theme?: { background?: string; foreground?: string };
      overviewRuler?: { width?: number };
      windowsPty?: { backend?: string };
    };
    write = vi.fn((_data: Uint8Array, callback?: () => void) => callback?.());

    constructor(options: {
      allowTransparency?: boolean;
      cursorBlink?: boolean;
      theme?: { background?: string; foreground?: string };
      overviewRuler?: { width?: number };
      windowsPty?: { backend?: string };
    }) {
      this.options = {
        allowTransparency: options.allowTransparency,
        cursorBlink: options.cursorBlink,
        theme: options.theme,
        overviewRuler: options.overviewRuler,
        windowsPty: options.windowsPty,
      };
      mocks.terminals.push(this);
    }

    loadAddon() {}
    attachCustomKeyEventHandler() {}
    open() {}
    focus() {}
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
    selector: (state: {
      sessions: typeof mocks.sessions;
      setViewportGrid: typeof mocks.setViewportGrid;
    }) => unknown,
  ) => selector({ sessions: mocks.sessions, setViewportGrid: mocks.setViewportGrid }),
}));

vi.mock("./TerminalSessionInfoPanel", () => ({
  TerminalSessionInfoPanel: () => null,
}));

import { TerminalTabBody } from "./TerminalTabBody";
import { terminalTheme } from "./terminalTheme";

beforeEach(() => {
  mocks.invokeCmd.mockReset();
  mocks.setViewportGrid.mockReset();
  mocks.sessions.length = 0;
  mocks.terminals.length = 0;
  useThemeStore.setState({ mode: "light", systemPrefersDark: false });
  vi.stubGlobal(
    "ResizeObserver",
    class {
      observe() {}
      disconnect() {}
    },
  );
});

describe("TerminalTabBody output pump", () => {
  it("uses matching light and dark terminal palettes", () => {
    expect(terminalTheme(false)).toMatchObject({
      background: "rgba(0, 0, 0, 0)",
      foreground: "#18181b",
      red: "#dc2626",
      brightBlue: "#3b82f6",
      white: "#52525b",
      brightWhite: "#18181b",
    });
    expect(terminalTheme(true)).toMatchObject({
      background: "rgba(0, 0, 0, 0)",
      foreground: "#d8d8de",
      red: "#f87171",
      brightBlue: "#93c5fd",
    });
  });

  it("does not poll while the terminal tab is hidden", async () => {
    const { container } = render(<TerminalTabBody shellId="shell-one" active={false} />);
    await act(async () => Promise.resolve());

    // 终端工作区贴着分界线，用宽滚动条；对话卡片（LiveTerminalView）不带这个类。
    expect(container.querySelector("[data-terminal-canvas-host]")).toHaveClass(
      "terminal-canvas-host",
      PANE_TERMINAL_CLASS,
      "pl-4",
      "pr-0",
      "py-2",
    );
    expect(
      mocks.invokeCmd.mock.calls.filter(([command]) => command === CMD.TERMINAL_READ_CHUNK),
    ).toHaveLength(0);
    expect(mocks.terminals[0]?.options.cursorBlink).toBe(false);
    expect(mocks.terminals[0]?.options.allowTransparency).toBe(true);
    expect(mocks.terminals[0]?.options.theme?.background).toBe("rgba(0, 0, 0, 0)");
    // 不设 overviewRuler：FitAddon 才按 xterm 默认 14px 扣滚动条，12px 宽滚动条不改列数。
    expect(mocks.terminals[0]?.options.overviewRuler).toBeUndefined();
  });

  it("在 Windows 本地终端启用 ConPTY 空白行补偿", () => {
    mocks.sessions.push({ shell_id: "shell-local", kind: "local", cwd: "D:\\workspace" });
    vi.spyOn(window.navigator, "userAgent", "get").mockReturnValue("Windows");

    render(<TerminalTabBody shellId="shell-local" active={false} />);

    expect(mocks.terminals[0]?.options.windowsPty).toEqual({ backend: "conpty" });
  });

  it("uses bounded long polling and waits for xterm write completion", async () => {
    let resolveSecond!: (value: never) => void;
    const second = new Promise<never>((resolve) => {
      resolveSecond = resolve;
    });
    mocks.invokeCmd.mockImplementation((command: string) => {
      if (command !== CMD.TERMINAL_READ_CHUNK) return Promise.resolve(undefined);
      const reads = mocks.invokeCmd.mock.calls.filter(
        ([called]) => called === CMD.TERMINAL_READ_CHUNK,
      ).length;
      if (reads === 1) {
        return Promise.resolve({
          shell_id: "shell-one",
          status: "running",
          exit_code: null,
          data_base64: btoa("hello"),
          cursor: 5,
          truncated: false,
        });
      }
      return second;
    });

    const view = render(<TerminalTabBody shellId="shell-one" active />);
    await vi.waitFor(() =>
      expect(
        mocks.invokeCmd.mock.calls.filter(([command]) => command === CMD.TERMINAL_READ_CHUNK),
      ).toHaveLength(2),
    );

    expect(mocks.invokeCmd).toHaveBeenCalledWith(CMD.TERMINAL_READ_CHUNK, {
      shellId: "shell-one",
      fromCursor: 0,
      waitMs: 1000,
    });
    expect(mocks.terminals[0]?.write).toHaveBeenCalledOnce();
    expect(mocks.terminals[0]?.options.cursorBlink).toBe(true);

    view.unmount();
    resolveSecond(undefined as never);
  });
});
