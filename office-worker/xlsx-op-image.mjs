/**
 * xlsx_insert_image 处理器（批 4，scope = parts）：在工作表上插一张浮动图片，z 序放最上。
 * 拼 XML 的纯函数在 xlsx-image-insert.mjs；这里负责找 / 建 drawing 部件、按顺序写媒体、关系、锚点和 [Content_Types]。
 * 只收 media_base64 + mime：image_path 要由宿主在文件访问范围内校验后读成 base64 再下发，worker 不读路径。
 * 媒体是二进制，要求 XlsxParts.write 原样保存 Buffer（批 2 的 xlsx-parts.mjs / xlsx-session-structure.mjs）；
 * xlsx-op-kinds 登记本文件的那一行要和批 2 这个改动一起合。
 * 校验（锚点、图片类型 / 大小 / 文件头、根元素）全部在第一次写之前做完；撤销靠 XlsxParts 的快照。
 */

import { OFFICE_WORKER_ERROR, OfficeWorkerError } from "./worker-errors.mjs";
import {
  NS,
  addRelationship,
  appendAnchor,
  decodeImagePayload,
  drawingPrefix,
  emptyDrawingXml,
  ensureContentTypeDefault,
  ensureContentTypeOverride,
  insertSheetDrawingRef,
  nextCNvPrId,
  nextMediaPath,
  nextPictureOrdinal,
  nextRelId,
  pictureAnchorXml,
  relationshipXml,
} from "./xlsx-image-insert.mjs";
import { validateAnchor } from "./xlsx-object-edit.mjs";
import { layoutChangedOf, readSheetXml, resolveSheet } from "./xlsx-op-parts.mjs";
import { XLSX_OP_SCOPE, registerXlsxOp, requireOpField } from "./xlsx-op-registry.mjs";
import { relatedParts, relsPathOf } from "./xlsx-op-structure-parts.mjs";
import { CONTENT_TYPES_PATH } from "./xlsx-xml.mjs";

export const XLSX_OP_INSERT_IMAGE = "xlsx_insert_image";

/** 没给 name 时的默认名「图片 N」（和 Rust 侧 XlsxInsertImageOp 的文档一致；界面插入时由前端按语言给 name）。 */
const DEFAULT_PICTURE_NAME = "图片";
const DRAWING_REL_KIND = "/drawing";
const DRAWING_PATH_RE = /^xl\/drawings\/drawing(\d+)\.xml$/;
const WS_DR_OPEN_RE = /<((?:\w+:)?)wsDr\b[^>]*>/;

function nextDrawingPath(names) {
  const nums = names.map((name) => Number(DRAWING_PATH_RE.exec(name)?.[1] ?? 0));
  return `xl/drawings/drawing${Math.max(0, ...nums) + 1}.xml`;
}

/** 锚点里用 a: 前缀；已有 drawing 的根元素没声明 a 命名空间时补上。 */
function ensureDrawingNs(drawingXml) {
  const open = WS_DR_OPEN_RE.exec(drawingXml);
  if (!open) throw new OfficeWorkerError(OFFICE_WORKER_ERROR.OP_INVALID, "drawing part has no wsDr root");
  if (/\bxmlns:a=/.test(open[0])) return drawingXml;
  const tag = open[0].replace(/\s*(\/?)>$/, ` xmlns:a="${NS.A}"$1>`);
  return `${drawingXml.slice(0, open.index)}${tag}${drawingXml.slice(open.index + open[0].length)}`;
}

/** 这张表已有的 drawing，或者要新建的 drawing 及挂到表上的改动。 */
function planDrawing(parts, sheet) {
  const existing = relatedParts(parts, sheet.path, DRAWING_REL_KIND)[0];
  if (existing) return { path: existing, xml: ensureDrawingNs(parts.read(existing)), sheetWrites: [] };
  const path = nextDrawingPath(parts.names());
  const sheetRelsPath = relsPathOf(sheet.path);
  const sheetRels = parts.read(sheetRelsPath) ?? "";
  const relId = nextRelId(sheetRels);
  const target = `../drawings/${path.slice(path.lastIndexOf("/") + 1)}`;
  return {
    path,
    xml: emptyDrawingXml(),
    created: true,
    sheetWrites: [
      [sheetRelsPath, addRelationship(sheetRels, relationshipXml(relId, NS.REL_DRAWING, target))],
      [sheet.path, insertSheetDrawingRef(readSheetXml(parts, sheet), relId)],
    ],
  };
}

export function applyInsertImage(parts, op, ctx) {
  const sheet = resolveSheet(parts, ctx, requireOpField(op, "sheet_id"));
  const anchor = validateAnchor(requireOpField(op, "anchor"));
  if (op.media_base64 == null && op.image_path != null) {
    throw new OfficeWorkerError(OFFICE_WORKER_ERROR.OP_UNSUPPORTED, "xlsx_insert_image: image_path must be resolved by the host");
  }
  const { bytes, mime, ext } = decodeImagePayload(requireOpField(op, "media_base64"), op.mime);
  const drawing = planDrawing(parts, sheet);
  const mediaPath = nextMediaPath(parts.names(), ext);
  const drawingRelsPath = relsPathOf(drawing.path);
  const drawingRels = parts.read(drawingRelsPath) ?? "";
  const relId = nextRelId(drawingRels);
  const name = op.name || `${DEFAULT_PICTURE_NAME} ${nextPictureOrdinal(drawing.xml)}`;
  const anchorXml = pictureAnchorXml({
    anchor,
    cNvPrId: nextCNvPrId(drawing.xml),
    name,
    altText: op.alt_text ?? "",
    relId,
    sizeEmu: anchor.ext ?? null,
    prefix: drawingPrefix(drawing.xml),
  });
  const drawingXml = appendAnchor(drawing.xml, anchorXml);
  let ct = ensureContentTypeDefault(parts.read(CONTENT_TYPES_PATH) ?? "", ext, mime);
  if (drawing.created) ct = ensureContentTypeOverride(ct, drawing.path, NS.CT_DRAWING);

  // ---- 以下才开始写（顺序：媒体 → drawing rels → drawing → 表 rels / 表 → [Content_Types]） ----
  parts.write(mediaPath, bytes);
  parts.write(drawingRelsPath, addRelationship(drawingRels, relationshipXml(relId, NS.REL_IMAGE, `../media/${mediaPath.slice(mediaPath.lastIndexOf("/") + 1)}`)));
  parts.write(drawing.path, drawingXml);
  for (const [path, xml] of drawing.sheetWrites) parts.write(path, xml);
  parts.write(CONTENT_TYPES_PATH, ct);
  return layoutChangedOf(sheet);
}

// import 时自登记（xlsx-op-kinds.mjs 批 4 段）。
registerXlsxOp({ kind: XLSX_OP_INSERT_IMAGE, scope: XLSX_OP_SCOPE.PARTS, apply: applyInsertImage });
