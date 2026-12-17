import { describe, expect, it } from "vitest";
import {
  HTML_ANNOTATION_SELECTOR_MAX_CHARS,
  HTML_ANNOTATION_TEXT_MAX_CHARS,
} from "../../../generated/htmlAnnotationProtocol";
import { buildAreaAnnotation } from "../html-annotations/buildAnnotation";
import { HTML_SELECTION_TEXT_MAX_CHARS } from "./constants";
import {
  clipSelectionText,
  frameRectToViewport,
  pageRegion,
  scriptFrameSnapshot,
  staticFrameSnapshot,
  textCommentRequestOf,
} from "./frameSelection";

/** 只要 getBoundingClientRect / clientWidth 的假 iframe：放在主窗口 (100, 50)，大小 400×300。 */
function fakeFrame(extra: Partial<HTMLIFrameElement> = {}): HTMLIFrameElement {
  return {
    getBoundingClientRect: () =>
      ({ left: 100, top: 50, right: 500, bottom: 350, width: 400, height: 300 }) as DOMRect,
    clientWidth: 400,
    clientHeight: 300,
    ...extra,
  } as HTMLIFrameElement;
}

describe("frameRectToViewport", () => {
  it("加上 iframe 偏移", () => {
    expect(frameRectToViewport({ left: 10, top: 20, right: 60, bottom: 40 }, fakeFrame())).toEqual({
      left: 110,
      top: 70,
      right: 160,
      bottom: 90,
    });
  });

  it("夹在 iframe 可见范围内", () => {
    const rect = frameRectToViewport({ left: -50, top: -10, right: 900, bottom: 900 }, fakeFrame());
    expect(rect).toEqual({ left: 100, top: 50, right: 500, bottom: 350 });
  });
});

describe("pageRegion", () => {
  it("视口矩形加滚动量得到页面坐标，宽高不为负", () => {
    expect(pageRegion({ left: 10, top: 20, right: 60, bottom: 40 }, { x: 5, y: 100 })).toEqual({
      left: 15,
      top: 120,
      width: 50,
      height: 20,
    });
    expect(pageRegion({ left: 10, top: 20, right: 5, bottom: 10 }, { x: 0, y: 0 })).toMatchObject({
      width: 0,
      height: 0,
    });
  });
});

describe("scriptFrameSnapshot", () => {
  const base = {
    rect: { left: 10, top: 20, right: 60, bottom: 40 },
    anchorSelector: "body > p:nth-of-type(2)",
    scroll: { x: 0, y: 300 },
  };

  it("空白文字不出浮条", () => {
    expect(scriptFrameSnapshot({ ...base, text: "  \n " }, fakeFrame())).toBeNull();
  });

  it("没有元素引用，只带选择器；区域按页面滚动换算；文字截到上限", () => {
    const long = "x".repeat(HTML_SELECTION_TEXT_MAX_CHARS + 10);
    const snap = scriptFrameSnapshot({ ...base, text: long }, fakeFrame());
    expect(snap?.ref).toBeNull();
    expect(snap?.text).toHaveLength(HTML_SELECTION_TEXT_MAX_CHARS);
    expect(snap?.rect).toEqual({ left: 110, top: 70, right: 160, bottom: 90 });
    expect(snap?.anchor).toEqual({
      frame: "script",
      region: { left: 10, top: 320, width: 50, height: 20 },
      hint: null,
      hintSelector: "body > p:nth-of-type(2)",
    });
  });

  it("转成注释请求时带上选中文字与新建对话标记", () => {
    const snap = scriptFrameSnapshot({ ...base, text: "hello" }, fakeFrame());
    expect(snap).not.toBeNull();
    expect(textCommentRequestOf(snap!, true)).toEqual({
      region: { left: 10, top: 320, width: 50, height: 20 },
      hint: null,
      hintSelector: "body > p:nth-of-type(2)",
      text: "hello",
      newChat: true,
    });
  });
});

describe("clipSelectionText", () => {
  it("截到上限，末尾不留半个代理对", () => {
    const text = "a" + "😀".repeat(HTML_SELECTION_TEXT_MAX_CHARS);
    const out = clipSelectionText(text);
    expect(out.length).toBe(HTML_SELECTION_TEXT_MAX_CHARS - 1);
    expect(out).not.toMatch(/[\ud800-\udbff]$/);
    expect(clipSelectionText("abc")).toBe("abc");
  });
});

describe("staticFrameSnapshot", () => {
  it("读不到文档或没有选区时为 null", () => {
    expect(staticFrameSnapshot(fakeFrame({ contentDocument: null }))).toBeNull();
    const doc = document.implementation.createHTMLDocument("t");
    doc.body.innerHTML = "<p>hello</p>";
    expect(staticFrameSnapshot(fakeFrame({ contentDocument: doc }))).toBeNull();
  });
});

describe("buildAreaAnnotation · 选中文字", () => {
  it("text 用选中的文字而不是提示元素的全部文字，kind 仍为 area", () => {
    const doc = document.implementation.createHTMLDocument("t");
    doc.body.innerHTML = '<p id="p">alpha beta gamma</p>';
    const annotation = buildAreaAnnotation({
      id: 1,
      file: "a.html",
      region: { left: 0, top: 0, width: 10, height: 10 },
      hint: doc.getElementById("p"),
      comment: "c",
      screenshot: null,
      text: "  beta  ",
    });
    expect(annotation.kind).toBe("area");
    expect(annotation.text).toBe("beta");
    expect(annotation.selector).toBe("#p");
  });

  it("超长选区（含 emoji）按字符截到协议上限，不切断代理对；选择器不超上限", () => {
    const doc = document.implementation.createHTMLDocument("t");
    doc.body.innerHTML = `<p id="${"i".repeat(HTML_ANNOTATION_SELECTOR_MAX_CHARS)}">x</p>`;
    const annotation = buildAreaAnnotation({
      id: 1,
      file: "a.html",
      region: { left: 0, top: 0, width: 10, height: 10 },
      hint: doc.querySelector("p"),
      comment: "c",
      screenshot: null,
      text: "😀".repeat(HTML_SELECTION_TEXT_MAX_CHARS),
    });
    const chars = Array.from(annotation.text);
    expect(chars.length).toBeLessThanOrEqual(HTML_ANNOTATION_TEXT_MAX_CHARS);
    expect(annotation.text).not.toMatch(/[\ud800-\udbff](?![\udc00-\udfff])/);
    expect(annotation.selector.length).toBeLessThanOrEqual(HTML_ANNOTATION_SELECTOR_MAX_CHARS);
  });

  it("上限以内的选区原样保留", () => {
    const text = "😀".repeat(HTML_ANNOTATION_TEXT_MAX_CHARS);
    const annotation = buildAreaAnnotation({
      id: 1,
      file: "a.html",
      region: { left: 0, top: 0, width: 10, height: 10 },
      hint: null,
      comment: "c",
      screenshot: null,
      text,
    });
    expect(annotation.text).toBe(text);
  });
});
