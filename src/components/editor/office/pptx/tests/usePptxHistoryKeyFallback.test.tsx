/** 焦点掉到页面上时的撤销 / 重做快捷键：只在最后一次点击 / 聚焦发生在本编辑器里时接管。 */
import { fireEvent, renderHook } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { OFFICE_EDITOR_ATTR } from "../../../../../features/office-save/constants";
import { PPTX_HISTORY_DIRECTION, type PptxHistoryDirection } from "../history/pptxHistoryStore";
import { usePptxHistoryKeyFallback } from "../history/usePptxHistoryKeyFallback";

const mounted: HTMLElement[] = [];

function mount() {
  const editor = document.createElement("div");
  editor.setAttribute(OFFICE_EDITOR_ATTR, "");
  const root = document.createElement("div");
  const button = document.createElement("button");
  editor.append(root, button);
  const outside = document.createElement("div");
  document.body.append(editor, outside);
  mounted.push(editor, outside);
  const onShortcut = vi.fn<(direction: PptxHistoryDirection) => void>();
  renderHook(() => usePptxHistoryKeyFallback(root, onShortcut));
  return { root, button, outside, onShortcut };
}

/** 在 body 上按 Ctrl+字母；返回 false 表示按键被接管（preventDefault）。 */
function pressOnBody(key: string, init: { shiftKey?: boolean } = {}): boolean {
  return fireEvent.keyDown(document.body, { key, ctrlKey: true, ...init });
}

afterEach(() => {
  (document.activeElement as HTMLElement | null)?.blur();
  for (const el of mounted.splice(0)) el.remove();
});

describe("usePptxHistoryKeyFallback", () => {
  it("没在编辑器里点过：不接管", () => {
    const { onShortcut } = mount();
    expect(pressOnBody("z")).toBe(true);
    expect(onShortcut).not.toHaveBeenCalled();
  });

  it("点过编辑器、焦点落在页面上：Ctrl+Z 撤销，Ctrl+Y / Ctrl+Shift+Z 重做", () => {
    const { root, onShortcut } = mount();
    fireEvent.pointerDown(root);
    expect(pressOnBody("z")).toBe(false);
    expect(pressOnBody("y")).toBe(false);
    expect(pressOnBody("z", { shiftKey: true })).toBe(false);
    expect(onShortcut.mock.calls.map(([direction]) => direction)).toEqual([
      PPTX_HISTORY_DIRECTION.UNDO,
      PPTX_HISTORY_DIRECTION.REDO,
      PPTX_HISTORY_DIRECTION.REDO,
    ]);
  });

  it("别的按键不管", () => {
    const { root, onShortcut } = mount();
    fireEvent.pointerDown(root);
    expect(pressOnBody("s")).toBe(true);
    expect(onShortcut).not.toHaveBeenCalled();
  });

  it("之后点了编辑器外面：不再接管", () => {
    const { root, outside, onShortcut } = mount();
    fireEvent.pointerDown(root);
    fireEvent.pointerDown(outside);
    expect(pressOnBody("z")).toBe(true);
    expect(onShortcut).not.toHaveBeenCalled();
  });

  it("焦点在某个控件上：留给编辑器根节点自己的快捷键处理，这里不重复接管", () => {
    const { button, onShortcut } = mount();
    button.focus();
    fireEvent.keyDown(button, { key: "z", ctrlKey: true });
    expect(onShortcut).not.toHaveBeenCalled();
  });

  it("按键已经被别处处理过（defaultPrevented）：不接管", () => {
    const { root, onShortcut } = mount();
    fireEvent.pointerDown(root);
    const claim = (event: KeyboardEvent) => event.preventDefault();
    document.body.addEventListener("keydown", claim);
    pressOnBody("z");
    document.body.removeEventListener("keydown", claim);
    expect(onShortcut).not.toHaveBeenCalled();
  });
});
