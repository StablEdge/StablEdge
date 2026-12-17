import { describe, expect, it } from "vitest";
import {
  HTML_ANNOTATION_HTML_MAX_CHARS,
  HTML_ANNOTATION_TEXT_MAX_CHARS,
} from "../../../generated/htmlAnnotationProtocol";
import { DATA_URI_PLACEHOLDER, TRUNCATION_SUFFIX } from "./constants";
import { elementHtml, elementLabel, elementText, resolveTarget } from "./snapshot";

function sized(el: Element, width: number, height: number): Element {
  el.getBoundingClientRect = () =>
    ({ width, height, left: 0, top: 0, right: width, bottom: height, x: 0, y: 0 }) as DOMRect;
  return el;
}

function mount(html: string): HTMLElement {
  const host = document.createElement("div");
  host.innerHTML = html;
  document.body.appendChild(host);
  return host;
}

describe("snapshot", () => {
  it("标签格式 tag#id.class · W×H，最多两个 class", () => {
    const host = mount('<button id="go" class="a b c">x</button>');
    const el = sized(host.querySelector("button")!, 120.4, 32.6);
    expect(elementLabel(el)).toBe("button#go.a.b · 120×33");
  });

  it("零尺寸元素向上找有盒子的祖先；命中 body 视为没有目标", () => {
    const host = mount("<section><span></span></section>");
    sized(host, 0, 0);
    const section = sized(host.querySelector("section")!, 200, 100);
    const span = sized(host.querySelector("span")!, 0, 0);
    expect(resolveTarget(span)).toBe(section);
    expect(resolveTarget(document.body)).toBeNull();
    expect(resolveTarget(null)).toBeNull();
  });

  it("display: contents 的元素跳到父元素", () => {
    const host = mount('<article><div style="display: contents"></div></article>');
    const article = sized(host.querySelector("article")!, 50, 50);
    const contents = sized(host.querySelector("div")!, 50, 50);
    expect(resolveTarget(contents)).toBe(article);
  });

  it("文字折叠空白并截断", () => {
    const host = mount(`<p>  a \n\n b  ${"x".repeat(400)}</p>`);
    const text = elementText(host.querySelector("p")!);
    expect(text.startsWith("a b x")).toBe(true);
    expect(text.length).toBe(HTML_ANNOTATION_TEXT_MAX_CHARS + TRUNCATION_SUFFIX.length);
  });

  it("outerHTML 去掉 base64 资源并截断", () => {
    const host = mount(`<img src="data:image/png;base64,${"A".repeat(2000)}">`);
    const html = elementHtml(host.querySelector("img")!);
    expect(html).toContain(DATA_URI_PLACEHOLDER);
    expect(html.length).toBeLessThanOrEqual(HTML_ANNOTATION_HTML_MAX_CHARS);
  });
});
