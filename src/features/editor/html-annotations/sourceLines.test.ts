// @vitest-environment jsdom
import { describe, expect, it } from "vitest";
import { inlineHtmlResources } from "../../../components/editor/previews/htmlInline";
import { HTML_INJECTED_NODE_ATTR } from "./constants";
import { formatLines, locateSourceLines } from "./sourceLines";

const readers = {
  readDataUrl: async (path: string) => `data:x;${path}`,
  readText: async () => "body{color:red}",
  statSize: async () => 10,
};

const SOURCE =
  '<!DOCTYPE html>\n<html>\n<head>\n<link rel="stylesheet" href="a.css">\n</head>\n<body>\n<h1 id="title">Hello</h1>\n<ul>\n<li>a</li>\n<li class="b">b\n</li>\n</ul>\n</body>\n</html>';

async function previewDoc(source: string): Promise<Document> {
  const html = await inlineHtmlResources(source, "D:\\site\\index.html", readers);
  return new DOMParser().parseFromString(html, "text/html");
}

describe("formatLines", () => {
  it("同一行只写一个数，跨行写区间", () => {
    expect(formatLines(3, 3)).toBe("3");
    expect(formatLines(3, 5)).toBe("3-5");
  });
});

describe("locateSourceLines", () => {
  it("干净缓冲区：精确行号，approx=false", async () => {
    const doc = await previewDoc(SOURCE);
    const result = await locateSourceLines(doc.querySelector(".b"), { getSource: () => SOURCE });
    expect(result).toEqual({ lines: "10-11", approx: false });
  });

  it("dirty 时即使精确命中也强制 approx", async () => {
    const doc = await previewDoc(SOURCE);
    const result = await locateSourceLines(doc.getElementById("title"), {
      getSource: () => SOURCE,
      dirty: true,
    });
    expect(result).toEqual({ lines: "7", approx: true });
  });

  it("拿不到源文本或元素：lines 为空，不抛", async () => {
    const doc = await previewDoc(SOURCE);
    expect(await locateSourceLines(doc.body, { getSource: () => null })).toEqual({
      lines: null,
      approx: false,
    });
    expect(await locateSourceLines(doc.body, {})).toEqual({ lines: null, approx: false });
    expect(await locateSourceLines(null, { getSource: () => SOURCE })).toEqual({
      lines: null,
      approx: false,
    });
  });

  it("反查过程抛错：吞掉，lines 为空", async () => {
    const doc = await previewDoc(SOURCE);
    const result = await locateSourceLines(doc.getElementById("title"), {
      getSource: () => {
        throw new Error("boom");
      },
    });
    expect(result).toEqual({ lines: null, approx: false });
  });
});

describe("srcdoc 预览管线与源文件对齐", () => {
  it("htmlInline 不新增节点：除一对一替换外，元素数与标签序列和源文件一致", async () => {
    const doc = await previewDoc(SOURCE);
    const source = new DOMParser().parseFromString(SOURCE, "text/html");
    const tags = (d: Document) =>
      Array.from(d.querySelectorAll("*"), (el) => el.tagName.toLowerCase());
    expect(tags(doc)).toEqual(tags(source).map((tag) => (tag === "link" ? "style" : tag)));
    expect(doc.querySelectorAll(`[${HTML_INJECTED_NODE_ATTR}]`)).toHaveLength(0);
  });

  it("每个预览元素都能精确反查回源文件", async () => {
    const doc = await previewDoc(SOURCE);
    for (const el of Array.from(doc.body.querySelectorAll("*"))) {
      const result = await locateSourceLines(el, { getSource: () => SOURCE });
      expect(result.lines, el.outerHTML).not.toBeNull();
      expect(result.approx, el.outerHTML).toBe(false);
    }
  });
});
