import { describe, expect, it } from "vitest";

import type { DocxBlock } from "../../../../generated/commands";
import type { DocxPageItem } from "../../ui/docxPaginationUnits";
import { chromeStyleRefIds, pageStyleRefs } from "../../ui/docxStyleRefPages";
import { resolvePageFields } from "../../ui/docxHeaderFooterParts";

function paragraph(id: string, text: string, styleId?: string, field?: object): DocxBlock {
  return {
    kind: "paragraph",
    id,
    text,
    runs: [{ id: "r0", text, ...(field ? { field } : {}) }],
    style: styleId ? { styleId } : {},
  } as unknown as DocxBlock;
}

const item = (block: DocxBlock, clip: DocxPageItem["clip"] = null): DocxPageItem => ({
  block,
  clip,
});
const textOf = (block: DocxBlock) => (block.kind === "paragraph" ? block.text : "");

describe("页眉页脚里的 STYLEREF", () => {
  it("从页眉页脚各套里收集引用的样式 id", () => {
    const header = {
      blocks: [paragraph("h", "x", undefined, { kind: "styleRef", argument: "H1" })],
      frames: [],
    };
    const footer = { blocks: [paragraph("f", "1", undefined, { kind: "page" })], frames: [] };
    expect([
      ...chromeStyleRefIds({ draw: { header: { primary: header }, footer: { primary: footer } } }),
    ]).toEqual(["H1"]);
    expect(chromeStyleRefIds(null).size).toBe(0);
  });

  it("本页有就取本页第一段 / 最后一段，没有就沿用前面最近的一段", () => {
    const pages = [
      [item(paragraph("a", "第一章 ", "H1")), item(paragraph("b", "正文"))],
      [item(paragraph("c", "正文"))],
      [item(paragraph("d", "第二章", "H1")), item(paragraph("e", "第三章", "H1"))],
      [
        item(paragraph("e", "第三章", "H1"), {
          offsetPx: 10,
          heightPx: 10,
          first: false,
          last: true,
        }),
      ],
    ];
    const refs = pageStyleRefs(pages, new Set(["H1"]));
    expect(refs.map((page) => page.get("H1"))).toEqual([
      { first: "第一章", last: "第一章" },
      { first: "第一章", last: "第一章" },
      { first: "第二章", last: "第三章" },
      { first: "第三章", last: "第三章" },
    ]);
  });

  it("本节前面都没有时显示存的值；\\l 取最后一段", () => {
    const refs = pageStyleRefs(
      [
        [item(paragraph("a", "正文"))],
        [item(paragraph("b", "甲", "H1")), item(paragraph("c", "乙", "H1"))],
      ],
      new Set(["H1"]),
    );
    const numbers = (index: number) => ({
      page: 1,
      numPages: 1,
      sectionPages: 1,
      format: null,
      styleRefs: refs[index],
    });
    const top = paragraph("h", "旧值", undefined, { kind: "styleRef", argument: "H1" });
    const bottom = paragraph("h", "旧值", undefined, {
      kind: "styleRef",
      argument: "H1",
      fromBottom: true,
    });
    expect(textOf(resolvePageFields([top], numbers(0))[0]!)).toBe("旧值");
    expect(textOf(resolvePageFields([top], numbers(1))[0]!)).toBe("甲");
    expect(textOf(resolvePageFields([bottom], numbers(1))[0]!)).toBe("乙");
  });
});
