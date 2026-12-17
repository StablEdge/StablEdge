// 表格的批注修订只读模型：cell.paragraphs（run 级内容）、行 / 单元格插入删除合并、表格 / 行 / 单元格属性修订。
import { describe, expect, it } from "vitest";
import { inspectDocx } from "./docx.mjs";
import { buildDocx } from "./test-fixtures.mjs";

const DATE = "2026-04-01T00:00:00Z";
const rev = (id) => `w:id="${id}" w:author="Alice" w:date="${DATE}"`;
const meta = (id) => ({ id: String(id), author: "Alice", date: DATE });
const t = (text) => `<w:r><w:t xml:space="preserve">${text}</w:t></w:r>`;

const TABLE = [
  `<w:tbl><w:tblPr><w:tblW w:w="0" w:type="auto"/><w:tblPrChange ${rev(60)}><w:tblPr><w:jc w:val="center"/></w:tblPr></w:tblPrChange></w:tblPr>`,
  '<w:tblGrid><w:gridCol w:w="2000"/><w:gridCol w:w="2000"/></w:tblGrid>',
  `<w:tr><w:trPr><w:ins ${rev(61)}/></w:trPr>`,
  `<w:tc><w:tcPr><w:tcW w:w="2000" w:type="dxa"/><w:cellIns ${rev(62)}/></w:tcPr><w:p><w:ins ${rev(63)}>${t("new row")}</w:ins></w:p></w:tc>`,
  "<w:tc><w:p/></w:tc></w:tr>",
  `<w:tr><w:trPr><w:del ${rev(64)}/><w:trPrChange ${rev(65)}><w:trPr><w:trHeight w:val="500"/></w:trPr></w:trPrChange></w:trPr>`,
  `<w:tc><w:tcPr><w:cellDel ${rev(66)}/></w:tcPr><w:p><w:del ${rev(67)}><w:r><w:delText>old row</w:delText></w:r></w:del></w:p></w:tc>`,
  `<w:tc><w:tcPr><w:cellMerge ${rev(68)} w:vMerge="cont" w:vMergeOrig="rest"/>`,
  `<w:tcPrChange ${rev(69)}><w:tcPr><w:shd w:val="clear" w:fill="FF0000"/></w:tcPr></w:tcPrChange></w:tcPr>`,
  `<w:p>${t("a")}</w:p><w:p>${t("b")}</w:p></w:tc></w:tr></w:tbl>`,
].join("");

async function inspect(body, styles = "") {
  return inspectDocx({ docx_base64: await buildDocx(body, styles) });
}

describe("table, row and cell revisions", () => {
  it("row w:ins / w:del, cell w:cellIns / w:cellDel / w:cellMerge", async () => {
    const [row0, row1] = (await inspect(TABLE)).blocks[0].rows;
    expect(row0.revision).toEqual({ kind: "ins", ...meta(61) });
    expect(row1.revision).toEqual({ kind: "del", ...meta(64) });
    expect(row0.cells[0].revision).toEqual({ kind: "cellIns", ...meta(62) });
    expect(row0.cells[1]).not.toHaveProperty("revision");
    expect(row1.cells[0].revision).toEqual({ kind: "cellDel", ...meta(66) });
    expect(row1.cells[1].revision).toEqual({ kind: "cellMerge", ...meta(68), vMerge: "cont", vMergeOrig: "rest" });
  });

  it("w:tblPrChange / w:trPrChange / w:tcPrChange → formatChange, and the old values do not leak", async () => {
    const table = (await inspect(TABLE)).blocks[0];
    expect(table.align).toBeNull();
    expect(table.formatChange).toEqual({ ...meta(60), before: "jc(val=center)", changes: [
      { property: "jc", before: "val=center", after: null },
      { property: "tblW", before: null, after: "w=0 type=auto" },
    ] });
    expect(table.rows[1].heightTwips).toBeNull();
    expect(table.rows[1].formatChange).toMatchObject({ ...meta(65), before: "trHeight(val=500)" });
    const merged = table.rows[1].cells[1];
    expect(merged.style.shadingColor).toBeNull();
    expect(merged.formatChange.changes).toEqual([{ property: "shd", before: "val=clear fill=FF0000", after: null }]);
  });

  it("revisions list walks the table in document order", async () => {
    const model = await inspect(TABLE);
    expect(model.revisions.map((r) => [r.kind, r.id, r.rowId ?? null, r.cellId ?? null, r.paragraphId ?? null])).toEqual([
      ["tableFormat", "60", null, null, null],
      ["rowIns", "61", "tbl0-r0", null, null],
      ["cellIns", "62", "tbl0-r0", "tbl0-r0c0", null],
      ["ins", "63", null, null, "tbl0-r0c0-p0"],
      ["rowDel", "64", "tbl0-r1", null, null],
      ["rowFormat", "65", "tbl0-r1", null, null],
      ["cellDel", "66", "tbl0-r1", "tbl0-r1c0", null],
      ["del", "67", null, null, "tbl0-r1c0-p0"],
      ["cellMerge", "68", "tbl0-r1", "tbl0-r1c1", null],
      ["cellFormat", "69", "tbl0-r1", "tbl0-r1c1", null],
    ]);
    expect(model.revisions.every((r) => r.blockId === "tbl0")).toBe(true);
  });
});

describe("cell.paragraphs: run-level cell content", () => {
  it("same structure as body paragraphs; cell text keeps the final-view text", async () => {
    const table = (await inspect(TABLE)).blocks[0];
    const inserted = table.rows[0].cells[0];
    expect(inserted.text).toBe("new row");
    expect(inserted.paragraphs).toHaveLength(1);
    expect(inserted.paragraphs[0]).toMatchObject({ kind: "paragraph", id: "tbl0-r0c0-p0", text: "new row" });
    expect(inserted.paragraphs[0].runs[0]).toMatchObject({ id: "r0", text: "new row", revision: { kind: "ins", id: "63" } });
    expect(table.rows[0].cells[1].paragraphs).toMatchObject([{ id: "tbl0-r0c1-p0", text: "", runs: [{ id: "r0", text: "" }] }]);
    const deleted = table.rows[1].cells[0];
    expect(deleted.text).toBe("");
    expect(deleted.paragraphs[0].runs[0]).toMatchObject({ text: "", deletedText: "old row" });
    expect(table.rows[1].cells[1].text).toBe("a\nb");
    expect(table.rows[1].cells[1].paragraphs.map((p) => [p.id, p.text])).toEqual([
      ["tbl0-r1c1-p0", "a"],
      ["tbl0-r1c1-p1", "b"],
    ]);
  });

  it("cell paragraph ids never collide with body paragraph ids", async () => {
    const body = `<w:p>${t("before")}</w:p>${TABLE}<w:p>${t("after")}</w:p>${TABLE}`;
    const { blocks } = await inspect(body);
    const ids = blocks.flatMap((b) =>
      b.kind === "paragraph" ? [b.id] : b.rows.flatMap((r) => r.cells.flatMap((c) => c.paragraphs.map((p) => p.id))),
    );
    expect(new Set(ids).size).toBe(ids.length);
    expect(ids.filter((id) => /^p\d+$/.test(id))).toEqual(["p0", "p1"]);
    expect(ids).toContain("tbl1-r1c1-p1");
  });

  it("cell runs inherit the table style (base and conditional) under their own direct format", async () => {
    const styles =
      '<w:style w:type="table" w:styleId="T"><w:rPr><w:color w:val="00FF00"/></w:rPr>' +
      '<w:tblStylePr w:type="firstRow"><w:pPr><w:jc w:val="center"/></w:pPr><w:rPr><w:b/></w:rPr></w:tblStylePr></w:style>';
    const cell = `<w:tc><w:p>${t("plain")}<w:r><w:rPr><w:i/><w:color w:val="FF0000"/></w:rPr><w:t>red</w:t></w:r></w:p></w:tc>`;
    const body = `<w:tbl><w:tblPr><w:tblStyle w:val="T"/><w:tblLook w:firstRow="1"/></w:tblPr><w:tblGrid><w:gridCol w:w="2000"/></w:tblGrid><w:tr>${cell}</w:tr></w:tbl>`;
    const paragraph = (await inspect(body, styles)).blocks[0].rows[0].cells[0].paragraphs[0];
    expect(paragraph.style.align).toBe("center");
    expect(paragraph.runs.map((r) => [r.style.bold, r.style.italic, r.style.color])).toEqual([
      [true, false, "00FF00"],
      [true, true, "FF0000"],
    ]);
  });
});
