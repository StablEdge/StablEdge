// 空 ChangeSet 原样返回：编辑器的版本点与撤销 / 重做靠它把某份字节逐字节写回（同 docx-apply-empty）。
import { createHash } from "node:crypto";
import JSZip from "jszip";
import { describe, expect, it } from "vitest";
import { applyPptxChangeSet } from "./pptx.mjs";
import { SLIDE1, buildPptx, readPart, slideXml, textShape } from "./test-fixtures.mjs";

const sha256 = (base64) => createHash("sha256").update(Buffer.from(base64, "base64")).digest("hex");

/** PowerPoint 存出来的包是 DEFLATE 压缩、带固定时间戳；重新打包两者都会变。 */
async function powerPointLikePptx() {
  const source = await JSZip.loadAsync(
    Buffer.from(await buildPptx([slideXml(textShape("2", "<a:p><a:r><a:t>Hello</a:t></a:r></a:p>"))]), "base64"),
  );
  const zip = new JSZip();
  const date = new Date(Date.UTC(2020, 0, 1));
  for (const name of Object.keys(source.files)) {
    if (source.files[name].dir) continue;
    zip.file(name, await source.file(name).async("uint8array"), { date });
  }
  const buffer = await zip.generateAsync({ type: "nodebuffer", compression: "DEFLATE" });
  return buffer.toString("base64");
}

const apply = (pptx_base64, ops) => applyPptxChangeSet({ pptx_base64, change_set: { doc_kind: "pptx", ops } });

describe("pptx empty change set returns the input bytes", () => {
  it("is byte-identical (and so hash-identical) for a PowerPoint-like package", async () => {
    const input = await powerPointLikePptx();
    const out = await apply(input, []);
    expect(Buffer.from(out.pptx_base64, "base64").equals(Buffer.from(input, "base64"))).toBe(true);
    expect(sha256(out.pptx_base64)).toBe(sha256(input));
  });

  it("stays identical when written back repeatedly", async () => {
    const input = await powerPointLikePptx();
    const once = await apply(input, []);
    const twice = await apply(once.pptx_base64, []);
    expect(sha256(twice.pptx_base64)).toBe(sha256(input));
  });

  it("a missing ops field counts as empty", async () => {
    const input = await powerPointLikePptx();
    const out = await applyPptxChangeSet({ pptx_base64: input, change_set: { doc_kind: "pptx" } });
    expect(sha256(out.pptx_base64)).toBe(sha256(input));
  });

  it("non-empty ops still rewrite the package (regression)", async () => {
    const input = await powerPointLikePptx();
    const out = await apply(input, [{ kind: "pptx_replace_text", slide_index: 0, shape_id: "2", text: "Hi" }]);
    expect(sha256(out.pptx_base64)).not.toBe(sha256(input));
    expect(await readPart(out.pptx_base64, SLIDE1)).toContain("Hi");
  });

  it("invalid input is still rejected, never echoed back", async () => {
    const notZip = await apply(Buffer.from("not a zip").toString("base64"), []).catch((e) => e);
    expect(notZip).toBeInstanceOf(Error);
    const zip = new JSZip();
    zip.file("ppt/slides/slide1.xml", "<p:sld/>");
    const noPresentation = (await zip.generateAsync({ type: "nodebuffer" })).toString("base64");
    const missing = await apply(noPresentation, []).catch((e) => e);
    expect(missing).toBeInstanceOf(Error);
    expect(String(missing.message)).toContain("presentation.xml");
  });
});
