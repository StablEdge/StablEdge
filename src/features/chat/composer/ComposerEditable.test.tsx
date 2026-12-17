import { act, cleanup, fireEvent, render } from "@testing-library/react";
import { createRef, useCallback, useState } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ComposerEditable } from "./ComposerEditable";
import { DRAG_GHOST_ATTR, DRAG_LOUPE_ATTR } from "./chipDragVisuals";
import { DRAG_SETTLE_FALLBACK_MS } from "./constants";
import { isSubmitEnter } from "./composerKeys";

function setup(onKeyDown?: (e: React.KeyboardEvent<HTMLDivElement>) => void) {
  const editableRef = createRef<HTMLDivElement>();
  const onMutate = vi.fn();
  const onInput = vi.fn();
  render(
    <ComposerEditable
      editableRef={editableRef}
      composingRef={{ current: false }}
      onMutate={onMutate}
      onInput={onInput}
      onKeyDown={onKeyDown}
    />,
  );
  return { el: editableRef.current!, onMutate, onInput };
}

function caretAt(node: Node, offset: number) {
  const range = document.createRange();
  range.setStart(node, offset);
  range.collapse(true);
  window.getSelection()!.removeAllRanges();
  window.getSelection()!.addRange(range);
}

function pointer(target: EventTarget, type: string, x: number, y: number) {
  target.dispatchEvent(new MouseEvent(type, { clientX: x, clientY: y, button: 0, bubbles: true }));
}

beforeEach(() => {
  vi.stubGlobal("requestAnimationFrame", (cb: FrameRequestCallback) => {
    cb(0);
    return 1;
  });
  vi.stubGlobal("cancelAnimationFrame", () => undefined);
});

afterEach(() => {
  // 先卸载（拖拽 hook 的清理会用到 cancelAnimationFrame），再还原全局。
  cleanup();
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

describe("ComposerEditable Tab 缩进", () => {
  it("Tab 插入制表符并同步", () => {
    const { el, onInput } = setup();
    el.textContent = "ab";
    caretAt(el.firstChild!, 1);
    fireEvent.keyDown(el, { key: "Tab" });
    expect(el.textContent).toBe("a\tb");
    expect(onInput).toHaveBeenCalled();
  });

  it("补全菜单吃掉 Tab 时不缩进", () => {
    const { el } = setup((e) => {
      if (e.key === "Tab") e.preventDefault();
    });
    el.textContent = "ab";
    caretAt(el.firstChild!, 1);
    fireEvent.keyDown(el, { key: "Tab" });
    expect(el.textContent).toBe("ab");
  });

  it("按 Esc 后下一次 Tab 放行给焦点切换，再下一次恢复缩进", () => {
    const { el } = setup();
    el.textContent = "ab";
    caretAt(el.firstChild!, 1);
    fireEvent.keyDown(el, { key: "Escape" });
    expect(fireEvent.keyDown(el, { key: "Tab" })).toBe(true);
    expect(el.textContent).toBe("ab");
    caretAt(el.firstChild!, 1);
    expect(fireEvent.keyDown(el, { key: "Tab" })).toBe(false);
    expect(el.textContent).toBe("a\tb");
  });

  it("输入法选词中的 Tab 不处理", () => {
    const { el } = setup();
    el.textContent = "ab";
    caretAt(el.firstChild!, 1);
    fireEvent.compositionStart(el);
    fireEvent.keyDown(el, { key: "Tab" });
    expect(el.textContent).toBe("ab");
  });
});

describe("ComposerEditable 组字结束与回车（0065）", () => {
  it("compositionend 后同一拍的回车不算发送，过了这一拍恢复", () => {
    vi.useFakeTimers();
    const editableRef = createRef<HTMLDivElement>();
    const composingRef = { current: false };
    const submits: boolean[] = [];
    render(
      <ComposerEditable
        editableRef={editableRef}
        composingRef={composingRef}
        onMutate={vi.fn()}
        onKeyDown={(e) => submits.push(isSubmitEnter(e, composingRef))}
      />,
    );
    const el = editableRef.current!;
    fireEvent.compositionStart(el);
    fireEvent.keyDown(el, { key: "Enter", keyCode: 13 });
    fireEvent.compositionEnd(el);
    expect(composingRef.current).toBe(false);
    fireEvent.keyDown(el, { key: "Enter", keyCode: 13 });
    act(() => vi.runAllTimers());
    fireEvent.keyDown(el, { key: "Enter", keyCode: 13 });
    expect(submits).toEqual([false, false, true]);
  });
});

describe("ComposerEditable 句中听写（0102）", () => {
  /** 与主输入框同样的接线：onInput 序列化 DOM 进 state，触发重渲染。 */
  function DictationHarness(props: {
    editableRef: React.RefObject<HTMLDivElement | null>;
    onRaw: (text: string) => void;
  }) {
    const [, setRaw] = useState("");
    const { editableRef, onRaw } = props;
    const sync = useCallback(() => {
      const text = editableRef.current?.textContent ?? "";
      setRaw(text);
      onRaw(text);
    }, [editableRef, onRaw]);
    return (
      <ComposerEditable
        editableRef={editableRef}
        composingRef={{ current: false }}
        onMutate={sync}
        onInput={sync}
      />
    );
  }

  /** 浏览器对 beforeinput 不被拦下时的默认动作：在光标处插字，光标落到插入内容之后。 */
  function browserInsertAtCaret(text: string) {
    const range = window.getSelection()!.getRangeAt(0);
    const node = range.startContainer as Text;
    const at = range.startOffset;
    node.insertData(at, text);
    caretAt(node, at + text.length);
  }

  it.each(["insertText", "insertFromDictation", "insertReplacementText"])(
    "%s 不被拦截，插在光标处，重渲染后光标不跳到末尾",
    (inputType) => {
      const editableRef = createRef<HTMLDivElement>();
      const raws: string[] = [];
      render(<DictationHarness editableRef={editableRef} onRaw={(t) => raws.push(t)} />);
      const el = editableRef.current!;
      el.innerHTML = '前<span contenteditable="false">C</span>你好世界';
      const tail = el.lastChild as Text;
      caretAt(tail, 2);

      fireEvent.compositionStart(el);
      const before = new InputEvent("beforeinput", {
        inputType,
        data: "，朋友",
        bubbles: true,
        cancelable: true,
      });
      el.dispatchEvent(before);
      expect(before.defaultPrevented).toBe(false);
      browserInsertAtCaret("，朋友");
      fireEvent.input(el);
      fireEvent.compositionEnd(el);

      expect(el.textContent).toBe("前C你好，朋友世界");
      expect(raws.at(-1)).toBe("前C你好，朋友世界");
      const range = window.getSelection()!.getRangeAt(0);
      expect(range.collapsed).toBe(true);
      expect(range.startContainer).toBe(tail);
      expect(range.startOffset).toBe(5);
    },
  );
});

describe("ComposerEditable chip 拖拽", () => {
  function withChips() {
    const ctx = setup();
    ctx.el.innerHTML =
      'x<span contenteditable="false" id="a">A</span>y<span contenteditable="false" id="b">B</span>z';
    return { ...ctx, a: ctx.el.querySelector("#a")!, b: ctx.el.querySelector("#b")! };
  }

  it("拖动中跟手 chip 从第一帧就在指针处，并弹出放大镜；松手落位后都清理掉", () => {
    vi.useFakeTimers();
    const { el, a, b, onMutate } = withChips();
    document.elementFromPoint = vi.fn(() => b);
    pointer(a, "pointerdown", 10, 10);
    pointer(window, "pointermove", 40, 12);
    const ghost = document.querySelector<HTMLElement>(`[${DRAG_GHOST_ATTR}]`)!;
    // 按在 chip 内 (10,10) 处抓起，chip 左上角跟着指针保持这个偏移。
    expect(ghost.style.transform).toMatch(/^translate\(30px, 2px\)/);
    // 窗孔按帧刷新（假定时器接管了 requestAnimationFrame）。
    act(() => vi.advanceTimersByTime(50));
    const loupe = document.querySelector<HTMLElement>(`[${DRAG_LOUPE_ATTR}]`)!;
    expect(loupe).not.toBeNull();
    expect(loupe.className).toContain("opacity-100");
    expect(document.querySelector(`[${DRAG_LOUPE_ATTR}] [data-chip-drop-caret]`)).not.toBeNull();

    pointer(window, "pointerup", 40, 12);
    expect(el.textContent).toBe("xyBAz");
    expect(onMutate).toHaveBeenCalled();
    expect(document.querySelector(`[${DRAG_LOUPE_ATTR}]`)).toBeNull();
    expect(a.className).toContain("opacity-0");
    act(() => vi.advanceTimersByTime(DRAG_SETTLE_FALLBACK_MS));
    expect(document.querySelector(`[${DRAG_GHOST_ATTR}]`)).toBeNull();
    expect(a.className).not.toContain("opacity-0");
  });

  it("Esc 取消：内容不变，跟手 chip 回原位后移除", () => {
    vi.useFakeTimers();
    const { el, a, b, onMutate } = withChips();
    document.elementFromPoint = vi.fn(() => b);
    pointer(a, "pointerdown", 10, 10);
    pointer(window, "pointermove", 40, 12);
    window.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape" }));
    expect(el.textContent).toBe("xAyBz");
    expect(onMutate).not.toHaveBeenCalled();
    act(() => vi.advanceTimersByTime(DRAG_SETTLE_FALLBACK_MS));
    expect(document.querySelector(`[${DRAG_GHOST_ATTR}]`)).toBeNull();
  });
});
