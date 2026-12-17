// @vitest-environment jsdom
import { describe, expect, it } from "vitest";

import type { DocxBlock } from "../../../../generated/commands";
import type { DocxModel } from "../../model/docxModel";
import { buildDocxClipboard, selectionPlainPreview } from "../../selection/docxSelectionClipboard";
import { DOCX_SELECTION_DIRECTION } from "../../selection/docxSelectionConstants";
import {
  comparePoints,
  isValidPoint,
  orderedRange,
  rangeSlices,
  selectAllRange,
  stepPoint,
} from "../../selection/docxSelectionModel";
import { paragraph, PLAIN_RUN_STYLE, run } from "../__fixtures__/docxReviewFixtures";

const { BACKWARD, FORWARD } = DOCX_SELECTION_DIRECTION;

const table: DocxBlock = {
  kind: "table",
  id: "tbl1",
  rows: [
    {
      id: "r0",
      cells: [
        { id: "c0", text: "甲" },
        { id: "c1", text: "乙" },
      ],
    },
  ],
} as unknown as DocxBlock;

function modelOf(blocks: DocxBlock[]): DocxModel {
  return { blocks } as unknown as DocxModel;
}

const model = modelOf([
  paragraph("p0", [run("r0", "第一段")]),
  table,
  paragraph("p2", [
    run("r1", "加粗", { style: { ...PLAIN_RUN_STYLE, bold: true } }),
    run("r2", "正文"),
  ]),
  paragraph("p3", [run("r3", "末段😀")]),
]);

const at = (paragraphId: string, offset: number) => ({ paragraphId, offset });

describe("docxSelectionModel", () => {
  it("按文档顺序比较、排序端点", () => {
    expect(comparePoints(model, at("p0", 2), at("p2", 0))).toBeLessThan(0);
    expect(comparePoints(model, at("p2", 3), at("p2", 1))).toBeGreaterThan(0);
    expect(orderedRange(model, at("p3", 1), at("p0", 1))).toEqual({
      start: at("p0", 1),
      end: at("p3", 1),
    });
  });

  it("全选是第一段段首到最后一段段末，表格夹在中间", () => {
    expect(selectAllRange(model)).toEqual({ start: at("p0", 0), end: at("p3", 4) });
  });

  it("逐字移动跨段时跳过表格，不拆代理对", () => {
    expect(stepPoint(model, at("p0", 3), FORWARD)).toEqual(at("p2", 0));
    expect(stepPoint(model, at("p2", 0), BACKWARD)).toEqual(at("p0", 3));
    expect(stepPoint(model, at("p3", 2), FORWARD)).toEqual(at("p3", 4));
    expect(stepPoint(model, at("p3", 4), FORWARD)).toEqual(at("p3", 4));
  });

  it("端点越界、段落不在 model 里都算失效", () => {
    expect(isValidPoint(model, at("p0", 3))).toBe(true);
    expect(isValidPoint(model, at("p0", 4))).toBe(false);
    expect(isValidPoint(model, at("tbl1", 0))).toBe(false);
    expect(isValidPoint(model, at("gone", 0))).toBe(false);
  });

  it("按块切片：首尾段取选中部分，中间表格整张", () => {
    const slices = rangeSlices(model, { start: at("p0", 1), end: at("p2", 2) });
    expect(slices.map((slice) => slice.kind)).toEqual(["paragraph", "table", "paragraph"]);
    expect(slices[0]).toMatchObject({ from: 1, to: 3 });
    expect(slices[2]).toMatchObject({ from: 0, to: 2 });
  });
});

describe("docxSelectionClipboard", () => {
  const context = {
    path: "D:/docs/a.docx",
    workspaceRoot: "D:/docs",
    wireIdOf: (key: string) => key,
  };

  it("纯文本按段换行、表格用 Tab 分隔", () => {
    const payload = buildDocxClipboard(model, { start: at("p0", 1), end: at("p2", 3) }, context);
    expect(payload.plain).toBe("一段\n甲\t乙\n加粗正");
  });

  it("带格式：加粗 run 写成 font-weight，表格写成 table", () => {
    const payload = buildDocxClipboard(model, { start: at("p2", 0), end: at("p2", 2) }, context);
    expect(payload.html).toContain("font-weight:bold");
    expect(payload.html).toContain(">加粗</span>");
    const withTable = buildDocxClipboard(model, { start: at("p0", 0), end: at("p2", 0) }, context);
    expect(withTable.html).toContain("<table");
  });

  it("对话引用按段号和段落 id 定位", () => {
    const payload = buildDocxClipboard(model, { start: at("p0", 0), end: at("p3", 1) }, context);
    const ref = JSON.parse(payload.reference ?? "{}");
    expect(ref.locator).toMatchObject({
      kind: "docx",
      startBlock: 1,
      endBlock: 4,
      startBlockId: "p0",
      endBlockId: "p3",
    });
  });

  it("reference ends skip local unsaved paragraphs", () => {
    const wire: Record<string, string> = { p2: "p1" };
    const payload = buildDocxClipboard(
      model,
      { start: at("p0", 0), end: at("p3", 1) },
      { ...context, wireIdOf: (key) => wire[key] ?? null },
    );
    const ref = JSON.parse(payload.reference ?? "{}");
    expect(ref.locator).toMatchObject({ startBlockId: "p1", endBlockId: "p1" });
  });

  it("copies plain text without a reference when no paragraph exists on disk yet", () => {
    const payload = buildDocxClipboard(
      model,
      { start: at("p0", 0), end: at("p3", 1) },
      { ...context, wireIdOf: () => null },
    );
    expect(payload.reference).toBeNull();
    expect(payload.plain).not.toBe("");
  });

  it("接收框预览到上限就停", () => {
    expect(selectionPlainPreview(model, selectAllRange(model)!, 4)).toBe("第一段\n");
  });
});
