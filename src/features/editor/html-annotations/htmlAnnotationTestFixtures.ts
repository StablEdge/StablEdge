import type { HtmlAnnotation } from "../../../generated/htmlAnnotationProtocol";

/** 单测用的一条注释，按需覆盖字段。 */
export function sampleAnnotation(overrides: Partial<HtmlAnnotation> = {}): HtmlAnnotation {
  return {
    schema_version: 1,
    id: 1,
    file: "D:/site/index.html",
    kind: "element",
    selector: "#hero > h1",
    tag: "h1",
    text: "Welcome",
    html: '<h1 id="title">Welcome</h1>',
    left: 10,
    top: 20,
    width: 300,
    height: 40,
    comment: "make it bigger",
    screenshot: null,
    lines: null,
    approx: false,
    ...overrides,
  };
}
