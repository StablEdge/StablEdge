/**
 * 批 3 op 单测用的内存版 XlsxParts（形状同设计附录 A.7），以及把它打回 xlsx base64 便于用 inspect 断言。
 * 只装文本部件；夹具里没有图片等二进制部件。
 */

import JSZip from "jszip";
import { OFFICE_WORKER_ERROR, OfficeWorkerError } from "./worker-errors.mjs";
import { refreshFormulaCache } from "./xlsx-write-recalc.mjs";
import { WORKBOOK_PATH, WORKBOOK_RELS_PATH, workbookSheets } from "./xlsx-xml.mjs";
import { ZIP_GENERATE_OPTIONS, ZIP_PART_OPTIONS } from "./zip-options.mjs";

export async function memoryParts(base64) {
  const zip = await JSZip.loadAsync(Buffer.from(base64, "base64"));
  const files = new Map();
  for (const entry of Object.values(zip.files)) if (!entry.dir) files.set(entry.name, await entry.async("string"));
  const writes = [];
  const sheets = () =>
    workbookSheets(files.get(WORKBOOK_PATH) ?? "", files.get(WORKBOOK_RELS_PATH) ?? "").map(({ sheetId, name, path }) => ({
      sheetId,
      name,
      part: path,
    }));
  const parts = {
    read: (name) => files.get(name) ?? null,
    write: (name, xml) => {
      writes.push(name);
      files.set(name, xml);
    },
    remove: (name) => {
      writes.push(name);
      files.delete(name);
    },
    has: (name) => files.has(name),
    names: () => [...files.keys()],
    sheetPart: (sheetId) => sheets().find((sheet) => sheet.sheetId === String(sheetId))?.part ?? null,
    sheets,
  };
  const ctx = {
    resolveSheetId(ref) {
      const key = String(ref ?? "").trim();
      const all = sheets();
      const hit = all.find((sheet) => sheet.sheetId === key) ?? all.find((sheet) => sheet.name === key);
      if (!hit) throw new OfficeWorkerError(OFFICE_WORKER_ERROR.SHEET_NOT_FOUND, `sheet not found: ${key}`);
      return hit.sheetId;
    },
  };
  return { parts, ctx, files, writes };
}

/** 内存部件 → xlsx base64；先照旧 applyChangeSet 的做法刷新公式缓存值。 */
export async function partsToBase64(files) {
  const zip = new JSZip();
  for (const [name, xml] of files) zip.file(name, xml, ZIP_PART_OPTIONS);
  await refreshFormulaCache(zip);
  return (await zip.generateAsync(ZIP_GENERATE_OPTIONS)).toString("base64");
}
