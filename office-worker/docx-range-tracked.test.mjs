// 跨段替换的修订写法（docx_replace_range + tracked）：跨段删除标 w:del 与段落标记删除、多段粘贴的新段落标记
// 为插入、自己插入的字直接删、全部拒绝能还原 / 全部接受等于直接改、表格 / 分节符 / 浮动对象拒绝、w:id 唯一。
import { describe, expect, it } from "vitest";
import { applyDocxChangeSet, inspectDocx } from "./docx.mjs";
import { OFFICE_WORKER_ERROR } from "./worker-errors.mjs";
import { nth } from "./test-fixtures.mjs";
import { DATE2, applyTo, delRun, p, rejected, rev, revisionIds, t } from "./docx-review-write.test-helper.mjs";

const AUTHOR = "Ann";
const TRACKED = { author: AUTHOR, date: DATE2 };
const CENTER = '<w:pPr><w:jc w:val="center"/></w:pPr>';
const SECTION = '<w:pPr><w:sectPr><w:pgSz w:w="12240" w:h="15840"/></w:sectPr></w:pPr>';
const TABLE = '<w:tbl><w:tr><w:tc><w:p><w:r><w:t>cell</w:t></w:r></w:p></w:tc></w:tr></w:tbl>';
const TWO = p(t("Hello world")) + p(t("second line"), CENTER);
const range = (start, end, paragraphs, tracked = TRACKED) => ({
  kind: "docx_replace_range",
  start: { paragraph_id: start[0], offset: start[1] },
  end: { paragraph_id: end[0], offset: end[1] },
  paragraphs,
  tracked,
});

async function textsOf(base64) {
  const model = await inspectDocx({ docx_base64: base64 });
  return model.blocks.filter((b) => b.kind === "paragraph").map((b) => b.text);
}

async function resolveAll(base64, kind) {
  const out = await applyDocxChangeSet({ docx_base64: base64, change_set: { doc_kind: "docx", ops: [{ kind }] } });
  return textsOf(out.docx_base64);
}

describe("tracked replace range", () => {
  it("cross-paragraph delete marks the text and the first paragraph mark as deleted", async () => {
    const r = await applyTo(TWO, [range(["p0", 5], ["p1", 6], [])]);
    expect(nth(r.doc, "w:p")).toContain(`<w:del ${rev(0, AUTHOR, DATE2)}>${delRun(" world")}</w:del>`);
    expect(nth(r.doc, "w:p")).toMatch(/<w:pPr><w:rPr><w:del w:id="\d+" w:author="Ann"/);
    expect(nth(r.doc, "w:p", 1)).toContain(delRun("second"));
    const model = await r.inspect();
    expect(model.revisions.map((x) => x.kind)).toEqual(expect.arrayContaining(["del", "markDel"]));
    expect(await resolveAll(r.out, "docx_accept_all_revisions")).toEqual(["Hello line"]);
    expect(await resolveAll(r.out, "docx_reject_all_revisions")).toEqual(["Hello world", "second line"]);
  });

  it("replacement text goes after the deleted part of the last paragraph", async () => {
    const r = await applyTo(TWO, [range(["p0", 5], ["p1", 6], ["X"])]);
    const last = nth(r.doc, "w:p", 1);
    expect(last.indexOf("<w:ins ")).toBeGreaterThan(last.indexOf("second"));
    expect(await resolveAll(r.out, "docx_accept_all_revisions")).toEqual(["HelloX line"]);
  });

  it("multi-paragraph paste adds paragraphs whose marks are inserted; reject restores the original", async () => {
    const r = await applyTo(TWO, [range(["p0", 6], ["p1", 7], ["A", "B", "C"])]);
    expect(r.doc.match(/<w:rPr><w:ins w:id="\d+" w:author="Ann"/g)).toHaveLength(2);
    expect(await resolveAll(r.out, "docx_accept_all_revisions")).toEqual(["Hello A", "B", "Cline"]);
    expect(await resolveAll(r.out, "docx_reject_all_revisions")).toEqual(["Hello world", "second line"]);
    const ids = revisionIds(r.doc);
    expect(new Set(ids).size).toBe(ids.length);
  });

  it("splitting one paragraph at the caret is reversible", async () => {
    const r = await applyTo(p(t("abcdef")), [range(["p0", 3], ["p0", 3], ["X", "Y"])]);
    expect(await resolveAll(r.out, "docx_accept_all_revisions")).toEqual(["abcX", "Ydef"]);
    expect(await resolveAll(r.out, "docx_reject_all_revisions")).toEqual(["abcdef"]);
  });

  it("deletes the author's own insertions outright and keeps other authors' deletions", async () => {
    const body = p(t("a") + `<w:ins ${rev(7, AUTHOR, DATE2)}>${t("mine")}</w:ins>`) +
      p(`<w:del ${rev(8, "Bob")}>${delRun("old")}</w:del>${t("z")}`);
    const r = await applyTo(body, [range(["p0", 1], ["p1", 1], [])]);
    expect(r.doc).not.toContain("mine");
    expect(r.doc.match(/<w:del w:id="8" w:author="Bob"/g)).toHaveLength(1);
    expect(await resolveAll(r.out, "docx_accept_all_revisions")).toEqual(["a"]);
  });

  it("an empty middle paragraph only gets its mark deleted", async () => {
    const r = await applyTo(p(t("ab")) + "<w:p/>" + p(t("cd")), [range(["p0", 1], ["p2", 1], [])]);
    expect(r.doc.match(/<w:pPr><w:rPr><w:del /g)).toHaveLength(2);
    expect(await resolveAll(r.out, "docx_accept_all_revisions")).toEqual(["ad"]);
  });

  it("rejects tables, section breaks and floating objects inside the range", async () => {
    const table = await rejected(p(t("a")) + TABLE + p(t("b")), [range(["p0", 0], ["p1", 1], [])]);
    expect(table.code).toBe(OFFICE_WORKER_ERROR.OP_INVALID);
    const section = await rejected(p(t("a"), SECTION) + p(t("b")), [range(["p0", 0], ["p1", 1], [])]);
    expect(section.code).toBe(OFFICE_WORKER_ERROR.OP_INVALID);
    const anchor = '<w:r><w:drawing><wp:anchor xmlns:wp="http://schemas.openxmlformats.org/drawingml/2006/wordprocessingDrawing"><wp:extent cx="914400" cy="914400"/></wp:anchor></w:drawing></w:r>';
    const floating = await rejected(p(t("a") + anchor + t("b")) + p(t("c")), [range(["p0", 0], ["p1", 1], [])]);
    expect(floating.code).toBe(OFFICE_WORKER_ERROR.OP_INVALID);
  });

  it("a section break at the end paragraph is kept (its mark is not deleted)", async () => {
    const r = await applyTo(p(t("a")) + p(t("b"), SECTION), [range(["p0", 1], ["p1", 0], [])]);
    expect(r.doc.match(/<w:sectPr>/g)).toHaveLength(1);
    expect(await resolveAll(r.out, "docx_accept_all_revisions")).toEqual(["ab"]);
  });
});
