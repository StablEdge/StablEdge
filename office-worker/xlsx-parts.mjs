/**
 * XlsxParts 实现（附录 A.7）：结构类 op 处理器只经这个接口读写工作簿部件。
 *
 * - readerParts(reader)：按路径保存用，建在 ZipReader 上；改动记在覆盖表里，最后交给 zip-write。
 *   不经过会话（会话版建在批 1 的 readPart / replacePart 上，另写）。
 * - partsAsZip(parts)：给沿用 JSZip 写法的旧处理器（xlsx-write-sheet 的增删表）一个最小的 JSZip 外观，
 *   只支持 file(name) / file(name, data) / remove(name)。
 * - 工作簿级的收尾：删 calcChain、置 fullCalcOnLoad（和 xlsx-write-recalc 同口径）。
 * - 二进制部件（插图的 xl/media/*）：write 收 Buffer / Uint8Array 原样存，readBytes 取原始字节；
 *   read 始终按 UTF-8 文本给（XML 部件用）。会话版 sessionParts 同口径。
 */

import {
  CONTENT_TYPES_PATH,
  WORKBOOK_PATH,
  WORKBOOK_RELS_PATH,
  workbookSheets,
} from "./xlsx-xml.mjs";

const CALC_CHAIN_PATH = "xl/calcChain.xml";

/** 部件内容规整：Buffer / Uint8Array 原样（不拷贝字节），其余按文本。 */
export function toPartData(data) {
  if (Buffer.isBuffer(data)) return data;
  if (data instanceof Uint8Array) return Buffer.from(data.buffer, data.byteOffset, data.byteLength);
  return String(data);
}

/** 部件内容 → Buffer（文本按 UTF-8）。 */
export function partBytes(value) {
  return Buffer.isBuffer(value) ? value : Buffer.from(value, "utf8");
}

export function readerParts(reader) {
  /** 部件名 → 新内容（string 或 Buffer）或 null（已删）。 */
  const overrides = new Map();
  const parts = {
    read(name) {
      const bytes = parts.readBytes(name);
      return bytes === null ? null : bytes.toString("utf8");
    },
    readBytes(name) {
      if (overrides.has(name)) {
        const value = overrides.get(name);
        return value === null ? null : partBytes(value);
      }
      return reader.entries.has(name) ? reader.read(name) : null;
    },
    write(name, data) {
      overrides.set(name, toPartData(data));
    },
    remove(name) {
      if (overrides.has(name) || reader.entries.has(name)) overrides.set(name, null);
    },
    has(name) {
      return overrides.has(name) ? overrides.get(name) !== null : reader.entries.has(name);
    },
    names() {
      const names = [...reader.entries.keys()].filter((name) => parts.has(name));
      for (const [name, value] of overrides) if (value !== null && !reader.entries.has(name)) names.push(name);
      return names;
    },
    sheets() {
      const list = workbookSheets(parts.read(WORKBOOK_PATH) ?? "", parts.read(WORKBOOK_RELS_PATH) ?? "");
      return list.map((sheet) => ({ sheetId: sheet.sheetId, name: sheet.name, part: sheet.path }));
    },
    sheetPart(sheetId) {
      return parts.sheets().find((sheet) => sheet.sheetId === String(sheetId))?.part ?? null;
    },
    /** 交给 zip-write：`{ replace: Map<名, Buffer>, remove: Set<名> }`。 */
    changes() {
      const replace = new Map();
      const remove = new Set();
      for (const [name, value] of overrides) {
        if (value === null) remove.add(name);
        else replace.set(name, partBytes(value));
      }
      return { replace, remove };
    },
  };
  return parts;
}

/** 旧处理器用的 JSZip 外观（只读写字符串部件）。 */
export function partsAsZip(parts) {
  const zip = {
    file(name, data) {
      if (data === undefined) {
        if (!parts.has(name)) return null;
        return { async: async () => parts.read(name) };
      }
      parts.write(name, toPartData(data));
      return zip;
    },
    remove(name) {
      parts.remove(name);
      return zip;
    },
  };
  return zip;
}

function withFullCalcOnLoad(workbookXml) {
  const calcPr = workbookXml.match(/<calcPr\b[^>]*\/?>/)?.[0];
  if (!calcPr) return workbookXml.replace("</workbook>", '<calcPr fullCalcOnLoad="1"/></workbook>');
  if (/\bfullCalcOnLoad="1"/.test(calcPr)) return workbookXml;
  const next = /\bfullCalcOnLoad=/.test(calcPr)
    ? calcPr.replace(/\bfullCalcOnLoad="[^"]*"/, 'fullCalcOnLoad="1"')
    : calcPr.replace(/^<calcPr\b/, '<calcPr fullCalcOnLoad="1"');
  return workbookXml.replace(calcPr, next);
}

/** 公式有变化时调用：删 calcChain（Excel 自己重建），打开时全量重算。 */
export function markFormulasChanged(parts) {
  const workbookXml = parts.read(WORKBOOK_PATH);
  if (workbookXml) {
    const next = withFullCalcOnLoad(workbookXml);
    if (next !== workbookXml) parts.write(WORKBOOK_PATH, next);
  }
  if (!parts.has(CALC_CHAIN_PATH)) return;
  parts.remove(CALC_CHAIN_PATH);
  const rels = parts.read(WORKBOOK_RELS_PATH) ?? "";
  parts.write(WORKBOOK_RELS_PATH, rels.replace(/<Relationship\b(?=[^>]*Target="[^"]*calcChain\.xml")[^>]*\/>/, ""));
  const types = parts.read(CONTENT_TYPES_PATH) ?? "";
  parts.write(CONTENT_TYPES_PATH, types.replace(/<Override\b(?=[^>]*PartName="\/xl\/calcChain\.xml")[^>]*\/>/, ""));
}
