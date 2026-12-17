/**
 * 读 PPT 批注（两种格式）→ 扁平列表，回复带 parent_id。inspect 与写入前的定位共用。
 *
 * comment_id 口径（与前端 pptx/comments/pptxCommentsParse.ts 一致）：
 *   经典 `<authorId>-<idx>`（p:cm@authorId / @idx，在整份文件里唯一）
 *   新版 p188:cm@id / p188:reply@id 原样（GUID）
 * 坐标一律换算成相对幻灯片左上角的 EMU；新版批注锚在对象上时加上对象左上角。
 */
import { elementChildren, isElement } from "./docx-dom.mjs";
import {
  EMU_PER_LEGACY_POS_UNIT,
  LEGACY_THREADING_EXT_URI,
  MODERN_ANCHOR_LISTS,
  MODERN_RESOLVED_STATUSES,
  NON_OBJECT_MONIKERS,
  NS,
  PART,
  PPTX_COMMENT_FORMAT,
  REL_TYPE,
} from "./pptx-comments-constants.mjs";
import { bodyText, child, children, shapeOffsetEmu } from "./pptx-comments-dom.mjs";
import { relatedPath } from "./pptx-package.mjs";

export function legacyCommentId(authorId, idx) {
  return `${authorId}-${idx}`;
}

/** 幻灯片指向的批注部件：{ legacy, modern }（zip 内路径或 null）。 */
export async function slideCommentParts(session, slidePart) {
  return {
    legacy: await relatedPath(session, slidePart, REL_TYPE.LEGACY_COMMENTS),
    modern: await relatedPath(session, slidePart, REL_TYPE.MODERN_COMMENTS),
  };
}

export async function authorsPartPath(session, format) {
  const legacy = format === PPTX_COMMENT_FORMAT.LEGACY;
  const type = legacy ? REL_TYPE.LEGACY_AUTHORS : REL_TYPE.MODERN_AUTHORS;
  return (await relatedPath(session, PART.PRESENTATION, type)) ?? null;
}

/** 只读路径：部件不良构时当作没有（inspect 不能因为批注部件坏了就整个失败）。 */
async function tolerantDom(session, path) {
  if (!path) return null;
  try {
    return await session.dom(path);
  } catch {
    return null;
  }
}

async function readAuthors(session, format) {
  const path = await authorsPartPath(session, format);
  const doc = await tolerantDom(session, path);
  const out = new Map();
  if (!doc) return out;
  const ns = format === PPTX_COMMENT_FORMAT.LEGACY ? NS.P : NS.P188;
  const local = format === PPTX_COMMENT_FORMAT.LEGACY ? "cmAuthor" : "author";
  for (const el of children(doc.documentElement, ns, local)) {
    out.set(el.getAttribute("id"), { name: el.getAttribute("name") ?? "", initials: el.getAttribute("initials") ?? "" });
  }
  return out;
}

function numberAttr(el, name) {
  const value = Number(el?.getAttribute(name));
  return Number.isFinite(value) ? value : 0;
}

/** 经典批注回复指向的根批注 id（没有 threadingInfo 时 null）。 */
export function legacyParentId(cm) {
  const extLst = child(cm, NS.P, "extLst");
  for (const ext of children(extLst, NS.P, "ext")) {
    if (ext.getAttribute("uri") !== LEGACY_THREADING_EXT_URI) continue;
    const parent = child(child(ext, NS.P15, "threadingInfo"), NS.P15, "parentCm");
    if (parent) return legacyCommentId(parent.getAttribute("authorId"), parent.getAttribute("idx"));
  }
  return null;
}

function legacyEntries(doc, authors) {
  return children(doc.documentElement, NS.P, "cm").map((cm) => {
    const authorId = cm.getAttribute("authorId");
    const author = authors.get(authorId) ?? { name: "", initials: "" };
    const pos = child(cm, NS.P, "pos");
    return {
      comment_id: legacyCommentId(authorId, cm.getAttribute("idx")),
      parent_id: legacyParentId(cm),
      format: PPTX_COMMENT_FORMAT.LEGACY,
      author: author.name,
      initials: author.initials,
      date: cm.getAttribute("dt") || null,
      text: child(cm, NS.P, "text")?.textContent ?? "",
      resolved: false,
      x_emu: Math.round(numberAttr(pos, "x") * EMU_PER_LEGACY_POS_UNIT),
      y_emu: Math.round(numberAttr(pos, "y") * EMU_PER_LEGACY_POS_UNIT),
      anchor_shape_id: null,
    };
  });
}

/** 新版批注锚定的对象 id：锚点 moniker 列表里最后一个对象级 moniker 的 @id。 */
export function modernAnchorShapeId(cm) {
  for (const el of elementChildren(cm)) {
    if (!MODERN_ANCHOR_LISTS.includes(el.localName)) continue;
    const objects = elementChildren(el).filter(
      (m) => isElement(m) && !NON_OBJECT_MONIKERS.includes(m.localName) && m.getAttribute("id"),
    );
    return objects.length ? objects[objects.length - 1].getAttribute("id") : null;
  }
  return null;
}

function modernEntry(el, authors, { parentId, resolved, x, y, anchor }) {
  const author = authors.get(el.getAttribute("authorId")) ?? { name: "", initials: "" };
  return {
    comment_id: el.getAttribute("id"),
    parent_id: parentId,
    format: PPTX_COMMENT_FORMAT.MODERN,
    author: author.name,
    initials: author.initials,
    date: el.getAttribute("created") || null,
    text: bodyText(child(el, NS.P188, "txBody")),
    resolved,
    x_emu: x,
    y_emu: y,
    anchor_shape_id: anchor,
  };
}

export function isModernResolved(cm) {
  return MODERN_RESOLVED_STATUSES.includes(cm.getAttribute("status") ?? "");
}

function modernEntries(doc, authors, slideXml) {
  const out = [];
  for (const cm of children(doc.documentElement, NS.P188, "cm")) {
    const anchor = modernAnchorShapeId(cm);
    const origin = (anchor && shapeOffsetEmu(slideXml, anchor)) ?? { x: 0, y: 0 };
    const pos = child(cm, NS.P188, "pos");
    const at = { x: origin.x + numberAttr(pos, "x"), y: origin.y + numberAttr(pos, "y") };
    const resolved = isModernResolved(cm);
    out.push(modernEntry(cm, authors, { parentId: null, resolved, ...at, anchor }));
    for (const reply of children(child(cm, NS.P188, "replyLst"), NS.P188, "reply")) {
      out.push(modernEntry(reply, authors, { parentId: cm.getAttribute("id"), resolved, ...at, anchor }));
    }
  }
  return out;
}

function overallFormat(hasLegacy, hasModern) {
  if (hasLegacy && hasModern) return PPTX_COMMENT_FORMAT.MIXED;
  if (hasModern) return PPTX_COMMENT_FORMAT.MODERN;
  return hasLegacy ? PPTX_COMMENT_FORMAT.LEGACY : PPTX_COMMENT_FORMAT.NONE;
}

/** 包里已有批注的格式（看每页有没有对应部件且非空）。 */
export async function presentFormat(session, slideParts) {
  let hasLegacy = false;
  let hasModern = false;
  for (const part of slideParts) {
    const parts = await slideCommentParts(session, part);
    if (parts.legacy && (await session.exists(parts.legacy))) hasLegacy = true;
    if (parts.modern && (await session.exists(parts.modern))) hasModern = true;
  }
  return overallFormat(hasLegacy, hasModern);
}

/** 全部幻灯片的批注：{ format, slides: [[entry…] 按 slide_index] }。 */
export async function readPptxComments(session, slideParts) {
  const legacyAuthors = await readAuthors(session, PPTX_COMMENT_FORMAT.LEGACY);
  const modernAuthors = await readAuthors(session, PPTX_COMMENT_FORMAT.MODERN);
  const slides = [];
  let hasLegacy = false;
  let hasModern = false;
  for (const part of slideParts) {
    const parts = await slideCommentParts(session, part);
    const entries = [];
    const legacyDoc = await tolerantDom(session, parts.legacy);
    if (legacyDoc) entries.push(...legacyEntries(legacyDoc, legacyAuthors));
    const modernDoc = await tolerantDom(session, parts.modern);
    if (modernDoc) entries.push(...modernEntries(modernDoc, modernAuthors, (await session.read(part)) ?? ""));
    hasLegacy ||= Boolean(legacyDoc);
    hasModern ||= Boolean(modernDoc);
    slides.push(entries);
  }
  return { format: overallFormat(hasLegacy, hasModern), slides };
}

