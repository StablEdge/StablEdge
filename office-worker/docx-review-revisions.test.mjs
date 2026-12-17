// 批注修订只读模型：run 级修订（ins / del / moveFrom / moveTo）、嵌套、格式修订、段落标记修订、文档级 revisions。
import { describe, expect, it } from "vitest";
import { inspectDocx } from "./docx.mjs";
import { buildDocx } from "./test-fixtures.mjs";

const DATE = "2026-02-01T10:00:00Z";
const rev = (id, author = "Alice") => `w:id="${id}" w:author="${author}" w:date="${DATE}"`;
const meta = (id, author = "Alice") => ({ id: String(id), author, date: DATE });
const t = (text) => `<w:r><w:t xml:space="preserve">${text}</w:t></w:r>`;
const delRun = (text) => `<w:r><w:delText xml:space="preserve">${text}</w:delText></w:r>`;

async function inspect(body, options = {}) {
  return inspectDocx({ docx_base64: await buildDocx(body, "", {}, options) });
}

const INS_DEL = `<w:p>${t("Hello ")}<w:ins ${rev(1)}>${t("new ")}</w:ins><w:del ${rev(2, "Bob")}>${delRun("old ")}<w:r><w:tab/><w:delText>x</w:delText></w:r></w:del>${t("world")}</w:p>`;
const DELETED_FIELD = `<w:p>${t("Page ")}<w:del ${rev(3)}><w:r><w:fldChar w:fldCharType="begin"/></w:r><w:r><w:delInstrText> PAGE </w:delInstrText></w:r><w:r><w:fldChar w:fldCharType="end"/></w:r></w:del></w:p>`;

describe("run-level insertions and deletions", () => {
  it("w:ins counts in text; w:del (w:delText / w:tab) goes to deletedText only", async () => {
    const block = (await inspect(INS_DEL)).blocks[0];
    expect(block.text).toBe("Hello new world");
    expect(block.runs.map((r) => r.text)).toEqual(["Hello ", "new ", "", "", "world"]);
    expect(block.runs[0]).not.toHaveProperty("revision");
    expect(block.runs[1].revision).toEqual({ kind: "ins", ...meta(1) });
    expect(block.runs[2]).toMatchObject({ deletedText: "old ", revision: { kind: "del", ...meta(2, "Bob") } });
    expect(block.runs[3].deletedText).toBe("\tx");
  });

  it("revisions list: one entry per wrapper, in document order, with run ids and text", async () => {
    const model = await inspect(INS_DEL);
    expect(model.revisions).toEqual([
      { key: "rev0", kind: "ins", ...meta(1), blockId: "p0", paragraphId: "p0", runIds: ["r1"], text: "new " },
      { key: "rev1", kind: "del", ...meta(2, "Bob"), blockId: "p0", paragraphId: "p0", runIds: ["r2", "r3"], text: "old \tx" },
    ]);
  });

  it("deleted field code (w:delInstrText) is neither text nor deletedText", async () => {
    const block = (await inspect(DELETED_FIELD)).blocks[0];
    expect(block.text).toBe("Page ");
    expect(block.runs.slice(1).map((r) => [r.revision.kind, r.deletedText])).toEqual([
      ["del", ""],
      ["del", ""],
      ["del", ""],
    ]);
  });
});

describe("nested and adjacent revisions", () => {
  it("w:del inside w:ins: revision = del, parentRevision = ins; text excludes it", async () => {
    const body = `<w:p><w:ins ${rev(30)}>${t("kept insert")}<w:del ${rev(31, "Bob")}>${delRun("gone")}</w:del></w:ins></w:p>`;
    const model = await inspect(body);
    const [kept, gone] = model.blocks[0].runs;
    expect(model.blocks[0].text).toBe("kept insert");
    expect(kept.revision).toEqual({ kind: "ins", ...meta(30) });
    expect(kept).not.toHaveProperty("parentRevision");
    expect(gone).toMatchObject({ text: "", deletedText: "gone", revision: { kind: "del", id: "31" }, parentRevision: { kind: "ins", id: "30" } });
    expect(model.revisions.map((r) => [r.kind, r.id, r.runIds, r.text])).toEqual([
      ["ins", "30", ["r0", "r1"], "kept insertgone"],
      ["del", "31", ["r1"], "gone"],
    ]);
  });

  it("w:ins inside w:del is still removed from the final text", async () => {
    const body = `<w:p>${t("a")}<w:del ${rev(40)}><w:ins ${rev(41)}>${delRun("z")}</w:ins></w:del></w:p>`;
    const run = (await inspect(body)).blocks[0].runs[1];
    expect(run).toMatchObject({ text: "", deletedText: "z", revision: { kind: "del", id: "40" }, parentRevision: { kind: "ins", id: "41" } });
  });

  it("insertions right before and after a deletion", async () => {
    const body = `<w:p><w:ins ${rev(42)}>${t("A")}</w:ins><w:del ${rev(43)}>${delRun("B")}</w:del><w:ins ${rev(44)}>${t("C")}</w:ins></w:p>`;
    const model = await inspect(body);
    expect(model.blocks[0].text).toBe("AC");
    expect(model.revisions.map((r) => `${r.kind}:${r.id}`)).toEqual(["ins:42", "del:43", "ins:44"]);
  });
});

const MOVE_BODY = [
  `<w:p><w:pPr><w:rPr><w:moveFrom ${rev(21)}/></w:rPr></w:pPr><w:moveFromRangeStart w:id="20" w:name="move2" ${rev(20).slice(9)}/>`,
  `<w:moveFrom ${rev(22)}>${t("Para A")}</w:moveFrom></w:p>`,
  `<w:p><w:moveFrom ${rev(23)}>${t("Para B")}</w:moveFrom><w:moveFromRangeEnd w:id="20"/></w:p>`,
  `<w:p>${t("Keep")}</w:p>`,
  `<w:p><w:pPr><w:rPr><w:moveTo ${rev(25)}/></w:rPr></w:pPr><w:moveToRangeStart w:id="24" w:name="move2"/>`,
  `<w:moveTo ${rev(26)}>${t("Para A")}</w:moveTo></w:p>`,
  `<w:p><w:moveTo ${rev(27)}>${t("Para B")}</w:moveTo><w:moveToRangeEnd w:id="24"/></w:p>`,
].join("");

describe("moves across paragraphs", () => {
  it("moveFrom is not counted, moveTo is; both ends carry the paired move name", async () => {
    const model = await inspect(MOVE_BODY);
    expect(model.blocks.map((b) => b.text)).toEqual(["", "", "Keep", "Para A", "Para B"]);
    expect(model.blocks[0].runs[0]).toMatchObject({
      deletedText: "Para A",
      revision: { kind: "moveFrom", id: "22", moveName: "move2" },
    });
    expect(model.blocks[0].markRevision).toEqual({ kind: "moveFrom", ...meta(21), moveName: "move2" });
    expect(model.blocks[3].markRevision).toEqual({ kind: "moveTo", ...meta(25), moveName: "move2" });
    expect(model.blocks[4].runs[0].revision).toEqual({ kind: "moveTo", ...meta(27), moveName: "move2" });
    expect(model.revisions.map((r) => `${r.kind}:${r.id}:${r.paragraphId}:${r.moveName}`)).toEqual([
      "moveFrom:22:p0:move2",
      "markMoveFrom:21:p0:move2",
      "moveFrom:23:p1:move2",
      "moveTo:26:p3:move2",
      "markMoveTo:25:p3:move2",
      "moveTo:27:p4:move2",
    ]);
  });
});

const RUN_FORMAT = `<w:rPr><w:b/><w:sz w:val="28"/><w:rPrChange ${rev(50)}><w:rPr><w:i/><w:sz w:val="20"/></w:rPr></w:rPrChange></w:rPr>`;
const PARA_FORMAT = `<w:jc w:val="center"/><w:pPrChange ${rev(51)}><w:pPr><w:jc w:val="left"/><w:ind w:left="720"/></w:pPr></w:pPrChange>`;
const MARK_RPR = `<w:rPr><w:ins ${rev(52)}/><w:b/><w:rPrChange ${rev(53)}><w:rPr/></w:rPrChange></w:rPr>`;

describe("format and paragraph-mark revisions", () => {
  it("w:rPrChange → run.formatChange with the old format summary and a per-property diff", async () => {
    const model = await inspect(`<w:p><w:r>${RUN_FORMAT}<w:t>abc</w:t></w:r></w:p>`);
    const change = model.blocks[0].runs[0].formatChange;
    expect(change).toEqual({
      ...meta(50),
      before: "i, sz(val=20)",
      changes: [
        { property: "b", before: null, after: "on" },
        { property: "i", before: "on", after: null },
        { property: "sz", before: "val=20", after: "val=28" },
      ],
    });
    expect(model.revisions).toEqual([
      { key: "rev0", kind: "runFormat", ...meta(50), blockId: "p0", paragraphId: "p0", runIds: ["r0"], formatChange: change },
    ]);
  });

  it("w:pPrChange, paragraph-mark w:ins and paragraph-mark w:rPrChange", async () => {
    const model = await inspect(`<w:p><w:pPr>${PARA_FORMAT}${MARK_RPR}</w:pPr>${t("x")}</w:p>`);
    const block = model.blocks[0];
    expect(block.style.align).toBe("center");
    expect(block.formatChange).toMatchObject({ ...meta(51), before: "jc(val=left), ind(left=720)" });
    expect(block.formatChange.changes).toEqual([
      { property: "ind", before: "left=720", after: null },
      { property: "jc", before: "val=left", after: "val=center" },
    ]);
    expect(block.markRevision).toEqual({ kind: "ins", ...meta(52) });
    expect(block.markFormatChange).toEqual({ ...meta(53), before: "", changes: [{ property: "b", before: null, after: "on" }] });
    expect(model.revisions.map((r) => r.kind)).toEqual(["paragraphFormat", "markIns", "markFormat"]);
  });

  it("w:sectPrChange (embedded and body) are listed as sectionFormat with their section index", async () => {
    const old = (id) => `<w:sectPrChange ${rev(id)}><w:sectPr><w:pgSz w:w="16838" w:h="11906"/></w:sectPr></w:sectPrChange>`;
    const body = `<w:p>${t("a")}</w:p><w:p><w:pPr><w:sectPr><w:pgSz w:w="11906" w:h="16838"/>${old(70)}</w:sectPr></w:pPr></w:p><w:p>${t("b")}</w:p>`;
    const model = await inspect(body, { bodySectPr: `<w:sectPr><w:pgSz w:w="11906" w:h="16838"/>${old(71)}</w:sectPr>` });
    expect(model.revisions.map((r) => [r.kind, r.id, r.blockId, r.sectionIndex])).toEqual([
      ["sectionFormat", "70", "p1", 0],
      ["sectionFormat", "71", null, 1],
    ]);
    expect(model.revisions[0].formatChange.changes).toEqual([
      { property: "pgSz", before: "w=16838 h=11906", after: "w=11906 h=16838" },
    ]);
  });

  it("author names are XML-unescaped", async () => {
    const body = `<w:p><w:ins w:id="9" w:author="R&amp;D &lt;QA&gt;">${t("x")}</w:ins></w:p>`;
    expect((await inspect(body)).blocks[0].runs[0].revision).toEqual({ kind: "ins", id: "9", author: "R&D <QA>", date: null });
  });
});
