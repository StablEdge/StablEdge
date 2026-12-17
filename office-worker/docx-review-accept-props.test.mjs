// 接受 / 拒绝修订（属性与表格类）：六种 *PrChange、段落标记格式、行 / 单元格插入删除、cellMerge、嵌套表格。
import { describe, expect, it } from "vitest";
import { nth } from "./test-fixtures.mjs";
import { applyTo, inspectBody, p, rev, t, targetOf } from "./docx-review-write.test-helper.mjs";

const ACCEPT = "docx_accept_revision";
const REJECT = "docx_reject_revision";

async function single(body, kind, revisionKind, options = {}) {
  const model = await inspectBody(body, {}, options);
  const target = model.revisions.find((r) => r.kind === revisionKind);
  expect(target).toBeTruthy();
  return applyTo(body, [targetOf(target, kind)], {}, options);
}

const RUN_FORMAT = p(`<w:r><w:rPr><w:b/><w:rPrChange ${rev(1)}><w:rPr><w:i/></w:rPr></w:rPrChange></w:rPr><w:t>x</w:t></w:r>`);
const PARA_FORMAT = p(t("x"), `<w:pPr><w:jc w:val="right"/><w:pPrChange ${rev(2)}><w:pPr><w:jc w:val="left"/><w:ind w:left="720"/></w:pPr></w:pPrChange><w:rPr><w:b/></w:rPr></w:pPr>`);
const MARK_FORMAT = p(t("x"), `<w:pPr><w:rPr><w:ins ${rev(3)}/><w:sz w:val="40"/><w:rPrChange ${rev(4)}><w:rPr><w:sz w:val="20"/></w:rPr></w:rPrChange></w:rPr></w:pPr>`);
const BODY_SECT = `<w:sectPr><w:headerReference w:type="default" r:id="rId9"/><w:pgSz w:w="12240" w:h="15840"/><w:sectPrChange ${rev(5)}><w:sectPr><w:pgSz w:w="11906" w:h="16838"/></w:sectPr></w:sectPrChange></w:sectPr>`;

describe("format revisions (*PrChange)", () => {
  it("runFormat: accept drops rPrChange; reject restores the old rPr", async () => {
    const accepted = await single(RUN_FORMAT, ACCEPT, "runFormat");
    expect(nth(accepted.doc, "w:rPr")).toBe("<w:rPr><w:b/></w:rPr>");
    const rejectedFmt = await single(RUN_FORMAT, REJECT, "runFormat");
    expect(nth(rejectedFmt.doc, "w:rPr")).toBe("<w:rPr><w:i/></w:rPr>");
    expect((await rejectedFmt.inspect()).revisions).toBeUndefined();
  });

  it("paragraphFormat: reject restores old pPr children and keeps the paragraph mark rPr", async () => {
    const r = await single(PARA_FORMAT, REJECT, "paragraphFormat");
    expect(nth(r.doc, "w:pPr")).toBe('<w:pPr><w:jc w:val="left"/><w:ind w:left="720"/><w:rPr><w:b/></w:rPr></w:pPr>');
    const accepted = await single(PARA_FORMAT, ACCEPT, "paragraphFormat");
    expect(nth(accepted.doc, "w:pPr")).toBe('<w:pPr><w:jc w:val="right"/><w:rPr><w:b/></w:rPr></w:pPr>');
  });

  it("markFormat: reject restores the mark rPr but keeps the mark insertion", async () => {
    const r = await single(MARK_FORMAT, REJECT, "markFormat");
    expect(nth(r.doc, "w:pPr")).toBe(`<w:pPr><w:rPr><w:ins ${rev(3)}/><w:sz w:val="20"/></w:rPr></w:pPr>`);
    expect((await r.inspect()).revisions.map((x) => x.kind)).toEqual(["markIns"]);
  });

  it("sectionFormat (body sectPr): reject keeps header references and restores page size", async () => {
    const r = await single(p(t("x")), REJECT, "sectionFormat", { bodySectPr: BODY_SECT });
    expect(nth(r.doc, "w:sectPr")).toBe('<w:sectPr><w:headerReference w:type="default" r:id="rId9"/><w:pgSz w:w="11906" w:h="16838"/></w:sectPr>');
  });

  it("sectionFormat inside a paragraph's pPr", async () => {
    const body = `${p(t("a"), `<w:pPr>${BODY_SECT}</w:pPr>`)}${p(t("b"))}`;
    const r = await single(body, ACCEPT, "sectionFormat");
    expect(nth(r.doc, "w:sectPr")).toBe('<w:sectPr><w:headerReference w:type="default" r:id="rId9"/><w:pgSz w:w="12240" w:h="15840"/></w:sectPr>');
  });
});

const cell = (tcPr, inner) => `<w:tc>${tcPr}${inner}</w:tc>`;
const GRID = '<w:tblGrid><w:gridCol w:w="2000"/><w:gridCol w:w="2000"/></w:tblGrid>';
const TABLE = [
  `<w:tbl><w:tblPr><w:tblW w:w="0" w:type="auto"/><w:tblPrChange ${rev(60)}><w:tblPr><w:jc w:val="center"/></w:tblPr></w:tblPrChange></w:tblPr>${GRID}`,
  `<w:tr><w:trPr><w:ins ${rev(61)}/></w:trPr>${cell("", p(t("new")))}${cell("", p(t("row")))}</w:tr>`,
  `<w:tr><w:trPr><w:del ${rev(64)}/><w:trPrChange ${rev(65)}><w:trPr><w:trHeight w:val="500"/></w:trPr></w:trPrChange></w:trPr>${cell("", p(t("old")))}${cell("", p(t("row")))}</w:tr>`,
  `<w:tr>${cell(`<w:tcPr><w:tcW w:w="2000" w:type="dxa"/><w:cellIns ${rev(70)}/></w:tcPr>`, p(t("c-ins")))}`,
  `${cell(`<w:tcPr><w:cellDel ${rev(71)}/><w:tcPrChange ${rev(72)}><w:tcPr><w:shd w:val="clear" w:fill="FF0000"/></w:tcPr></w:tcPrChange></w:tcPr>`, p(t("c-del")))}</w:tr>`,
  `<w:tr>${cell(`<w:tcPr><w:tcW w:w="2000" w:type="dxa"/><w:cellMerge ${rev(73)} w:vMerge="cont" w:vMergeOrig="rest"/></w:tcPr>`, p(t("m")))}${cell("", p(t("n")))}</w:tr></w:tbl>`,
].join("");

const rowTexts = async (r) => (await r.inspect()).blocks[0].rows.map((row) => row.cells.map((c) => c.text).join("|"));

describe("table revisions", () => {
  it("rowIns reject / rowDel accept remove the row; the opposite keeps it and drops the marker", async () => {
    expect(await rowTexts(await single(TABLE, REJECT, "rowIns"))).toEqual(["old|row", "c-ins|c-del", "m|n"]);
    expect(await rowTexts(await single(TABLE, ACCEPT, "rowDel"))).toEqual(["new|row", "c-ins|c-del", "m|n"]);
    const kept = await single(TABLE, ACCEPT, "rowIns");
    expect(nth(kept.doc, "w:tr")).toBe(`<w:tr>${cell("", p(t("new")))}${cell("", p(t("row")))}</w:tr>`);
  });

  it("cellIns reject / cellDel accept remove the cell", async () => {
    expect(await rowTexts(await single(TABLE, REJECT, "cellIns"))).toEqual(["new|row", "old|row", "c-del", "m|n"]);
    expect(await rowTexts(await single(TABLE, ACCEPT, "cellDel"))).toEqual(["new|row", "old|row", "c-ins", "m|n"]);
  });

  it("cellMerge: accept applies vMerge, reject applies vMergeOrig (in tcPr order)", async () => {
    const accepted = await single(TABLE, ACCEPT, "cellMerge");
    expect(nth(accepted.doc, "w:tcPr", 2)).toBe('<w:tcPr><w:tcW w:w="2000" w:type="dxa"/><w:vMerge/></w:tcPr>');
    const rejectedMerge = await single(TABLE, REJECT, "cellMerge");
    expect(nth(rejectedMerge.doc, "w:tcPr", 2)).toBe('<w:tcPr><w:tcW w:w="2000" w:type="dxa"/><w:vMerge w:val="restart"/></w:tcPr>');
  });

  it("tableFormat / rowFormat / cellFormat reject restore the old properties", async () => {
    const tbl = await single(TABLE, REJECT, "tableFormat");
    expect(nth(tbl.doc, "w:tblPr")).toBe('<w:tblPr><w:jc w:val="center"/></w:tblPr>');
    const row = await single(TABLE, REJECT, "rowFormat");
    expect(nth(row.doc, "w:trPr", 1)).toBe(`<w:trPr><w:trHeight w:val="500"/><w:del ${rev(64)}/></w:trPr>`);
    const c = await single(TABLE, REJECT, "cellFormat");
    expect(nth(c.doc, "w:tcPr", 1)).toBe(`<w:tcPr><w:shd w:val="clear" w:fill="FF0000"/><w:cellDel ${rev(71)}/></w:tcPr>`);
  });

  it("accept all / reject all over the whole table", async () => {
    const all = await applyTo(TABLE, [{ kind: "docx_accept_all_revisions" }]);
    expect(await rowTexts(all)).toEqual(["new|row", "c-ins", "m|n"]);
    expect((await all.inspect()).revisions).toBeUndefined();
    const none = await applyTo(TABLE, [{ kind: "docx_reject_all_revisions" }]);
    expect(await rowTexts(none)).toEqual(["old|row", "c-del", "m|n"]);
    expect((await none.inspect()).revisions).toBeUndefined();
  });

  it("removing the only row removes the table; a nested table's cell keeps a paragraph", async () => {
    const inner = `<w:tbl>${GRID}<w:tr><w:trPr><w:ins ${rev(80)}/></w:trPr>${cell("", p(t("i")))}</w:tr></w:tbl>`;
    const outer = `<w:tbl>${GRID}<w:tr>${cell("", inner)}</w:tr></w:tbl>${p(t("after"))}`;
    const r = await applyTo(outer, [{ kind: "docx_reject_all_revisions" }]);
    expect(nth(r.doc, "w:tc")).toBe("<w:tc><w:p/></w:tc>");
    const solo = await applyTo(`<w:tbl>${GRID}<w:tr><w:trPr><w:ins ${rev(81)}/></w:trPr>${cell("", p(t("i")))}</w:tr></w:tbl>${p(t("x"))}`, [
      { kind: "docx_reject_all_revisions" },
    ]);
    expect(solo.doc).not.toContain("<w:tbl>");
  });

  it("single-op on a nested-table row the read model attributes to the outer row is refused, not guessed", async () => {
    const inner = `<w:tbl>${GRID}<w:tr><w:trPr><w:ins ${rev(80)}/></w:trPr>${cell("", p(t("i")))}</w:tr></w:tbl>`;
    const outer = `<w:tbl>${GRID}<w:tr>${cell("", inner + p(t("o")))}</w:tr></w:tbl>${p(t("after"))}`;
    const { rejected } = await import("./docx-review-write.test-helper.mjs");
    const [rowIns] = (await inspectBody(outer)).revisions;
    expect(rowIns).toMatchObject({ kind: "rowIns", rowId: "tbl0-r0" });
    expect((await rejected(outer, [targetOf(rowIns, REJECT)])).code).toBe("OFFICE_REVISION_MISMATCH");
  });

  it("tblGridChange (not in the inspect model) is handled by all-mode", async () => {
    const grid = `<w:tblGrid><w:gridCol w:w="3000"/><w:tblGridChange w:id="90"><w:tblGrid><w:gridCol w:w="2000"/></w:tblGrid></w:tblGridChange></w:tblGrid>`;
    const body = `<w:tbl>${grid}<w:tr>${cell("", p(t("g")))}</w:tr></w:tbl>${p(t("x"))}`;
    const none = await applyTo(body, [{ kind: "docx_reject_all_revisions" }]);
    expect(nth(none.doc, "w:tblGrid")).toBe('<w:tblGrid><w:gridCol w:w="2000"/></w:tblGrid>');
    const all = await applyTo(body, [{ kind: "docx_accept_all_revisions" }]);
    expect(nth(all.doc, "w:tblGrid")).toBe('<w:tblGrid><w:gridCol w:w="3000"/></w:tblGrid>');
  });
});
