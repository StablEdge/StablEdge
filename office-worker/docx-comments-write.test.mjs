// 批注写入：新建（首个批注补部件 / 关系 / 内容类型）、回复、已解决、改正文、删除（连同回复与锚点）、转义与回读。
import { describe, expect, it } from "vitest";
import { OFFICE_WORKER_ERROR } from "./worker-errors.mjs";
import { nth } from "./test-fixtures.mjs";
import { DATE, applyTo, p, rejected, t } from "./docx-review-write.test-helper.mjs";

const XML_DECL = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>';
const RELS = `${XML_DECL}<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/><Relationship Id="rId3" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/settings" Target="settings.xml"/></Relationships>`;
const CONTENT_TYPES = `${XML_DECL}<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="xml" ContentType="application/xml"/><Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/></Types>`;
const PACKAGE = { "word/_rels/document.xml.rels": RELS, "[Content_Types].xml": CONTENT_TYPES };
const BOLD = "<w:rPr><w:b/></w:rPr>";
const add = (extra) => ({ kind: "docx_add_comment", paragraph_id: "p0", text: "note", author: "Ann", date: DATE, ...extra });

/** 已有一条批注（id 5，paraId 0000000A）和它的一条回复（id 6）的文档。 */
const THREAD_BODY = p(`<w:commentRangeStart w:id="5"/><w:commentRangeStart w:id="6"/>${t("Hello")}<w:commentRangeEnd w:id="5"/><w:commentRangeEnd w:id="6"/><w:r><w:commentReference w:id="5"/></w:r><w:r><w:commentReference w:id="6"/></w:r>${t(" world")}`);
const comment = (id, paraId, text) => `<w:comment w:id="${id}" w:author="Bob" w:date="${DATE}"><w:p w14:paraId="${paraId}"><w:r><w:t>${text}</w:t></w:r></w:p></w:comment>`;
const THREAD_PARTS = {
  "word/comments.xml": comment(5, "0000000A", "root") + comment(6, "0000000B", "reply"),
  "word/commentsExtended.xml": '<w15:commentEx w15:paraId="0000000A" w15:done="0"/><w15:commentEx w15:paraId="0000000B" w15:paraIdParent="0000000A" w15:done="0"/>',
  "word/commentsIds.xml": '<w16cid:commentId w16cid:paraId="0000000A" w16cid:durableId="1111AAAA"/><w16cid:commentId w16cid:paraId="0000000B" w16cid:durableId="2222BBBB"/>',
  "word/commentsExtensible.xml": `${XML_DECL}<w16cex:commentsExtensible xmlns:w16cex="http://schemas.microsoft.com/office/word/2018/wordml/cex"><w16cex:commentExtensible w16cex:durableId="1111AAAA" w16cex:dateUtc="${DATE}"/><w16cex:commentExtensible w16cex:durableId="2222BBBB" w16cex:dateUtc="${DATE}"/></w16cex:commentsExtensible>`,
};

describe("add comment", () => {
  it("first comment creates the parts, relationships and content-type overrides", async () => {
    const r = await applyTo(p(t("Hello world")), [add({ start: 6, end: 11 })], PACKAGE);
    const rels = await r.part("word/_rels/document.xml.rels");
    const relIds = [...rels.matchAll(/ Id="([^"]+)"/g)].map((m) => m[1]);
    expect(relIds).toHaveLength(6);
    expect(new Set(relIds).size).toBe(6);
    for (const name of ["comments", "commentsExtended", "commentsIds", "people"]) {
      expect(rels).toContain(`Target="${name}.xml"`);
      expect(await r.part("[Content_Types].xml")).toContain(`PartName="/word/${name}.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.${name}+xml"`);
    }
    expect(rels).toContain('Id="rId1"');
    expect(await r.part("word/commentsExtensible.xml")).toBeNull();
    expect(nth(r.doc, "w:p")).toBe(
      p(`${t("Hello ")}<w:commentRangeStart w:id="0"/>${t("world")}<w:commentRangeEnd w:id="0"/><w:r><w:commentReference w:id="0"/></w:r>`),
    );
  });

  it("round-trips through inspect: text, author, anchor offsets, durableId, people", async () => {
    const text = `a <&]]>"' b\nsecond\tline`;
    const r = await applyTo(p(`${t("Hello ")}${t("bold world", BOLD)}`), [add({ start: 3, end: 10, text, author: `Ann "<&>`, initials: "A&" })], PACKAGE);
    const model = await r.inspect();
    expect(model.comments).toHaveLength(1);
    const [c] = model.comments;
    expect(c).toMatchObject({ id: "0", author: `Ann "<&>`, initials: "A&", date: DATE, text, done: false });
    expect(c.paraId).toMatch(/^[0-7][0-9A-F]{7}$/);
    expect(c.durableId).toMatch(/^[0-7][0-9A-F]{7}$/);
    expect(c.anchor.start).toMatchObject({ paragraphId: "p0", offset: 3 });
    expect(c.anchor.end).toMatchObject({ paragraphId: "p0", offset: 10 });
    expect(model.blocks[0].text).toBe("Hello bold world");
    expect(model.people).toEqual([{ author: `Ann "<&>`, providerId: "None", userId: `Ann "<&>` }]);
    const comments = await r.part("word/comments.xml");
    expect(comments).toContain("<w:annotationRef/>");
    expect(comments).toContain('w14:textId="77777777"');
  });

  it("point comment (start = end) and whole-paragraph default", async () => {
    const point = await applyTo(p(t("abc")), [add({ start: 1, end: 1 })]);
    expect(nth(point.doc, "w:p")).toBe(p(`${t("a")}<w:commentRangeStart w:id="0"/><w:commentRangeEnd w:id="0"/><w:r><w:commentReference w:id="0"/></w:r>${t("bc")}`));
    const whole = await applyTo(p(t("abc")), [add({})]);
    expect((await whole.inspect()).comments[0].anchor.end.offset).toBe(3);
  });

  it("existing comment ids, paraIds and durableIds are never reused", async () => {
    const r = await applyTo(THREAD_BODY, [add({ start: 0, end: 2 }), add({ start: 1, end: 3 })], THREAD_PARTS);
    const model = await r.inspect();
    const ids = model.comments.map((c) => c.id);
    expect(new Set(ids).size).toBe(4);
    expect(new Set(model.comments.map((c) => c.paraId)).size).toBe(4);
    expect(new Set(model.comments.map((c) => c.durableId)).size).toBe(4);
    const extensible = await r.part("word/commentsExtensible.xml");
    const durable = [...extensible.matchAll(/w16cex:durableId="([0-9A-F]{8})" w16cex:dateUtc="[^"]+"/g)].map((m) => m[1]);
    expect(durable.slice(2)).toEqual(model.comments.slice(2).map((c) => c.durableId));
    expect(durable.every((id) => parseInt(id, 16) < 0x80000000)).toBe(true);
  });

  it("comment part path comes from document.xml.rels", async () => {
    const rels = RELS.replace("</Relationships>", '<Relationship Id="rId9" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/comments" Target="custom/notes.xml"/></Relationships>');
    const parts = { ...PACKAGE, "word/_rels/document.xml.rels": rels, "word/custom/notes.xml": `${XML_DECL}<w:comments xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"/>` };
    const r = await applyTo(p(t("abc")), [add({})], parts);
    expect(await r.part("word/custom/notes.xml")).toContain("<w:comment ");
    expect(await r.part("word/comments.xml")).toBeNull();
    expect((await r.inspect()).comments.map((c) => c.text)).toEqual(["note"]);
  });

  it("bad offsets, surrogate split and non-string text are OP_INVALID", async () => {
    for (const extra of [{ start: 4 }, { start: 2, end: 1 }, { start: 1.5 }, { text: 3 }, { author: "" }]) {
      expect((await rejected(p(t("abc")), [add(extra)])).code).toBe(OFFICE_WORKER_ERROR.OP_INVALID);
    }
    expect((await rejected(p(t("a😀b")), [add({ start: 2, end: 3 })])).code).toBe(OFFICE_WORKER_ERROR.OP_INVALID);
  });
});

describe("reply, resolve, update", () => {
  it("reply is threaded under the root (even when replying to a reply) with anchors after the root's", async () => {
    const reply = { kind: "docx_reply_comment", parent_id: "6", text: "re", author: "Ann", date: DATE };
    const r = await applyTo(THREAD_BODY, [reply], THREAD_PARTS);
    const model = await r.inspect();
    const added = model.comments.find((c) => c.text === "re");
    expect(added.parentId).toBe("5");
    expect(added.anchor.start).toMatchObject({ paragraphId: "p0", offset: 0 });
    expect(r.doc).toContain(`<w:commentRangeStart w:id="5"/><w:commentRangeStart w:id="${added.id}"/>`);
    expect(r.doc).toContain(`<w:r><w:commentReference w:id="5"/></w:r><w:r><w:commentReference w:id="${added.id}"/></w:r>`);
    expect(await r.part("word/commentsExtended.xml")).toContain(`w15:paraId="${added.paraId}" w15:paraIdParent="0000000A"`);
  });

  it("set done / undone round-trips; a comment without a commentEx entry gets one", async () => {
    const done = await applyTo(THREAD_BODY, [{ kind: "docx_set_comment_done", comment_id: "5", done: true }], THREAD_PARTS);
    expect((await done.inspect()).comments.map((c) => c.done)).toEqual([true, false]);
    expect(done.doc).toBe(await applyTo(THREAD_BODY, [], THREAD_PARTS).then((x) => x.doc));
    const parts = { ...THREAD_PARTS, "word/commentsExtended.xml": "" };
    const again = await applyTo(THREAD_BODY, [{ kind: "docx_set_comment_done", comment_id: "6", done: true }, { kind: "docx_set_comment_done", comment_id: "6", done: false }], parts);
    expect((await again.inspect()).comments.map((c) => c.done)).toEqual([false, false]);
    expect((await rejected(THREAD_BODY, [{ kind: "docx_set_comment_done", comment_id: "5", done: "yes" }], THREAD_PARTS)).code).toBe(OFFICE_WORKER_ERROR.OP_INVALID);
  });

  it("update replaces the text but keeps the thread link and durable id", async () => {
    const r = await applyTo(THREAD_BODY, [{ kind: "docx_update_comment", comment_id: "6", text: "new <b>\ntext" }], THREAD_PARTS);
    const reply = (await r.inspect()).comments.find((c) => c.id === "6");
    expect(reply).toMatchObject({ text: "new <b>\ntext", parentId: "5", paraId: "0000000B", durableId: "2222BBBB" });
  });

  it("unknown comment id is TARGET_NOT_FOUND", async () => {
    const op = { kind: "docx_update_comment", comment_id: "99", text: "x" };
    expect((await rejected(THREAD_BODY, [op], THREAD_PARTS)).code).toBe(OFFICE_WORKER_ERROR.TARGET_NOT_FOUND);
  });
});

describe("delete comment", () => {
  it("deleting the root removes its replies, extension entries, anchors and reference runs", async () => {
    const r = await applyTo(THREAD_BODY, [{ kind: "docx_delete_comment", comment_id: "5" }], THREAD_PARTS);
    expect(nth(r.doc, "w:p")).toBe(p(`${t("Hello")}${t(" world")}`));
    expect((await r.inspect()).comments).toBeUndefined();
    expect(await r.part("word/commentsExtended.xml")).not.toContain("<w15:commentEx ");
    expect(await r.part("word/commentsIds.xml")).not.toContain("<w16cid:commentId ");
    expect(await r.part("word/commentsExtensible.xml")).not.toContain("<w16cex:commentExtensible ");
  });

  it("deleting a reply keeps the root", async () => {
    const r = await applyTo(THREAD_BODY, [{ kind: "docx_delete_comment", comment_id: "6" }], THREAD_PARTS);
    expect((await r.inspect()).comments.map((c) => c.id)).toEqual(["5"]);
    expect(r.doc).not.toContain('w:id="6"');
  });
});
