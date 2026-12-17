// 修订模式改段落文字（docx_replace_paragraph_text + tracked）：w:ins / w:del 生成、自己 / 别人的插入、
// 原格式保留、w:id 全文唯一、关闭 tracked 时与原路径字节一致。
import { describe, expect, it } from "vitest";
import { AGENT_REVISION_AUTHOR } from "./docx-constants.mjs";
import { rewriteDocxParagraphText } from "./docx-run-text.mjs";
import { OFFICE_WORKER_ERROR } from "./worker-errors.mjs";
import { nth } from "./test-fixtures.mjs";
import { DATE2, applyTo, delRun, p, rejected, rev, revisionIds, t } from "./docx-review-write.test-helper.mjs";

const BOLD = "<w:rPr><w:b/></w:rPr>";
const RED = '<w:rPr><w:color w:val="FF0000"/></w:rPr>';
const AGENT = { author: AGENT_REVISION_AUTHOR, date: DATE2 };
const agentRev = (id) => `w:id="${id}" w:author="${AGENT_REVISION_AUTHOR}" w:date="${DATE2}"`;
const edit = (text, tracked = AGENT, paragraph_id = "p0") => ({ kind: "docx_replace_paragraph_text", paragraph_id, text, tracked });

describe("tracked replace: insertions and deletions", () => {
  it("agent author constant is StablEdge Agent", () => {
    expect(AGENT_REVISION_AUTHOR).toBe("StablEdge Agent");
  });

  it("pure insertion becomes one w:ins with the neighbour's rPr; final text matches", async () => {
    const r = await applyTo(p(t("Hello world", BOLD)), [edit("Hello brave world")]);
    expect(nth(r.doc, "w:p")).toBe(
      `<w:p>${t("Hello ", BOLD)}<w:ins ${agentRev(0)}>${t("brave ", BOLD)}</w:ins>${t("world", BOLD)}</w:p>`,
    );
    const model = await r.inspect();
    expect(model.blocks[0].text).toBe("Hello brave world");
    expect(model.revisions).toEqual([
      expect.objectContaining({ kind: "ins", author: AGENT_REVISION_AUTHOR, date: DATE2, text: "brave " }),
    ]);
  });

  it("deletion across differently formatted runs keeps each run's rPr inside w:del (w:delText)", async () => {
    const body = p(`${t("Keep ")}${t("bold", BOLD)}${t("red", RED)}${t(" end")}`);
    const r = await applyTo(body, [edit("Keep end")]);
    expect(nth(r.doc, "w:del")).toBe(`<w:del ${agentRev(0)}>${delRun("bold", BOLD)}${delRun("red", RED)}${delRun(" ", "")}</w:del>`);
    const model = await r.inspect();
    expect(model.blocks[0].text).toBe("Keep end");
    expect(model.revisions.map((x) => [x.kind, x.text])).toEqual([["del", "boldred "]]);
  });

  it("replacement writes w:del then w:ins at the same place", async () => {
    const r = await applyTo(p(t("a cat sat", RED)), [edit("a dog sat")]);
    expect(nth(r.doc, "w:p")).toBe(
      `<w:p>${t("a ", RED)}<w:del ${agentRev(1)}>${delRun("cat", RED)}</w:del><w:ins ${agentRev(0)}>${t("dog", RED)}</w:ins>${t(" sat", RED)}</w:p>`,
    );
    expect((await r.inspect()).blocks[0].text).toBe("a dog sat");
  });

  it("new ids start after the largest existing w:id in the package and never repeat", async () => {
    const body = p(`${t("x ")}<w:ins ${rev(40, "Bob")}>${t("bob ")}</w:ins>${t("tail")}`);
    const r = await applyTo(body, [edit("y bob tails"), edit("z bob tailsz")]);
    const ids = revisionIds(r.doc);
    expect(new Set(ids).size).toBe(ids.length);
    expect(ids.filter((id) => id !== "40").every((id) => Number(id) > 40)).toBe(true);
    expect((await r.inspect()).blocks[0].text).toBe("z bob tailsz");
  });

  it("splitting a run with w:rPrChange gives the second half a fresh rPrChange id", async () => {
    const rPr = `<w:rPr><w:b/><w:rPrChange ${rev(9)}><w:rPr/></w:rPrChange></w:rPr>`;
    const r = await applyTo(p(t("abcdef", rPr)), [edit("abcXdef")]);
    const ids = [...r.doc.matchAll(/<w:rPrChange w:id="(\d+)"/g)].map((m) => m[1]);
    expect(ids[0]).toBe("9");
    expect(new Set([...ids, ...revisionIds(r.doc)]).size).toBe(new Set(revisionIds(r.doc)).size);
    expect(new Set(revisionIds(r.doc)).size).toBe(revisionIds(r.doc).length);
  });
});

describe("tracked replace: existing insertions", () => {
  it("deleting inside the author's own w:ins removes the text outright (no w:del)", async () => {
    const body = p(`${t("A ")}<w:ins ${agentRev(3)}>${t("abc")}</w:ins>${t(" Z")}`);
    const r = await applyTo(body, [edit("A ac Z")]);
    expect(r.doc).not.toContain("<w:del ");
    expect(nth(r.doc, "w:ins")).toBe(`<w:ins ${agentRev(3)}>${t("a")}${t("c")}</w:ins>`);
  });

  it("deleting all of the author's own insertion drops the empty w:ins", async () => {
    const body = p(`${t("A ")}<w:ins ${agentRev(3)}>${t("abc")}</w:ins>${t(" Z")}`);
    const r = await applyTo(body, [edit("A  Z")]);
    expect(r.doc).not.toContain("<w:ins ");
    expect(r.doc).not.toContain("<w:del ");
    expect((await r.inspect()).blocks[0].text).toBe("A  Z");
  });

  it("typing inside the author's own w:ins merges into it", async () => {
    const body = p(`<w:ins ${agentRev(3)}>${t("abc")}</w:ins>`);
    const r = await applyTo(body, [edit("abXc")]);
    expect(r.doc.match(/<w:ins /g)).toHaveLength(1);
    expect((await r.inspect()).blocks[0].text).toBe("abXc");
  });

  it("typing inside someone else's w:ins splits it; the right half gets a new id", async () => {
    const body = p(`<w:ins ${rev(5, "Bob")}>${t("abcd")}</w:ins>`);
    const r = await applyTo(body, [edit("abXcd")]);
    expect(nth(r.doc, "w:p")).toBe(
      `<w:p><w:ins ${rev(5, "Bob")}>${t("ab")}</w:ins><w:ins ${agentRev(6)}>${t("X")}</w:ins><w:ins ${rev(7, "Bob")}>${t("cd")}</w:ins></w:p>`,
    );
    const model = await r.inspect();
    expect(model.revisions.map((x) => [x.kind, x.author, x.text])).toEqual([
      ["ins", "Bob", "ab"],
      ["ins", AGENT_REVISION_AUTHOR, "X"],
      ["ins", "Bob", "cd"],
    ]);
  });

  it("typing at the start of someone else's w:ins keeps its id on the remaining part", async () => {
    const body = p(`${t("x")}<w:ins ${rev(5, "Bob")}>${t("abcd")}</w:ins>`);
    const r = await applyTo(body, [edit("xYabcd")]);
    expect(r.doc).toContain(`<w:ins ${rev(5, "Bob")}>${t("abcd")}</w:ins>`);
    expect(new Set(revisionIds(r.doc)).size).toBe(revisionIds(r.doc).length);
  });

  it("deleting inside someone else's w:ins nests the w:del inside it (Word's markup)", async () => {
    const body = p(`<w:ins ${rev(5, "Bob")}>${t("abcd")}</w:ins>`);
    const r = await applyTo(body, [edit("ad")]);
    expect(nth(r.doc, "w:p")).toBe(
      `<w:p><w:ins ${rev(5, "Bob")}>${t("a")}<w:del ${agentRev(6)}>${delRun("bc")}</w:del>${t("d")}</w:ins></w:p>`,
    );
    const model = await r.inspect();
    expect(model.blocks[0].runs[1]).toMatchObject({ revision: { kind: "del" }, parentRevision: { kind: "ins", author: "Bob" } });
  });
});

describe("tracked replace: safety and regression", () => {
  it("tracked absent or null: byte-identical to the legacy string path", async () => {
    const paragraph = p(`${t("Hello ", BOLD)}${t("red", RED)}${t(" tail")}`);
    const legacy = rewriteDocxParagraphText(paragraph, "Hello blue tail");
    for (const tracked of [undefined, null]) {
      const r = await applyTo(paragraph, [{ kind: "docx_replace_paragraph_text", paragraph_id: "p0", text: "Hello blue tail", tracked }]);
      expect(nth(r.doc, "w:p")).toBe(legacy);
      expect(r.doc).not.toContain("<w:ins");
      expect(await r.part("word/_rels/document.xml.rels")).toBeNull();
    }
  });

  it("XML special characters are written as escaped text and read back exactly", async () => {
    const text = `Hi <&]]>"' there`;
    const r = await applyTo(p(t("Hi there")), [edit(text, { author: `A<&">` })]);
    const model = await r.inspect();
    expect(model.blocks[0].text).toBe(text);
    expect(model.revisions[0].author).toBe(`A<&">`);
    expect(model.revisions[0].date).toMatch(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}Z$/);
  });

  it("unchanged text is a no-op; bad author / date is OP_INVALID", async () => {
    const r = await applyTo(p(t("same")), [edit("same")]);
    expect(nth(r.doc, "w:p")).toBe(p(t("same")));
    expect((await rejected(p(t("x")), [edit("y", { author: " " })])).code).toBe(OFFICE_WORKER_ERROR.OP_INVALID);
    expect((await rejected(p(t("x")), [edit("y", { author: "A", date: "yesterday" })])).code).toBe(OFFICE_WORKER_ERROR.OP_INVALID);
  });

  it("unknown paragraph id is TARGET_NOT_FOUND", async () => {
    expect((await rejected(p(t("x")), [edit("y", AGENT, "p9")])).code).toBe(OFFICE_WORKER_ERROR.TARGET_NOT_FOUND);
  });

  it("works on table cell paragraphs (cell paragraph ids from inspect)", async () => {
    const tbl = `<w:tbl><w:tblGrid><w:gridCol w:w="100"/></w:tblGrid><w:tr><w:tc>${p(t("cell"))}</w:tc></w:tr></w:tbl>`;
    const { inspectBody } = await import("./docx-review-write.test-helper.mjs");
    const id = (await inspectBody(tbl)).blocks[0].rows[0].cells[0].paragraphs[0].id;
    const r = await applyTo(tbl, [edit("cells", AGENT, id)]);
    expect(r.doc).toContain(`<w:ins ${agentRev(0)}>${t("s")}</w:ins>`);
  });
});
