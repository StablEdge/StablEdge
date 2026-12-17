/** 文档编辑保护的写入兜底（所有 docx op）与「去掉保护的副本」。 */
import { describe, expect, it } from "vitest";
import { applyDocxChangeSet, unprotectedDocxCopy } from "./docx.mjs";
import { opAllowedUnder, stripDocumentProtection } from "./docx-protection.mjs";
import { OFFICE_WORKER_ERROR } from "./worker-errors.mjs";
import { DOCUMENT_PART, buildDocx, readPart } from "./test-fixtures.mjs";

const SETTINGS_PART = "word/settings.xml";
const BODY = "<w:p><w:r><w:t>Hello</w:t></w:r></w:p>";
const DATE = "2026-11-19T00:00:00Z";
const KEEP = '<w:zoom w:percent="100"/>';

const settings = (edit, enforcement = "1") =>
  `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><w:settings xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">${KEEP}<w:documentProtection w:edit="${edit}" w:enforcement="${enforcement}"/></w:settings>`;

const replaceText = { kind: "docx_replace_paragraph_text", paragraph_id: "p0", text: "Hi" };
const trackedText = { ...replaceText, tracked: { author: "Ann", date: DATE } };
const addComment = { kind: "docx_add_comment", paragraph_id: "p0", text: "note", author: "Ann", date: DATE };
const acceptAll = { kind: "docx_accept_all_revisions" };

async function protectedDocx(edit) {
  return buildDocx(BODY, "", edit ? { [SETTINGS_PART]: settings(edit) } : {});
}

async function rejected(edit, ops) {
  const docx_base64 = await protectedDocx(edit);
  return applyDocxChangeSet({ docx_base64, change_set: { ops } }).then(
    () => {
      throw new Error("expected OFFICE_DOC_PROTECTED");
    },
    (error) => error,
  );
}

describe("opAllowedUnder", () => {
  it.each([
    [null, replaceText, true],
    ["readOnly", replaceText, false],
    ["readOnly", addComment, false],
    ["forms", addComment, false],
    ["comments", addComment, true],
    ["comments", replaceText, false],
    ["comments", trackedText, false],
    ["trackedChanges", addComment, true],
    ["trackedChanges", trackedText, true],
    ["trackedChanges", replaceText, false],
    ["trackedChanges", acceptAll, false],
    ["somethingNew", addComment, false],
    ["comments", { kind: "docx_future_op" }, false],
  ])("w:edit=%s", (edit, op, allowed) => {
    expect(opAllowedUnder(edit, op)).toBe(allowed);
  });
});

describe("applyDocxChangeSet under protection", () => {
  it("refuses a plain paragraph rewrite on a read-only document, with the copy hint", async () => {
    const error = await rejected("readOnly", [replaceText]);
    expect(error.code).toBe(OFFICE_WORKER_ERROR.DOC_PROTECTED);
    expect(error.message).toContain("docx_replace_paragraph_text");
    expect(error.message).toContain("unprotected copy");
  });

  it("refuses the whole batch when any op is not allowed", async () => {
    const error = await rejected("comments", [addComment, replaceText]);
    expect(error.code).toBe(OFFICE_WORKER_ERROR.DOC_PROTECTED);
  });

  it("refuses revision decisions under track-changes protection", async () => {
    const error = await rejected("trackedChanges", [acceptAll]);
    expect(error.code).toBe(OFFICE_WORKER_ERROR.DOC_PROTECTED);
  });

  it("lets comments through under comments-only protection", async () => {
    const docx_base64 = await protectedDocx("comments");
    const out = await applyDocxChangeSet({ docx_base64, change_set: { ops: [addComment] } });
    expect(await readPart(out.docx_base64, "word/comments.xml")).toContain("note");
  });

  it("lets tracked rewrites through under track-changes protection", async () => {
    const docx_base64 = await protectedDocx("trackedChanges");
    const out = await applyDocxChangeSet({ docx_base64, change_set: { ops: [trackedText] } });
    expect(await readPart(out.docx_base64, DOCUMENT_PART)).toContain("<w:ins ");
  });

  it("keeps the empty change set byte-identical even when protected", async () => {
    const docx_base64 = await protectedDocx("readOnly");
    const out = await applyDocxChangeSet({ docx_base64, change_set: { ops: [] } });
    expect(out.docx_base64).toBe(docx_base64);
  });

  it("ignores protection that is not enforced", async () => {
    const docx_base64 = await buildDocx(BODY, "", { [SETTINGS_PART]: settings("readOnly", "0") });
    const out = await applyDocxChangeSet({ docx_base64, change_set: { ops: [replaceText] } });
    expect(await readPart(out.docx_base64, DOCUMENT_PART)).toContain("Hi");
  });
});

describe("unprotected copy", () => {
  it("strips self-closing and paired protection elements, keeping other settings", () => {
    const paired = '<w:settings><w:documentProtection w:edit="readOnly"></w:documentProtection></w:settings>';
    expect(stripDocumentProtection(settings("readOnly"))).not.toContain("documentProtection");
    expect(stripDocumentProtection(settings("readOnly"))).toContain(KEEP);
    expect(stripDocumentProtection(paired)).toBe("<w:settings></w:settings>");
  });

  it("returns a copy that is no longer protected and can be edited", async () => {
    const docx_base64 = await protectedDocx("readOnly");
    const copy = await unprotectedDocxCopy({ docx_base64 });
    const copySettings = await readPart(copy.docx_base64, SETTINGS_PART);
    expect(copySettings).not.toContain("documentProtection");
    expect(copySettings).toContain(KEEP);
    expect(await readPart(copy.docx_base64, DOCUMENT_PART)).toContain("Hello");
    const edited = await applyDocxChangeSet({ docx_base64: copy.docx_base64, change_set: { ops: [replaceText] } });
    expect(await readPart(edited.docx_base64, DOCUMENT_PART)).toContain("Hi");
  });

  it("returns the input bytes unchanged when there is nothing to strip", async () => {
    const docx_base64 = await protectedDocx(null);
    expect((await unprotectedDocxCopy({ docx_base64 })).docx_base64).toBe(docx_base64);
  });

  it("fails on data that is not a docx package (e.g. password-encrypted)", async () => {
    await expect(unprotectedDocxCopy({ docx_base64: Buffer.from("not a zip").toString("base64") })).rejects.toThrow();
  });
});
