import { describe, expect, it } from "vitest";
import { stripInlineHtml } from "./stripInlineHtml";

describe("stripInlineHtml", () => {
  it("removes simple tags and keeps inner text", () => {
    expect(stripInlineHtml("<b>张三</b> 申请加入")).toBe("张三 申请加入");
  });

  it("removes nested tags and tags with attributes", () => {
    expect(
      stripInlineHtml('<p><b>重要：<i>请</i></b>查看<a href="x?a=1&amp;b=2">详情</a></p>'),
    ).toBe("重要：请查看详情");
    expect(stripInlineHtml("<span class='x' data-id=3>文</span><img src=\"a.png\"/>")).toBe("文");
  });

  it("turns <br> and </p> into line breaks", () => {
    expect(stripInlineHtml("第一行<br>第二行<br/>第三行")).toBe("第一行\n第二行\n第三行");
    expect(stripInlineHtml("<p>甲</p><p>乙</p>")).toBe("甲\n乙");
  });

  it("decodes common named and numeric entities", () => {
    expect(stripInlineHtml("A &amp; B &lt;x&gt; &quot;q&quot; &#39;s&#39; a&nbsp;b")).toBe(
      "A & B <x> \"q\" 's' a b",
    );
    expect(stripInlineHtml("&#20013;&#x6587; &#X41;")).toBe("中文 A");
  });

  it("does not turn decoded entities back into tags", () => {
    expect(stripInlineHtml("&lt;b&gt;字面&lt;/b&gt;")).toBe("<b>字面</b>");
  });

  it("keeps unknown or invalid entities as is", () => {
    expect(stripInlineHtml("&foo; &#0; &#x110000; & 单独")).toBe("&foo; &#0; &#x110000; & 单独");
  });

  it("keeps comparisons that are not tags", () => {
    expect(stripInlineHtml("a < b")).toBe("a < b");
    expect(stripInlineHtml("1<2 且 3 > 2")).toBe("1<2 且 3 > 2");
    expect(stripInlineHtml("x <= y, <3, < b>")).toBe("x <= y, <3, < b>");
    expect(stripInlineHtml("a < b 且 <b>粗</b>")).toBe("a < b 且 粗");
  });

  it("returns empty and plain text unchanged", () => {
    expect(stripInlineHtml("")).toBe("");
    const plain = "  普通文本，没有标签  ";
    expect(stripInlineHtml(plain)).toBe(plain);
  });

  it("drops html comments", () => {
    expect(stripInlineHtml("前<!-- 注释 -->后")).toBe("前后");
  });
});
