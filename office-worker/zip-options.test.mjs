// 存盘重新打包：每项按 DEFLATE 压缩、不多出空目录项（如 word/）、没改的部件内容逐字不变。
import JSZip from "jszip";
import { describe, expect, it } from "vitest";
import { AGENT_REVISION_AUTHOR } from "./docx-constants.mjs";
import { applyDocxChangeSet, createBlankDocx } from "./docx.mjs";
import { applyPptxChangeSet, createBlankPptx } from "./pptx.mjs";
import { DOCUMENT_PART, SLIDE1, buildDocx, buildPptx, slideXml, textShape } from "./test-fixtures.mjs";
import { buildFixtureBase64, changeSet } from "./xlsx-fixture.test-helper.mjs";
import { applyXlsxChangeSet } from "./xlsx.mjs";

const EOCD_SIGNATURE = 0x06054b50;
const CENTRAL_SIGNATURE = 0x02014b50;
const METHOD_DEFLATE = 8;
const STYLES_PART = "word/styles.xml";
const BODY = Array.from({ length: 40 }, (_, i) => `<w:p><w:r><w:t>段落 ${i} 重复的正文内容</w:t></w:r></w:p>`).join("");

/** 读 zip 中央目录：每项的名字和压缩方式（JSZip 不对外暴露压缩方式）。 */
function centralEntries(base64) {
  const buf = Buffer.from(base64, "base64");
  let eocd = buf.length - 22;
  while (eocd >= 0 && buf.readUInt32LE(eocd) !== EOCD_SIGNATURE) eocd -= 1;
  const count = buf.readUInt16LE(eocd + 10);
  let at = buf.readUInt32LE(eocd + 16);
  const entries = [];
  for (let i = 0; i < count; i += 1) {
    expect(buf.readUInt32LE(at)).toBe(CENTRAL_SIGNATURE);
    const nameLength = buf.readUInt16LE(at + 28);
    const name = buf.toString("utf8", at + 46, at + 46 + nameLength);
    entries.push({ name, method: buf.readUInt16LE(at + 10) });
    at += 46 + nameLength + buf.readUInt16LE(at + 30) + buf.readUInt16LE(at + 32);
  }
  return entries;
}

/** Office 存出来的包没有目录项：把夹具按这个样子重新打包（STORE），作为存盘前的输入。 */
async function withoutFolders(base64) {
  const source = await JSZip.loadAsync(Buffer.from(base64, "base64"));
  const zip = new JSZip();
  for (const file of Object.values(source.files)) {
    if (!file.dir) zip.file(file.name, await file.async("nodebuffer"), { createFolders: false });
  }
  return (await zip.generateAsync({ type: "nodebuffer" })).toString("base64");
}

async function parts(base64) {
  const zip = await JSZip.loadAsync(Buffer.from(base64, "base64"));
  const out = new Map();
  for (const file of Object.values(zip.files)) if (!file.dir) out.set(file.name, await file.async("string"));
  return out;
}

/** 输出：全部 DEFLATE、项名与输入一致（没有多出目录项），changed 之外的部件内容逐字不变。 */
async function expectRepacked(input, output, changed) {
  const entries = centralEntries(output);
  expect(entries.every((entry) => entry.method === METHOD_DEFLATE)).toBe(true);
  expect(entries.map((entry) => entry.name).sort()).toEqual(centralEntries(input).map((entry) => entry.name).sort());
  const before = await parts(input);
  const after = await parts(output);
  for (const [name, xml] of before) if (!changed.includes(name)) expect(after.get(name)).toBe(xml);
  return after;
}

describe("docx 存盘重新打包", () => {
  it("改段落文字：DEFLATE、不多出 word/、没改的部件不变、体积比 STORE 输入小", async () => {
    const input = await withoutFolders(await buildDocx(BODY, '<w:style w:styleId="a"/>'));
    const ops = [{ kind: "docx_replace_paragraph_text", paragraph_id: "p0", text: "Hi" }];
    const out = (await applyDocxChangeSet({ docx_base64: input, change_set: { doc_kind: "docx", ops } })).docx_base64;
    const after = await expectRepacked(input, out, [DOCUMENT_PART]);
    expect(after.get(DOCUMENT_PART)).toContain("Hi");
    expect(after.get(STYLES_PART)).toContain('w:styleId="a"');
    expect(Buffer.from(out, "base64").length).toBeLessThan(Buffer.from(input, "base64").length);
  });

  it("修订模式（批注 / 修订写入路径）同样 DEFLATE、不多出目录项", async () => {
    const input = await withoutFolders(await buildDocx(BODY, '<w:style w:styleId="a"/>'));
    const tracked = { author: AGENT_REVISION_AUTHOR, date: "2026-01-02T03:04:05Z" };
    const ops = [{ kind: "docx_replace_paragraph_text", paragraph_id: "p1", text: "改过", tracked }];
    const out = (await applyDocxChangeSet({ docx_base64: input, change_set: { doc_kind: "docx", ops } })).docx_base64;
    const after = await expectRepacked(input, out, [DOCUMENT_PART]);
    expect(after.get(DOCUMENT_PART)).toContain("<w:ins");
  });

  it("新建空白文档：DEFLATE、没有目录项", async () => {
    const entries = centralEntries((await createBlankDocx({ title: "标题" })).docx_base64);
    expect(entries.every((entry) => entry.method === METHOD_DEFLATE)).toBe(true);
    expect(entries.some((entry) => entry.name.endsWith("/"))).toBe(false);
  });
});

describe("pptx 存盘重新打包", () => {
  it("改段落文字：DEFLATE、不多出 ppt/ 目录项、没改的部件不变", async () => {
    const slide = slideXml(textShape("2", "<a:p><a:r><a:t>Hello</a:t></a:r></a:p>"));
    const input = await withoutFolders(await buildPptx([slide, slide]));
    const ops = [{ kind: "pptx_replace_paragraph_text", slide_index: 0, shape_id: "2", paragraph_id: "2-p0", text: "Bye" }];
    const out = (await applyPptxChangeSet({ pptx_base64: input, change_set: { doc_kind: "pptx", ops } })).pptx_base64;
    const after = await expectRepacked(input, out, [SLIDE1]);
    expect(after.get(SLIDE1)).toContain("Bye");
  });

  it("新建空白演示：文件项全部 DEFLATE", async () => {
    const entries = centralEntries((await createBlankPptx({ title: "标题" })).pptx_base64);
    const files = entries.filter((entry) => !entry.name.endsWith("/"));
    expect(files.length).toBeGreaterThan(0);
    expect(files.every((entry) => entry.method === METHOD_DEFLATE)).toBe(true);
  });
});

describe("xlsx 存盘重新打包", () => {
  it("加工作表：DEFLATE、不多出 xl/ 目录项", async () => {
    const input = await withoutFolders(await buildFixtureBase64());
    const out = (await applyXlsxChangeSet({ xlsx_base64: input, change_set: changeSet([{ kind: "xlsx_add_sheet", name: "新表" }]) })).xlsx_base64;
    const entries = centralEntries(out);
    expect(entries.every((entry) => entry.method === METHOD_DEFLATE)).toBe(true);
    expect(entries.some((entry) => entry.name.endsWith("/"))).toBe(false);
  });
});
