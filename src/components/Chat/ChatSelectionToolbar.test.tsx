import { act, fireEvent, render, screen } from "@testing-library/react";
import { useRef } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const insertIntoComposer = vi.fn(() => true);
vi.mock("../../features/chat/composerInsert", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../features/chat/composerInsert")>()),
  insertIntoComposer: (...args: unknown[]) => insertIntoComposer(...(args as [])),
  threadIdOfNode: () => "thread-1",
}));

import { useComposerInsertRegistry } from "../../features/chat/composerInsert";
import { useIssueDraftRequestStore } from "../../features/issues/issueDraftRequestStore";
import { useChatStore } from "../../stores/chatStore";
import { ChatSelectionToolbar } from "./ChatSelectionToolbar";

/** 若干个对话分屏，第一个聚焦，输入框都已挂载。 */
function setPanes(threadIds: string[]) {
  useChatStore.setState({
    chatGroups: threadIds.map((id, index) => ({ id: `g${index}`, tabIds: [id], activeId: id })),
    focusedChatGroupId: "g0",
    activeThreadId: threadIds[0] ?? null,
  });
  useComposerInsertRegistry.setState({
    ids: Object.fromEntries(threadIds.map((id) => [id, true as const])),
  });
}

function Harness() {
  const ref = useRef<HTMLDivElement>(null);
  return (
    <div ref={ref}>
      <p data-testid="message">hello selectable world</p>
      <div contentEditable suppressContentEditableWarning data-testid="editable">
        draft text
      </div>
      <ChatSelectionToolbar rootRef={ref} />
    </div>
  );
}

function selectText(el: HTMLElement) {
  const range = document.createRange();
  range.selectNodeContents(el);
  const selection = window.getSelection()!;
  selection.removeAllRanges();
  selection.addRange(range);
}

async function releasePointer() {
  await act(async () => {
    fireEvent.pointerUp(document, { button: 0 });
    vi.runAllTimers();
  });
}

beforeEach(() => {
  vi.useFakeTimers();
  insertIntoComposer.mockClear();
  setPanes(["thread-1"]);
  Object.defineProperty(Range.prototype, "getBoundingClientRect", {
    configurable: true,
    value: () => ({ top: 100, bottom: 120, left: 200, width: 80, height: 20, right: 280 }),
  });
  Object.defineProperty(HTMLElement.prototype, "getBoundingClientRect", {
    configurable: true,
    value: () => ({ top: 0, bottom: 1000, left: 0, right: 1000, width: 1000, height: 1000 }),
  });
  Object.assign(navigator, { clipboard: { writeText: vi.fn(async () => undefined) } });
  Object.defineProperty(window, "isSecureContext", { configurable: true, value: true });
});

afterEach(() => {
  window.getSelection()?.removeAllRanges();
  vi.useRealTimers();
});

describe("ChatSelectionToolbar", () => {
  it("shows below a message selection and copies without right-click", async () => {
    render(<Harness />);
    selectText(screen.getByTestId("message"));
    await releasePointer();
    const bar = screen.getByTestId("chat-selection-toolbar");
    expect(bar.style.top).toBe("126px");
    await act(async () => {
      fireEvent.click(screen.getByText("selection.copy"));
    });
    expect(navigator.clipboard.writeText).toHaveBeenCalledWith("hello selectable world");
    expect(screen.getByText("selection.copied")).toBeTruthy();
  });

  it("falls back to execCommand when the clipboard API rejects (unfocused webview)", async () => {
    Object.assign(navigator, {
      clipboard: {
        writeText: vi.fn(async () => {
          throw new DOMException("Document is not focused.", "NotAllowedError");
        }),
      },
    });
    const execCommand = vi.fn(() => true);
    Object.defineProperty(document, "execCommand", { configurable: true, value: execCommand });
    render(<Harness />);
    selectText(screen.getByTestId("message"));
    await releasePointer();
    await act(async () => {
      fireEvent.click(screen.getByText("selection.copy"));
    });
    expect(execCommand).toHaveBeenCalledWith("copy");
    expect(screen.getByText("selection.copied")).toBeTruthy();
  });

  it("does not claim copied when every clipboard path fails", async () => {
    Object.assign(navigator, {
      clipboard: { writeText: vi.fn(async () => Promise.reject(new Error("denied"))) },
    });
    Object.defineProperty(document, "execCommand", { configurable: true, value: () => false });
    render(<Harness />);
    selectText(screen.getByTestId("message"));
    await releasePointer();
    await act(async () => {
      fireEvent.click(screen.getByText("selection.copy"));
    });
    expect(screen.queryByText("selection.copied")).toBeNull();
  });

  it("inserts the selection into the composer of its thread", async () => {
    render(<Harness />);
    selectText(screen.getByTestId("message"));
    await releasePointer();
    fireEvent.click(screen.getByText("selection.copyToComposer"));
    expect(insertIntoComposer).toHaveBeenCalledWith("thread-1", "hello selectable world");
    expect(screen.queryByTestId("chat-selection-toolbar")).toBeNull();
  });

  it("lets the user pick the target pane when several conversations are split", async () => {
    setPanes(["thread-0", "thread-1"]);
    render(<Harness />);
    selectText(screen.getByTestId("message"));
    await releasePointer();
    fireEvent.click(screen.getByText("selection.copyToComposer"));
    expect(insertIntoComposer).not.toHaveBeenCalled();
    const choices = screen.getByTestId("composer-target-choices");
    expect(choices).toHaveTextContent("composerTarget.source");
    fireEvent.click(screen.getByText("1"));
    expect(insertIntoComposer).toHaveBeenCalledWith("thread-0", "hello selectable world");
  });

  it("ignores selections inside editable areas and hides on Escape", async () => {
    render(<Harness />);
    selectText(screen.getByTestId("editable"));
    await releasePointer();
    expect(screen.queryByTestId("chat-selection-toolbar")).toBeNull();

    selectText(screen.getByTestId("message"));
    await releasePointer();
    expect(screen.getByTestId("chat-selection-toolbar")).toBeInTheDocument();
    fireEvent.keyUp(document, { key: "Escape" });
    expect(screen.queryByTestId("chat-selection-toolbar")).toBeNull();
  });

  it("turns the selection into a task draft linked to its thread", async () => {
    useIssueDraftRequestStore.setState({ draft: null, seq: 0 });
    render(<Harness />);
    selectText(screen.getByTestId("message"));
    await releasePointer();
    fireEvent.click(screen.getByTestId("chat-selection-create-issue"));
    const { draft, seq } = useIssueDraftRequestStore.getState();
    expect(seq).toBe(1);
    expect(draft).toEqual({
      title: "hello selectable world",
      description: "hello selectable world",
      source: "selection",
      links: [{ kind: "thread", value: "thread-1", deleted: false }],
    });
    expect(screen.queryByTestId("chat-selection-toolbar")).toBeNull();
  });
});

describe("ChatSelectionToolbar near the window edges", () => {
  const BAR_WIDTH = 400;
  const BAR_HEIGHT = 40;
  const sizeProps = ["offsetWidth", "offsetHeight"] as const;
  const originals = sizeProps.map((prop) =>
    Object.getOwnPropertyDescriptor(HTMLElement.prototype, prop),
  );

  function mockSelectionRect(rect: { top: number; bottom: number; left: number; width: number }) {
    Object.defineProperty(Range.prototype, "getBoundingClientRect", {
      configurable: true,
      value: () => ({ ...rect, right: rect.left + rect.width, height: rect.bottom - rect.top }),
    });
  }

  beforeEach(() => {
    Object.defineProperty(HTMLElement.prototype, "offsetWidth", {
      configurable: true,
      get: () => BAR_WIDTH,
    });
    Object.defineProperty(HTMLElement.prototype, "offsetHeight", {
      configurable: true,
      get: () => BAR_HEIGHT,
    });
  });

  afterEach(() => {
    sizeProps.forEach((prop, index) => {
      const original = originals[index];
      if (original) Object.defineProperty(HTMLElement.prototype, prop, original);
      else delete (HTMLElement.prototype as unknown as Record<string, unknown>)[prop];
    });
  });

  it("moves left to stay inside the window and never wraps its buttons", async () => {
    mockSelectionRect({ top: 100, bottom: 120, left: 990, width: 30 });
    render(<Harness />);
    selectText(screen.getByTestId("message"));
    await releasePointer();
    const bar = screen.getByTestId("chat-selection-toolbar");
    // 中心夹到「窗口宽 − 边距 − 半宽」：整条落在窗口里，右边留 8px。
    const left = parseFloat(bar.style.left);
    expect(left).toBe(window.innerWidth - 8 - BAR_WIDTH / 2);
    expect(left - BAR_WIDTH / 2).toBeGreaterThanOrEqual(8);
    expect(left + BAR_WIDTH / 2).toBeLessThanOrEqual(window.innerWidth - 8);
    expect(bar.className).toContain("w-max");
    const buttons = Array.from(bar.querySelectorAll("button"));
    expect(buttons.length).toBeGreaterThan(1);
    for (const button of buttons) {
      expect(button.className).toContain("whitespace-nowrap");
      expect(button.className).toContain("shrink-0");
    }
  });

  it("flips above the selection when there is no room below", async () => {
    const top = window.innerHeight - 68;
    mockSelectionRect({ top, bottom: top + 20, left: 200, width: 80 });
    render(<Harness />);
    selectText(screen.getByTestId("message"));
    await releasePointer();
    const bar = screen.getByTestId("chat-selection-toolbar");
    const barTop = parseFloat(bar.style.top);
    expect(barTop).toBe(top - 6 - BAR_HEIGHT);
    expect(barTop + BAR_HEIGHT).toBeLessThanOrEqual(window.innerHeight - 8);
  });
});
