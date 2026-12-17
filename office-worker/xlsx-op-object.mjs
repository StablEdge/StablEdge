/**
 * 浮动对象的移动 / 缩放 / 删除处理器（批 4，scope = parts）：xlsx_move_object、xlsx_delete_object。
 * drawing XML 上的改写在 xlsx-object-edit.mjs；这里负责找部件、核对对象属于这张表、删除后清理没人用的部件。
 * 对象 id = `${drawing 部件路径}#${cNvPr id}`；只认顶层对象，组合里的子对象报 OP_INVALID（定版 Q4：组合只整组动）。
 * 校验（id 格式、对象在不在、锚点合不合法）都在第一次写之前做完；撤销靠 XlsxParts 的快照。
 */

import { OFFICE_WORKER_ERROR, OfficeWorkerError } from "./worker-errors.mjs";
import { parseObjectId, removeObject, replaceObjectAnchor } from "./xlsx-object-edit.mjs";
import { layoutChangedOf, resolveSheet } from "./xlsx-op-parts.mjs";
import { XLSX_OP_SCOPE, registerXlsxOp, requireOpField } from "./xlsx-op-registry.mjs";
import { relatedParts, relsPathOf, resolveTarget } from "./xlsx-op-structure-parts.mjs";
import { CONTENT_TYPES_PATH, attr } from "./xlsx-xml.mjs";

export const XLSX_OP_MOVE_OBJECT = "xlsx_move_object";
export const XLSX_OP_DELETE_OBJECT = "xlsx_delete_object";

const DRAWING_REL_KIND = "/drawing";
const RELATIONSHIP_RE = /<Relationship\b[^>]*?(?:\/>|>[\s\S]*?<\/Relationship>)/g;
const RELS_PATH_RE = /^(.*?)_rels\/([^/]*)\.rels$/;

/** 表、drawing 部件路径、cNvPr id 和 drawing XML；drawing 不是这张表的报 TARGET_NOT_FOUND。 */
function locate(parts, op, ctx) {
  const sheet = resolveSheet(parts, ctx, requireOpField(op, "sheet_id"));
  const { drawingPath, cNvPrId } = parseObjectId(requireOpField(op, "object_id"));
  const xml = parts.read(drawingPath);
  if (xml === null || !relatedParts(parts, sheet.path, DRAWING_REL_KIND).includes(drawingPath)) {
    throw new OfficeWorkerError(OFFICE_WORKER_ERROR.TARGET_NOT_FOUND, `drawing ${drawingPath} is not on sheet ${sheet.name}`);
  }
  return { sheet, drawingPath, cNvPrId, xml };
}

export function applyMoveObject(parts, op, ctx) {
  const { sheet, drawingPath, cNvPrId, xml } = locate(parts, op, ctx);
  const next = replaceObjectAnchor(xml, cNvPrId, requireOpField(op, "anchor")).xml;
  parts.write(drawingPath, next);
  return layoutChangedOf(sheet);
}

/** rels 文件 → 它所属的部件（`xl/drawings/_rels/drawing1.xml.rels` → `xl/drawings/drawing1.xml`，根 rels → ""）。 */
function sourceOfRels(relsPath) {
  const m = relsPath.match(RELS_PATH_RE);
  return m ? `${m[1]}${m[2]}` : null;
}

/** 一个部件 rels 里指向包内部件的目标路径。 */
function internalTargets(relsXml, sourcePath) {
  return [...String(relsXml ?? "").matchAll(RELATIONSHIP_RE)]
    .filter((m) => attr(m[0], "TargetMode") !== "External")
    .map((m) => resolveTarget(sourcePath, attr(m[0], "Target")));
}

/** 包里还有没有别的 rels 指向 path。 */
function isReferenced(parts, path) {
  return parts.names().some((name) => {
    const source = sourceOfRels(name);
    return source !== null && source !== path && internalTargets(parts.read(name), source).includes(path);
  });
}

function escapeRe(text) {
  return text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

/** 删掉没人引用的部件，连带它的 rels、[Content_Types] 里的 Override，再顺着它的关系往下清。 */
function removeOrphans(parts, candidates) {
  const queue = [...candidates];
  const seen = new Set();
  while (queue.length > 0) {
    const path = queue.shift();
    if (seen.has(path) || !parts.has(path) || isReferenced(parts, path)) continue;
    seen.add(path);
    const relsPath = relsPathOf(path);
    const children = internalTargets(parts.read(relsPath), path);
    parts.remove(path);
    if (parts.has(relsPath)) parts.remove(relsPath);
    const ct = parts.read(CONTENT_TYPES_PATH);
    const override = new RegExp(`<Override\\b[^>]*\\bPartName="/${escapeRe(path)}"[^>]*/>`);
    if (ct !== null && override.test(ct)) parts.write(CONTENT_TYPES_PATH, ct.replace(override, ""));
    queue.push(...children);
  }
}

/** 从 drawing rels 里删掉给定 id 的关系，返回这些关系原来指向的包内部件。 */
function dropRelationships(parts, drawingPath, relIds) {
  const relsPath = relsPathOf(drawingPath);
  const relsXml = parts.read(relsPath);
  if (relsXml === null || relIds.length === 0) return [];
  const ids = new Set(relIds);
  const targets = [];
  const next = relsXml.replace(RELATIONSHIP_RE, (rel) => {
    if (!ids.has(attr(rel, "Id"))) return rel;
    if (attr(rel, "TargetMode") !== "External") targets.push(resolveTarget(drawingPath, attr(rel, "Target")));
    return "";
  });
  parts.write(relsPath, next);
  return targets;
}

export function applyDeleteObject(parts, op, ctx) {
  const { sheet, drawingPath, cNvPrId, xml } = locate(parts, op, ctx);
  const { xml: next, orphanRelIds } = removeObject(xml, cNvPrId);
  // ---- 以下才开始写 ----
  parts.write(drawingPath, next);
  removeOrphans(parts, dropRelationships(parts, drawingPath, orphanRelIds));
  return layoutChangedOf(sheet);
}

registerXlsxOp({ kind: XLSX_OP_MOVE_OBJECT, scope: XLSX_OP_SCOPE.PARTS, apply: applyMoveObject });
// 删图表不影响公式值，不需要重算。
registerXlsxOp({ kind: XLSX_OP_DELETE_OBJECT, scope: XLSX_OP_SCOPE.PARTS, apply: applyDeleteObject });
