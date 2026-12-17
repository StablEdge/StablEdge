import { describe, expect, it } from "vitest";
import { parseMarkdownBlocks, serializeMarkdownBlocks } from "../text-kb/editor/markdownBlocks";
import { CLOUD_LINK_OBJECT_PREFIX } from "./constants";
import { isCloudLinkHref, isStandaloneLink, parseCloudLinkHref } from "./parseCloudLink";

const UUID = "0123456789abcdef0123456789abcdef";

describe("parseCloudLinkHref", () => {
  it("合法链接返回小写 uuid", () => {
    expect(parseCloudLinkHref(`${CLOUD_LINK_OBJECT_PREFIX}${UUID}`)).toBe(UUID);
    expect(parseCloudLinkHref(`${CLOUD_LINK_OBJECT_PREFIX}${UUID.toUpperCase()}`)).toBe(UUID);
  });

  it.each([
    ["位数不够", `${CLOUD_LINK_OBJECT_PREFIX}${UUID.slice(1)}`],
    ["位数超出", `${CLOUD_LINK_OBJECT_PREFIX}${UUID}0`],
    ["非十六进制", `${CLOUD_LINK_OBJECT_PREFIX}${UUID.slice(1)}g`],
    ["带连字符", `${CLOUD_LINK_OBJECT_PREFIX}01234567-89ab-cdef-0123-456789abcdef`],
    ["带查询串", `${CLOUD_LINK_OBJECT_PREFIX}${UUID}?x=1`],
    ["带路径", `${CLOUD_LINK_OBJECT_PREFIX}${UUID}/a`],
    ["类型不是 object", `stabledge-cloud://folder/${UUID}`],
    ["别的协议", `https://object/${UUID}`],
  ])("非法时返回 null：%s", (_name, href) => {
    expect(parseCloudLinkHref(href)).toBeNull();
  });

  it("只识别本 scheme", () => {
    expect(isCloudLinkHref(`STABLEDGE-CLOUD://object/${UUID}`)).toBe(true);
    expect(isCloudLinkHref("https://example.com")).toBe(false);
  });
});

describe("isStandaloneLink", () => {
  function paragraph(children: unknown[]) {
    const parent = { type: "tag", name: "p", children };
    for (const child of children) (child as { parent?: unknown }).parent = parent;
    return parent;
  }

  it("段落里只有链接（允许空白）时为卡片", () => {
    const link = { type: "tag", name: "a" };
    paragraph([{ type: "text", data: " " }, link, { type: "text", data: "\n" }]);
    expect(isStandaloneLink(link)).toBe(true);
  });

  it("句中链接为 chip", () => {
    const link = { type: "tag", name: "a" };
    paragraph([{ type: "text", data: "见 " }, link]);
    expect(isStandaloneLink(link)).toBe(false);
  });

  it("父节点不是段落（如列表项）或缺失时为 chip", () => {
    const link = { type: "tag", name: "a", parent: { name: "li", children: [] } };
    expect(isStandaloneLink(link)).toBe(false);
    expect(isStandaloneLink(undefined)).toBe(false);
  });
});

describe("云盘链接保存往返", () => {
  it.each([
    `[报告.pdf](${CLOUD_LINK_OBJECT_PREFIX}${UUID})\n`,
    `见 [报告.pdf](${CLOUD_LINK_OBJECT_PREFIX}${UUID}) 第 3 页。\n`,
    `- [方\\[案\\].docx](${CLOUD_LINK_OBJECT_PREFIX}${UUID})\n`,
    `[坏链接](${CLOUD_LINK_OBJECT_PREFIX}not-a-uuid)\n`,
  ])("未修改时逐字节不变：%s", (markdown) => {
    expect(serializeMarkdownBlocks(parseMarkdownBlocks(markdown))).toBe(markdown);
  });
});
