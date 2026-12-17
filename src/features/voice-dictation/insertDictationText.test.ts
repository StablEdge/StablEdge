// @vitest-environment jsdom
import { afterEach, describe, expect, it } from "vitest";
import { insertDictationText } from "./insertDictationText";

function editable(text: string): HTMLDivElement {
  const el = document.createElement("div");
  el.contentEditable = "true";
  el.textContent = text;
  document.body.appendChild(el);
  return el;
}

function placeCaret(node: Node, offset: number) {
  const range = document.createRange();
  range.setStart(node, offset);
  range.collapse(true);
  const selection = document.getSelection()!;
  selection.removeAllRanges();
  selection.addRange(range);
}

afterEach(() => {
  document.body.innerHTML = "";
  document.getSelection()?.removeAllRanges();
});

describe("insertDictationText", () => {
  it("appends at the end when the caret is outside the input", () => {
    const el = editable("你好");
    insertDictationText(el, "世界");
    expect(el.textContent).toBe("你好世界");
  });

  it("inserts at the caret inside the input", () => {
    const el = editable("前后");
    placeCaret(el.firstChild!, 1);
    insertDictationText(el, "中");
    expect(el.textContent).toBe("前中后");
  });

  it("adds a space only between latin words", () => {
    const el = editable("hello");
    insertDictationText(el, "world");
    expect(el.textContent).toBe("hello world");
    const zh = editable("hello");
    insertDictationText(zh, "世界");
    expect(zh.textContent).toBe("hello世界");
  });

  it("ignores blank text", () => {
    const el = editable("x");
    expect(insertDictationText(el, "  ")).toBeNull();
    expect(el.textContent).toBe("x");
  });
});
