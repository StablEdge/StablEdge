import { act, fireEvent, render, screen } from "@testing-library/react";
import { useRef } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { FIND_CAPSULE_EXIT_MS } from "../conversation-find/constants";
import type { OfficeFindBarProps } from "./OfficeFindBar";
import { officeFindKeyHints } from "./constants";
import { isOfficeFindCompact } from "./useOfficeFindCompact";
import {
  isOfficeFindStepShortcut,
  isOfficeReplaceShortcut,
  ownsOfficeReplaceShortcut,
  useOfficeFindHotkeys,
  type OfficeFindHotkeyHandlers,
} from "./useOfficeFindHotkeys";

const os = vi.hoisted(() => ({ mac: false }));
vi.mock("../../platform/os", () => ({ isMacOS: () => os.mac }));

vi.mock("react-i18next", () => ({
  useTranslation: () => ({
    t: (key: string, values?: Record<string, unknown>) =>
      values ? `${key}:${JSON.stringify(values)}` : key,
  }),
}));

const { OfficeFindBar } = await import("./OfficeFindBar");

function makeProps(overrides: Partial<OfficeFindBarProps> = {}): OfficeFindBarProps {
  return {
    open: true,
    query: "foo",
    onQueryChange: vi.fn(),
    matchCase: false,
    wholeWord: false,
    onToggleMatchCase: vi.fn(),
    onToggleWholeWord: vi.fn(),
    counter: { current: 2, total: 5, truncated: false },
    onNext: vi.fn(),
    onPrev: vi.fn(),
    onClose: vi.fn(),
    ...overrides,
  };
}

function input(): HTMLInputElement {
  return screen.getByLabelText("office.find.inputLabel") as HTMLInputElement;
}

function count(): string {
  return screen.getByTestId("office-find-count").textContent ?? "";
}

beforeEach(() => {
  window.matchMedia = ((query: string) => ({
    matches: true,
    media: query,
    onchange: null,
    addListener: () => {},
    removeListener: () => {},
    addEventListener: () => {},
    removeEventListener: () => {},
    dispatchEvent: () => false,
  })) as unknown as typeof window.matchMedia;
});

afterEach(() => {
  vi.useRealTimers();
  os.mac = false;
});

describe("OfficeFindBar", () => {
  it("关闭时不渲染，打开后聚焦输入框", () => {
    const { rerender } = render(<OfficeFindBar {...makeProps({ open: false })} />);
    expect(screen.queryByTestId("office-find-bar")).toBeNull();
    rerender(<OfficeFindBar {...makeProps()} />);
    expect(document.activeElement).toBe(input());
  });

  it("计数的几种形态", () => {
    const { rerender } = render(<OfficeFindBar {...makeProps()} />);
    expect(count()).toBe('office.find.count:{"current":2,"total":5}');
    rerender(
      <OfficeFindBar {...makeProps({ counter: { current: 0, total: 5, truncated: false } })} />,
    );
    expect(count()).toBe('office.find.total:{"current":0,"total":5}');
    rerender(
      <OfficeFindBar {...makeProps({ counter: { current: 3, total: 999, truncated: true } })} />,
    );
    expect(count()).toBe('office.find.countTruncated:{"current":3,"total":999}');
    rerender(<OfficeFindBar {...makeProps({ counter: "none" })} />);
    expect(count()).toBe("office.find.noMatches");
    expect(input().getAttribute("aria-invalid")).toBe("true");
    rerender(<OfficeFindBar {...makeProps({ counter: null })} />);
    expect(count()).toBe("");
  });

  it("紧凑形态用短计数", () => {
    render(<OfficeFindBar {...makeProps({ compact: true })} />);
    expect(screen.getByTestId("office-find-bar").getAttribute("data-compact")).toBe("true");
    expect(count()).toBe('office.find.countCompact:{"current":2,"total":5}');
  });

  it("busy 时计数位转圈、不显示位置标签", () => {
    const { rerender } = render(<OfficeFindBar {...makeProps({ locationLabel: "备注" })} />);
    expect(screen.getByTestId("office-find-location").textContent).toBe("备注");
    rerender(<OfficeFindBar {...makeProps({ locationLabel: "备注", busy: true })} />);
    expect(screen.getByLabelText("office.find.busy")).toBeTruthy();
    expect(screen.queryByTestId("office-find-location")).toBeNull();
  });

  it("Enter / Shift+Enter / Esc / Alt+C / Alt+W", () => {
    const props = makeProps();
    render(<OfficeFindBar {...props} />);
    fireEvent.keyDown(input(), { key: "Enter" });
    fireEvent.keyDown(input(), { key: "Enter", shiftKey: true });
    fireEvent.keyDown(input(), { key: "c", code: "KeyC", altKey: true });
    fireEvent.keyDown(input(), { key: "w", code: "KeyW", altKey: true });
    fireEvent.keyDown(input(), { key: "Escape" });
    expect(props.onNext).toHaveBeenCalledTimes(1);
    expect(props.onPrev).toHaveBeenCalledTimes(1);
    expect(props.onToggleMatchCase).toHaveBeenCalledTimes(1);
    expect(props.onToggleWholeWord).toHaveBeenCalledTimes(1);
    expect(props.onClose).toHaveBeenCalledTimes(1);
  });

  it("全字匹配开关文字可替换，开关带 aria-pressed，额外开关排在后面", () => {
    render(
      <OfficeFindBar
        {...makeProps({
          wholeWord: true,
          wholeWordLabel: "单元格匹配",
          extraToggles: <button type="button">extra</button>,
        })}
      />,
    );
    const whole = screen.getByLabelText("单元格匹配");
    expect(whole.getAttribute("aria-pressed")).toBe("true");
    expect(screen.getByLabelText("office.find.matchCase").getAttribute("aria-pressed")).toBe(
      "false",
    );
    const extra = screen.getByText("extra");
    expect(whole.compareDocumentPosition(extra) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  });

  it("没有命中时上一个 / 下一个禁用", () => {
    render(<OfficeFindBar {...makeProps({ counter: "none" })} />);
    expect((screen.getByLabelText("office.find.next") as HTMLButtonElement).disabled).toBe(true);
    expect((screen.getByLabelText("office.find.prev") as HTMLButtonElement).disabled).toBe(true);
    expect((screen.getByLabelText("office.find.close") as HTMLButtonElement).disabled).toBe(false);
  });

  it("减少动态时关闭立即卸载", () => {
    vi.useFakeTimers();
    const { rerender } = render(<OfficeFindBar {...makeProps()} />);
    rerender(<OfficeFindBar {...makeProps({ open: false })} />);
    act(() => {
      vi.advanceTimersByTime(FIND_CAPSULE_EXIT_MS);
    });
    expect(screen.queryByTestId("office-find-bar")).toBeNull();
  });

  it("快捷键提示：Windows 原样，macOS 用菜单符号", () => {
    expect(officeFindKeyHints(false)).toEqual({
      next: "Enter / F3",
      prev: "Shift+Enter / Shift+F3",
      close: "Esc",
      matchCase: "Alt+C",
      wholeWord: "Alt+W",
      replace: "Enter",
      replaceAll: "Ctrl+Alt+Enter",
      openReplace: "Ctrl+H",
    });
    expect(officeFindKeyHints(true)).toEqual({
      next: "↩ / ⌘G",
      prev: "⇧↩ / ⇧⌘G",
      close: "Esc",
      matchCase: "⌥C",
      wholeWord: "⌥W",
      replace: "↩",
      replaceAll: "⌃⌥↩",
      openReplace: "⌥⌘F",
    });
  });

  it("macOS：按钮悬停提示显示 mac 快捷键；⌥C（key=ç）按 code 认仍生效", () => {
    os.mac = true;
    const props = makeProps();
    render(<OfficeFindBar {...props} />);
    expect(screen.getByLabelText("office.find.next").getAttribute("title")).toContain("⌘G");
    expect(screen.getByLabelText("office.find.matchCase").getAttribute("title")).toContain("⌥C");
    fireEvent.keyDown(input(), { key: "ç", code: "KeyC", altKey: true });
    fireEvent.keyDown(input(), { key: "∑", code: "KeyW", altKey: true });
    expect(props.onToggleMatchCase).toHaveBeenCalledTimes(1);
    expect(props.onToggleWholeWord).toHaveBeenCalledTimes(1);
  });

  it("容器窄于阈值才紧凑", () => {
    expect(isOfficeFindCompact(0)).toBe(false);
    expect(isOfficeFindCompact(400)).toBe(true);
    expect(isOfficeFindCompact(800)).toBe(false);
  });
});

function HotkeyHost({ handlers }: { handlers: OfficeFindHotkeyHandlers }) {
  const rootRef = useRef<HTMLDivElement>(null);
  useOfficeFindHotkeys(rootRef, handlers);
  return (
    <div ref={rootRef} data-testid="root">
      <span data-testid="text">季度报告</span>
      <div tabIndex={0} data-testid="canvas" />
    </div>
  );
}

function hotkeyHandlers(open: boolean): OfficeFindHotkeyHandlers {
  return { open, onOpen: vi.fn(), onNext: vi.fn(), onPrev: vi.fn() };
}

describe("useOfficeFindHotkeys", () => {
  it("Ctrl+F 打开并带上根节点内的短选区", () => {
    const handlers = hotkeyHandlers(false);
    render(<HotkeyHost handlers={handlers} />);
    const text = screen.getByTestId("text");
    const range = document.createRange();
    range.selectNodeContents(text);
    window.getSelection()?.removeAllRanges();
    window.getSelection()?.addRange(range);
    const event = new KeyboardEvent("keydown", {
      key: "f",
      ctrlKey: true,
      bubbles: true,
      cancelable: true,
    });
    screen.getByTestId("canvas").dispatchEvent(event);
    expect(event.defaultPrevented).toBe(true);
    expect(handlers.onOpen).toHaveBeenCalledWith("季度报告");
    window.getSelection()?.removeAllRanges();
  });

  it("没有选区时预填为 null；Ctrl+Shift+F 不处理", () => {
    const handlers = hotkeyHandlers(false);
    render(<HotkeyHost handlers={handlers} />);
    const canvas = screen.getByTestId("canvas");
    fireEvent.keyDown(canvas, { key: "f", ctrlKey: true, shiftKey: true });
    expect(handlers.onOpen).not.toHaveBeenCalled();
    fireEvent.keyDown(canvas, { key: "F", ctrlKey: true });
    expect(handlers.onOpen).toHaveBeenCalledWith(null);
  });

  it("F3 / Shift+F3 只在查找条打开时生效", () => {
    const closed = hotkeyHandlers(false);
    const { unmount } = render(<HotkeyHost handlers={closed} />);
    fireEvent.keyDown(screen.getByTestId("canvas"), { key: "F3" });
    expect(closed.onNext).not.toHaveBeenCalled();
    unmount();

    const opened = hotkeyHandlers(true);
    render(<HotkeyHost handlers={opened} />);
    fireEvent.keyDown(screen.getByTestId("canvas"), { key: "F3" });
    fireEvent.keyDown(screen.getByTestId("canvas"), { key: "F3", shiftKey: true });
    expect(opened.onNext).toHaveBeenCalledTimes(1);
    expect(opened.onPrev).toHaveBeenCalledTimes(1);
  });

  it("下一个 / 替换的判定：Windows 口径不变，macOS 加 ⌘G / ⇧⌘G、替换用 ⌥⌘F", () => {
    const ev = (init: KeyboardEventInit) => new KeyboardEvent("keydown", init);
    expect(isOfficeFindStepShortcut(ev({ key: "F3" }), false)).toBe(true);
    expect(isOfficeFindStepShortcut(ev({ key: "g", metaKey: true }), false)).toBe(false);
    expect(isOfficeFindStepShortcut(ev({ key: "g", metaKey: true }), true)).toBe(true);
    expect(isOfficeFindStepShortcut(ev({ key: "G", metaKey: true, shiftKey: true }), true)).toBe(
      true,
    );
    expect(isOfficeFindStepShortcut(ev({ key: "g", ctrlKey: true }), true)).toBe(false);
    expect(isOfficeFindStepShortcut(ev({ key: "F3" }), true)).toBe(true);

    const ctrlH = ev({ key: "h", code: "KeyH", ctrlKey: true });
    const optCmdF = ev({ key: "ƒ", code: "KeyF", metaKey: true, altKey: true });
    expect(isOfficeReplaceShortcut(ctrlH, false)).toBe(true);
    expect(isOfficeReplaceShortcut(optCmdF, false)).toBe(false);
    expect(isOfficeReplaceShortcut(ctrlH, true)).toBe(false);
    expect(isOfficeReplaceShortcut(optCmdF, true)).toBe(true);
    expect(
      isOfficeReplaceShortcut(ev({ key: "F", code: "KeyF", metaKey: true, shiftKey: true }), true),
    ).toBe(false);
    // 窗口级「隐藏」让位只关乎 Windows 的 Ctrl+H
    expect(ownsOfficeReplaceShortcut(optCmdF, true)).toBe(false);
  });

  it("macOS：⌘G / ⇧⌘G 在查找条打开时跳转，⌥⌘F 打开替换", () => {
    os.mac = true;
    const handlers = { ...hotkeyHandlers(true), onOpenReplace: vi.fn() };
    render(<HotkeyHost handlers={handlers} />);
    const canvas = screen.getByTestId("canvas");
    fireEvent.keyDown(canvas, { key: "g", code: "KeyG", metaKey: true });
    fireEvent.keyDown(canvas, { key: "G", code: "KeyG", metaKey: true, shiftKey: true });
    expect(handlers.onNext).toHaveBeenCalledTimes(1);
    expect(handlers.onPrev).toHaveBeenCalledTimes(1);
    fireEvent.keyDown(canvas, { key: "h", code: "KeyH", ctrlKey: true });
    expect(handlers.onOpenReplace).not.toHaveBeenCalled();
    fireEvent.keyDown(canvas, { key: "ƒ", code: "KeyF", metaKey: true, altKey: true });
    expect(handlers.onOpenReplace).toHaveBeenCalledWith(null);
    expect(handlers.onOpen).not.toHaveBeenCalled();
  });

  it("根节点外的按键不处理", () => {
    const handlers = hotkeyHandlers(true);
    render(<HotkeyHost handlers={handlers} />);
    fireEvent.keyDown(document.body, { key: "f", ctrlKey: true });
    expect(handlers.onOpen).not.toHaveBeenCalled();
  });
});
