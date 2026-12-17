import { describe, expect, it } from "vitest";
import { parseInlineWebUrl } from "./inlineWebUrl";

describe("parseInlineWebUrl", () => {
  it("识别 http / https / www 网址", () => {
    expect(parseInlineWebUrl("http://example.com")).toBe("http://example.com");
    expect(parseInlineWebUrl("https://example.com/a.md")).toBe("https://example.com/a.md");
    expect(parseInlineWebUrl("www.example.com/docs")).toBe("http://www.example.com/docs");
    expect(parseInlineWebUrl("  https://example.com  ")).toBe("https://example.com");
  });

  it("localhost、回环地址与端口原样保留", () => {
    expect(parseInlineWebUrl("http://localhost:5173/")).toBe("http://localhost:5173/");
    expect(parseInlineWebUrl("http://127.0.0.1:8787/")).toBe("http://127.0.0.1:8787/");
  });

  it("保留查询串与片段", () => {
    expect(parseInlineWebUrl("https://example.com/s?q=1&lang=zh#top")).toBe(
      "https://example.com/s?q=1&lang=zh#top",
    );
  });

  it("剔除末尾 ASCII 与全角标点，保留成对括号", () => {
    expect(parseInlineWebUrl("https://example.com/a.")).toBe("https://example.com/a");
    expect(parseInlineWebUrl("https://example.com/a。")).toBe("https://example.com/a");
    expect(parseInlineWebUrl("https://example.com/a）")).toBe("https://example.com/a");
    expect(parseInlineWebUrl("https://en.wikipedia.org/wiki/Foo_(bar)")).toBe(
      "https://en.wikipedia.org/wiki/Foo_(bar)",
    );
  });

  it("不是整段网址或协议不安全时返回 null", () => {
    for (const code of [
      "javascript:alert(1)",
      "ftp://example.com/a",
      "file:///D:/a.md",
      "mailto:a@b.c",
      "npm run dev",
      "foo.bar()",
      "see https://example.com",
      "https://example.com and more",
      "http://",
      "D:\\a\\b.md",
      "",
    ]) {
      expect(parseInlineWebUrl(code), code).toBeNull();
    }
  });
});
