// 空 ChangeSet 原样返回：编辑器的版本点与撤销 / 重做靠它把某份字节逐字节写回。
import { createHash } from "node:crypto";
import JSZip from "jszip";
import { describe, expect, it } from "vitest";
import { applyDocxChangeSet } from "./docx.mjs";
import { DOCUMENT_PART, buildDocx, readPart } from "./test-fixtures.mjs";

const BODY = '<w:p><w:r><w:t>Hello</w:t></w:r></w:p><w:p><w:r><w:t>World</w:t></w:r></w:p>';
const sha256 = (base64) => createHash("sha256").update(Buffer.from(base64, "base64")).digest("hex");

/** Word 存出来的包是 DEFLATE 压缩、带固定时间戳；重新打包两者都会变。 */
async function wordLikeDocx() {
  const zip = new JSZip();
  const date = new Date(Date.UTC(2020, 0, 1));
  zip.file(DOCUMENT_PART, await readPart(await buildDocx(BODY), DOCUMENT_PART), { date });
  zip.file("word/styles.xml", "<w:styles/>", { date });
  const buffer = await zip.generateAsync({ type: "nodebuffer", compression: "DEFLATE" });
  return buffer.toString("base64");
}

const apply = (docx_base64, ops) => applyDocxChangeSet({ docx_base64, change_set: { doc_kind: "docx", ops } });

describe("docx empty change set returns the input bytes", () => {
  it("is byte-identical (and so hash-identical) for a Word-like package", async () => {
    const input = await wordLikeDocx();
    const out = await apply(input, []);
    expect(Buffer.from(out.docx_base64, "base64").equals(Buffer.from(input, "base64"))).toBe(true);
    expect(sha256(out.docx_base64)).toBe(sha256(input));
  });

  it("stays identical when written back repeatedly", async () => {
    const input = await wordLikeDocx();
    const once = await apply(input, []);
    const twice = await apply(once.docx_base64, []);
    expect(sha256(twice.docx_base64)).toBe(sha256(input));
  });

  it("a missing ops field counts as empty", async () => {
    const input = await wordLikeDocx();
    const out = await applyDocxChangeSet({ docx_base64: input, change_set: { doc_kind: "docx" } });
    expect(sha256(out.docx_base64)).toBe(sha256(input));
  });

  it("non-empty ops still rewrite the package (regression)", async () => {
    const input = await wordLikeDocx();
    const out = await apply(input, [{ kind: "docx_replace_paragraph_text", paragraph_id: "p0", text: "Hi" }]);
    expect(sha256(out.docx_base64)).not.toBe(sha256(input));
    const xml = await readPart(out.docx_base64, DOCUMENT_PART);
    expect(xml).toContain("Hi");
    expect(xml).toContain("World");
  });

  it("invalid input is still rejected, never echoed back", async () => {
    const notZip = await apply(Buffer.from("not a zip").toString("base64"), []).catch((e) => e);
    expect(notZip).toBeInstanceOf(Error);
    const zip = new JSZip();
    zip.file("word/styles.xml", "<w:styles/>");
    const noDocument = (await zip.generateAsync({ type: "nodebuffer" })).toString("base64");
    const missing = await apply(noDocument, []).catch((e) => e);
    expect(missing).toBeInstanceOf(Error);
    expect(String(missing.message)).toContain("document.xml");
  });
});
