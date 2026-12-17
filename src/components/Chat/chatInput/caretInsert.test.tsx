import { afterEach, describe, expect, it } from "vitest";
import { insertChipAtCaret, trackEditableCaret } from "./caretInsert";

function editable(html: string) {
  const el = document.createElement("div");
  el.contentEditable = "true";
  el.innerHTML = html;
  document.body.append(el);
  return el;
}

function chip(label = "C") {
  const node = document.createElement("span");
  node.contentEditable = "false";
  node.textContent = label;
  return node;
}

function placeCaret(node: Node, offset: number) {
  const range = document.createRange();
  range.setStart(node, offset);
  range.collapse(true);
  const sel = window.getSelection();
  sel?.removeAllRanges();
  sel?.addRange(range);
}

afterEach(() => {
  document.body.innerHTML = "";
  window.getSelection()?.removeAllRanges();
});

describe("insertChipAtCaret", () => {
  it("插在光标处而不是追加到末尾，光标落到补的空格之后", () => {
    const el = editable("hello world");
    placeCaret(el.firstChild!, 5);
    insertChipAtCaret(el, chip());
    expect(el.textContent).toBe("helloC  world");
    const sel = window.getSelection()!;
    sel.getRangeAt(0).insertNode(document.createTextNode("|"));
    expect(el.textContent).toBe("helloC | world");
  });

  it("光标落在已有 chip 内部时插到那个 chip 之后", () => {
    const el = editable("");
    const existing = chip("A");
    el.append("x", existing, "y");
    placeCaret(existing.firstChild!, 1);
    insertChipAtCaret(el, chip("B"));
    expect(el.textContent).toBe("xAB y");
  });

  it("编辑区外没有光标时追加到末尾", () => {
    const el = editable("abc");
    const outside = document.createElement("p");
    outside.textContent = "zzz";
    document.body.append(outside);
    placeCaret(outside.firstChild!, 1);
    insertChipAtCaret(el, chip());
    expect(el.textContent).toBe("abcC ");
  });

  it("失焦后仍插回记住的位置", () => {
    const el = editable("abcd");
    const stop = trackEditableCaret(el);
    placeCaret(el.firstChild!, 2);
    document.dispatchEvent(new Event("selectionchange"));
    window.getSelection()?.removeAllRanges();
    insertChipAtCaret(el, chip());
    stop();
    expect(el.textContent).toBe("abC cd");
  });
});
