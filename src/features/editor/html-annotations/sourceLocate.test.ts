// @vitest-environment jsdom
import { describe, expect, it, vi } from "vitest";
import { inlineHtmlResources } from "../../../components/editor/previews/htmlInline";
import { HTML_INJECTED_NODE_ATTR, SOURCE_LOCATE_MAX_CHARS } from "./constants";
import { elementPath, locateSourceRange, type SourceLocateHint } from "./sourceLocate";

const readers = {
  readDataUrl: async (path: string) => `data:x;${path}`,
  readText: async () => "body{color:red}",
  statSize: async () => 10,
};

/** 走真实管线：htmlInline 生成 srcdoc → DOMParser 解析（等同 iframe 建树）。 */
async function preview(source: string): Promise<Document> {
  const html = await inlineHtmlResources(source, "D:\\site\\index.html", readers);
  return new DOMParser().parseFromString(html, "text/html");
}

function hintOf(el: Element): SourceLocateHint {
  return {
    tag: el.tagName.toLowerCase(),
    id: el.id || undefined,
    classes: [...el.classList],
    textSnippet: (el.textContent ?? "").trim().slice(0, 40),
  };
}

async function locate(source: string, selector: string, doc?: Document) {
  const dom = doc ?? (await preview(source));
  const el = dom.querySelector(selector);
  if (!el) throw new Error(`no ${selector}`);
  return locateSourceRange(source, elementPath(el), hintOf(el));
}

describe("elementPath", () => {
  it("只计元素节点，从 documentElement 开始", () => {
    const doc = new DOMParser().parseFromString(
      "<html><head></head><body>t<!--c--><div></div>x<p><b></b><i></i></p></body></html>",
      "text/html",
    );
    expect(elementPath(doc.querySelector("i")!)).toEqual([1, 1, 1]);
    expect(elementPath(doc.documentElement)).toEqual([]);
  });
});

describe("locateSourceRange", () => {
  it("普通嵌套", async () => {
    const src =
      "<!DOCTYPE html>\n<html>\n<body>\n<div>\n<span id=a>x</span>\n</div>\n</body>\n</html>";
    expect(await locate(src, "#a")).toEqual({ startLine: 5, endLine: 5, approx: false });
  });

  it("多行元素取起止标签所在行", async () => {
    const src =
      "<html><body>\n<section class=s>\n  <h1>T</h1>\n  <p>x</p>\n</section>\n</body></html>";
    expect(await locate(src, "section")).toEqual({ startLine: 2, endLine: 5, approx: false });
  });

  it("隐式 tbody 取 table 的范围并标 approx", async () => {
    const src =
      "<html><body>\n<table>\n<tr><td>a</td></tr>\n<tr><td id=b>b</td></tr>\n</table>\n</body></html>";
    expect(await locate(src, "tbody")).toEqual({ startLine: 2, endLine: 5, approx: true });
    expect(await locate(src, "#b")).toEqual({ startLine: 4, endLine: 4, approx: false });
  });

  it("省略 </li> 与 </p> 时结束行取最后一个后代", async () => {
    const src = "<html><body><ul>\n<li>a\n<li class=two>b\n  <p>c\n  d\n\n</ul></body></html>";
    expect(await locate(src, "li")).toEqual({ startLine: 2, endLine: 2, approx: false });
    expect(await locate(src, ".two")).toEqual({ startLine: 3, endLine: 5, approx: false });
    expect(await locate(src, "p")).toEqual({ startLine: 4, endLine: 5, approx: false });
  });

  it("省略 html/head/body 的片段文件", async () => {
    const src = "<title>t</title>\n<h1>a</h1>\n<p>b</p>\n";
    expect(await locate(src, "p")).toEqual({ startLine: 3, endLine: 3, approx: false });
    expect(await locate(src, "title")).toEqual({ startLine: 1, endLine: 1, approx: false });
    expect(await locate(src, "body")).toEqual({ startLine: 2, endLine: 3, approx: true });
  });

  it("link 换成 style 后序号不变，style 反查回 link", async () => {
    const src =
      '<html><head>\n<meta charset=utf-8>\n<link rel="stylesheet" href="a.css">\n<style>p{}</style>\n</head>\n<body><p>x</p></body></html>';
    const doc = await preview(src);
    expect(doc.querySelector("link")).toBeNull();
    const styles = doc.querySelectorAll("style");
    expect(styles).toHaveLength(2);
    expect(await locateSourceRange(src, elementPath(styles[0]), hintOf(styles[0]))).toEqual({
      startLine: 3,
      endLine: 3,
      approx: false,
    });
    expect(await locateSourceRange(src, elementPath(styles[1]), hintOf(styles[1]))).toEqual({
      startLine: 4,
      endLine: 4,
      approx: false,
    });
    expect(await locate(src, "p", doc)).toEqual({ startLine: 6, endLine: 6, approx: false });
  });

  it("预览注入的 base / script / style 不计序号", async () => {
    const src =
      "<html><head>\n<title>t</title>\n</head><body>\n<p>a</p>\n<p id=b>b</p>\n</body></html>";
    const doc = await preview(src);
    const inject = (tag: string, parent: Element, before: Element | null) => {
      const el = doc.createElement(tag);
      el.setAttribute(HTML_INJECTED_NODE_ATTR, "");
      parent.insertBefore(el, before);
      return el;
    };
    inject("base", doc.head, doc.head.firstElementChild);
    inject("style", doc.head, null);
    const tip = inject("script", doc.body, doc.body.firstElementChild);
    expect(await locate(src, "#b", doc)).toEqual({ startLine: 5, endLine: 5, approx: false });
    expect(await locate(src, "title", doc)).toEqual({ startLine: 2, endLine: 2, approx: false });
    // 点中注入节点本身：退到它的宿主元素。
    expect(elementPath(tip)).toEqual(elementPath(doc.body));
  });

  it("noscript 按无脚本建树（与沙箱 iframe 一致）", async () => {
    const src =
      "<html><head>\n<noscript><link rel=stylesheet href=x.css></noscript>\n</head><body>\n<noscript>\n<p id=n>no js</p>\n</noscript>\n<i>y</i>\n</body></html>";
    expect(await locate(src, "#n")).toEqual({ startLine: 5, endLine: 5, approx: false });
    expect(await locate(src, "i")).toEqual({ startLine: 7, endLine: 7, approx: false });
  });

  it("无 doctype 的 quirks 页面里 <p><table>：重序列化后树变形，按 id 降级", async () => {
    const src = "<p>intro\n<table><tr><td id=c>x</td></tr></table>\n<span>s</span>";
    // htmlInline 补上 doctype 后 iframe 按标准模式重解析，p 被 table 提前关闭。
    const doc = await preview(src);
    expect(doc.querySelector("p > table")).toBeNull();
    expect(await locate(src, "#c", doc)).toEqual({ startLine: 2, endLine: 2, approx: true });
    expect(await locate(src, "span", doc)).toEqual({ startLine: 3, endLine: 3, approx: true });
  });

  it("CRLF 与 LF 行号一致", async () => {
    const lf = "<html>\n<body>\n<div>\n<p id=a>x\ny</p>\n</div>\n</body>\n</html>";
    const crlf = lf.replace(/\n/g, "\r\n");
    const want = { startLine: 4, endLine: 5, approx: false };
    expect(await locate(lf, "#a")).toEqual(want);
    expect(await locate(crlf, "#a")).toEqual(want);
  });

  it("BOM 不让行号偏移", async () => {
    const src =
      "\uFEFF<!DOCTYPE html>\n<html><head><title>t</title></head>\n<body>\n<p id=a>x</p>\n</body></html>";
    expect(await locate(src, "#a")).toEqual({ startLine: 4, endLine: 4, approx: false });
    expect(await locate(src, "title")).toEqual({ startLine: 2, endLine: 2, approx: false });
  });

  it("class 被改过：路径命中校验失败，按文本片段降级", async () => {
    const src = "<html><body>\n<div class=a>\n<p class=x>hello world</p>\n</div>\n</body></html>";
    const doc = await preview(src);
    const p = doc.querySelector("p")!;
    p.className = "changed";
    expect(await locateSourceRange(src, elementPath(p), hintOf(p))).toEqual({
      startLine: 3,
      endLine: 3,
      approx: true,
    });
    expect(
      await locateSourceRange(src, elementPath(p), {
        tag: "p",
        classes: ["changed"],
        textSnippet: "nope",
      }),
    ).toBeNull();
  });

  it("路径越界且无降级线索时返回 null", async () => {
    expect(await locateSourceRange("<p>a</p>", [1, 5, 2], { tag: "p" })).toBeNull();
  });

  it("超大文本直接返回 null", async () => {
    const big = `<p>${"x".repeat(SOURCE_LOCATE_MAX_CHARS)}</p>`;
    expect(await locateSourceRange(big, [1, 0], { tag: "p" })).toBeNull();
  });

  it("同一份源文本只解析一次", async () => {
    vi.resetModules();
    const actual = await vi.importActual<typeof import("parse5")>("parse5");
    const spy = vi.fn(actual.parse);
    vi.doMock("parse5", () => ({ ...actual, parse: spy }));
    const fresh = await import("./sourceLocate");
    const src = "<html><body><p>a</p><p>b</p></body></html>";
    await fresh.locateSourceRange(src, [1, 0], { tag: "p" });
    await fresh.locateSourceRange(src, [1, 1], { tag: "p" });
    expect(spy).toHaveBeenCalledTimes(1);
    await fresh.locateSourceRange(`${src}\n`, [1, 0], { tag: "p" });
    expect(spy).toHaveBeenCalledTimes(2);
    vi.doUnmock("parse5");
  });
});
