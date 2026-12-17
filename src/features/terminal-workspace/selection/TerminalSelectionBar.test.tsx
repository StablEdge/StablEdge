import { act, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Terminal } from "@xterm/xterm";

const askContentInSidePane = vi.fn((..._args: unknown[]) => true);
const composerState = { targets: [] as { threadId: string }[] };

vi.mock("react-i18next", () => ({
  useTranslation: () => ({ t: (key: string) => key }),
}));
vi.mock("../../../shared/ui/overlay", () => ({
  OverlayPortal: ({ children }: { children: React.ReactNode }) => <>{children}</>,
}));
vi.mock("../../../shared/ui/overlay/browserAvoidance", () => ({
  useOverlayBrowserAvoidance: () => undefined,
}));
vi.mock("../../side-ask/sideAsk", () => ({
  askContentInSidePane: (...args: unknown[]) => askContentInSidePane(...args),
  useCanSplitAside: () => true,
}));
vi.mock("../../chat/composerTargets", () => ({
  useCopyToComposer: () => ({
    targets: composerState.targets,
    choosing: false,
    start: vi.fn(),
    pick: vi.fn(),
    cancel: vi.fn(),
  }),
}));
vi.mock("./captureTerminalSelection", () => ({
  captureTerminalSelection: () => ({
    text: "npm ERR! missing script",
    ref: { threadId: "thread-1", shellId: "sh-1" },
  }),
}));

import { TerminalSelectionBar } from "./TerminalSelectionBar";

function fakeTerm(host: HTMLElement): Terminal {
  const sub = { dispose: () => undefined };
  return {
    element: host,
    hasSelection: () => true,
    clearSelection: vi.fn(),
    onSelectionChange: () => sub,
    onScroll: () => sub,
  } as unknown as Terminal;
}

function selectInTerminal(host: HTMLElement) {
  act(() => {
    fireEvent.pointerUp(host, { button: 0, clientX: 40, clientY: 40 });
    vi.runAllTimers();
  });
}

describe("终端选区浮条（P-046：和编辑器浮条对齐）", () => {
  let host: HTMLElement;
  beforeEach(() => {
    vi.useFakeTimers();
    askContentInSidePane.mockClear();
    composerState.targets = [];
    host = document.createElement("div");
    document.body.append(host);
  });
  afterEach(() => {
    host.remove();
    vi.useRealTimers();
  });

  it("没有对话分屏时也有复制和新建对话；引用到对话、在旁边提问要有分屏才出现", () => {
    render(<TerminalSelectionBar term={fakeTerm(host)} session={null} />);
    selectInTerminal(host);
    expect(screen.getByTestId("terminal-selection-toolbar")).toBeTruthy();
    expect(screen.getByText("selection.copy")).toBeTruthy();
    expect(screen.getByTestId("terminal-selection-new-chat")).toBeTruthy();
    expect(screen.queryByTestId("terminal-selection-copy-to-composer")).toBeNull();
    expect(screen.queryByTestId("terminal-selection-ask-aside")).toBeNull();
  });

  it("有分屏时按编辑器的顺序：复制｜引用到对话 ‖ 新建对话｜在旁边提问", () => {
    composerState.targets = [{ threadId: "thread-1" }];
    render(<TerminalSelectionBar term={fakeTerm(host)} session={null} />);
    selectInTerminal(host);
    const ids = Array.from(
      screen.getByTestId("terminal-selection-toolbar").querySelectorAll("[data-testid]"),
    ).map((el) => el.getAttribute("data-testid"));
    expect(ids).toEqual([
      "terminal-selection-copy-to-composer",
      "terminal-selection-new-chat",
      "terminal-selection-ask-aside",
    ]);
    expect(screen.getByText("editor:office.reference.toChat")).toBeTruthy();
  });

  it("新建对话：带着终端引用在聚焦分屏里新开，项目跟着终端所属对话", () => {
    render(<TerminalSelectionBar term={fakeTerm(host)} session={null} />);
    selectInTerminal(host);
    fireEvent.click(screen.getByTestId("terminal-selection-new-chat"));
    expect(askContentInSidePane).toHaveBeenCalledWith(
      [{ kind: "terminalRef", ref: { threadId: "thread-1", shellId: "sh-1" } }],
      { threadId: "thread-1", mode: "into" },
    );
  });
});
