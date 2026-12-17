import { act, cleanup, fireEvent, render } from "@testing-library/react";
import { createRef } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ComposerEditable } from "./ComposerEditable";
import { br, browserInsertAtCaret, caret, caretAt, chip, plain, shape } from "./chipCaretTestUtils";
import { IME_PROCESS_KEY_CODE } from "./composerKeys";
import { FILE_ATTR } from "../../../components/Chat/chatInput/serializeEditable";

const CHIP_QUERY = '[contenteditable="false"]';
const SELECTION_METHODS = ["addRange", "removeAllRanges", "collapse", "setBaseAndExtent"] as const;

function mount(readOnly = false) {
  const editableRef = createRef<HTMLDivElement>();
  const composingRef = { current: false };
  const onMutate = vi.fn();
  const onRemoveFile = vi.fn();
  render(
    <ComposerEditable
      editableRef={editableRef}
      composingRef={composingRef}
      onMutate={onMutate}
      onRemoveFile={onRemoveFile}
      readOnly={readOnly}
    />,
  );
  return { el: editableRef.current!, composingRef, onMutate, onRemoveFile };
}

/** MutationObserver 的回调在微任务里跑。 */
async function flush() {
  await act(async () => {
    await Promise.resolve();
  });
}

/** 派发 selectionchange 并等 jsdom 自己排进宏任务的那一次也跑完。 */
async function settleSelection() {
  document.dispatchEvent(new Event("selectionchange"));
  await act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 0));
  });
}

beforeEach(() => {
  vi.stubGlobal("requestAnimationFrame", (cb: FrameRequestCallback) => {
    cb(0);
    return 1;
  });
  vi.stubGlobal("cancelAnimationFrame", () => undefined);
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  window.getSelection()?.removeAllRanges();
});

describe("ComposerEditable：chip 之后的光标与输入", () => {
  it("内容变化后自动给行尾 chip 补锚点；点在 chip 右侧落进锚点，连续输入都在 chip 之后", async () => {
    const { el } = mount();
    el.append("ab", chip());
    await flush();
    expect(shape(el)).toBe("ab[C]^");

    caretAt(el, 2);
    await settleSelection();
    expect(caret()).toEqual([el.lastChild, 1]);

    for (const ch of "xyz") {
      browserInsertAtCaret(ch);
      fireEvent.input(el);
    }
    await flush();
    expect(plain(el)).toBe("ab[C]xyz");
    expect(el.querySelector(CHIP_QUERY)!.textContent).toBe("C");
  });

  it("光标落进 chip 内部时挪到 chip 之后，再输入不会被吞", async () => {
    const { el } = mount();
    const c = chip();
    el.append("ab", c, " cd");
    await flush();
    caretAt(c.firstChild!.firstChild!, 1);
    await settleSelection();
    expect(caret()).toEqual([el.lastChild, 0]);
    browserInsertAtCaret("x");
    expect(plain(el)).toBe("ab[C]x cd");
    expect(c.textContent).toBe("C");
  });

  it("输入法组字期间不改 DOM、不重设选区，组字结果完整落在 chip 之后", async () => {
    const { el, composingRef } = mount();
    const c = chip();
    el.append("ab", c);
    await flush();
    caretAt(el.lastChild!, 1);
    await settleSelection();

    fireEvent.compositionStart(el);
    expect(composingRef.current).toBe(true);
    // Chromium 在行尾 chip 后组字时会把锚点换掉、光标退到元素级位置：没有防护就会立刻补锚点 / 挪光标。
    el.lastChild!.remove();
    caretAt(el, 2);
    const spies = SELECTION_METHODS.map((name) => vi.spyOn(window.Selection.prototype, name));
    const records: MutationRecord[] = [];
    const observer = new MutationObserver((list) => records.push(...list));
    observer.observe(el, { childList: true, subtree: true, characterData: true });
    await flush();
    await settleSelection();

    const composed = document.createTextNode("n");
    el.append(composed);
    fireEvent.compositionUpdate(el, { data: "n" });
    composed.data = "ni";
    fireEvent.compositionUpdate(el, { data: "ni" });
    await flush();
    composed.data = "你";
    fireEvent.compositionUpdate(el, { data: "你" });
    await flush();
    await settleSelection();

    for (const spy of spies) expect(spy).not.toHaveBeenCalled();
    observer.disconnect();
    const onlyBrowserWrites = records.every((record) =>
      record.type === "characterData"
        ? record.target === composed
        : record.removedNodes.length === 0 &&
          Array.from(record.addedNodes).every((node) => node === composed),
    );
    expect(onlyBrowserWrites).toBe(true);
    expect(el.childNodes).toHaveLength(3);
    expect(c.nextSibling).toBe(composed);

    for (const spy of spies) spy.mockRestore();
    fireEvent.compositionEnd(el, { data: "你" });
    fireEvent.input(el);
    await flush();
    expect(composingRef.current).toBe(false);
    expect(plain(el)).toBe("ab[C]你");
    expect(c.textContent).toBe("C");
  });

  it("只读时不补锚点", async () => {
    const { el } = mount(true);
    el.append("ab", chip());
    await flush();
    expect(shape(el)).toBe("ab[C]");
  });
});

describe("ComposerEditable：chip 边界按键", () => {
  it("chip 之后按 Backspace 整块删除，文件 chip 同步移出附件", async () => {
    const { el, onMutate, onRemoveFile } = mount();
    el.append("ab", chip({ [FILE_ATTR]: "f9" }));
    await flush();
    caretAt(el.lastChild!, 1);
    fireEvent.keyDown(el, { key: "Backspace" });
    expect(el.querySelector(CHIP_QUERY)).toBeNull();
    expect(onRemoveFile).toHaveBeenCalledWith("f9");
    expect(onMutate).toHaveBeenCalledTimes(1);
  });

  it("组字中的按键（keyCode 229）不碰 chip", async () => {
    const { el, onMutate } = mount();
    el.append("ab", chip());
    await flush();
    caretAt(el.lastChild!, 1);
    fireEvent.keyDown(el, { key: "Backspace", keyCode: IME_PROCESS_KEY_CODE });
    expect(el.querySelector(CHIP_QUERY)).not.toBeNull();
    expect(onMutate).not.toHaveBeenCalled();
  });

  it("chip 上方的空行按 Backspace 只删空行，chip 留下", async () => {
    const { el } = mount();
    el.append(br(), chip(), " ");
    await flush();
    caretAt(el, 0);
    fireEvent.keyDown(el, { key: "Backspace" });
    expect(el.querySelector("br")).toBeNull();
    expect(el.querySelector(CHIP_QUERY)).not.toBeNull();
    expect(plain(el)).toBe("[C] ");
  });
});
