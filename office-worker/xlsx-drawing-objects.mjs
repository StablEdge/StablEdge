/**
 * drawing 部件 → XlsxSheetObject[]（设计附录 A.5，批 1 的读对象由批 4 补，11-20 维护者定）。纯函数，不碰会话。
 *
 * - 顶层对象按文件先后给 z（越后越靠上），id = `${drawing 路径}#${锚点里第一个 cNvPr 的 id}`，
 *   和 xlsx-object-edit.mjs 的 listTopLevelAnchors 同一口径，前端选中后发的移动 / 删除 op 能对上。
 * - 锚点保留 EMU 原值；组合的子对象一律给 absolute 锚点，pos / ext 是父组合子坐标系里的 a:xfrm 原值
 *   （polish/groupTransform.ts 按这个约定展开）。
 * - 认不出的东西不丢：EMF / WMF、外链图片、SmartArt、表单控件、墨迹等都给 kind=unsupported 占位。
 * - 单个对象解析出错只把它当 unsupported(other)，不影响同表其他对象。
 *
 * env = { drawingPath, rel(relId) → { path, external } | null, chartOf(chartPath) → XlsxObjectChart | null, theme }
 */

import { objectIdOf } from "./xlsx-object-edit.mjs";
import { childElements, firstChild, shapeInfo } from "./xlsx-drawing-shape.mjs";
import { attr, decodeXml } from "./xlsx-xml.mjs";

const ANCHOR_TAGS = Object.freeze({ twoCellAnchor: "twoCell", oneCellAnchor: "oneCell", absoluteAnchor: "absolute" });
const ANCHOR_TYPES = new Set(Object.values(ANCHOR_TAGS));
const OBJECT_KIND = Object.freeze({
  PICTURE: "picture",
  CHART: "chart",
  SHAPE: "shape",
  TEXTBOX: "textbox",
  GROUP: "group",
  UNSUPPORTED: "unsupported",
});
const UNSUPPORTED = Object.freeze({
  EMF: "emf",
  WMF: "wmf",
  SMART_ART: "smartArt",
  OLE: "ole",
  FORM_CONTROL: "formControl",
  EXTERNAL_IMAGE: "externalImage",
  OTHER: "other",
});
const VECTOR_MEDIA = Object.freeze({ emf: UNSUPPORTED.EMF, wmf: UNSUPPORTED.WMF });
const GRAPHIC_URI = Object.freeze({
  CHART: "http://schemas.openxmlformats.org/drawingml/2006/chart",
  CHART_EX: "http://schemas.microsoft.com/office/drawing/2014/chartex",
  DIAGRAM: "http://schemas.openxmlformats.org/drawingml/2006/diagram",
  OLE: "http://schemas.openxmlformats.org/presentationml/2006/ole",
});
/** chartEx（瀑布图、树状图等）画不了，给占位。 */
const CHART_EX_KIND = "chartEx";
const UNKNOWN_CHART_KIND = "unknown";
/** a:srcRect 的裁剪是千分之一百分比；a:xfrm 的 rot 是 1/60000 度。 */
const CROP_UNITS = 100000;
const ROT_UNITS_PER_DEG = 60000;
const NODE_NAMES = new Set(["pic", "sp", "cxnSp", "grpSp", "graphicFrame", "contentPart", "AlternateContent"]);
const TRUE_VALUES = new Set(["1", "true"]);

const num = (value) => {
  const n = Number(value);
  return Number.isFinite(n) ? n : 0;
};
const isTrue = (value) => TRUE_VALUES.has(value);

/** 行列在 Rust 端是 u32：坏文件里的负数、小数在这里夹成非负整数，免得反序列化失败连累整张表。 */
const index = (value) => Math.max(0, Math.trunc(value ?? 0));

function anchorPoint(el) {
  if (!el) return null;
  const parts = new Map(childElements(el.inner).map((child) => [child.name, num(child.inner.trim())]));
  return {
    col: index(parts.get("col")),
    colOffEmu: parts.get("colOff") ?? 0,
    row: index(parts.get("row")),
    rowOffEmu: parts.get("rowOff") ?? 0,
  };
}

/** 顶层锚点元素 → XlsxObjectAnchor。 */
export function parseAnchor(anchorEl) {
  const type = ANCHOR_TAGS[anchorEl.name];
  const parts = childElements(anchorEl.inner);
  const find = (name) => parts.find((el) => el.name === name) ?? null;
  const editAs = attr(anchorEl.tag, "editAs");
  const extEl = find("ext");
  const posEl = find("pos");
  return {
    type,
    editAs: type === ANCHOR_TAGS.twoCellAnchor && ANCHOR_TYPES.has(editAs) ? editAs : null,
    from: type === ANCHOR_TAGS.absoluteAnchor ? null : anchorPoint(find("from")),
    to: type === ANCHOR_TAGS.twoCellAnchor ? anchorPoint(find("to")) : null,
    ext: type === ANCHOR_TAGS.twoCellAnchor || !extEl ? null : { cx: num(attr(extEl.tag, "cx")), cy: num(attr(extEl.tag, "cy")) },
    pos: type === ANCHOR_TAGS.absoluteAnchor && posEl ? { x: num(attr(posEl.tag, "x")), y: num(attr(posEl.tag, "y")) } : null,
  };
}

function cNvPrOf(xml) {
  return xml.match(/<(?:\w+:)?cNvPr\b[^>]*>/)?.[0] ?? "";
}

/** 节点自己的 a:xfrm（sp / pic / cxnSp 在 spPr 里，grpSp 在 grpSpPr 里，graphicFrame 直接是 xdr:xfrm）。 */
function xfrmOf(node) {
  const parts = childElements(node.inner);
  const props = parts.find((el) => el.name === "spPr" || el.name === "grpSpPr");
  const xfrm = props ? firstChild(props.inner, "xfrm") : parts.find((el) => el.name === "xfrm");
  if (!xfrm) return null;
  const sub = new Map(childElements(xfrm.inner).map((el) => [el.name, el.tag]));
  const point = (name) => (sub.has(name) ? { x: num(attr(sub.get(name), "x")), y: num(attr(sub.get(name), "y")) } : null);
  const size = (name) => (sub.has(name) ? { cx: num(attr(sub.get(name), "cx")), cy: num(attr(sub.get(name), "cy")) } : null);
  return {
    rot: num(attr(xfrm.tag, "rot")) / ROT_UNITS_PER_DEG,
    flipH: isTrue(attr(xfrm.tag, "flipH")),
    flipV: isTrue(attr(xfrm.tag, "flipV")),
    off: point("off"),
    ext: size("ext"),
    chOff: point("chOff"),
    chExt: size("chExt"),
  };
}

/** 先按组合子对象给 absolute 锚点（父组合子坐标系里的 a:xfrm 原值）；顶层对象由 parseDrawingObjects 换成真锚点。 */
function baseObject(node, kind, drawingPath) {
  const cNvPr = cNvPrOf(node.xml);
  const xfrm = xfrmOf(node);
  const descr = decodeXml(attr(cNvPr, "descr"));
  return {
    id: objectIdOf(drawingPath, attr(cNvPr, "id")),
    kind,
    name: decodeXml(attr(cNvPr, "name")),
    altText: descr || null,
    anchor: { type: ANCHOR_TAGS.absoluteAnchor, editAs: null, from: null, to: null, ext: xfrm?.ext ?? null, pos: xfrm?.off ?? null },
    z: 0,
    hidden: isTrue(attr(cNvPr, "hidden")),
    rotationDeg: xfrm?.rot ?? 0,
    flipH: xfrm?.flipH ?? false,
    flipV: xfrm?.flipV ?? false,
  };
}

function unsupported(node, what, drawingPath) {
  const object = baseObject(node, OBJECT_KIND.UNSUPPORTED, drawingPath);
  return { ...object, unsupported: { what, label: object.name || what } };
}

function pictureOf(node, env) {
  const blip = node.xml.match(/<(?:\w+:)?blip\b[^>]*>/)?.[0] ?? "";
  const embed = attr(blip, "r:embed");
  const target = embed ? env.rel(embed) : null;
  if (!target || target.external) return unsupported(node, UNSUPPORTED.EXTERNAL_IMAGE, env.drawingPath);
  const ext = target.path.slice(target.path.lastIndexOf(".") + 1).toLowerCase();
  if (VECTOR_MEDIA[ext]) return unsupported(node, VECTOR_MEDIA[ext], env.drawingPath);
  const src = node.xml.match(/<(?:\w+:)?srcRect\b[^>]*>/)?.[0] ?? "";
  const crop = (side) => num(attr(src, side)) / CROP_UNITS;
  return {
    ...baseObject(node, OBJECT_KIND.PICTURE, env.drawingPath),
    picture: { mediaId: target.path, crop: { l: crop("l"), t: crop("t"), r: crop("r"), b: crop("b") } },
  };
}

function graphicFrameOf(node, env) {
  const data = node.xml.match(/<(?:\w+:)?graphicData\b[^>]*>/)?.[0] ?? "";
  const uri = attr(data, "uri");
  if (uri === GRAPHIC_URI.CHART || uri === GRAPHIC_URI.CHART_EX) {
    const chartRef = node.xml.match(/<(?:\w+:)?chart\b[^>]*>/)?.[0] ?? "";
    const target = uri === GRAPHIC_URI.CHART ? env.rel(attr(chartRef, "r:id")) : null;
    const chart = target && !target.external ? env.chartOf(target.path) : null;
    const kindName = uri === GRAPHIC_URI.CHART_EX ? CHART_EX_KIND : UNKNOWN_CHART_KIND;
    return {
      ...baseObject(node, OBJECT_KIND.CHART, env.drawingPath),
      chart: chart ?? { unsupportedKind: kindName, title: null },
    };
  }
  if (uri === GRAPHIC_URI.DIAGRAM) return unsupported(node, UNSUPPORTED.SMART_ART, env.drawingPath);
  if (uri === GRAPHIC_URI.OLE) return unsupported(node, UNSUPPORTED.OLE, env.drawingPath);
  return unsupported(node, UNSUPPORTED.OTHER, env.drawingPath);
}

function groupOf(node, env) {
  const xfrm = xfrmOf(node);
  const children = childElements(node.inner)
    .filter((el) => NODE_NAMES.has(el.name))
    .map((el) => parseNode(el, env))
    .filter(Boolean)
    .map((child, index) => ({ ...child, z: index }));
  return {
    ...baseObject(node, OBJECT_KIND.GROUP, env.drawingPath),
    children,
    group: {
      chOff: xfrm?.chOff ?? xfrm?.off ?? { x: 0, y: 0 },
      chExt: xfrm?.chExt ?? xfrm?.ext ?? { cx: 0, cy: 0 },
    },
  };
}

/** mc:AlternateContent：表单控件（a14 compatExt）给占位；其余优先 Choice，没有再用 Fallback。 */
function alternateOf(node, env) {
  const branches = childElements(node.inner);
  const choice = branches.find((el) => el.name === "Choice");
  const fallback = branches.find((el) => el.name === "Fallback");
  const pick = (branch) => (branch ? childElements(branch.inner).find((el) => NODE_NAMES.has(el.name)) : null);
  const inner = pick(choice) ?? pick(fallback);
  if (!inner) return null;
  if (/<(?:\w+:)?compatExt\b/.test(node.xml)) return unsupported(inner, UNSUPPORTED.FORM_CONTROL, env.drawingPath);
  return parseNode(inner, env);
}

/** 一个节点（pic / sp / cxnSp / grpSp / graphicFrame / …）→ 对象（anchor 由调用方补）；不是对象返回 null。 */
function parseNode(node, env) {
  try {
    switch (node.name) {
      case "pic":
        return pictureOf(node, env);
      case "sp": {
        const textbox = isTrue(attr(node.xml.match(/<(?:\w+:)?cNvSpPr\b[^>]*>/)?.[0] ?? "", "txBox"));
        const kind = textbox ? OBJECT_KIND.TEXTBOX : OBJECT_KIND.SHAPE;
        return { ...baseObject(node, kind, env.drawingPath), shape: shapeInfo(node, env.theme) };
      }
      case "cxnSp":
        return { ...baseObject(node, OBJECT_KIND.SHAPE, env.drawingPath), shape: shapeInfo(node, env.theme) };
      case "grpSp":
        return groupOf(node, env);
      case "graphicFrame":
        return graphicFrameOf(node, env);
      case "AlternateContent":
        return alternateOf(node, env);
      case "contentPart":
        return unsupported(node, UNSUPPORTED.OTHER, env.drawingPath);
      default:
        return null;
    }
  } catch {
    return unsupported(node, UNSUPPORTED.OTHER, env.drawingPath);
  }
}

/** drawing XML → 顶层对象列表（按 z 升序）。没有锚点或没有 cNvPr id 的跳过。 */
export function parseDrawingObjects(drawingXml, env) {
  const root = childElements(drawingXml).find((el) => el.name === "wsDr");
  if (!root) return [];
  const objects = [];
  for (const anchorEl of childElements(root.inner)) {
    if (!ANCHOR_TAGS[anchorEl.name]) continue;
    const cNvPrId = attr(cNvPrOf(anchorEl.xml), "id");
    const node = childElements(anchorEl.inner).find((el) => NODE_NAMES.has(el.name));
    if (!node || !/^\d+$/.test(cNvPrId)) continue;
    const object = parseNode(node, env);
    if (!object) continue;
    objects.push({
      ...object,
      id: objectIdOf(env.drawingPath, cNvPrId),
      anchor: parseAnchor(anchorEl),
      z: objects.length,
    });
  }
  return objects;
}
