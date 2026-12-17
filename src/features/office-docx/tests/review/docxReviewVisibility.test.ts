import { describe, expect, it } from "vitest";

import type { DocxBlock, DocxTableCell, DocxTableRow } from "../../../../generated/commands";
import { DOCX_REVIEW_VIEW } from "../../constants";
import type { DocxParagraphModel } from "../../ui/review/docxReviewModel";
import { blocksForView, isViewJoinedParagraph } from "../../ui/review/docxReviewVisibility";
import { paragraph, rev, run } from "../__fixtures__/docxReviewFixtures";

const { MARKUP, FINAL, ORIGINAL } = DOCX_REVIEW_VIEW;

type TableModel = Extract<DocxBlock, { kind: "table" }>;

const deletedRun = (id: string, text: string) =>
  run(id, "", { revision: rev("del"), deletedText: text });
const insertedRun = (id: string, text: string) => run(id, text, { revision: rev("ins") });

function cell(id: string, paragraphs: DocxParagraphModel[]): DocxTableCell {
  return { id, text: paragraphs.map((item) => item.text).join(""), paragraphs };
}

function row(id: string, cells: DocxTableCell[], extra: Partial<DocxTableRow> = {}): DocxTableRow {
  return { id, cells, ...extra };
}

function table(id: string, rows: DocxTableRow[]): TableModel {
  return { kind: "table", id, rows };
}

/** 结果里各段的 [id, 该段 run 的文字（最终版口径 + 被删文字）]。 */
function outline(blocks: DocxBlock[]): [string, string][] {
  return blocks.map((block) => [
    block.id,
    block.kind === "paragraph"
      ? block.runs.map((item) => item.text + (item.deletedText ?? "")).join("")
      : `rows:${block.rows.map((item) => item.id).join(",")}`,
  ]);
}

describe("blocksForView 段落", () => {
  it("带标记视图、没有标记修订的文档：原数组原样返回", () => {
    const blocks = [paragraph("p1", [run("r0", "甲")]), paragraph("p2", [run("r0", "乙")])];
    const revised = [
      paragraph("p1", [run("r0", "甲")], { markRevision: rev("del") }),
      paragraph("p2", [run("r0", "乙")]),
    ];
    expect(blocksForView(revised, MARKUP)).toBe(revised);
    expect(blocksForView(blocks, FINAL)).toBe(blocks);
    expect(blocksForView(blocks, ORIGINAL)).toBe(blocks);
    // 标记被删只影响最终状态；原始状态下两段都在。
    expect(blocksForView(revised, ORIGINAL)).toBe(revised);
  });

  it("最终状态：标记被删的段落接到下一段上，用后一段的属性和 id", () => {
    const first = paragraph("p1", [run("r0", "甲")], {
      markRevision: rev("del"),
      style: { align: "center" },
    });
    const second = paragraph("p2", [run("r0", "乙")], { style: { align: "right" } });
    const out = blocksForView([first, second], FINAL);
    expect(out).toHaveLength(1);
    const joined = out[0] as DocxParagraphModel;
    expect(joined.id).toBe("p2");
    expect(joined.style.align).toBe("right");
    expect(joined.text).toBe("甲乙");
    // run id 只在段内唯一：前段的加段落 id 前缀，不与后段的同号 run 撞。
    expect(joined.runs.map((item) => item.id)).toEqual(["p1/r0", "r0"]);
    expect(isViewJoinedParagraph(joined)).toBe(true);
    expect(isViewJoinedParagraph(second)).toBe(false);
  });

  it("连续多段标记被删：依次接到最后那一段上", () => {
    const blocks = [
      paragraph("p1", [run("r0", "甲")], { markRevision: rev("del") }),
      paragraph("p2", [run("r0", "乙")], { markRevision: rev("moveFrom") }),
      paragraph("p3", [run("r0", "丙")]),
      paragraph("p4", [run("r0", "丁")]),
    ];
    expect(outline(blocksForView(blocks, FINAL))).toEqual([
      ["p3", "甲乙丙"],
      ["p4", "丁"],
    ]);
  });

  it("文字和标记都删掉的段落在最终状态下不存在，后一段原样保留", () => {
    const next = paragraph("p2", [run("r0", "乙")]);
    const blocks = [
      paragraph("p1", [deletedRun("r0", "整段删除")], { markRevision: rev("del") }),
      next,
    ];
    const out = blocksForView(blocks, FINAL);
    expect(out).toEqual([next]);
    expect(out[0]).toBe(next);
  });

  it("前段只把该视图下看得见的 run 带过去", () => {
    const blocks = [
      paragraph("p1", [run("r0", "留"), deletedRun("r1", "删")], { markRevision: rev("del") }),
      paragraph("p2", [run("r0", "乙")]),
    ];
    const joined = blocksForView(blocks, FINAL)[0] as DocxParagraphModel;
    expect(joined.runs.map((item) => item.id)).toEqual(["p1/r0", "r0"]);
  });

  it("原始状态：标记是插入的段落同样处理，整段插入的段落不存在", () => {
    const blocks = [
      paragraph("p1", [run("r0", "甲")], { markRevision: rev("ins") }),
      paragraph("p2", [run("r0", "乙")]),
      paragraph("p3", [insertedRun("r0", "新增")], { markRevision: rev("moveTo") }),
      paragraph("p4", [run("r0", "丁")]),
    ];
    expect(outline(blocksForView(blocks, ORIGINAL))).toEqual([
      ["p2", "甲乙"],
      ["p4", "丁"],
    ]);
    // 最终状态下插入的标记都在：四段原样。
    expect(blocksForView(blocks, FINAL)).toBe(blocks);
  });

  it("后面是表格：空的不存在，有内容的留作一段；最后一段总是保留", () => {
    const grid = table("t1", [row("t1-r0", [cell("c0", [paragraph("c0-p0", [run("r0", "格")])])])]);
    const empty = paragraph("p1", [deletedRun("r0", "删")], { markRevision: rev("del") });
    const kept = paragraph("p2", [run("r0", "留")], { markRevision: rev("del") });
    const tail = paragraph("p3", [], { markRevision: rev("del") });
    expect(outline(blocksForView([empty, grid, kept, grid, tail], FINAL))).toEqual([
      ["t1", "rows:t1-r0"],
      ["p2", "留"],
      ["t1", "rows:t1-r0"],
      ["p3", ""],
    ]);
  });
});

describe("blocksForView 表格", () => {
  const plainCell = (id: string) => cell(id, [paragraph(`${id}-p0`, [run("r0", "留")])]);
  const deletedCell = (id: string) =>
    cell(id, [paragraph(`${id}-p0`, [deletedRun("r0", "删")], { markRevision: rev("del") })]);
  const insertedCell = (id: string) =>
    cell(id, [paragraph(`${id}-p0`, [insertedRun("r0", "增")], { markRevision: rev("ins") })]);

  it("没有修订的表格：原对象原样返回", () => {
    const blocks = [table("t1", [row("r0", [plainCell("a"), plainCell("b")])])];
    expect(blocksForView(blocks, FINAL)).toBe(blocks);
  });

  it("行本身被删 / 是插入的：最终状态 / 原始状态下不存在", () => {
    const blocks = [
      table("t1", [
        row("r0", [plainCell("a")]),
        row("r1", [plainCell("b")], { revision: rev("del") }),
        row("r2", [plainCell("c")], { revision: rev("ins") }),
      ]),
    ];
    expect(outline(blocksForView(blocks, FINAL))).toEqual([["t1", "rows:r0,r2"]]);
    expect(outline(blocksForView(blocks, ORIGINAL))).toEqual([["t1", "rows:r0,r1"]]);
  });

  it("行不带修订，但每个单元格都没内容且段落标记不存在：这一行不存在", () => {
    const blocks = [
      table("t1", [
        row("r0", [plainCell("a"), plainCell("b")]),
        row("r1", [deletedCell("c"), deletedCell("d")]),
        row("r2", [insertedCell("e"), insertedCell("f")]),
      ]),
    ];
    expect(outline(blocksForView(blocks, FINAL))).toEqual([["t1", "rows:r0,r2"]]);
    expect(outline(blocksForView(blocks, ORIGINAL))).toEqual([["t1", "rows:r0,r1"]]);
  });

  it("只有部分单元格这样：行还在，单元格里最后一段保留", () => {
    const blocks = [table("t1", [row("r0", [deletedCell("a"), plainCell("b")])])];
    expect(blocksForView(blocks, FINAL)).toBe(blocks);
  });

  it("行全都不存在的表格不存在", () => {
    const moved = table("t1", [row("r0", [deletedCell("a")]), row("r1", [deletedCell("b")])]);
    const text = paragraph("p1", [run("r0", "正文")]);
    expect(blocksForView([moved, text], FINAL)).toEqual([text]);
    expect(blocksForView([moved, text], ORIGINAL)).toEqual([moved, text]);
  });

  it("单元格里的段落也按同一规则接成一段", () => {
    const merged = cell("a", [
      paragraph("a-p0", [run("r0", "甲")], { markRevision: rev("del") }),
      paragraph("a-p1", [run("r0", "乙")]),
    ]);
    const out = blocksForView([table("t1", [row("r0", [merged, plainCell("b")])])], FINAL);
    const cells = (out[0] as TableModel).rows[0]!.cells;
    expect(outline(cells[0]!.paragraphs ?? [])).toEqual([["a-p1", "甲乙"]]);
    // 没动的单元格是原对象。
    expect(cells[1]!.paragraphs).toHaveLength(1);
  });

  it("一节里只剩一张不存在的表：照旧全显示，不出空节", () => {
    const blocks = [table("t1", [row("r0", [deletedCell("a")])])];
    expect(blocksForView(blocks, FINAL)).toBe(blocks);
  });
});
