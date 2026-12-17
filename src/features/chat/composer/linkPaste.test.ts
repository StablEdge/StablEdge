import { describe, expect, it } from "vitest";
import { consumePlainPaste, linkReferenceFromText, markPlainPaste } from "./linkPaste";
import { PLAIN_PASTE_WINDOW_MS } from "./constants";

describe("linkReferenceFromText", () => {
  it("整段是一条 http(s) 链接：落成网页引用，标题是域名 + 路径", () => {
    const ref = linkReferenceFromText("  https://www.github.com/org/repo/  ");
    expect(ref).toMatchObject({
      kind: "web_page",
      title: "github.com/org/repo",
      target: "https://www.github.com/org/repo/",
    });
  });

  it("只有域名时标题就是域名，查询串不进标题", () => {
    expect(linkReferenceFromText("https://example.com/?q=1")?.title).toBe("example.com");
  });

  it("路径里的转义字符解码后展示", () => {
    expect(linkReferenceFromText("https://zh.wikipedia.org/wiki/%E9%93%BE%E6%8E%A5")?.title).toBe(
      "zh.wikipedia.org/wiki/链接",
    );
  });

  it("夹在句子里的链接、非 http 协议、普通文本都不转换", () => {
    expect(linkReferenceFromText("看看 https://example.com 这个")).toBeNull();
    expect(linkReferenceFromText("file:///C:/a.txt")).toBeNull();
    expect(linkReferenceFromText("javascript:alert(1)")).toBeNull();
    expect(linkReferenceFromText("example.com")).toBeNull();
    expect(linkReferenceFromText("")).toBeNull();
  });
});

describe("plain paste intent", () => {
  it("Ctrl+Shift+V 之后的那一次粘贴按纯文本处理，读一次即复位", () => {
    markPlainPaste(1000);
    expect(consumePlainPaste(1200)).toBe(true);
    expect(consumePlainPaste(1300)).toBe(false);
  });

  it("超过时间窗的标记作废", () => {
    markPlainPaste(1000);
    expect(consumePlainPaste(1000 + PLAIN_PASTE_WINDOW_MS + 1)).toBe(false);
  });
});
