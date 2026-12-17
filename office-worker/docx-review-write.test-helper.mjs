// 批注 / 修订写入测试的共用夹具：拼 docx（buildDocx）→ applyDocxChangeSet → 读回部件 / 重新 inspect。不随运行期加载。
import { Buffer } from "node:buffer";
import JSZip from "jszip";
import { expect } from "vitest";
import { applyDocxChangeSet, inspectDocx } from "./docx.mjs";
import { OfficeWorkerError } from "./worker-errors.mjs";
import { DOCUMENT_PART, buildDocx } from "./test-fixtures.mjs";

export const DATE = "2026-02-01T10:00:00Z";
export const DATE2 = "2026-03-01T08:30:00Z";
export const rev = (id, author = "Alice", date = DATE) => `w:id="${id}" w:author="${author}" w:date="${date}"`;
export const t = (text, rPr = "") => `<w:r>${rPr}<w:t xml:space="preserve">${text}</w:t></w:r>`;
export const delRun = (text, rPr = "") => `<w:r>${rPr}<w:delText xml:space="preserve">${text}</w:delText></w:r>`;
export const p = (inner, pPr = "") => `<w:p>${pPr}${inner}</w:p>`;

/** body + parts → { base64, out: 写入后的 base64, doc: 写入后的 document.xml, part(path), inspect() }。 */
export async function applyTo(body, ops, parts = {}, options = {}) {
  const base64 = await buildDocx(body, "", parts, options);
  const result = await applyDocxChangeSet({ docx_base64: base64, change_set: { doc_kind: "docx", ops } });
  const zip = await JSZip.loadAsync(Buffer.from(result.docx_base64, "base64"));
  const part = async (path) => (zip.file(path) ? zip.file(path).async("string") : null);
  return {
    base64,
    out: result.docx_base64,
    zip,
    doc: await part(DOCUMENT_PART),
    part,
    inspect: () => inspectDocx({ docx_base64: result.docx_base64 }),
  };
}

export async function inspectBody(body, parts = {}, options = {}) {
  return inspectDocx({ docx_base64: await buildDocx(body, "", parts, options) });
}

/** 期望整批被拒：返回 OfficeWorkerError。 */
export async function rejected(body, ops, parts = {}) {
  const error = await applyTo(body, ops, parts).then(
    () => null,
    (e) => e,
  );
  expect(error).toBeInstanceOf(OfficeWorkerError);
  return error;
}

/** inspect 修订汇总条目 → accept / reject op 的目标字段。 */
export function targetOf(revision, kind) {
  const out = { kind, key: revision.key, revision_kind: revision.kind, author: revision.author, date: revision.date };
  if (revision.paragraphId) out.paragraph_id = revision.paragraphId;
  else if (revision.cellId) out.cell_id = revision.cellId;
  else if (revision.rowId) out.row_id = revision.rowId;
  else if (revision.blockId) out.block_id = revision.blockId;
  else out.section_index = revision.sectionIndex;
  return out;
}

/** 文档里所有 w:id（修订与批注锚点），用来查唯一性。 */
export function revisionIds(xml) {
  const re = /<w:(ins|del|moveFrom|moveTo|rPrChange|pPrChange|tcPrChange|trPrChange|tblPrChange|sectPrChange|cellIns|cellDel|cellMerge)\b[^>]*\bw:id="(\d+)"/g;
  return [...String(xml).matchAll(re)].map((m) => m[2]);
}
