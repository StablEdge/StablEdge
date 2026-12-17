import { describe, expect, it } from "vitest";
import { flashCaretLine, lineColumnOfPrefix, placeCaretAtLineColumn } from "./bubbleCaret";

function editable(...nodes: (string | HTMLElement)[]): HTMLDivElement {
  const el = document.createElement("div");
  for (const node of nodes)
    el.append(typeof node === "string" ? document.createTextNode(node) : node);
  return el;
}

function chip(text: string): HTMLElement {
  const span = document.createElement("span");
  span.setAttribute("contenteditable", "false");
  span.textContent = text;
  return span;
}

describe("flashCaretLine", () => {
  it("draws a one-shot line highlight beside the editable and removes it after the animation", () => {
    const host = document.createElement("div");
    const el = editable("a\nb");
    host.append(el);
    document.body.append(host);
    const range = document.createRange();
    range.setStart(el.firstChild!, 2);
    Object.defineProperty(range, "getBoundingClientRect", {
      value: () => ({ top: 30, height: 20, left: 0, width: 0 }),
    });
    flashCaretLine(el, range);
    const flash = host.querySelector<HTMLElement>(".sd-caretLineFlash");
    expect(flash).not.toBeNull();
    expect(el.contains(flash)).toBe(false);
    expect(flash!.style.top).toBe("30px");
    expect(flash!.style.height).toBe("20px");
    flash!.dispatchEvent(new Event("animationend"));
    expect(host.querySelector(".sd-caretLineFlash")).toBeNull();
    host.remove();
  });
});

describe("bubbleCaret", () => {
  it("derives line and column from a prefix", () => {
    expect(lineColumnOfPrefix("")).toEqual({ line: 0, column: 0 });
    expect(lineColumnOfPrefix("abc")).toEqual({ line: 0, column: 3 });
    expect(lineColumnOfPrefix("ab\ncd\nx")).toEqual({ line: 2, column: 1 });
    expect(lineColumnOfPrefix("ab\n")).toEqual({ line: 1, column: 0 });
  });

  it("places the caret at the matching line and column across text nodes", () => {
    const el = editable("first\nsec", "ond\nthird");
    const range = placeCaretAtLineColumn(el, { line: 1, column: 4 });
    expect(range.startContainer.textContent).toBe("ond\nthird");
    expect(range.startOffset).toBe(1);
  });

  it("clamps a too-long column to the end of that line", () => {
    const el = editable("ab\ncd\nef");
    const range = placeCaretAtLineColumn(el, { line: 1, column: 99 });
    expect(range.startOffset).toBe(5);
  });

  it("skips chip text and falls back to the end for lines past the last one", () => {
    const el = editable("a", chip("x\ny"), "b\nc");
    const range = placeCaretAtLineColumn(el, { line: 1, column: 0 });
    expect(range.startContainer.textContent).toBe("b\nc");
    expect(range.startOffset).toBe(2);
    const end = placeCaretAtLineColumn(el, { line: 9, column: 0 });
    expect(end.startContainer.textContent).toBe("b\nc");
    expect(end.startOffset).toBe(3);
  });
});
