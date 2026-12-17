// @vitest-environment jsdom

import { describe, expect, it } from "vitest";
import { anchorFromRange, locateQuote, rangeFromAnchor } from "./annotationAnchor";

function article(html: string): HTMLElement {
  const root = document.createElement("article");
  root.innerHTML = html;
  document.body.appendChild(root);
  return root;
}

describe("annotationAnchor", () => {
  it("anchors a selection that spans several elements and restores it", () => {
    const root = article("<p>Hello <strong>bold</strong> world</p><p>next line</p>");
    const strong = root.querySelector("strong")!.firstChild!;
    const world = root.querySelector("p")!.lastChild!;
    const range = document.createRange();
    range.setStart(strong, 1);
    range.setEnd(world, 3);

    const anchor = anchorFromRange(root, range);
    // world 节点是 " world"（带前导空格），偏移 3 落在 "wo" 之后。
    expect(anchor).toEqual({ quote: "old wo", prefix: "Hello b", suffix: "rldnext line" });

    const restored = rangeFromAnchor(root, anchor!);
    expect(restored?.toString()).toBe("old wo");
    expect(restored?.startContainer).toBe(strong);
  });

  it("picks the occurrence whose context matches when the quote repeats", () => {
    const text = "alpha target one. beta target two.";
    expect(locateQuote(text, { quote: "target", prefix: "beta ", suffix: " two" })).toBe(
      text.lastIndexOf("target"),
    );
    expect(locateQuote(text, { quote: "target", prefix: "alpha ", suffix: "" })).toBe(
      text.indexOf("target"),
    );
  });

  it("returns null when the quoted text no longer exists", () => {
    const root = article("<p>rewritten content</p>");
    expect(rangeFromAnchor(root, { quote: "original", prefix: "", suffix: "" })).toBeNull();
  });

  it("ignores whitespace-only and outside selections", () => {
    const root = article("<p>a   b</p>");
    const text = root.querySelector("p")!.firstChild!;
    const blank = document.createRange();
    blank.setStart(text, 1);
    blank.setEnd(text, 4);
    expect(anchorFromRange(root, blank)).toBeNull();

    const outside = document.createElement("p");
    outside.textContent = "outside";
    document.body.appendChild(outside);
    const range = document.createRange();
    range.selectNodeContents(outside);
    expect(anchorFromRange(root, range)).toBeNull();
  });
});
