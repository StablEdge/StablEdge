import { describe, expect, it } from "vitest";
import { HTML_ANNOTATION_STYLE_VALUE_MAX_CHARS } from "../../../generated/htmlAnnotationProtocol";
import { clipStyleValue, elementStyles, stylesFromUnknown } from "./computedStyles";
import {
  parseHtmlAnnotationMarker,
  serializeHtmlAnnotationMarker,
} from "./htmlAnnotationReference";
import { sampleAnnotation } from "./htmlAnnotationTestFixtures";

const STYLES = {
  color: "rgb(255, 0, 0)",
  background: "rgb(0, 0, 255)",
  font_size: "20px",
  font_family: "Arial",
  display: "flex",
  position: "relative",
};

describe("elementStyles", () => {
  it("读计算样式的 6 项", () => {
    const el = document.createElement("div");
    el.setAttribute(
      "style",
      "color: red; background-color: blue; font-size: 20px; font-family: Arial; display: flex; position: relative",
    );
    document.body.appendChild(el);
    const styles = elementStyles(el);
    el.remove();
    expect(styles).toMatchObject({
      color: "rgb(255, 0, 0)",
      font_size: "20px",
      font_family: "Arial",
      display: "flex",
      position: "relative",
    });
    // jsdom 的 background 简写可能为空，此时退回 background-color（规范化成 rgb）。
    expect(styles?.background).toMatch(/blue|rgb\(0, 0, 255\)/);
  });

  it("超长值截到协议上限，不加后缀", () => {
    const el = document.createElement("span");
    el.style.fontFamily = Array.from({ length: 40 }, (_, i) => `Font${i}`).join(", ");
    document.body.appendChild(el);
    const styles = elementStyles(el);
    el.remove();
    expect(styles?.font_family.length).toBe(HTML_ANNOTATION_STYLE_VALUE_MAX_CHARS);
    expect(clipStyleValue("x".repeat(500)).length).toBe(HTML_ANNOTATION_STYLE_VALUE_MAX_CHARS);
  });
});

describe("styles 在标记里往返", () => {
  it("带 styles 的注释序列化再解析不丢字段", () => {
    const annotation = sampleAnnotation({ styles: STYLES });
    expect(parseHtmlAnnotationMarker(serializeHtmlAnnotationMarker(annotation))).toEqual(
      annotation,
    );
  });

  it("旧标记没有 styles：解析结果也不带 styles 键", () => {
    const parsed = parseHtmlAnnotationMarker(serializeHtmlAnnotationMarker(sampleAnnotation()));
    expect(parsed && "styles" in parsed).toBe(false);
  });

  it("styles 里的坏值：非字符串按空串，超长截断", () => {
    expect(stylesFromUnknown({ color: 1, display: "x".repeat(500) })).toMatchObject({
      color: "",
      display: "x".repeat(HTML_ANNOTATION_STYLE_VALUE_MAX_CHARS),
    });
    expect(stylesFromUnknown("bad")).toBeNull();
  });
});
