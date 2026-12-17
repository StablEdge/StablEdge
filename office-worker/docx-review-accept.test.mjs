// 接受 / 拒绝修订（内容类）：ins / del、嵌套、移动成对、段落标记合并、按作者全部处理、定位核对失败。
import { describe, expect, it } from "vitest";
import { OFFICE_WORKER_ERROR } from "./worker-errors.mjs";
import { nth } from "./test-fixtures.mjs";
import { applyTo, delRun, inspectBody, p, rejected, rev, t, targetOf } from "./docx-review-write.test-helper.mjs";

const ACCEPT = "docx_accept_revision";
const REJECT = "docx_reject_revision";
const INS_DEL = p(`${t("A ")}<w:ins ${rev(1)}>${t("new ")}</w:ins><w:del ${rev(2, "Bob")}>${delRun("old ")}</w:del>${t("Z")}`);
const NESTED = p(`<w:ins ${rev(30)}>${t("kept ")}<w:del ${rev(31, "Bob")}>${delRun("gone")}</w:del></w:ins>${t("!")}`);
const moveFrom = `<w:moveFromRangeStart w:id="10" w:name="move1" w:author="Alice" w:date="2026-02-01T10:00:00Z"/><w:moveFrom ${rev(11)}>${delRun("moved")}</w:moveFrom><w:moveFromRangeEnd w:id="10"/>`;
const moveTo = `<w:moveToRangeStart w:id="12" w:name="move1" w:author="Alice" w:date="2026-02-01T10:00:00Z"/><w:moveTo ${rev(13)}>${t("moved")}</w:moveTo><w:moveToRangeEnd w:id="12"/>`;
const MOVE = `${p(`${t("one ")}${moveFrom}`)}${p(`${t("two ")}${moveTo}`)}`;
const markPPr = (kind, id, author = "Alice") => `<w:pPr><w:jc w:val="center"/><w:rPr><w:${kind} ${rev(id, author)}/></w:rPr></w:pPr>`;
const RIGHT = '<w:pPr><w:jc w:val="right"/></w:pPr>';

async function single(body, kind, pick, parts = {}) {
  const model = await inspectBody(body, parts);
  const target = typeof pick === "function" ? model.revisions.find(pick) : model.revisions[pick];
  return applyTo(body, [targetOf(target, kind)], parts);
}

const texts = async (r) => (await r.inspect()).blocks.map((b) => b.text);

describe("run-level insertions and deletions", () => {
  it("accept ins keeps its text unwrapped; reject ins removes it", async () => {
    const accepted = await single(INS_DEL, ACCEPT, 0);
    expect(accepted.doc).not.toContain("<w:ins ");
    expect(accepted.doc).toContain(`<w:del ${rev(2, "Bob")}>`);
    expect(await texts(accepted)).toEqual(["A new Z"]);
    const rejectedIns = await single(INS_DEL, REJECT, 0);
    expect(await texts(rejectedIns)).toEqual(["A Z"]);
    expect(rejectedIns.doc).not.toContain("new ");
  });

  it("accept del removes the text; reject del restores w:delText as w:t", async () => {
    const accepted = await single(INS_DEL, ACCEPT, 1);
    expect(accepted.doc).not.toContain("old ");
    const restored = await single(INS_DEL, REJECT, 1);
    expect(nth(restored.doc, "w:p")).toContain(t("old "));
    expect(restored.doc).not.toContain("delText");
    expect(await texts(restored)).toEqual(["A new old Z"]);
  });

  it("all-mode: accept all / reject all give the final / original text", async () => {
    const all = await applyTo(INS_DEL, [{ kind: "docx_accept_all_revisions" }]);
    expect(nth(all.doc, "w:p")).toBe(p(`${t("A ")}${t("new ")}${t("Z")}`));
    expect((await all.inspect()).revisions).toBeUndefined();
    const none = await applyTo(INS_DEL, [{ kind: "docx_reject_all_revisions" }]);
    expect(nth(none.doc, "w:p")).toBe(p(`${t("A ")}${t("old ")}${t("Z")}`));
  });

  it("all-mode with an author filter only touches those authors", async () => {
    const r = await applyTo(INS_DEL, [{ kind: "docx_accept_all_revisions", authors: ["Bob"] }]);
    expect((await r.inspect()).revisions.map((x) => [x.kind, x.author])).toEqual([["ins", "Alice"]]);
    expect(await texts(r)).toEqual(["A new Z"]);
    expect((await rejected(INS_DEL, [{ kind: "docx_accept_all_revisions", authors: "Bob" }])).code).toBe(OFFICE_WORKER_ERROR.OP_INVALID);
  });

  it("nested del inside ins: accept del keeps the ins; reject ins drops both", async () => {
    const accepted = await single(NESTED, ACCEPT, (r) => r.kind === "del");
    expect(nth(accepted.doc, "w:p")).toBe(p(`<w:ins ${rev(30)}>${t("kept ")}</w:ins>${t("!")}`));
    const rejectedIns = await single(NESTED, REJECT, (r) => r.kind === "ins");
    expect(nth(rejectedIns.doc, "w:p")).toBe(p(t("!")));
    const rejectedDel = await single(NESTED, REJECT, (r) => r.kind === "del");
    expect(nth(rejectedDel.doc, "w:p")).toBe(p(`<w:ins ${rev(30)}>${t("kept ")}${t("gone")}</w:ins>${t("!")}`));
    const all = await applyTo(NESTED, [{ kind: "docx_reject_all_revisions" }]);
    expect(nth(all.doc, "w:p")).toBe(p(t("!")));
  });

  it("comment ranges inside removed content are kept outside it (no orphan markers)", async () => {
    const body = p(`${t("a")}<w:del ${rev(2)}><w:commentRangeStart w:id="0"/>${delRun("b")}</w:del>${t("c")}<w:commentRangeEnd w:id="0"/>`);
    const parts = { "word/comments.xml": '<w:comment w:id="0" w:author="C"><w:p><w:r><w:t>n</w:t></w:r></w:p></w:comment>' };
    const r = await single(body, ACCEPT, 0, parts);
    expect(nth(r.doc, "w:p")).toBe(p(`${t("a")}<w:commentRangeStart w:id="0"/>${t("c")}<w:commentRangeEnd w:id="0"/>`));
  });
});

describe("moves are handled in pairs by moveName", () => {
  it("accepting the moveFrom also accepts the moveTo and drops both range markers", async () => {
    const r = await single(MOVE, ACCEPT, (x) => x.kind === "moveFrom");
    expect(r.doc).not.toMatch(/<w:move/);
    expect(await texts(r)).toEqual(["one ", "two moved"]);
  });

  it("rejecting the moveTo restores the text at the source", async () => {
    const r = await single(MOVE, REJECT, (x) => x.kind === "moveTo");
    expect(r.doc).not.toMatch(/<w:move/);
    expect(await texts(r)).toEqual(["one moved", "two "]);
    expect(r.doc).not.toContain("delText");
  });

  it("all-mode drops every move range marker", async () => {
    for (const kind of ["docx_accept_all_revisions", "docx_reject_all_revisions"]) {
      const r = await applyTo(MOVE, [{ kind }]);
      expect(r.doc).not.toMatch(/<w:move/);
      expect((await r.inspect()).revisions).toBeUndefined();
    }
  });
});

describe("paragraph mark revisions", () => {
  const deletedMark = `${p(t("Hello "), markPPr("del", 20))}${p(t("World"), RIGHT)}`;

  it("accepting a deleted paragraph mark merges the paragraphs; the next paragraph's pPr wins", async () => {
    const r = await single(deletedMark, ACCEPT, 0);
    expect(nth(r.doc, "w:body")).toBe(`<w:body>${p(`${t("Hello ")}${t("World")}`, RIGHT)}<w:sectPr/></w:body>`);
  });

  it("rejecting a deleted paragraph mark keeps both paragraphs and drops only the marker", async () => {
    const r = await single(deletedMark, REJECT, 0);
    expect(await texts(r)).toEqual(["Hello ", "World"]);
    expect(nth(r.doc, "w:p")).toBe(p(t("Hello "), '<w:pPr><w:jc w:val="center"/></w:pPr>'));
  });

  it("rejecting an inserted paragraph (content + mark) removes it entirely", async () => {
    const body = `${p(t("Keep"))}${p(`<w:ins ${rev(21)}>${t("Added")}</w:ins>`, markPPr("ins", 22))}${p(t("Tail"), RIGHT)}`;
    const r = await applyTo(body, [{ kind: "docx_reject_all_revisions" }]);
    expect(await texts(r)).toEqual(["Keep", "Tail"]);
    expect(nth(r.doc, "w:p", 1)).toBe(p(t("Tail"), RIGHT));
  });

  it("chains of deleted marks merge from the back", async () => {
    const body = `${p(t("a"), markPPr("del", 1))}${p(t("b"), markPPr("del", 2))}${p(t("c"), RIGHT)}`;
    const r = await applyTo(body, [{ kind: "docx_accept_all_revisions" }]);
    expect(await texts(r)).toEqual(["abc"]);
  });
});

describe("target verification", () => {
  it("wrong author / kind / date or a vanished key is OFFICE_REVISION_MISMATCH", async () => {
    const [first] = (await inspectBody(INS_DEL)).revisions;
    const base = targetOf(first, ACCEPT);
    for (const bad of [{ author: "Mallory" }, { revision_kind: "del" }, { date: "2020-01-01T00:00:00Z" }, { key: "rev9" }, { paragraph_id: "p1" }]) {
      expect((await rejected(INS_DEL, [{ ...base, ...bad }])).code).toBe(OFFICE_WORKER_ERROR.REVISION_MISMATCH);
    }
  });

  it("missing key / author / position fields is OFFICE_OP_INVALID", async () => {
    const [first] = (await inspectBody(INS_DEL)).revisions;
    const base = targetOf(first, ACCEPT);
    const noPosition = { ...base };
    delete noPosition.paragraph_id;
    for (const bad of [{ ...base, key: "" }, { ...base, author: undefined }, noPosition]) {
      expect((await rejected(INS_DEL, [bad])).code).toBe(OFFICE_WORKER_ERROR.OP_INVALID);
    }
  });

  it("two ops in one batch: the second sees the re-scanned keys", async () => {
    const model = await inspectBody(INS_DEL);
    const second = (await applyTo(INS_DEL, [targetOf(model.revisions[0], ACCEPT)]).then((r) => r.inspect())).revisions[0];
    const r = await applyTo(INS_DEL, [targetOf(model.revisions[0], ACCEPT), targetOf(second, REJECT)]);
    expect(await texts(r)).toEqual(["A new old Z"]);
    expect((await r.inspect()).revisions).toBeUndefined();
  });
});
