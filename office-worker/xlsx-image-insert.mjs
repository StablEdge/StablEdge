/**
 * xlsx_insert_image 的纯函数：校验图片载荷、分配媒体路径 / 关系 id / cNvPr id、拼 drawing 锚点和各部件的增量 XML。
 * worker 只收 media_base64 + mime（image_path 由 Rust 按文件访问范围校验后读成 base64 再下发，worker 不读路径）。
 * 写入顺序由调用方（批 2 的 op 注册表处理器）编排：媒体 → drawing rels → drawing → sheet rels / sheet → [Content_Types]。
 */

import { OFFICE_WORKER_ERROR, OfficeWorkerError } from "./worker-errors.mjs";
import { anchorGeometryXml, anchorOpenTag, listTopLevelAnchors, validateAnchor } from "./xlsx-object-edit.mjs";
import { attr, escapeXmlAttr } from "./xlsx-xml.mjs";

/** 单张图片上限 20 MB（和 Rust 侧常量一致）。 */
export const IMAGE_MAX_BYTES = 20 * 1024 * 1024;
/** mime 白名单 → 媒体文件扩展名。 */
export const IMAGE_MIME_EXT = Object.freeze({
  "image/png": "png",
  "image/jpeg": "jpeg",
  "image/gif": "gif",
  "image/bmp": "bmp",
  "image/webp": "webp",
});
const MAGIC = Object.freeze({
  "image/png": (b) => b[0] === 0x89 && b[1] === 0x50 && b[2] === 0x4e && b[3] === 0x47,
  "image/jpeg": (b) => b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff,
  "image/gif": (b) => b.subarray(0, 4).toString("latin1") === "GIF8",
  "image/bmp": (b) => b.subarray(0, 2).toString("latin1") === "BM",
  "image/webp": (b) => b.subarray(0, 4).toString("latin1") === "RIFF" && b.subarray(8, 12).toString("latin1") === "WEBP",
});
const BASE64_RE = /^[A-Za-z0-9+/]*={0,2}$/;

export const NS = Object.freeze({
  XDR: "http://schemas.openxmlformats.org/drawingml/2006/spreadsheetDrawing",
  A: "http://schemas.openxmlformats.org/drawingml/2006/main",
  R: "http://schemas.openxmlformats.org/officeDocument/2006/relationships",
  REL_IMAGE: "http://schemas.openxmlformats.org/officeDocument/2006/relationships/image",
  REL_DRAWING: "http://schemas.openxmlformats.org/officeDocument/2006/relationships/drawing",
  CT_DRAWING: "application/vnd.openxmlformats-officedocument.drawing+xml",
});
/** 工作表里 <drawing> 之后的元素（schema 顺序），新插 <drawing> 要放在它们前面。 */
const AFTER_DRAWING = ["legacyDrawing", "legacyDrawingHF", "drawingHF", "picture", "oleObjects", "controls", "webPublishItems", "tableParts", "extLst"];

function invalid(message) {
  return new OfficeWorkerError(OFFICE_WORKER_ERROR.OP_INVALID, message);
}

/** 校验 mime、大小和文件头，返回 { bytes, mime, ext }。base64 先按长度估算，超限不解码。 */
export function decodeImagePayload(mediaBase64, mime) {
  const type = String(mime ?? "").toLowerCase();
  const ext = IMAGE_MIME_EXT[type];
  if (!ext) throw invalid(`xlsx_insert_image: unsupported mime ${JSON.stringify(mime)}`);
  const text = String(mediaBase64 ?? "").replace(/\s+/g, "");
  if (!text || !BASE64_RE.test(text)) throw invalid("xlsx_insert_image: media_base64 is not valid base64");
  if (Math.floor((text.length * 3) / 4) > IMAGE_MAX_BYTES + 2) throw invalid("xlsx_insert_image: image exceeds 20 MB");
  const bytes = Buffer.from(text, "base64");
  if (bytes.length > IMAGE_MAX_BYTES) throw invalid("xlsx_insert_image: image exceeds 20 MB");
  if (!MAGIC[type](bytes)) throw invalid(`xlsx_insert_image: content does not look like ${type}`);
  return { bytes, mime: type, ext };
}

function maxNumber(values) {
  return values.reduce((max, v) => (Number.isFinite(v) && v > max ? v : max), 0);
}

/** drawing 里下一个 cNvPr id（所有层级里最大的 + 1）。 */
export function nextCNvPrId(drawingXml) {
  const ids = [...String(drawingXml ?? "").matchAll(/<(?:\w+:)?cNvPr\b[^>]*>/g)].map((m) => Number(attr(m[0], "id")));
  return String(maxNumber(ids) + 1);
}

/** rels 里下一个 rId。 */
export function nextRelId(relsXml) {
  const ids = [...String(relsXml ?? "").matchAll(/\bId="rId(\d+)"/g)].map((m) => Number(m[1]));
  return `rId${maxNumber(ids) + 1}`;
}

/** 包里下一个媒体路径 xl/media/imageN.ext（N 取现有 imageN 的最大值 + 1，不管扩展名）。 */
export function nextMediaPath(existingPaths, ext) {
  const nums = [...existingPaths].map((p) => Number(/^xl\/media\/image(\d+)\.\w+$/.exec(p)?.[1]));
  return `xl/media/image${maxNumber(nums) + 1}.${ext}`;
}

/** 默认名字的序号：drawing 里已有多少张图片 + 1（名字本身的「图片」二字由调用方按 i18n 给）。 */
export function nextPictureOrdinal(drawingXml) {
  return listTopLevelAnchors(drawingXml).filter((a) => /<(?:\w+:)?pic\b/.test(a.xml)).length + 1;
}

/** 新图片的顶层锚点 XML。sizeEmu 写进 a:xfrm（Excel 打开时按锚点重算，这里给一致的初值）。 */
export function pictureAnchorXml({ anchor, cNvPrId, name, altText, relId, sizeEmu, prefix = "xdr:" }) {
  validateAnchor(anchor);
  const p = prefix;
  const size = sizeEmu ?? anchor.ext ?? { cx: 0, cy: 0 };
  const descr = altText ? ` descr="${escapeXmlAttr(altText)}"` : "";
  return (
    `${anchorOpenTag(anchor, p)}${anchorGeometryXml(anchor, p)}` +
    `<${p}pic><${p}nvPicPr><${p}cNvPr id="${cNvPrId}" name="${escapeXmlAttr(name)}"${descr}/>` +
    `<${p}cNvPicPr><a:picLocks noChangeAspect="1"/></${p}cNvPicPr></${p}nvPicPr>` +
    `<${p}blipFill><a:blip xmlns:r="${NS.R}" r:embed="${relId}"/><a:stretch><a:fillRect/></a:stretch></${p}blipFill>` +
    `<${p}spPr><a:xfrm><a:off x="0" y="0"/><a:ext cx="${size.cx}" cy="${size.cy}"/></a:xfrm>` +
    `<a:prstGeom prst="rect"><a:avLst/></a:prstGeom></${p}spPr></${p}pic>` +
    `<${p}clientData/></${p}${anchor.type}Anchor>`
  );
}

/** 工作表还没有 drawing 时新建的空 drawing 部件。 */
export function emptyDrawingXml() {
  return `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n<xdr:wsDr xmlns:xdr="${NS.XDR}" xmlns:a="${NS.A}"></xdr:wsDr>`;
}

/** 把锚点追加到 drawing 末尾（z 序最上）。根元素前缀照文件原样。 */
export function appendAnchor(drawingXml, anchorXml) {
  const close = /<\/((?:\w+:)?)wsDr>\s*$/.exec(drawingXml);
  if (!close) throw invalid("drawing part has no wsDr root");
  return `${drawingXml.slice(0, close.index)}${anchorXml}${drawingXml.slice(close.index)}`;
}

/** drawing 的前缀（xdr: 或空），新锚点照它写。 */
export function drawingPrefix(drawingXml) {
  return /<((?:\w+:)?)wsDr\b/.exec(drawingXml)?.[1] ?? "xdr:";
}

export function relationshipXml(id, type, target) {
  return `<Relationship Id="${id}" Type="${type}" Target="${escapeXmlAttr(target)}"/>`;
}

/** 往 rels 里加一条关系；rels 不存在时传空串，返回完整 rels。 */
export function addRelationship(relsXml, relXml) {
  const base =
    relsXml ||
    `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"></Relationships>`;
  return base.replace(/<\/Relationships>\s*$/, `${relXml}</Relationships>`);
}

/** [Content_Types].xml 缺这个扩展名的 Default 时补上。 */
export function ensureContentTypeDefault(ctXml, ext, mime) {
  const exists = [...ctXml.matchAll(/<Default\b[^>]*>/g)].some((m) => attr(m[0], "Extension").toLowerCase() === ext);
  if (exists) return ctXml;
  return ctXml.replace(/<Types\b[^>]*>/, (open) => `${open}<Default Extension="${ext}" ContentType="${mime}"/>`);
}

/** 新 drawing 部件的 Override。 */
export function ensureContentTypeOverride(ctXml, partName, contentType) {
  const name = `/${partName.replace(/^\//, "")}`;
  if (ctXml.includes(`PartName="${name}"`)) return ctXml;
  return ctXml.replace(/<\/Types>\s*$/, `<Override PartName="${name}" ContentType="${contentType}"/></Types>`);
}

/** 工作表里插入 <drawing r:id>（照 schema 顺序放在 legacyDrawing / tableParts / extLst 等之前）；已有就原样返回。 */
export function insertSheetDrawingRef(sheetXml, relId) {
  if (/<(?:\w+:)?drawing\b/.test(sheetXml)) return sheetXml;
  const p = /<((?:\w+:)?)worksheet\b/.exec(sheetXml)?.[1] ?? "";
  const tag = `<${p}drawing r:id="${relId}"/>`;
  const needsNs = !/xmlns:r=/.test(sheetXml.slice(0, sheetXml.indexOf(">") + 1));
  const ref = needsNs ? `<${p}drawing xmlns:r="${NS.R}" r:id="${relId}"/>` : tag;
  const next = AFTER_DRAWING.map((t) => new RegExp(`<${p}${t}\\b`).exec(sheetXml)).find(Boolean);
  const at = next ? next.index : sheetXml.lastIndexOf(`</${p}worksheet>`);
  if (at < 0) throw invalid("sheet part has no worksheet root");
  return `${sheetXml.slice(0, at)}${ref}${sheetXml.slice(at)}`;
}
