// 写后校验：非法 XML 字符、修订 / 批注 id 唯一、批注锚点成对且有批注、移动区间成对；改动前已有的问题不拦。
import { Buffer } from "node:buffer";
import { describe, expect, it } from "vitest";
import { parseXml } from "./docx-dom.mjs";
import { reviewViolations, validateWrittenParts } from "./docx-write-validate.mjs";
import { OFFICE_WORKER_ERROR } from "./worker-errors.mjs";
import { DATE, applyTo, p, rejected, rev, t } from "./docx-review-write.test-helper.mjs";

const W = 'xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"';
const docOf = (body) => parseXml(`<w:document ${W}><w:body>${body}</w:body></w:document>`);
const commentsOf = (ids) => parseXml(`<w:comments ${W}>${ids.map((id) => `<w:comment w:id="${id}"/>`).join("")}</w:comments>`);
const violations = (body, commentIds = []) => [...reviewViolations({ doc: docOf(body), comments: commentsOf(commentIds) })];
const tracked = (text) => ({ kind: "docx_replace_paragraph_text", paragraph_id: "p0", text, tracked: { author: "A", date: DATE } });
const comment = (text) => ({ kind: "docx_add_comment", paragraph_id: "p0", text, author: "A", date: DATE });

describe("write validation blocks bad output", () => {
  it("a control character in comment text is OFFICE_WRITE_VALIDATION_FAILED", async () => {
    const error = await rejected(p(t("abc")), [comment("bad \u0001 char")]);
    expect(error.code).toBe(OFFICE_WORKER_ERROR.WRITE_VALIDATION_FAILED);
    expect(error.message).toContain("U+0001");
  });

  it("a control character or lone surrogate in tracked text is OFFICE_WRITE_VALIDATION_FAILED", async () => {
    expect((await rejected(p(t("abc")), [tracked("ab\u0002c")])).code).toBe(OFFICE_WORKER_ERROR.WRITE_VALIDATION_FAILED);
    expect((await rejected(p(t("abc")), [tracked("ab\uD800c")])).code).toBe(OFFICE_WORKER_ERROR.WRITE_VALIDATION_FAILED);
  });

  it("problems the document already had do not block an unrelated tracked edit", async () => {
    const body = `${p(`<w:ins ${rev(1)}>${t("x")}</w:ins>`)}${p(`<w:ins ${rev(1)}>${t("y")}</w:ins>${t(" z")}`)}`;
    const r = await applyTo(body, [{ ...tracked("x!"), paragraph_id: "p0" }]);
    expect((await r.inspect()).blocks[0].text).toBe("x!");
  });

  it("a malformed document.xml is refused for review ops (OP_INVALID), legacy ops are untouched", async () => {
    const { buildDocx } = await import("./test-fixtures.mjs");
    const { applyDocxChangeSet } = await import("./docx.mjs");
    const JSZip = (await import("jszip")).default;
    const zip = await JSZip.loadAsync(Buffer.from(await buildDocx(p(t("a"))), "base64"));
    zip.file("word/document.xml", `<w:document ${W}><w:body><w:p><w:r><w:t>a</w:t></w:r></w:p><w:p></w:body></w:document>`);
    const docx_base64 = (await zip.generateAsync({ type: "nodebuffer" })).toString("base64");
    const error = await applyDocxChangeSet({ docx_base64, change_set: { ops: [comment("x")] } }).catch((e) => e);
    expect(error.code).toBe(OFFICE_WORKER_ERROR.OP_INVALID);
  });
});

describe("reviewViolations", () => {
  it("duplicate revision ids across tags", () => {
    expect(violations(p(`<w:ins ${rev(3)}>${t("a")}</w:ins><w:del ${rev(3)}/>`))).toEqual(["revision w:id 3 is duplicated"]);
    expect(violations(p(`<w:ins ${rev(3)}>${t("a")}</w:ins><w:del ${rev(4)}/>`))).toEqual([]);
  });

  it("comment ranges must pair and every anchor needs a comment", () => {
    expect(violations(p('<w:commentRangeStart w:id="1"/>'), ["1"])).toEqual([
      "comment 1: commentRangeStart x1 / commentRangeEnd x0 are not paired",
    ]);
    expect(violations(p('<w:commentRangeStart w:id="1"/><w:commentRangeEnd w:id="1"/><w:r><w:commentReference w:id="1"/></w:r>'), ["1"])).toEqual([]);
    expect(violations(p('<w:r><w:commentReference w:id="2"/></w:r>'), ["1"])).toEqual(["comment anchor 2 has no comment in the comments part"]);
    expect([...reviewViolations({ doc: docOf(""), comments: commentsOf(["1", "1"]) })]).toEqual(["comment w:id 1 is duplicated"]);
  });

  it("move ranges pair by w:name and each RangeStart has its RangeEnd", () => {
    const from = '<w:moveFromRangeStart w:id="1" w:name="m"/><w:moveFromRangeEnd w:id="1"/>';
    const to = '<w:moveToRangeStart w:id="2" w:name="m"/><w:moveToRangeEnd w:id="2"/>';
    expect(violations(p(from + to))).toEqual([]);
    expect(violations(p(from))).toEqual(["move m: moveFrom has no moveTo"]);
    expect(violations(p('<w:moveToRangeStart w:id="2" w:name="m"/>' + from))).toEqual(["moveToRangeStart 2 has no moveToRangeEnd"]);
  });

  it("validateWrittenParts only reports violations introduced by the write", () => {
    const xml = (body) => `<w:document ${W}><w:body>${body}</w:body></w:document>`;
    const dup = p(`<w:ins ${rev(3)}>${t("a")}</w:ins><w:del ${rev(3)}/>`);
    const before = new Map([["word/document.xml", xml(dup)]]);
    expect(() => validateWrittenParts(before, new Map([["word/document.xml", xml(dup + p(t("b")))]]))).not.toThrow();
    const worse = dup + p(`<w:ins ${rev(5)}/><w:del ${rev(5)}/>`);
    expect(() => validateWrittenParts(before, new Map([["word/document.xml", xml(worse)]]))).toThrow(/w:id 5 is duplicated/);
    expect(() => validateWrittenParts(before, new Map([["word/document.xml", "<w:document"]]))).toThrow(/not well-formed/);
  });
});
