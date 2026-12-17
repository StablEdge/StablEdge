import { describe, expect, it } from "vitest";
import { cssEscape, uniqueSelector } from "./selector";

function mount(html: string): Document {
  const doc = document.implementation.createHTMLDocument("t");
  doc.body.innerHTML = html;
  return doc;
}

describe("uniqueSelector", () => {
  it("优先 data-se-id，其次 data-testid", () => {
    const doc = mount(
      '<div data-se-id="hero" data-testid="x" id="a"></div><p data-testid="y"></p>',
    );
    expect(uniqueSelector(doc.querySelector("div")!)).toBe('[data-se-id="hero"]');
    expect(uniqueSelector(doc.querySelector("p")!)).toBe('[data-testid="y"]');
  });

  it("唯一 id 直接用 #id，特殊字符转义", () => {
    const doc = mount('<section id="main"></section><span id="a.b"></span>');
    expect(uniqueSelector(doc.querySelector("section")!)).toBe("#main");
    const sel = uniqueSelector(doc.querySelector("span")!);
    expect(doc.querySelectorAll(sel)).toHaveLength(1);
  });

  it("重复 id 不算唯一，退到带 id 祖先 + nth-of-type 路径", () => {
    const doc = mount(
      '<main id="root"><ul><li>a</li><li id="dup">b</li></ul></main><b id="dup"></b>',
    );
    const li = doc.querySelectorAll("li")[1];
    const sel = uniqueSelector(li);
    expect(sel).toBe("#root > ul > li:nth-of-type(2)");
    expect(doc.querySelector(sel)).toBe(li);
  });

  it("没有任何 id 时用完整路径，且结果唯一命中", () => {
    const doc = mount("<div><p>1</p><p>2</p></div><div><p>3</p></div>");
    const target = doc.querySelectorAll("p")[2];
    const sel = uniqueSelector(target);
    expect(sel.startsWith("html > body")).toBe(true);
    expect(doc.querySelectorAll(sel)).toHaveLength(1);
    expect(doc.querySelector(sel)).toBe(target);
  });

  it("cssEscape 兜底能转义开头数字与点号", () => {
    expect(cssEscape("a.b")).toContain("\\.");
  });
});
