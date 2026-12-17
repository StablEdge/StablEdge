/**
 * 增删工作表（scope=parts）：沿用 xlsx-write-sheet 的实现，经 partsAsZip 跑在任意 XlsxParts 上。
 */

import { XLSX_OP } from "./xlsx-op-names.mjs";
import { XLSX_OP_SCOPE, registerXlsxOp, requireOpField } from "./xlsx-op-registry.mjs";
import { partsAsZip } from "./xlsx-parts.mjs";
import { addSheet, deleteSheet } from "./xlsx-write-sheet.mjs";

const SHEETS_CHANGED = Object.freeze({ layoutChanged: [], sheetsChanged: true });

registerXlsxOp({
  kind: XLSX_OP.ADD_SHEET,
  scope: XLSX_OP_SCOPE.PARTS,
  async apply(parts, op) {
    await addSheet(partsAsZip(parts), requireOpField(op, "name"));
    return SHEETS_CHANGED;
  },
});

registerXlsxOp({
  kind: XLSX_OP.DELETE_SHEET,
  scope: XLSX_OP_SCOPE.PARTS,
  async apply(parts, op) {
    await deleteSheet(partsAsZip(parts), requireOpField(op, "sheet_id"));
    return SHEETS_CHANGED;
  },
});
