/**
 * 浮动对象编辑（xlsx_move_object / xlsx_delete_object）在 drawing 部件 XML 上的纯字符串操作。
 * 对象 id = `${drawing 部件路径}#${cNvPr id}`（设计附录 A.5），只动顶层锚点（xdr:twoCellAnchor / oneCellAnchor / absoluteAnchor）。
 * 锚点单位是 EMU 原值，行列 0 基，照写不换算；锚点里的内容（pic / sp / grpSp / graphicFrame、clientData）原样保留。
 */

import { OFFICE_WORKER_ERROR, OfficeWorkerError } from "./worker-errors.mjs";
import { attr } from "./xlsx-xml.mjs";

export const ANCHOR_TYPE = Object.freeze({ TWO_CELL: "twoCell", ONE_CELL: "oneCell", ABSOLUTE: "absolute" });
const ANCHOR_TYPES = new Set(Object.values(ANCHOR_TYPE));
/** 锚点里的行列上限（0 基）。 */
export const ANCHOR_MAX_ROW = 1048575;
export const ANCHOR_MAX_COL = 16383;
const OBJECT_ID_SEPARATOR = "#";
const ANCHOR_RE = /<((?:\w+:)?)(twoCellAnchor|oneCellAnchor|absoluteAnchor)\b[^>]*>[\s\S]*?<\/\1\2>/g;
const GEOMETRY_TAGS = ["from", "to", "pos", "ext"];
const REL_ATTR_RE = /\br:(?:embed|link|id)="([^"]+)"/g;

function invalid(message) {
  return new OfficeWorkerError(OFFICE_WORKER_ERROR.OP_INVALID, message);
}

/** "xl/drawings/drawing1.xml#3" → { drawingPath, cNvPrId: "3" }；格式不对抛 OP_INVALID。 */
export function parseObjectId(objectId) {
  const text = String(objectId ?? "");
  const at = text.lastIndexOf(OBJECT_ID_SEPARATOR);
  const drawingPath = at > 0 ? text.slice(0, at) : "";
  const cNvPrId = at > 0 ? text.slice(at + 1) : "";
  if (!drawingPath || !/^\d+$/.test(cNvPrId)) throw invalid(`bad object_id ${JSON.stringify(objectId)}`);
  return { drawingPath, cNvPrId };
}

export function objectIdOf(drawingPath, cNvPrId) {
  return `${drawingPath}${OBJECT_ID_SEPARATOR}${cNvPrId}`;
}

/** 列出顶层锚点：{ start, end, xml, prefix, tag, cNvPrId }。cNvPrId 取锚点里第一个 cNvPr（组合取组合自己的）。 */
export function listTopLevelAnchors(drawingXml) {
  const out = [];
  for (const m of String(drawingXml ?? "").matchAll(ANCHOR_RE)) {
    const cNvPr = m[0].match(/<(?:\w+:)?cNvPr\b[^>]*>/)?.[0] ?? "";
    out.push({ start: m.index, end: m.index + m[0].length, xml: m[0], prefix: m[1], tag: m[2], cNvPrId: attr(cNvPr, "id") });
  }
  return out;
}

/** 组合里的子对象：id 在某个顶层锚点里，但不是它的第一个 cNvPr。 */
function isGroupChild(anchors, cNvPrId) {
  const re = new RegExp(`<(?:\\w+:)?cNvPr\\b[^>]*\\bid="${cNvPrId}"`);
  return anchors.some((a) => re.test(a.xml));
}

/** 顶层对象的锚点；组合里的子对象报 OP_INVALID（只能整组编辑，A.8「11-19 16:1x」④），完全没有报 TARGET_NOT_FOUND。 */
function findAnchor(drawingXml, cNvPrId) {
  const id = String(cNvPrId);
  const anchors = listTopLevelAnchors(drawingXml);
  const found = anchors.find((a) => a.cNvPrId === id);
  if (found) return found;
  if (/^\d+$/.test(id) && isGroupChild(anchors, id)) {
    throw invalid(`object ${id} is inside a group; only the whole group can be moved or deleted`);
  }
  throw new OfficeWorkerError(OFFICE_WORKER_ERROR.TARGET_NOT_FOUND, `object ${id} not found`);
}

const isEmu = (v) => Number.isSafeInteger(v) && v >= 0;

function checkPoint(point, label) {
  const ok =
    point &&
    Number.isSafeInteger(point.col) && point.col >= 0 && point.col <= ANCHOR_MAX_COL &&
    Number.isSafeInteger(point.row) && point.row >= 0 && point.row <= ANCHOR_MAX_ROW &&
    isEmu(point.colOffEmu) && isEmu(point.rowOffEmu);
  if (!ok) throw invalid(`anchor.${label} is invalid`);
}

function checkSize(size, label, keys) {
  if (!size || !keys.every((k) => isEmu(size[k]))) throw invalid(`anchor.${label} is invalid`);
}

/** 按锚点类型校验必填字段（twoCell: from+to；oneCell: from+ext；absolute: pos+ext），不合法抛 OP_INVALID。 */
export function validateAnchor(anchor) {
  if (!anchor || !ANCHOR_TYPES.has(anchor.type)) throw invalid("anchor.type must be twoCell, oneCell or absolute");
  if (anchor.editAs != null && !ANCHOR_TYPES.has(anchor.editAs)) throw invalid("anchor.editAs is invalid");
  if (anchor.type === ANCHOR_TYPE.ABSOLUTE) {
    checkSize(anchor.pos, "pos", ["x", "y"]);
  } else {
    checkPoint(anchor.from, "from");
  }
  if (anchor.type === ANCHOR_TYPE.TWO_CELL) {
    checkPoint(anchor.to, "to");
    const before =
      anchor.to.row < anchor.from.row ||
      (anchor.to.row === anchor.from.row && anchor.to.rowOffEmu < anchor.from.rowOffEmu) ||
      anchor.to.col < anchor.from.col ||
      (anchor.to.col === anchor.from.col && anchor.to.colOffEmu < anchor.from.colOffEmu);
    if (before) throw invalid("anchor.to must not be before anchor.from");
  } else {
    checkSize(anchor.ext, "ext", ["cx", "cy"]);
  }
  return anchor;
}

function pointXml(p, tag, point) {
  return (
    `<${p}${tag}><${p}col>${point.col}</${p}col><${p}colOff>${point.colOffEmu}</${p}colOff>` +
    `<${p}row>${point.row}</${p}row><${p}rowOff>${point.rowOffEmu}</${p}rowOff></${p}${tag}>`
  );
}

/** 锚点几何部分的 XML（from / to / pos / ext），按 schema 顺序。 */
export function anchorGeometryXml(anchor, prefix) {
  const p = prefix;
  const ext = anchor.ext ? `<${p}ext cx="${anchor.ext.cx}" cy="${anchor.ext.cy}"/>` : "";
  if (anchor.type === ANCHOR_TYPE.ABSOLUTE) return `<${p}pos x="${anchor.pos.x}" y="${anchor.pos.y}"/>${ext}`;
  if (anchor.type === ANCHOR_TYPE.ONE_CELL) return `${pointXml(p, "from", anchor.from)}${ext}`;
  return `${pointXml(p, "from", anchor.from)}${pointXml(p, "to", anchor.to)}`;
}

/** 开始标签：只有 twoCellAnchor 能带 editAs（schema 规定）。 */
export function anchorOpenTag(anchor, prefix) {
  const editAs = anchor.type === ANCHOR_TYPE.TWO_CELL && anchor.editAs ? ` editAs="${anchor.editAs}"` : "";
  return `<${prefix}${anchor.type}Anchor${editAs}>`;
}

/** 去掉锚点开头的几何子元素，返回剩下的内容（pic / sp / … / clientData）。 */
function anchorContent(anchorXml, prefix, tag) {
  const open = anchorXml.indexOf(">") + 1;
  const close = anchorXml.length - `</${prefix}${tag}>`.length;
  let body = anchorXml.slice(open, close);
  for (;;) {
    const trimmed = body.trimStart();
    const name = GEOMETRY_TAGS.find((t) => new RegExp(`^<${prefix}${t}\\b`).test(trimmed));
    if (!name) return trimmed;
    const selfClose = trimmed.match(new RegExp(`^<${prefix}${name}\\b[^>]*/>`));
    const end = selfClose ? selfClose[0].length : trimmed.indexOf(`</${prefix}${name}>`) + `</${prefix}${name}>`.length;
    if (end <= 0) return trimmed;
    body = trimmed.slice(end);
  }
}

/** 把一个顶层对象换成新锚点（移动 / 缩放），返回新 drawing XML 和旧锚点 XML（撤销时原样换回）。 */
export function replaceObjectAnchor(drawingXml, cNvPrId, anchor) {
  validateAnchor(anchor);
  const found = findAnchor(drawingXml, cNvPrId);
  const content = anchorContent(found.xml, found.prefix, found.tag);
  const next =
    `${anchorOpenTag(anchor, found.prefix)}${anchorGeometryXml(anchor, found.prefix)}` +
    `${content}</${found.prefix}${anchor.type}Anchor>`;
  return { xml: `${drawingXml.slice(0, found.start)}${next}${drawingXml.slice(found.end)}`, previous: found.xml };
}

/**
 * 删除一个顶层对象。返回新 XML、被删的锚点 XML，以及删完后不再被这份 drawing 引用的关系 id
 * （调用方据此删 drawing rels 里的关系；媒体文件还要再确认别的部件没在用）。
 */
export function removeObject(drawingXml, cNvPrId) {
  const found = findAnchor(drawingXml, cNvPrId);
  const xml = `${drawingXml.slice(0, found.start)}${drawingXml.slice(found.end)}`;
  const relIds = [...new Set([...found.xml.matchAll(REL_ATTR_RE)].map((m) => m[1]))];
  const stillUsed = new Set([...xml.matchAll(REL_ATTR_RE)].map((m) => m[1]));
  return { xml, removed: found.xml, orphanRelIds: relIds.filter((id) => !stillUsed.has(id)) };
}
