// 跨段替换 docx_replace_range（直接改）：首尾合并用末段格式、多段粘贴、纯删除、空段、跨节、整表、
// 修订 / 批注锚点整批拒绝、书签、域边界、编辑保护、分两次保存与一次保存结果一致。
import { describe, expect, it } from "vitest";
import { applyDocxChangeSet } from "./docx.mjs";
import { OFFICE_WORKER_ERROR } from "./worker-errors.mjs";
import { DOCUMENT_PART, nth, readPart } from "./test-fixtures.mjs";
import { DATE, applyTo, p, rejected, rev, t } from "./docx-review-write.test-helper.mjs";

const CENTER = '<w:pPr><w:jc w:val="center"/></w:pPr>';
const RIGHT = '<w:pPr><w:jc w:val="right"/></w:pPr>';
const BOLD = "<w:rPr><w:b/></w:rPr>";
const SECTION = '<w:pPr><w:sectPr><w:pgSz w:w="12240" w:h="15840"/></w:sectPr></w:pPr>';
const range = (start, end, paragraphs, tracked) => ({
  kind: "docx_replace_range",
  start: { paragraph_id: start[0], offset: start[1] },
  end: { paragraph_id: end[0], offset: end[1] },
  paragraphs,
  ...(tracked ? { tracked } : {}),
});
const THREE = p(t("Hello world"), RIGHT) + p(t("middle")) + p(t("tail end"), CENTER);
const texts = async (r) => (await r.inspect()).blocks.filter((b) => b.kind === "paragraph").map((b) => b.text);
const settings = (edit) =>
  `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><w:settings xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:documentProtection w:edit="${edit}" w:enforcement="1"/></w:settings>`;

describe("replace range: merge and paste", () => {
  it("merges the first and last paragraph and keeps the last paragraph's format", async () => {
    const r = await applyTo(THREE, [range(["p0", 5], ["p2", 4], ["X"])]);
    expect(await texts(r)).toEqual(["HelloX end"]);
    expect(nth(r.doc, "w:p")).toContain('<w:jc w:val="center"/>');
    expect(r.doc).not.toContain('<w:jc w:val="right"/>');
  });

  it("pure delete (empty paragraphs array) only merges", async () => {
    const r = await applyTo(THREE, [range(["p0", 5], ["p2", 4], [])]);
    expect(await texts(r)).toEqual(["Hello end"]);
  });

  it("multi-line paste becomes paragraphs that copy the last paragraph's format", async () => {
    const r = await applyTo(THREE, [range(["p0", 6], ["p2", 5], ["A", "B", "C"])]);
    expect(await texts(r)).toEqual(["Hello A", "B", "Cend"]);
    for (const i of [0, 1, 2]) expect(nth(r.doc, "w:p", i)).toContain('<w:jc w:val="center"/>');
    expect(r.doc).not.toContain("paraId");
  });

  it("new paragraphs get fresh w14:paraId values when the document uses them", async () => {
    const W14 = 'xmlns:w14="http://schemas.microsoft.com/office/word/2010/wordml"';
    const body = `<w:p ${W14} w14:paraId="0000000A" w14:textId="77777777">${t("ab")}</w:p>`;
    // 批注部件里已用的号也要避开：从包内最大值 0B 往后发。
    const comments = { "word/comments.xml": '<w:comment w:id="0" w:author="a"><w:p w14:paraId="0000000B"/></w:comment>' };
    for (const tracked of [undefined, { author: "Ann", date: DATE }]) {
      const r = await applyTo(body, [range(["p0", 1], ["p0", 1], ["X", "Y", "Z"], tracked)], comments);
      expect(await texts(r)).toEqual(["aX", "Y", "Zb"]);
      const ids = [...r.doc.matchAll(/w14:paraId="([0-9A-F]{8})"/g)].map((m) => m[1]);
      expect(ids).toEqual(["0000000C", "0000000E", "0000000A"]);
    }
  });

  it("new text takes the character format of the first deleted character", async () => {
    const r = await applyTo(p(t("ab") + t("cd", BOLD)) + p(t("ef")), [range(["p0", 2], ["p1", 1], ["Z"])]);
    expect(await texts(r)).toEqual(["abZf"]);
    expect(nth(r.doc, "w:p")).toContain(t("Z", BOLD));
  });

  it("within one paragraph: replace a span with two paragraphs, or split at the caret", async () => {
    const one = p(t("abcdef"));
    expect(await texts(await applyTo(one, [range(["p0", 2], ["p0", 4], ["X", "Y"])]))).toEqual(["abX", "Yef"]);
    expect(await texts(await applyTo(one, [range(["p0", 3], ["p0", 3], ["", ""])]))).toEqual(["abc", "def"]);
  });

  it("an empty endpoint paragraph and empty middle paragraphs are handled", async () => {
    const body = `<w:p/>${p("")}${p(t("abc"))}`;
    const r = await applyTo(body, [range(["p0", 0], ["p2", 1], ["Z"])]);
    expect(await texts(r)).toEqual(["Zbc"]);
  });

  it("does nothing for an empty insert at a caret", async () => {
    const r = await applyTo(THREE, [range(["p1", 2], ["p1", 2], [""])]);
    expect(await texts(r)).toEqual(["Hello world", "middle", "tail end"]);
  });

  it("two edits in one save equal two separate saves", async () => {
    const first = range(["p0", 5], ["p1", 3], ["X", "Y"]);
    const second = range(["p1", 0], ["p2", 2], ["Q"]);
    const once = await applyTo(THREE, [first, second]);
    const step = await applyDocxChangeSet({ docx_base64: once.base64, change_set: { doc_kind: "docx", ops: [first] } });
    const twice = await applyDocxChangeSet({ docx_base64: step.docx_base64, change_set: { doc_kind: "docx", ops: [second] } });
    expect(await readPart(twice.docx_base64, DOCUMENT_PART)).toBe(once.doc);
    expect(await texts(once)).toEqual(["HelloX", "Qil end"]);
  });
});

describe("replace range: structure inside the range (direct)", () => {
  it("deletes a section break and a whole table inside the range", async () => {
    const table = '<w:tbl><w:tr><w:tc><w:p><w:r><w:t>cell</w:t></w:r></w:p></w:tc></w:tr></w:tbl>';
    const body = p(t("one"), SECTION) + table + p(t("two"));
    const r = await applyTo(body, [range(["p0", 1], ["p1", 1], [])]);
    expect(await texts(r)).toEqual(["owo"]);
    expect(r.doc).not.toContain("<w:tbl>");
    expect(r.doc.match(/<w:sectPr/g)).toHaveLength(1);
  });

  it("drops bookmarks wholly inside the range and keeps one-sided ones", async () => {
    const body =
      p(`${t("ab")}${t("c")}<w:bookmarkStart w:id="1" w:name="in"/>${t("c")}<w:bookmarkEnd w:id="1"/><w:bookmarkStart w:id="2" w:name="out"/>${t("d")}`) +
      p(`${t("e")}<w:bookmarkEnd w:id="2"/>${t("f")}`);
    const r = await applyTo(body, [range(["p0", 2], ["p1", 1], ["X"])]);
    expect(r.doc).not.toContain('w:name="in"');
    expect(r.doc).toContain('w:name="out"');
    expect(r.doc.match(/<w:bookmarkEnd w:id="2"\/>/g)).toHaveLength(1);
    expect(await texts(r)).toEqual(["abXf"]);
  });

  it("rejects a range that holds tracked changes or comment anchors", async () => {
    const ins = p(t("a") + `<w:ins ${rev(5)}>${t("b")}</w:ins>`) + p(t("c"));
    expect((await rejected(ins, [range(["p0", 0], ["p1", 1], [])])).code).toBe(OFFICE_WORKER_ERROR.OP_INVALID);
    const comment = p(`${t("a")}<w:commentRangeStart w:id="3"/>${t("b")}<w:commentRangeEnd w:id="3"/>`) + p(t("c"));
    const parts = { "word/comments.xml": `<w:comment w:id="3" w:author="Bob" w:date="${DATE}"><w:p/></w:comment>` };
    expect((await rejected(comment, [range(["p0", 0], ["p1", 1], [])], parts)).code).toBe(OFFICE_WORKER_ERROR.OP_INVALID);
    const markDel = p(t("a"), `<w:pPr><w:rPr><w:del ${rev(6)}/></w:rPr></w:pPr>`) + p(t("c"));
    expect((await rejected(markDel, [range(["p0", 0], ["p1", 1], [])])).code).toBe(OFFICE_WORKER_ERROR.OP_INVALID);
  });

  it("rejects endpoints outside the body, reversed ranges and a boundary inside a field", async () => {
    const table = '<w:tbl><w:tr><w:tc><w:p><w:r><w:t>cell</w:t></w:r></w:p></w:tc></w:tr></w:tbl>';
    const cell = await rejected(table + p(t("x")), [range(["tbl0-r0c0-p0", 0], ["p0", 1], [])]);
    expect(cell.code).toBe(OFFICE_WORKER_ERROR.OP_INVALID);
    expect((await rejected(THREE, [range(["p2", 0], ["p0", 1], [])])).code).toBe(OFFICE_WORKER_ERROR.OP_INVALID);
    const field =
      p(`${t("a")}<w:r><w:fldChar w:fldCharType="begin"/></w:r><w:r><w:instrText>PAGE</w:instrText></w:r><w:r><w:fldChar w:fldCharType="separate"/></w:r>${t("1")}${t("2")}<w:r><w:fldChar w:fldCharType="end"/></w:r>`) + p(t("b"));
    expect((await rejected(field, [range(["p0", 2], ["p1", 1], [])])).code).toBe(OFFICE_WORKER_ERROR.OP_INVALID);
  });

  it("a boundary right before a field takes the whole field into the range", async () => {
    const field =
      p(`${t("a")}<w:r><w:fldChar w:fldCharType="begin"/></w:r><w:r><w:instrText>PAGE</w:instrText></w:r><w:r><w:fldChar w:fldCharType="separate"/></w:r>${t("1")}<w:r><w:fldChar w:fldCharType="end"/></w:r>`) + p(t("b"));
    const r = await applyTo(field, [range(["p0", 1], ["p1", 1], [])]);
    expect(await texts(r)).toEqual(["a"]);
    expect(r.doc).not.toContain("w:fldChar");
  });
});

describe("replace range: document protection", () => {
  it("refuses any write when the document is read-only protected", async () => {
    const parts = { "word/settings.xml": settings("readOnly") };
    const error = await rejected(THREE, [range(["p0", 0], ["p0", 1], [])], parts);
    expect(error.code).toBe(OFFICE_WORKER_ERROR.DOC_PROTECTED);
  });

  it("track-changes protection allows only tracked edits", async () => {
    const parts = { "word/settings.xml": settings("trackedChanges") };
    const direct = await rejected(THREE, [range(["p0", 0], ["p0", 1], [])], parts);
    expect(direct.code).toBe(OFFICE_WORKER_ERROR.DOC_PROTECTED);
    const tracked = await applyTo(THREE, [range(["p0", 0], ["p0", 1], [], { author: "Ann", date: DATE })], parts);
    expect(tracked.doc).toContain("<w:del ");
  });

  it("protection that is not enforced is ignored", async () => {
    const off = settings("readOnly").replace('w:enforcement="1"', 'w:enforcement="0"');
    const r = await applyTo(THREE, [range(["p0", 0], ["p0", 1], [])], { "word/settings.xml": off });
    expect((await texts(r))[0]).toBe("ello world");
  });
});
