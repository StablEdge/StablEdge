// 大文档（100 页、500 条批注、20 处修订）上的读写：数量对得上，改一处不碰其余。
// 夹具与端到端用例共用（e2e/helpers/docx-fixture.mjs），WPS 实测能打开：100 页、500 条批注、20 处修订。
import { Buffer } from "node:buffer";
import { describe, expect, it } from "vitest";
import {
  COMMENTS_EXTENDED_PART,
  COMMENTS_PART,
  DOCUMENT_PART,
  DOCX_FIXTURE_DATE,
  LARGE_FIXTURE,
  REVIEW_FIXTURE,
  buildDocxPackage,
  largeReviewFixtureSpec,
  readDocxPart,
  reviewFixtureSpec,
} from "../e2e/helpers/docx-fixture.mjs";
import { applyDocxChangeSet, inspectDocx } from "./docx.mjs";
import { targetOf } from "./docx-review-write.test-helper.mjs";

const L = LARGE_FIXTURE;
const STAMP = { author: "E2E", date: DOCX_FIXTURE_DATE };
const count = (xml, tag) => (xml.match(new RegExp(`<${tag}\\b`, "g")) ?? []).length;
const tracked = (paragraphId, text) => ({ kind: "docx_replace_paragraph_text", paragraph_id: paragraphId, text, tracked: STAMP });

async function largeBase64() {
  return (await buildDocxPackage(largeReviewFixtureSpec())).toString("base64");
}

/** 施加一批 op，返回写出的 base64、三个部件的 XML 和重新 inspect 的入口。 */
async function apply(base64, ops) {
  const result = await applyDocxChangeSet({ docx_base64: base64, change_set: { doc_kind: "docx", ops } });
  const buffer = Buffer.from(result.docx_base64, "base64");
  return {
    out: result.docx_base64,
    doc: await readDocxPart(buffer, DOCUMENT_PART),
    comments: await readDocxPart(buffer, COMMENTS_PART),
    extended: await readDocxPart(buffer, COMMENTS_EXTENDED_PART),
    inspect: () => inspectDocx({ docx_base64: result.docx_base64 }),
  };
}

/** 一条批注里不该被别的批注操作带动的内容：作者、时间、正文、上级、是否解决、锚在哪一段。 */
function commentFacts(model) {
  const facts = (item) => [item.author, item.date, item.text, item.parentId ?? null, item.done, item.anchor?.start?.paragraphId ?? null];
  return new Map(model.comments.map((item) => [item.id, JSON.stringify(facts(item))]));
}

const textOf = (model, id) => model.blocks.find((block) => block.id === id)?.text;

describe("大文档夹具", () => {
  it("inspect 读出全部段落、批注、修订和页脚", async () => {
    const model = await inspectDocx({ docx_base64: await largeBase64() });
    expect(model.blocks).toHaveLength(L.PAGES * L.PARAGRAPHS_PER_PAGE);
    expect(textOf(model, "p0")).toBe(L.FIRST_PARAGRAPH_TEXT);

    expect(model.comments).toHaveLength(L.COMMENTS);
    const roots = model.comments.filter((item) => !item.parentId);
    const replies = model.comments.filter((item) => item.parentId);
    expect(roots).toHaveLength(L.THREADS);
    expect(replies).toHaveLength(L.COMMENTS - L.THREADS);
    expect(roots.filter((item) => item.done)).toHaveLength(L.RESOLVED_THREADS);
    const rootIds = new Set(roots.map((item) => item.id));
    expect(replies.every((item) => rootIds.has(item.parentId))).toBe(true);
    expect(new Set(model.comments.map((item) => item.id)).size).toBe(L.COMMENTS);
    // 每条批注（含回复）都锚在正文的某个段落上。
    expect(model.comments.every((item) => /^p\d+$/.test(item.anchor?.start?.paragraphId ?? ""))).toBe(true);

    expect(model.revisions).toHaveLength(L.REVISIONS);
    expect(model.revisions.filter((item) => item.kind === "ins")).toHaveLength(L.REVISIONS / 2);
    expect(model.revisions.filter((item) => item.kind === "del")).toHaveLength(L.REVISIONS / 2);

    const footer = model.headerFooter.parts.find((part) => part.kind === "footer");
    expect(footer.blocks[0].text.startsWith(L.FOOTER_PREFIX)).toBe(true);
    expect(model.sections[0].headerFooter.footer.primary).toBe(model.headerFooter.parts.indexOf(footer));
  });

  it("回复、解决、修改、删除、新建批注：只动目标，其余批注不变", async () => {
    const base64 = await largeBase64();
    const before = commentFacts(await inspectDocx({ docx_base64: base64 }));
    // 第 1 页：0 是带回复 1 的串，2、3、4 各自成串（4 已解决）；第 2 页：5（带回复 6）、7、8、9。
    const written = await apply(base64, [
      { kind: "docx_reply_comment", parent_id: "0", text: "second reply", ...STAMP },
      { kind: "docx_set_comment_done", comment_id: "2", done: true },
      { kind: "docx_update_comment", comment_id: "3", text: "rewritten note" },
      { kind: "docx_delete_comment", comment_id: "5" },
      { kind: "docx_add_comment", paragraph_id: "p2", start: 0, end: 7, text: "brand new", ...STAMP },
    ]);
    // +1 回复、+1 新建、−2（5 和它的回复 6）。
    const expected = L.COMMENTS;
    expect(count(written.comments, "w:comment")).toBe(expected);
    expect(count(written.extended, "w15:commentEx")).toBe(expected);
    expect(count(written.doc, "w:commentReference")).toBe(expected);
    expect(count(written.doc, "w:commentRangeStart")).toBe(expected);
    expect(count(written.doc, "w:commentRangeEnd")).toBe(expected);

    const model = await written.inspect();
    const after = commentFacts(model);
    const touched = new Set(["2", "3", "5", "6"]);
    for (const [id, facts] of before) {
      if (touched.has(id)) continue;
      expect(after.get(id), `comment ${id}`).toBe(facts);
    }
    expect(after.has("5")).toBe(false);
    expect(after.has("6")).toBe(false);

    const byId = new Map(model.comments.map((item) => [item.id, item]));
    expect(byId.get("3").text).toBe("rewritten note");
    expect(byId.get("2").done).toBe(true);
    expect(model.comments.filter((item) => item.parentId === "0").map((item) => item.text)).toEqual(["Reply 1 to note 0", "second reply"]);
    const added = model.comments.find((item) => item.text === "brand new");
    expect(added.anchor.start.paragraphId).toBe("p2");
    expect(model.comments.filter((item) => !item.parentId && item.done)).toHaveLength(L.RESOLVED_THREADS + 1);
    // 修订没有被批注操作碰到。
    expect(model.revisions).toHaveLength(L.REVISIONS);
  });

  it("修订式改字：只在改的那段留下修订，批注和锚点都在；全部接受 / 全部拒绝各回各的文字", async () => {
    const base64 = await largeBase64();
    const original = await inspectDocx({ docx_base64: base64 });
    const commentedId = "p1";
    const commentedText = textOf(original, commentedId);
    const written = await apply(base64, [
      tracked("p0", `${L.FIRST_PARAGRAPH_TEXT} edited`),
      tracked(commentedId, commentedText.replace("quick brown", "slow red")),
    ]);
    expect(count(written.comments, "w:comment")).toBe(L.COMMENTS);
    expect(count(written.doc, "w:commentReference")).toBe(L.COMMENTS);
    const model = await written.inspect();
    expect(model.comments).toHaveLength(L.COMMENTS);
    expect(model.comments.find((item) => item.id === "0").anchor.start.paragraphId).toBe(commentedId);
    const fresh = model.revisions.filter((item) => item.author === STAMP.author);
    expect(fresh.length).toBeGreaterThan(0);
    expect(new Set(fresh.map((item) => item.paragraphId))).toEqual(new Set(["p0", commentedId]));
    expect(model.revisions).toHaveLength(L.REVISIONS + fresh.length);
    expect(textOf(model, "p0")).toBe(`${L.FIRST_PARAGRAPH_TEXT} edited`);

    const accepted = await apply(written.out, [{ kind: "docx_accept_all_revisions" }]);
    expect(count(accepted.doc, "w:ins") + count(accepted.doc, "w:del")).toBe(0);
    expect(count(accepted.comments, "w:comment")).toBe(L.COMMENTS);
    const acceptedModel = await accepted.inspect();
    expect(acceptedModel.revisions ?? []).toHaveLength(0);
    expect(textOf(acceptedModel, "p0")).toBe(`${L.FIRST_PARAGRAPH_TEXT} edited`);
    expect(textOf(acceptedModel, commentedId)).toBe(commentedText.replace("quick brown", "slow red"));
    // 夹具自带的修订：第 6 页的插入留下、删除消失。
    expect(textOf(acceptedModel, "p69")).toContain("inserted on review ");
    expect(textOf(acceptedModel, "p70")).not.toContain("deleted on review ");

    const rejected = await apply(written.out, [{ kind: "docx_reject_all_revisions" }]);
    expect(count(rejected.doc, "w:ins") + count(rejected.doc, "w:del")).toBe(0);
    expect(count(rejected.comments, "w:comment")).toBe(L.COMMENTS);
    const rejectedModel = await rejected.inspect();
    expect(textOf(rejectedModel, "p0")).toBe(L.FIRST_PARAGRAPH_TEXT);
    expect(textOf(rejectedModel, commentedId)).toBe(commentedText);
    expect(textOf(rejectedModel, "p69")).not.toContain("inserted on review ");
    expect(textOf(rejectedModel, "p70")).toContain("deleted on review ");
  });

  it("逐处接受 / 拒绝：每次只少一处修订", async () => {
    let base64 = await largeBase64();
    for (const [step, kind] of ["docx_accept_revision", "docx_reject_revision", "docx_reject_revision", "docx_accept_revision"].entries()) {
      const model = await inspectDocx({ docx_base64: base64 });
      expect(model.revisions).toHaveLength(L.REVISIONS - step);
      const written = await apply(base64, [targetOf(model.revisions[0], kind)]);
      expect(count(written.comments, "w:comment")).toBe(L.COMMENTS);
      base64 = written.out;
    }
    const model = await inspectDocx({ docx_base64: base64 });
    expect(model.revisions).toHaveLength(L.REVISIONS - 4);
    // 第 6 页：插入被接受（字留下），删除被拒绝（字回来）；第 16 页：插入被拒绝，删除被接受。
    expect(textOf(model, "p69")).toContain("inserted on review ");
    expect(textOf(model, "p70")).toContain("deleted on review ");
    expect(textOf(model, "p189")).not.toContain("inserted on review ");
    expect(textOf(model, "p190")).not.toContain("deleted on review ");
  });
});

describe("修订用例的小夹具", () => {
  const F = REVIEW_FIXTURE;

  it("段落、修订、批注与端到端用例里写死的口径一致", async () => {
    const base64 = (await buildDocxPackage(reviewFixtureSpec())).toString("base64");
    const model = await inspectDocx({ docx_base64: base64 });
    expect(model.blocks.map((block) => block.id)).toEqual([F.PLAIN_ID, F.REVISED_ID, F.TARGET_ID, F.COMMENTED_ID]);
    expect(textOf(model, F.PLAIN_ID)).toBe(F.PLAIN_TEXT);
    expect(textOf(model, F.TARGET_ID)).toBe(F.TARGET_TEXT);
    expect(model.revisions.map((item) => [item.kind, item.author, item.paragraphId, item.text])).toEqual([
      ["ins", F.INSERT_AUTHOR, F.REVISED_ID, F.INSERTED_TEXT],
      ["del", F.DELETE_AUTHOR, F.REVISED_ID, F.DELETED_TEXT],
    ]);
    expect(model.comments.map((item) => [item.text, item.anchor.start.paragraphId])).toEqual([[F.COMMENT_TEXT, F.COMMENTED_ID]]);
  });

  it("修订模式在段末补字：只有补的字进 w:ins，没有 w:del", async () => {
    const base64 = (await buildDocxPackage(reviewFixtureSpec())).toString("base64");
    const written = await apply(base64, [tracked(F.TARGET_ID, `${F.TARGET_TEXT} added`)]);
    const inserted = [...written.doc.matchAll(/<w:ins\b[^>]*>([\s\S]*?)<\/w:ins>/g)].map((match) => match[1].replace(/<[^>]+>/g, ""));
    expect(inserted).toEqual([F.INSERTED_TEXT, " added"]);
    expect(count(written.doc, "w:del")).toBe(1);
    expect(count(written.comments, "w:comment")).toBe(1);
  });
});
