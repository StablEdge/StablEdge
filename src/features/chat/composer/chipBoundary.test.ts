// @vitest-environment jsdom
import { afterEach, describe, expect, it } from "vitest";
import {
  ensureChipAnchors,
  normalizeChipBoundaries,
  snapCaretToChipBoundary,
} from "./chipBoundary";
import { CHIP_CARET_ANCHOR } from "./constants";
import { DROP_CARET_ATTR } from "./dropCaret";
import { block, br, caret, caretAt, chip, editable, shape } from "./chipCaretTestUtils";
import { serializeEditable } from "../../../components/Chat/chatInput/serializeEditable";

afterEach(() => {
  document.body.innerHTML = "";
  window.getSelection()?.removeAllRanges();
});

describe("ensureChipAnchors", () => {
  it("行尾 chip 之后补锚点（编辑区末尾、只有 chip 时也一样）", () => {
    const el = editable("ab", chip());
    expect(ensureChipAnchors(el)).toBe(true);
    expect(shape(el)).toBe("ab[C]^");

    const alone = editable(chip());
    ensureChipAnchors(alone);
    expect(shape(alone)).toBe("[C]^");
  });

  it("chip 后面紧跟 <br> 也算行尾", () => {
    const el = editable("ab", chip(), br(), "cd");
    ensureChipAnchors(el);
    expect(shape(el)).toBe("ab[C]^<br>cd");
  });

  it("行首 chip（前面是 <br> 或以 \\n 结尾的文本）之前补锚点，后面有文字时不补", () => {
    const afterBr = editable("ab", br(), chip(), "cd");
    ensureChipAnchors(afterBr);
    expect(shape(afterBr)).toBe("ab<br>^[C]cd");

    const afterNewline = editable("ab\n", chip(), " x");
    ensureChipAnchors(afterNewline);
    expect(shape(afterNewline)).toBe("ab\n^[C] x");
  });

  it("后面的文字以换行开头时，chip 仍是行尾", () => {
    const el = editable("ab", chip(), "\ncd");
    ensureChipAnchors(el);
    expect(shape(el)).toBe("ab[C]^\ncd");
  });

  it("块级行（div）的行首 / 行尾 chip 同样补锚点", () => {
    const el = editable(block("div", "ab", chip()), block("div", chip(), "x"));
    ensureChipAnchors(el);
    expect(shape(el)).toBe("<div>ab[C]^</div><div>^[C]x</div>");
  });

  it("chip 与 chip 相邻时中间不补，两侧有文字时什么都不补", () => {
    const el = editable("a", chip(), chip(), "b");
    expect(ensureChipAnchors(el)).toBe(false);
    expect(shape(el)).toBe("a[C][C]b");

    const tail = editable("a", chip(), chip());
    ensureChipAnchors(tail);
    expect(shape(tail)).toBe("a[C][C]^");
  });

  it("幂等：补过之后再调用不再改 DOM", () => {
    const el = editable("ab", br(), chip(), br(), chip());
    expect(ensureChipAnchors(el)).toBe(true);
    const once = shape(el);
    expect(ensureChipAnchors(el)).toBe(false);
    expect(shape(el)).toBe(once);
    expect(once).toBe("ab<br>^[C]^<br>^[C]^");
  });

  it("紧挨 chip 的空文本节点直接复用，不另建节点", () => {
    const empty = document.createTextNode("");
    const el = editable("ab", chip(), empty);
    ensureChipAnchors(el);
    expect(el.lastChild).toBe(empty);
    expect(empty.data).toBe(CHIP_CARET_ANCHOR);
    expect(el.childNodes).toHaveLength(3);
  });

  it("拖放落点竖线与 chip 内部的不可编辑块都不算 chip", () => {
    const dropCaret = document.createElement("span");
    dropCaret.setAttribute("contenteditable", "false");
    dropCaret.setAttribute(DROP_CARET_ATTR, "");
    const el = editable("ab", dropCaret);
    expect(ensureChipAnchors(el)).toBe(false);

    const outer = chip();
    const inner = document.createElement("span");
    inner.setAttribute("contenteditable", "false");
    outer.append(inner);
    const nested = editable("ab", outer);
    ensureChipAnchors(nested);
    expect(inner.nextSibling).toBeNull();
    expect(shape(nested)).toBe("ab[C]^");
  });

  it("序列化时锚点整体剥掉，不进消息正文", () => {
    const el = editable("ab", br(), chip(), "cd");
    ensureChipAnchors(el);
    el.append(`${CHIP_CARET_ANCHOR}ef`);
    expect(serializeEditable(el)).not.toContain(CHIP_CARET_ANCHOR);
    expect(serializeEditable(el).endsWith("cdef")).toBe(true);
  });
});

describe("snapCaretToChipBoundary", () => {
  it("光标在 chip 内部（非开头）时挪到 chip 之后，越过锚点", () => {
    const c = chip();
    const el = editable("ab", c);
    ensureChipAnchors(el);
    caretAt(c.firstChild!.firstChild!, 1);
    expect(snapCaretToChipBoundary(el)).toBe(true);
    expect(caret()).toEqual([el.lastChild, 1]);
  });

  it("光标在 chip 开头时挪到 chip 之前", () => {
    const c = chip();
    const el = editable("ab", c, "cd");
    const ab = el.firstChild!;
    caretAt(c.firstChild!.firstChild!, 0);
    snapCaretToChipBoundary(el);
    expect(caret()).toEqual([ab, 2]);
  });

  it("紧挨 chip 的元素级位置挪进旁边的文本节点", () => {
    const el = editable("ab", chip(), " cd");
    caretAt(el, 2);
    snapCaretToChipBoundary(el);
    expect(caret()).toEqual([el.lastChild, 0]);

    caretAt(el, 1);
    snapCaretToChipBoundary(el);
    expect(caret()).toEqual([el.firstChild, 2]);
  });

  it("已在文本里、选区不折叠、光标在编辑区外时不动", () => {
    const el = editable("ab", chip(), "cd");
    caretAt(el.firstChild!, 1);
    expect(snapCaretToChipBoundary(el)).toBe(false);

    const range = document.createRange();
    range.setStart(el, 0);
    range.setEnd(el, 3);
    window.getSelection()!.removeAllRanges();
    window.getSelection()!.addRange(range);
    expect(snapCaretToChipBoundary(el)).toBe(false);

    const outside = editable("zz");
    caretAt(outside.firstChild!, 1);
    expect(snapCaretToChipBoundary(el)).toBe(false);
  });

  it("normalize：行尾 chip 右侧的元素级光标落进新补的锚点之后", () => {
    const el = editable("ab", chip());
    caretAt(el, 2);
    normalizeChipBoundaries(el);
    expect(shape(el)).toBe("ab[C]^");
    expect(caret()).toEqual([el.lastChild, 1]);
  });
});
