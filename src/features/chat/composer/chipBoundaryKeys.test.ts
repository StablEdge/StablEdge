// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from "vitest";
import { normalizeChipBoundaries } from "./chipBoundary";
import { handleChipBoundaryKey } from "./chipBoundaryKeys";
import {
  br,
  caret,
  caretAt,
  chip,
  editable,
  fakeKeyEvent,
  plain,
  shape,
  type FakeKey,
} from "./chipCaretTestUtils";
import { FILE_ATTR } from "../../../components/Chat/chatInput/serializeEditable";

afterEach(() => {
  document.body.innerHTML = "";
  window.getSelection()?.removeAllRanges();
});

function press(el: HTMLElement, key: FakeKey | string) {
  const event = fakeKeyEvent(typeof key === "string" ? { key } : key);
  const onMutate = vi.fn();
  const onRemoveFile = vi.fn();
  const handled = handleChipBoundaryKey(el, event, { onMutate, onRemoveFile });
  return { handled, prevented: event.defaultPrevented, onMutate, onRemoveFile };
}

describe("handleChipBoundaryKey: Backspace / Delete 整块删 chip", () => {
  it("行尾 chip 之后（光标在锚点里）按 Backspace：删掉 chip 和它的锚点，文件 chip 同步移出附件", () => {
    const el = editable("ab", chip({ [FILE_ATTR]: "f1" }));
    normalizeChipBoundaries(el);
    caretAt(el.lastChild!, 1);
    const { handled, prevented, onMutate, onRemoveFile } = press(el, "Backspace");
    expect(handled).toBe(true);
    expect(prevented).toBe(true);
    expect(shape(el)).toBe("ab");
    expect(caret()).toEqual([el.firstChild, 2]);
    expect(onRemoveFile).toHaveBeenCalledWith("f1");
    expect(onMutate).toHaveBeenCalledTimes(1);
  });

  it("光标在锚点前半（还没越过锚点）按 Backspace 也删 chip：锚点对用户不存在", () => {
    const el = editable("ab", chip());
    normalizeChipBoundaries(el);
    caretAt(el.lastChild!, 0);
    expect(press(el, "Backspace").handled).toBe(true);
    expect(plain(el)).toBe("ab");
  });

  it("行中 chip 后的文字开头按 Backspace：删 chip，不论是哪类 chip", () => {
    const el = editable("a", chip({ "data-any-ref": "x" }), "bc");
    caretAt(el.lastChild!, 0);
    const { handled, onRemoveFile } = press(el, "Backspace");
    expect(handled).toBe(true);
    expect(plain(el)).toBe("abc");
    expect(onRemoveFile).not.toHaveBeenCalled();
  });

  it("chip 之前按 Delete：删 chip", () => {
    const el = editable("ab", chip(), "cd");
    caretAt(el.firstChild!, 2);
    expect(press(el, "Delete").handled).toBe(true);
    expect(plain(el)).toBe("abcd");
  });
});

describe("handleChipBoundaryKey: chip 所在行与空行", () => {
  it("chip 行行首（前面是 <br>）按 Backspace：只删换行，chip 上移到上一行末尾", () => {
    const c = chip();
    const el = editable("ab", br(), c, "x");
    normalizeChipBoundaries(el);
    expect(shape(el)).toBe("ab<br>^[C]x");
    caretAt(c.previousSibling!, 1);
    const { handled } = press(el, "Backspace");
    expect(handled).toBe(true);
    expect(plain(el)).toBe("ab[C]x");
    expect(c.isConnected).toBe(true);
    expect(caret()).toEqual([el.firstChild, 2]);
  });

  it("chip 行行首（前面是文本里的 \\n）按 Backspace：只删这个 \\n", () => {
    const c = chip();
    const el = editable("ab\n", c, "x");
    normalizeChipBoundaries(el);
    caretAt(c.previousSibling!, 1);
    expect(press(el, "Backspace").handled).toBe(true);
    expect(plain(el)).toBe("ab[C]x");
    expect(c.isConnected).toBe(true);
  });

  it("chip 上方的顶部空行按 Backspace：只删空行，chip 留下", () => {
    const c = chip();
    const el = editable(br(), c, " ");
    normalizeChipBoundaries(el);
    caretAt(el, 0);
    const { handled } = press(el, "Backspace");
    expect(handled).toBe(true);
    expect(el.querySelector("br")).toBeNull();
    expect(c.isConnected).toBe(true);
    expect(plain(el)).toBe("[C] ");

    const c2 = chip();
    const textual = editable("\n", c2);
    normalizeChipBoundaries(textual);
    caretAt(textual.firstChild!, 0);
    press(textual, "Backspace");
    expect(plain(textual)).toBe("[C]");
    expect(c2.isConnected).toBe(true);
  });

  it("光标在顶部空行之后（chip 行行首）按 Backspace：同样只删空行", () => {
    const c = chip();
    const el = editable(br(), c);
    normalizeChipBoundaries(el);
    caretAt(c.previousSibling!, 0);
    press(el, "Backspace");
    expect(el.querySelector("br")).toBeNull();
    expect(c.isConnected).toBe(true);
  });

  it("chip 上一行（含空行）行尾按 Delete：只删换行，不删 chip", () => {
    const c = chip();
    const el = editable("ab", br(), br(), c);
    normalizeChipBoundaries(el);
    caretAt(el, 2);
    expect(press(el, "Delete").handled).toBe(true);
    expect(plain(el)).toBe("ab<br>[C]");
    expect(c.isConnected).toBe(true);
  });
});

describe("handleChipBoundaryKey: 不归它管的按键", () => {
  it("普通文字里的 Backspace、带 Ctrl 的按键、非折叠选区都交给浏览器", () => {
    const el = editable("abc", chip(), "d");
    caretAt(el.firstChild!, 2);
    expect(press(el, "Backspace")).toMatchObject({ handled: false, prevented: false });
    caretAt(el.lastChild!, 0);
    expect(press(el, { key: "Backspace", ctrlKey: true }).handled).toBe(false);
    expect(el.querySelector('[contenteditable="false"]')).not.toBeNull();

    const range = document.createRange();
    range.setStart(el.firstChild!, 0);
    range.setEnd(el.lastChild!, 1);
    window.getSelection()!.removeAllRanges();
    window.getSelection()!.addRange(range);
    expect(press(el, "Backspace").handled).toBe(false);
  });

  it("左右方向键先越过锚点，移动本身仍交给浏览器；带 Shift 不动", () => {
    const el = editable("ab", chip());
    normalizeChipBoundaries(el);
    const anchor = el.lastChild!;
    caretAt(anchor, 0);
    const right = press(el, "ArrowRight");
    expect(right).toMatchObject({ handled: false, prevented: false });
    expect(caret()).toEqual([anchor, 1]);

    press(el, "ArrowLeft");
    expect(caret()).toEqual([anchor, 0]);

    caretAt(anchor, 1);
    press(el, { key: "ArrowLeft", shiftKey: true });
    expect(caret()).toEqual([anchor, 1]);
  });
});
