/**
 * 批注部件路径（按 word/_rels/document.xml.rels 解析，不写死）与写入时补齐关系 / 内容类型。
 * 读路径（inspect）只用 reviewPartPaths（正则，不依赖 xmldom）；没有对应关系时退回 Word 的默认路径，
 * 与改动前写死的路径一致。
 */
import { CONTENT_TYPES, DOCUMENT_RELS } from "./docx-constants.mjs";
import { attr } from "./docx-xml.mjs";
import { elementChildren, parseXml } from "./docx-dom.mjs";

const RELS_NS = "http://schemas.openxmlformats.org/package/2006/relationships";
const CT_NS = "http://schemas.openxmlformats.org/package/2006/content-types";
const XML_DECL = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n';
const WORD_ML = "application/vnd.openxmlformats-officedocument.wordprocessingml";

/** 批注相关部件：关系类型、默认路径、内容类型、根元素（新建部件用）。 */
export const REVIEW_PARTS = Object.freeze({
  comments: {
    type: "http://schemas.openxmlformats.org/officeDocument/2006/relationships/comments",
    path: "word/comments.xml",
    contentType: `${WORD_ML}.comments+xml`,
    root: "w:comments",
  },
  commentsExtended: {
    type: "http://schemas.microsoft.com/office/2011/relationships/commentsExtended",
    path: "word/commentsExtended.xml",
    contentType: `${WORD_ML}.commentsExtended+xml`,
    root: "w15:commentsEx",
  },
  commentsIds: {
    type: "http://schemas.microsoft.com/office/2016/09/relationships/commentsIds",
    path: "word/commentsIds.xml",
    contentType: `${WORD_ML}.commentsIds+xml`,
    root: "w16cid:commentsIds",
  },
  people: {
    type: "http://schemas.microsoft.com/office/2011/relationships/people",
    path: "word/people.xml",
    contentType: `${WORD_ML}.people+xml`,
    root: "w15:people",
  },
  commentsExtensible: {
    type: "http://schemas.microsoft.com/office/2018/08/relationships/commentsExtensible",
    path: "word/commentsExtensible.xml",
    contentType: `${WORD_ML}.commentsExtensible+xml`,
    root: "w16cex:commentsExtensible",
  },
});

const ROOT_NAMESPACES = [
  'xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"',
  'xmlns:w14="http://schemas.microsoft.com/office/word/2010/wordml"',
  'xmlns:w15="http://schemas.microsoft.com/office/word/2012/wordml"',
  'xmlns:w16cid="http://schemas.microsoft.com/office/word/2016/wordml/cid"',
  'xmlns:w16cex="http://schemas.microsoft.com/office/word/2018/wordml/cex"',
  'xmlns:mc="http://schemas.openxmlformats.org/markup-compatibility/2006"',
  'mc:Ignorable="w14 w15 w16cid w16cex"',
].join(" ");

/** document.xml.rels 里的 Target（相对 word/，或以 / 开头的包内绝对路径）→ zip 内路径。 */
export function resolveRelTarget(target) {
  const raw = String(target ?? "");
  const segments = raw.startsWith("/") ? [] : ["word"];
  for (const part of raw.replace(/^\/+/, "").split("/")) {
    if (part === "..") segments.pop();
    else if (part && part !== ".") segments.push(part);
  }
  return segments.join("/");
}

/** { comments, commentsExtended, commentsIds, people, commentsExtensible } → zip 内路径。 */
export function reviewPartPaths(relsXml) {
  const byType = new Map();
  for (const m of String(relsXml ?? "").matchAll(/<Relationship\b[^>]*>/g)) {
    const mode = attr(m[0], "TargetMode");
    if (mode === "External" || byType.has(attr(m[0], "Type"))) continue;
    byType.set(attr(m[0], "Type"), resolveRelTarget(attr(m[0], "Target")));
  }
  const out = {};
  for (const [name, spec] of Object.entries(REVIEW_PARTS)) out[name] = byType.get(spec.type) ?? spec.path;
  return out;
}

/** 新建空部件的完整 XML。 */
export function emptyReviewPart(name) {
  const root = REVIEW_PARTS[name].root;
  return `${XML_DECL}<${root} ${ROOT_NAMESPACES}></${root}>`;
}

function relsDoc(xml) {
  return parseXml(xml || `${XML_DECL}<Relationships xmlns="${RELS_NS}"></Relationships>`, DOCUMENT_RELS);
}

function contentTypesDoc(xml) {
  const fallback = `${XML_DECL}<Types xmlns="${CT_NS}"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/word/document.xml" ContentType="${WORD_ML}.document.main+xml"/></Types>`;
  return parseXml(xml || fallback, CONTENT_TYPES);
}

/**
 * 给批注部件补关系与内容类型 Override。files：{ rels, contentTypes }（字符串，可为空），或上次返回的
 * { relsDoc, contentTypesDoc }；返回 { relsDoc, contentTypesDoc, changed }（调用方在 changed 时序列化写回）。
 * 已有的条目不重复添加。
 */
export function registerPart(files, name, path) {
  const spec = REVIEW_PARTS[name];
  const rels = files.relsDoc ?? relsDoc(files.rels);
  let changed = Boolean(files.changed);
  const relNodes = elementChildren(rels.documentElement);
  if (!relNodes.some((el) => el.getAttribute("Type") === spec.type)) {
    const used = new Set(relNodes.map((el) => el.getAttribute("Id")));
    let n = relNodes.length + 1;
    while (used.has(`rId${n}`)) n += 1;
    const rel = rels.createElementNS(RELS_NS, "Relationship");
    rel.setAttribute("Id", `rId${n}`);
    rel.setAttribute("Type", spec.type);
    rel.setAttribute("Target", path.replace(/^word\//, ""));
    rels.documentElement.appendChild(rel);
    changed = true;
  }
  const types = files.contentTypesDoc ?? contentTypesDoc(files.contentTypes);
  const partName = `/${path}`;
  const overrides = elementChildren(types.documentElement).filter((el) => el.localName === "Override");
  if (!overrides.some((el) => el.getAttribute("PartName").toLowerCase() === partName.toLowerCase())) {
    const override = types.createElementNS(CT_NS, "Override");
    override.setAttribute("PartName", partName);
    override.setAttribute("ContentType", spec.contentType);
    types.documentElement.appendChild(override);
    changed = true;
  }
  return { relsDoc: rels, contentTypesDoc: types, changed };
}
