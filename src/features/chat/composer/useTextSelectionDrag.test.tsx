import { cleanup, render } from "@testing-library/react";
import { createRef } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ComposerEditable } from "./ComposerEditable";
import { DRAG_GHOST_ATTR, DRAG_LOUPE_ATTR } from "./chipDragVisuals";
import { TEXT_DRAG_PREVIEW_ATTR } from "./useTextSelectionDrag";
import { THREAD_VIEW_ID_ATTR } from "../composerInsert";

const FAR = 60;

/**
 * jsdom 没有 execCommand：按浏览器语义补一个带撤销栈的最小实现——每条命令一步，
 * undo 恢复命令前的内容并发 `historyUndo` 的 input。用来验证换位只占一步撤销。
 */
function installEditHistory(el: HTMLElement) {
  const stack: string[] = [];
  const execCommand = vi.fn((command: string, _ui?: boolean, value?: string) => {
    const sel = window.getSelection()!;
    if (command === "undo") {
      const html = stack.pop();
      if (html === undefined) return false;
      el.innerHTML = html;
      el.dispatchEvent(new InputEvent("input", { bubbles: true, inputType: "historyUndo" }));
      return true;
    }
    if (command !== "insertText" && command !== "insertHTML") return false;
    stack.push(el.innerHTML);
    const range = sel.getRangeAt(0);
    range.deleteContents();
    const node =
      command === "insertText"
        ? document.createTextNode(value ?? "")
        : range.createContextualFragment(value ?? "");
    range.insertNode(node);
    el.normalize();
    return true;
  });
  Object.defineProperty(document, "execCommand", { configurable: true, value: execCommand });
  return execCommand;
}

function setup() {
  const editableRef = createRef<HTMLDivElement>();
  const onMutate = vi.fn();
  const { container } = render(
    <div>
      <div {...{ [THREAD_VIEW_ID_ATTR]: "t1" }}>
        <p data-testid="message">鸿蒙开源字</p>
      </div>
      <ComposerEditable
        editableRef={editableRef}
        composingRef={{ current: false }}
        onMutate={onMutate}
      />
    </div>,
  );
  const el = editableRef.current!;
  const message = container.querySelector<HTMLElement>("[data-testid='message']")!;
  return { el, message, onMutate };
}

function select(node: Node, start: number, end: number) {
  const range = document.createRange();
  range.setStart(node, start);
  range.setEnd(node, end);
  const sel = window.getSelection()!;
  sel.removeAllRanges();
  sel.addRange(range);
}

function pointer(target: EventTarget, type: string, x: number, y: number) {
  target.dispatchEvent(new MouseEvent(type, { clientX: x, clientY: y, button: 0, bubbles: true }));
}

/** 让 caretRangeFromPoint / elementFromPoint 指向编辑区第 `offset` 个字（或编辑区之外）。 */
function pointAt(el: HTMLElement, offset: number | null) {
  document.elementFromPoint = vi.fn(() => (offset === null ? document.body : el));
  (document as unknown as { caretRangeFromPoint: () => Range }).caretRangeFromPoint = () => {
    const range = document.createRange();
    if (offset === null) range.setStart(document.body, 0);
    else range.setStart(el.firstChild!, offset);
    return range;
  };
}

function dragOverlays() {
  return document.querySelectorAll(`[${DRAG_GHOST_ATTR}], [${DRAG_LOUPE_ATTR}]`).length;
}

beforeEach(() => {
  vi.stubGlobal("requestAnimationFrame", (cb: FrameRequestCallback) => {
    cb(0);
    return 1;
  });
  vi.stubGlobal("cancelAnimationFrame", () => undefined);
  // 指针总按在选区的字上。
  Range.prototype.getClientRects = () =>
    [{ left: 0, right: 1000, top: 0, bottom: 1000 }] as unknown as DOMRectList;
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  delete (Range.prototype as Partial<Range>).getClientRects;
  delete (document as Partial<Document>).execCommand;
  delete (document as Partial<Document> & { caretRangeFromPoint?: unknown }).caretRangeFromPoint;
});

describe("选中文字拖动：输入框内换位", () => {
  it("把选中段移到落点，一步撤销后原文与选区都恢复", () => {
    const { el, onMutate } = setup();
    el.textContent = "hello world";
    const execCommand = installEditHistory(el);
    select(el.firstChild!, 0, 5);
    pointer(el, "pointerdown", 1, 1);
    pointAt(el, 11);
    pointer(window, "pointermove", FAR, 1);
    // 跟手预览复用 chip 拖动的跟手副本，内容是选中的字。
    const ghost = document.querySelector(`[${DRAG_GHOST_ATTR}][${TEXT_DRAG_PREVIEW_ATTR}]`);
    expect(ghost?.textContent).toBe("hello");
    pointer(window, "pointerup", FAR, 1);

    expect(el.textContent).toBe(" worldhello");
    expect(onMutate).toHaveBeenCalledTimes(1);
    expect(execCommand).toHaveBeenCalledTimes(1);
    expect(window.getSelection()!.toString()).toBe("hello");
    expect(dragOverlays()).toBe(0);

    document.execCommand("undo");
    expect(el.textContent).toBe("hello world");
    const range = window.getSelection()!.getRangeAt(0);
    expect(range.toString()).toBe("hello");
    expect(el.contains(range.startContainer)).toBe(true);
  });

  it("位移没过阈值时不进入拖动，不改内容", () => {
    const { el, onMutate } = setup();
    el.textContent = "hello world";
    select(el.firstChild!, 0, 5);
    pointer(el, "pointerdown", 1, 1);
    pointAt(el, 11);
    pointer(window, "pointermove", 2, 1);
    expect(dragOverlays()).toBe(0);
    pointer(window, "pointerup", 2, 1);
    expect(el.textContent).toBe("hello world");
    expect(onMutate).not.toHaveBeenCalled();
  });
});

describe("选中文字拖动：从消息拖进输入框", () => {
  it("插在落点，原消息不变；放大气泡显示光标两侧的字", () => {
    const { el, message, onMutate } = setup();
    el.textContent = "abcd";
    installEditHistory(el);
    select(message.firstChild!, 2, 4);
    pointer(message, "pointerdown", 1, 1);
    pointAt(el, 2);
    pointer(window, "pointermove", FAR, 1);
    const loupe = document.querySelector<HTMLElement>(`[${DRAG_LOUPE_ATTR}]`)!;
    expect(loupe.textContent).toBe("abcd");
    expect(loupe.querySelector("[data-chip-drop-caret]")).not.toBeNull();
    expect(loupe.className).toContain("opacity-100");
    pointer(window, "pointerup", FAR, 1);

    expect(el.textContent).toBe("ab开源cd");
    expect(message.textContent).toBe("鸿蒙开源字");
    expect(onMutate).toHaveBeenCalledTimes(1);
    expect(dragOverlays()).toBe(0);
  });
});

describe("选中文字拖动：取消", () => {
  it("Esc 取消：原文不变、选区恢复、预览和放大镜都清理", () => {
    const { el, onMutate } = setup();
    el.textContent = "hello world";
    installEditHistory(el);
    select(el.firstChild!, 0, 5);
    pointer(el, "pointerdown", 1, 1);
    pointAt(el, 11);
    pointer(window, "pointermove", FAR, 1);
    window.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape" }));
    pointer(window, "pointerup", FAR, 1);

    expect(el.textContent).toBe("hello world");
    expect(onMutate).not.toHaveBeenCalled();
    expect(window.getSelection()!.toString()).toBe("hello");
    expect(dragOverlays()).toBe(0);
  });

  it("从消息拖到输入框之外松手：不插入任何内容", () => {
    const { el, message, onMutate } = setup();
    el.textContent = "abcd";
    installEditHistory(el);
    select(message.firstChild!, 2, 4);
    pointer(message, "pointerdown", 1, 1);
    pointAt(el, null);
    pointer(window, "pointermove", FAR, 1);
    pointer(window, "pointerup", FAR, 1);

    expect(el.textContent).toBe("abcd");
    expect(message.textContent).toBe("鸿蒙开源字");
    expect(onMutate).not.toHaveBeenCalled();
    expect(dragOverlays()).toBe(0);
  });

  it("输入框内换位拖出编辑区松手：原文不变", () => {
    const { el, onMutate } = setup();
    el.textContent = "hello world";
    installEditHistory(el);
    select(el.firstChild!, 0, 5);
    pointer(el, "pointerdown", 1, 1);
    pointAt(el, null);
    pointer(window, "pointermove", FAR, 1);
    pointer(window, "pointerup", FAR, 1);

    expect(el.textContent).toBe("hello world");
    expect(onMutate).not.toHaveBeenCalled();
  });

  it("输入法组合中不进入拖动", () => {
    const editableRef = createRef<HTMLDivElement>();
    render(
      <ComposerEditable
        editableRef={editableRef}
        composingRef={{ current: true }}
        onMutate={vi.fn()}
      />,
    );
    const el = editableRef.current!;
    el.textContent = "hello world";
    select(el.firstChild!, 0, 5);
    pointer(el, "pointerdown", 1, 1);
    pointAt(el, 11);
    pointer(window, "pointermove", FAR, 1);
    expect(dragOverlays()).toBe(0);
    pointer(window, "pointerup", FAR, 1);
    expect(el.textContent).toBe("hello world");
  });
});
