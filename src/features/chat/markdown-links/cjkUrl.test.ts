import { describe, expect, it } from "vitest";
import { Marked } from "marked";
import { cjkUrlExtension } from "./cjkUrl";
import { backpedalUrl, trimUrlTail } from "./urlTail";

// 单测用根目录的 marked 直接跑扩展；XMarkdown 自带 marked 15 下的真实渲染见 chatMarkdownLinks.test.tsx。
const marked = new Marked().use({
  extensions: [cjkUrlExtension] as Parameters<Marked["use"]>[0]["extensions"],
});

function html(markdown: string): string {
  return marked.parseInline(markdown) as string;
}

function hrefs(markdown: string): string[] {
  return [...html(markdown).matchAll(/href="([^"]*)"/g)].map((m) => m[1]);
}

describe("cjkUrlExtension", () => {
  it("全角括号包住的网址不吞右括号", () => {
    expect(hrefs("（http://x.com/a）")).toEqual(["http://x.com/a"]);
  });

  it("网址后紧跟中文句号 / 中文时在 CJK 处截断", () => {
    expect(hrefs("http://x.com/a。后文")).toEqual(["http://x.com/a"]);
    expect(hrefs("打开http://x.com/a获取详情")).toEqual(["http://x.com/a"]);
    expect(hrefs("见 https://x.com/a，然后")).toEqual(["https://x.com/a"]);
    expect(html("http://x.com/a。后文")).toContain("</a>。后文");
  });

  it("沿用 marked 的 ASCII 回退规则", () => {
    expect(hrefs("see http://x.com/a.")).toEqual(["http://x.com/a"]);
    expect(hrefs("(http://x.com/a)")).toEqual(["http://x.com/a"]);
    expect(hrefs("http://x.com/wiki/Foo_(bar)")).toEqual(["http://x.com/wiki/Foo_(bar)"]);
    expect(hrefs("http://x.com/a?b=1&c=2!")).toEqual(["http://x.com/a?b=1&c=2"]);
  });

  it("www 开头补 http 协议，保留端口", () => {
    expect(hrefs("www.x.com/a。")).toEqual(["http://www.x.com/a"]);
    expect(hrefs("服务在 http://127.0.0.1:8787/ 上")).toEqual(["http://127.0.0.1:8787/"]);
  });

  it("链接内部不重复识别", () => {
    expect(hrefs("[http://a.com/x](http://b.com/y)")).toEqual(["http://b.com/y"]);
    expect(hrefs("<http://a.com/x>")).toEqual(["http://a.com/x"]);
  });
});

describe("urlTail", () => {
  it("backpedalUrl 只去 ASCII 标点", () => {
    expect(backpedalUrl("http://x.com/a).")).toBe("http://x.com/a");
    expect(backpedalUrl("http://x.com/a。")).toBe("http://x.com/a。");
  });

  it("trimUrlTail 交替去掉 ASCII 与全角标点", () => {
    expect(trimUrlTail("http://x.com/a.）")).toBe("http://x.com/a");
    expect(trimUrlTail("http://x.com/a）。")).toBe("http://x.com/a");
  });
});
