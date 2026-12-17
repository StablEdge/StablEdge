/**
 * xlsx.applyChangeSet：按顺序应用 op，任一 op 定位失败或参数不合法就抛登记错误码，
 * 整批不落盘（宿主收到错误不写文件），绝不静默跳过后返回成功。
 *
 * 支持的 op：
 * - xlsx_set_cell_value { sheet_id, cell, value }：写值；value 以 `=` 开头按公式写；空串清值保留样式。
 * - xlsx_set_cell_formula { sheet_id, cell, formula }：写公式（可带或不带前导 `=`）。
 * - xlsx_set_range_values { sheet_id, range, values }：按「用户输入」口径写一片格子（见 xlsx-range-input）。
 * - xlsx_add_sheet { name }：末尾追加空白工作表。
 * - xlsx_delete_sheet { sheet_id }：删除工作表（不能删最后一张）。
 * sheet_id 可填 sheetId（inspect 返回的 sheetId）或工作表名；同一批里先加表再按名写格可行。
 *
 * 两种入参（二选一）：
 * - xlsx_base64：旧路径，JSZip 整份解开再打包，返回 xlsx_base64。只认上面五个 op（WHOLE_OPS）。
 * - xlsx_path + output_path：按路径保存（xlsx-save-path），只改写改到的行，没改的部件原样拷贝；
 *   认注册表里所有 op，返回 { output_path, bytes, rewritten_parts, copied_parts }。
 *   批 1 的依赖还没注入时，读整份文件走旧路径、写到 output_path（只返回 output_path / bytes），
 *   这样宿主先切到按路径保存也不影响 Agent 和人工保存。
 */

import { readFile, writeFile } from "node:fs/promises";
import JSZip from "jszip";
import { OFFICE_WORKER_ERROR, OfficeWorkerError } from "./worker-errors.mjs";
import { listXlsxOpKinds, lookupXlsxOp } from "./xlsx-op-registry.mjs";
import { buildInputCellXml } from "./xlsx-range-input.mjs";
import { hasPathSaveDeps, saveXlsxByPath } from "./xlsx-save-path.mjs";
import { formulaValue, writeCell, writeCellWith } from "./xlsx-write-cell.mjs";
import { XLSX_OP } from "./xlsx-op-names.mjs";
import { refreshFormulaCache } from "./xlsx-write-recalc.mjs";
import { addSheet, deleteSheet, findSheet, loadWorkbook } from "./xlsx-write-sheet.mjs";
import { XLSX_MIME, attr, columnLabel, toBuffer } from "./xlsx-xml.mjs";
import { ZIP_GENERATE_OPTIONS, ZIP_PART_OPTIONS } from "./zip-options.mjs";

export { XLSX_OP };

function requireField(op, field) {
  const value = op?.[field];
  if (value === undefined || value === null) {
    throw new OfficeWorkerError(OFFICE_WORKER_ERROR.OP_INVALID, `${op?.kind ?? "op"} requires ${field}`);
  }
  return value;
}

async function writeSheetCell(zip, op, value) {
  const { sheets } = await loadWorkbook(zip);
  const sheet = findSheet(sheets, requireField(op, "sheet_id"));
  const xml = await zip.file(sheet.path)?.async("string");
  if (!xml) {
    throw new OfficeWorkerError(OFFICE_WORKER_ERROR.SHEET_NOT_FOUND, `sheet part missing: ${sheet.path}`);
  }
  zip.file(sheet.path, writeCell(xml, requireField(op, "cell"), value), ZIP_PART_OPTIONS);
}

/** 旧路径的 xlsx_set_range_values：逐格写（大片区域走按路径保存，这里不做批量优化）。 */
async function writeRange(zip, op) {
  const { sheets } = await loadWorkbook(zip);
  const ctx = { resolveSheetId: (ref) => findSheet(sheets, ref).sheetId };
  const plan = lookupXlsxOp(XLSX_OP.SET_RANGE_VALUES).cells(op, ctx);
  const sheet = findSheet(sheets, plan.sheetId);
  let xml = await zip.file(sheet.path)?.async("string");
  if (!xml) {
    throw new OfficeWorkerError(OFFICE_WORKER_ERROR.SHEET_NOT_FOUND, `sheet part missing: ${sheet.path}`);
  }
  const { r0, c0, r1, c1 } = plan.range;
  for (let r = r0; r <= r1; r += 1) {
    for (let c = c0; c <= c1; c += 1) {
      const input = plan.inputAt(r - r0, c - c0);
      xml = writeCellWith(xml, `${columnLabel(c)}${r + 1}`, (ref, previousXml) =>
        buildInputCellXml(ref, input, attr(previousXml.match(/^<c\b[^>]*>/)?.[0] ?? "", "s") || null),
      );
    }
  }
  zip.file(sheet.path, xml, ZIP_PART_OPTIONS);
}

/** 旧路径（applyWhole）认的 op：这张表就是唯一名单，WHOLE_OP_KINDS 和能力位都从它来。 */
const WHOLE_OPS = Object.freeze({
  [XLSX_OP.SET_CELL_VALUE]: (zip, op) => writeSheetCell(zip, op, String(requireField(op, "value"))),
  [XLSX_OP.SET_CELL_FORMULA]: (zip, op) => writeSheetCell(zip, op, formulaValue(requireField(op, "formula"))),
  [XLSX_OP.SET_RANGE_VALUES]: (zip, op) => writeRange(zip, op),
  [XLSX_OP.ADD_SHEET]: (zip, op) => addSheet(zip, requireField(op, "name")),
  [XLSX_OP.DELETE_SHEET]: (zip, op) => deleteSheet(zip, requireField(op, "sheet_id")),
});
export const WHOLE_OP_KINDS = Object.freeze(Object.keys(WHOLE_OPS).sort());

async function applyOp(zip, op) {
  const apply = Object.hasOwn(WHOLE_OPS, op?.kind) ? WHOLE_OPS[op.kind] : null;
  if (!apply) throw new OfficeWorkerError(OFFICE_WORKER_ERROR.OP_UNSUPPORTED, `unsupported xlsx op: ${op?.kind}`);
  return apply(zip, op);
}

/**
 * worker `xlsx.capabilities`（附录 A.8）：Agent 工具说明和 op 校验按它过滤。
 * path_save 只对带 xlsx_path 的请求成立；data_url / xlsx_base64 仍走 applyWhole（Agent 不走 data_url）。
 * 注册表在 xlsx-save-path 里已 import xlsx-op-kinds，这里拿到的是登记完的全表。
 */
export function xlsxWriteCapabilities() {
  const pathSave = hasPathSaveDeps();
  return { path_save: pathSave, ops: pathSave ? listXlsxOpKinds() : [...WHOLE_OP_KINDS] };
}

export async function applyXlsxChangeSet(params) {
  if (params?.xlsx_path || params?.output_path) {
    // 先校验入参再碰文件；xlsx_base64 只要出现（哪怕是空串）就算混用。
    if (!params.xlsx_path || !params.output_path || params.xlsx_base64 != null) {
      throw new OfficeWorkerError(
        OFFICE_WORKER_ERROR.OP_INVALID,
        "xlsx.applyChangeSet takes either xlsx_base64 or both xlsx_path and output_path",
      );
    }
    if (hasPathSaveDeps()) return saveXlsxByPath(params);
    const out = await applyWhole(await readFile(params.xlsx_path), params.change_set);
    await writeFile(params.output_path, out);
    return { output_path: params.output_path, bytes: out.length };
  }
  const out = await applyWhole(toBuffer(params.xlsx_base64), params.change_set);
  return { xlsx_base64: out.toString("base64") };
}

/** 旧路径：JSZip 整份解开，逐个 op 改，刷新公式缓存，再整份打包。 */
async function applyWhole(buffer, changeSet) {
  const zip = await JSZip.loadAsync(buffer);
  const ops = changeSet?.ops ?? [];
  for (let index = 0; index < ops.length; index += 1) {
    try {
      await applyOp(zip, ops[index]);
    } catch (error) {
      if (error instanceof OfficeWorkerError) error.message = `ops[${index}]: ${error.message}`;
      throw error;
    }
  }
  await refreshFormulaCache(zip);
  return zip.generateAsync({ ...ZIP_GENERATE_OPTIONS, mimeType: XLSX_MIME });
}
