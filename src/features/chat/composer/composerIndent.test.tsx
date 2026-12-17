import { afterEach, describe, expect, it } from "vitest";
import { applyIndent, lineStarts } from "./composerIndent";

function editable(html: string) {
  const el = document.createElement("div");
  el.innerHTML = html;
  document.body.append(el);
  return el;
}

function select(start: [Node, number], end: [Node, number] = start) {
  const range = document.createRange();
  range.setStart(...start);
  range.setEnd(...end);
  const sel = window.getSelection()!;
  sel.removeAllRanges();
  sel.addRange(range);
}

const text = (el: HTMLElement) => el.textContent;

afterEach(() => {
  document.body.innerHTML = "";
  window.getSelection()?.removeAllRanges();
});

describe("lineStarts", () => {
  it("文本换行、<br>、<div> 块都算行首，同一行不重复", () => {
    const el = editable("a\nb<br>c<div>d</div><div><br></div><div>e</div>");
    expect(lineStarts(el)).toHaveLength(6);
  });

  it("末尾占位 <br> 后面不算新行", () => {
    expect(lineStarts(editable("abc<br><br>"))).toHaveLength(2);
  });
});

describe("applyIndent", () => {
  it("无选区：在光标处插入一个制表符", () => {
    const el = editable("hello");
    select([el.firstChild!, 2]);
    expect(applyIndent(el, false)).toBe(true);
    expect(text(el)).toBe("he\tllo");
  });

  it("多行选区：每行行首各加一个制表符，选区保持覆盖原内容", () => {
    const el = editable("one\ntwo\nthree");
    const node = el.firstChild!;
    select([node, 1], [node, 9]);
    applyIndent(el, false);
    expect(text(el)).toBe("\tone\n\ttwo\n\tthree");
    expect(window.getSelection()!.toString()).toContain("two");
  });

  it("选区停在下一行行首时不缩进那一行", () => {
    const el = editable("one\ntwo");
    const node = el.firstChild!;
    select([node, 0], [node, 4]);
    applyIndent(el, false);
    expect(text(el)).toBe("\tone\ntwo");
  });

  it("行首是 chip 时缩进加在 chip 前", () => {
    const el = editable('x\n<span contenteditable="false">C</span> y');
    select([el.firstChild!, 0], [el.lastChild!, 2]);
    applyIndent(el, false);
    expect(el.innerHTML).toBe('\tx\n\t<span contenteditable="false">C</span> y');
  });

  it("<div> 块结构同样逐行缩进", () => {
    const el = editable("<div>a</div><div>b</div>");
    const [a, b] = Array.from(el.querySelectorAll("div"));
    select([a.firstChild!, 0], [b.firstChild!, 1]);
    applyIndent(el, false);
    expect(el.innerHTML).toBe("<div>\ta</div><div>\tb</div>");
  });

  it("Shift+Tab：去掉一个制表符或至多 4 个空格，没有缩进的行不变", () => {
    const el = editable("\t\tone\n      two\nthree");
    const node = el.firstChild!;
    select([node, 3], [node, 18]);
    expect(applyIndent(el, true)).toBe(true);
    expect(text(el)).toBe("\tone\n  two\nthree");
  });

  it("Shift+Tab 无选区作用于当前行；无可去时返回 false", () => {
    const el = editable("a\n\tb");
    select([el.firstChild!, 4]);
    applyIndent(el, true);
    expect(text(el)).toBe("a\nb");
    expect(applyIndent(el, true)).toBe(false);
  });

  it("选区不在编辑区内时不处理", () => {
    const el = editable("a");
    const other = editable("b");
    select([other.firstChild!, 0]);
    expect(applyIndent(el, false)).toBe(false);
    expect(text(el)).toBe("a");
  });
});
