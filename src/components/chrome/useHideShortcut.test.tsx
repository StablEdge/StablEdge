import { act, render, renderHook, screen } from "@testing-library/react";
import { useRef } from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import {
  ownsOfficeReplaceShortcut,
  useOfficeFindHotkeys,
} from "../../features/office-find/useOfficeFindHotkeys";
import { CMD } from "../../platform/commands";
import { useUiPreferences } from "../../stores/uiPreferencesStore";
import { PREF_KEY_HIDE_SHORTCUT_BEHAVIOR } from "./hideShortcut";
import { CLEAN_MODE_CLASS, useHideShortcut } from "./useHideShortcut";

const invokeCommand = vi.hoisted(() => vi.fn());
const isMacOS = vi.hoisted(() => vi.fn(() => false));
vi.mock("../../platform/os", () => ({ isMacOS }));
vi.mock("../../platform/invoke", () => ({
  invokeCommand,
  invokeCmd: vi.fn(() => Promise.resolve()),
}));

function press(init: KeyboardEventInit) {
  act(() => {
    window.dispatchEvent(new KeyboardEvent("keydown", { bubbles: true, ...init }));
  });
}

const CTRL_H = { key: "h", code: "KeyH", ctrlKey: true };

function pressOn(target: Element, init: KeyboardEventInit): KeyboardEvent {
  const event = new KeyboardEvent("keydown", { bubbles: true, cancelable: true, ...init });
  act(() => {
    target.dispatchEvent(event);
  });
  return event;
}

/** 一个声明了替换能力的 Office 编辑器（外加一个编辑器外的节点）。 */
function EditorHost({ onOpenReplace }: { onOpenReplace?: (prefill: string | null) => void }) {
  const rootRef = useRef<HTMLDivElement>(null);
  useOfficeFindHotkeys(rootRef, {
    open: false,
    onOpen: () => {},
    onOpenReplace,
    onNext: () => {},
    onPrev: () => {},
  });
  return (
    <>
      <div ref={rootRef} data-office-editor="">
        <div tabIndex={0} data-testid="canvas" />
      </div>
      <div tabIndex={0} data-testid="outside" />
    </>
  );
}

describe("useHideShortcut", () => {
  beforeEach(() => {
    invokeCommand.mockReset();
    invokeCommand.mockResolvedValue(undefined);
    useUiPreferences.setState({ values: {} });
    document.documentElement.classList.remove(CLEAN_MODE_CLASS);
    isMacOS.mockReturnValue(false);
  });

  it("macOS：⌃⌘H 触发；⌘H 不拦截、不 preventDefault，交给系统「隐藏」", () => {
    isMacOS.mockReturnValue(true);
    useUiPreferences.setState({ values: { [PREF_KEY_HIDE_SHORTCUT_BEHAVIOR]: "minimize" } });
    renderHook(() => useHideShortcut());

    const cmdH = new KeyboardEvent("keydown", {
      key: "h",
      code: "KeyH",
      metaKey: true,
      bubbles: true,
      cancelable: true,
    });
    act(() => {
      window.dispatchEvent(cmdH);
    });
    expect(cmdH.defaultPrevented).toBe(false);
    press(CTRL_H);
    expect(invokeCommand).not.toHaveBeenCalled();

    press({ ...CTRL_H, metaKey: true });
    expect(invokeCommand).toHaveBeenCalledWith(CMD.WINDOW_MINIMIZE);
  });

  it("首次按下询问；选「只留磨砂背景」后记住并进入极简态，再按恢复", () => {
    const { result } = renderHook(() => useHideShortcut());

    press(CTRL_H);
    expect(result.current.dialogOpen).toBe(true);
    expect(result.current.cleanMode).toBe(false);

    act(() => result.current.choose("clean"));
    expect(useUiPreferences.getState().values[PREF_KEY_HIDE_SHORTCUT_BEHAVIOR]).toBe("clean");
    expect(result.current.dialogOpen).toBe(false);
    expect(document.documentElement.classList.contains(CLEAN_MODE_CLASS)).toBe(true);

    press(CTRL_H);
    expect(result.current.cleanMode).toBe(false);
    expect(document.documentElement.classList.contains(CLEAN_MODE_CLASS)).toBe(false);

    press(CTRL_H);
    expect(result.current.dialogOpen).toBe(false);
    expect(result.current.cleanMode).toBe(true);
    press({ key: "Escape", code: "Escape" });
    expect(result.current.cleanMode).toBe(false);
  });

  it("已记住「最小化」时直接最小化窗口", () => {
    useUiPreferences.setState({ values: { [PREF_KEY_HIDE_SHORTCUT_BEHAVIOR]: "minimize" } });
    const { result } = renderHook(() => useHideShortcut());

    press(CTRL_H);
    expect(result.current.dialogOpen).toBe(false);
    expect(result.current.cleanMode).toBe(false);
    expect(invokeCommand).toHaveBeenCalledWith(CMD.WINDOW_MINIMIZE);
  });

  it("焦点在声明了替换的 Office 编辑器里：Ctrl+H 打开替换，不隐藏窗口", () => {
    const onOpenReplace = vi.fn();
    const { result } = renderHook(() => useHideShortcut());
    render(<EditorHost onOpenReplace={onOpenReplace} />);

    const event = pressOn(screen.getByTestId("canvas"), CTRL_H);
    expect(onOpenReplace).toHaveBeenCalledWith(null);
    expect(event.defaultPrevented).toBe(true);
    expect(result.current.dialogOpen).toBe(false);
  });

  it("编辑器外、或编辑器没声明替换：Ctrl+H 照旧隐藏窗口", () => {
    useUiPreferences.setState({ values: { [PREF_KEY_HIDE_SHORTCUT_BEHAVIOR]: "minimize" } });
    const onOpenReplace = vi.fn();
    renderHook(() => useHideShortcut());
    const { unmount } = render(<EditorHost onOpenReplace={onOpenReplace} />);
    pressOn(screen.getByTestId("outside"), CTRL_H);
    expect(onOpenReplace).not.toHaveBeenCalled();
    expect(invokeCommand).toHaveBeenCalledTimes(1);
    unmount();

    render(<EditorHost />);
    pressOn(screen.getByTestId("canvas"), CTRL_H);
    expect(invokeCommand).toHaveBeenCalledTimes(2);
    expect(invokeCommand).toHaveBeenLastCalledWith(CMD.WINDOW_MINIMIZE);
  });

  it("Cmd+H 在编辑器里也照旧隐藏窗口；macOS 上 Ctrl+H 不让位", () => {
    const onOpenReplace = vi.fn();
    const { result } = renderHook(() => useHideShortcut());
    render(<EditorHost onOpenReplace={onOpenReplace} />);
    const canvas = screen.getByTestId("canvas");

    pressOn(canvas, { key: "h", code: "KeyH", metaKey: true });
    expect(onOpenReplace).not.toHaveBeenCalled();
    expect(result.current.dialogOpen).toBe(true);

    const macCtrlH = new KeyboardEvent("keydown", { bubbles: true, ...CTRL_H });
    Object.defineProperty(macCtrlH, "target", { value: canvas });
    expect(ownsOfficeReplaceShortcut(macCtrlH, true)).toBe(false);
    expect(ownsOfficeReplaceShortcut(macCtrlH, false)).toBe(true);
  });

  it("带 Shift / Alt 的组合键不触发", () => {
    const { result } = renderHook(() => useHideShortcut());
    press({ ...CTRL_H, shiftKey: true });
    press({ ...CTRL_H, altKey: true });
    expect(result.current.dialogOpen).toBe(false);
  });
});
