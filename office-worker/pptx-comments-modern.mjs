/**
 * 新版批注（MS-PPTX p188）写入：ppt/authors.xml + 每页 ppt/comments/modernComment_*.xml，
 * 幻灯片 p:extLst 里登记 p188:commentRel。回复嵌在根批注的 p188:replyLst 里，已解决写 status。
 * 新批注只锚在幻灯片上（pc:sldMkLst），pos 是相对幻灯片左上角的 EMU。
 */
import { elementChildren } from "./docx-dom.mjs";
import {
  CONTENT_TYPE,
  MODERN_COMMENT_REL_EXT_URI,
  MODERN_PROVIDER_NONE,
  MODERN_STATUS_RESOLVED,
  MODERN_UNKNOWN_CREATION_ID,
  NS,
  PART,
  PPTX_COMMENT_FORMAT,
  REL_TYPE,
  SLIDE_CREATION_ID_RE,
  XML_DECL,
} from "./pptx-comments-constants.mjs";
import { child, children, initialsOf, newGuid, setBodyText } from "./pptx-comments-dom.mjs";
import { commentNotFound } from "./pptx-comments-errors.mjs";
import { authorsPartPath, slideCommentParts } from "./pptx-comments-read.mjs";
import { addOverride, createPart, dropPart, nextPartName, partRelations } from "./pptx-package.mjs";

const ROOT_NS = `xmlns:a="${NS.A}" xmlns:r="${NS.R}" xmlns:p188="${NS.P188}"`;
const EMPTY_AUTHORS = `${XML_DECL}<p188:authorLst ${ROOT_NS}></p188:authorLst>`;
const EMPTY_COMMENTS = `${XML_DECL}<p188:cmLst ${ROOT_NS}></p188:cmLst>`;
const SLD_ID_RE = /<p:sldId\b[^>]*>/g;
const ATTR_RE = (name) => new RegExp(`\\s${name}="([^"]*)"`);
const SLIDE_CLOSE = "</p:sld>";
const EXT_LIST_CLOSE = "</p:extLst>";
const COMMENT_REL_EXT_RE = new RegExp(
  `<p:ext\\s+uri="${MODERN_COMMENT_REL_EXT_URI.replace(/[{}]/g, "\\$&")}"[^>]*>[\\s\\S]*?</p:ext>`,
);
const EMPTY_EXT_LIST_RE = /<p:extLst>\s*<\/p:extLst>/;

async function authorsDoc(session) {
  const path = await authorsPartPath(session, PPTX_COMMENT_FORMAT.MODERN);
  if (path && (await session.exists(path))) return { path, doc: await session.dom(path) };
  const part = path ?? PART.MODERN_AUTHORS;
  if (path) {
    session.write(part, EMPTY_AUTHORS);
    await addOverride(session, part, CONTENT_TYPE.MODERN_AUTHORS);
  } else {
    await createPart(session, {
      source: PART.PRESENTATION,
      part,
      type: REL_TYPE.MODERN_AUTHORS,
      contentType: CONTENT_TYPE.MODERN_AUTHORS,
      xml: EMPTY_AUTHORS,
    });
  }
  return { path: part, doc: await session.dom(part) };
}

async function ensureAuthorId(session, name) {
  const { path, doc } = await authorsDoc(session);
  const found = children(doc.documentElement, NS.P188, "author").find((el) => el.getAttribute("name") === name);
  if (found) return found.getAttribute("id");
  const el = doc.createElementNS(NS.P188, "p188:author");
  const id = newGuid();
  el.setAttribute("id", id);
  el.setAttribute("name", name);
  el.setAttribute("initials", initialsOf(name));
  el.setAttribute("userId", name);
  el.setAttribute("providerId", MODERN_PROVIDER_NONE);
  doc.documentElement.appendChild(el);
  session.touch(path);
  return id;
}

/** 幻灯片在 presentation.xml 里的 p:sldId@id（找不到返回空串）。 */
async function slideNumericId(session, slidePart) {
  const rels = await partRelations(session, PART.PRESENTATION);
  const relId = rels.find((rel) => rel.type === REL_TYPE.SLIDE && rel.path === slidePart)?.id;
  const xml = (await session.read(PART.PRESENTATION)) ?? "";
  for (const m of xml.matchAll(SLD_ID_RE)) {
    if (m[0].match(ATTR_RE("r:id"))?.[1] === relId) return m[0].match(ATTR_RE("id"))?.[1] ?? "";
  }
  return "";
}

/** 幻灯片 p:extLst 里登记（或改指）p188:commentRel。 */
export function withCommentRel(slideXml, relId) {
  const ext = `<p:ext uri="${MODERN_COMMENT_REL_EXT_URI}"><p188:commentRel xmlns:p188="${NS.P188}" r:id="${relId}"/></p:ext>`;
  if (COMMENT_REL_EXT_RE.test(slideXml)) return slideXml.replace(COMMENT_REL_EXT_RE, ext);
  const close = slideXml.lastIndexOf(SLIDE_CLOSE);
  const before = slideXml.slice(0, close).trimEnd();
  if (before.endsWith(EXT_LIST_CLOSE)) {
    const at = before.length - EXT_LIST_CLOSE.length;
    return `${before.slice(0, at)}${ext}${slideXml.slice(at)}`;
  }
  return `${slideXml.slice(0, close)}<p:extLst>${ext}</p:extLst>${slideXml.slice(close)}`;
}

export function withoutCommentRel(slideXml) {
  return slideXml.replace(COMMENT_REL_EXT_RE, "").replace(EMPTY_EXT_LIST_RE, "");
}

async function commentsDoc(session, slidePart, create) {
  const parts = await slideCommentParts(session, slidePart);
  if (parts.modern && (await session.exists(parts.modern))) return { path: parts.modern, doc: await session.dom(parts.modern) };
  if (!create) return null;
  const sldId = await slideNumericId(session, slidePart);
  const part = nextPartName(session.names(), PART.COMMENTS_DIR, PART.MODERN_COMMENT_PREFIX, `${sldId}_`);
  const relId = await createPart(session, {
    source: slidePart,
    part,
    type: REL_TYPE.MODERN_COMMENTS,
    contentType: CONTENT_TYPE.MODERN_COMMENTS,
    xml: EMPTY_COMMENTS,
  });
  session.write(slidePart, withCommentRel((await session.read(slidePart)) ?? "", relId));
  return { path: part, doc: await session.dom(part) };
}

function createBody(doc, text) {
  const body = doc.createElementNS(NS.P188, "p188:txBody");
  body.appendChild(doc.createElementNS(NS.A, "a:bodyPr"));
  body.appendChild(doc.createElementNS(NS.A, "a:lstStyle"));
  setBodyText(doc, body, text);
  return body;
}

function stamp(el, authorId, date) {
  el.setAttribute("id", newGuid());
  el.setAttribute("authorId", authorId);
  el.setAttribute("created", date);
  return el.getAttribute("id");
}

async function slideAnchor(doc, session, slidePart) {
  const list = doc.createElementNS(NS.PC, "pc:sldMkLst");
  list.appendChild(doc.createElementNS(NS.PC, "pc:docMk"));
  const mk = doc.createElementNS(NS.PC, "pc:sldMk");
  const slideXml = (await session.read(slidePart)) ?? "";
  mk.setAttribute("cId", slideXml.match(SLIDE_CREATION_ID_RE)?.[1] ?? MODERN_UNKNOWN_CREATION_ID);
  mk.setAttribute("sldId", await slideNumericId(session, slidePart));
  list.appendChild(mk);
  return list;
}

/** 按 id 找根批注或回复：{ cm（所在根批注）, el（命中的元素）}。 */
function locate(doc, commentId) {
  for (const cm of children(doc.documentElement, NS.P188, "cm")) {
    if (cm.getAttribute("id") === commentId) return { cm, el: cm };
    const reply = children(child(cm, NS.P188, "replyLst"), NS.P188, "reply").find((r) => r.getAttribute("id") === commentId);
    if (reply) return { cm, el: reply };
  }
  return null;
}

async function requireComment(session, slidePart, commentId) {
  const target = await commentsDoc(session, slidePart, false);
  const hit = target ? locate(target.doc, commentId) : null;
  if (!hit) throw commentNotFound(commentId);
  return { ...target, ...hit };
}

export const modernWriter = {
  format: PPTX_COMMENT_FORMAT.MODERN,

  async has(session, slidePart, commentId) {
    const target = await commentsDoc(session, slidePart, false);
    return Boolean(target && locate(target.doc, commentId));
  },

  async add(session, slidePart, { author, date, text, pos }) {
    const authorId = await ensureAuthorId(session, author);
    const { path, doc } = await commentsDoc(session, slidePart, true);
    const cm = doc.createElementNS(NS.P188, "p188:cm");
    const id = stamp(cm, authorId, date);
    cm.appendChild(await slideAnchor(doc, session, slidePart));
    const posEl = doc.createElementNS(NS.P188, "p188:pos");
    posEl.setAttribute("x", String(Math.round(Number(pos.x || 0))));
    posEl.setAttribute("y", String(Math.round(Number(pos.y || 0))));
    cm.appendChild(posEl);
    cm.appendChild(createBody(doc, text));
    doc.documentElement.appendChild(cm);
    session.touch(path);
    return id;
  },

  async reply(session, slidePart, { author, date, text, parentId }) {
    const { path, doc, cm } = await requireComment(session, slidePart, parentId);
    const authorId = await ensureAuthorId(session, author);
    let list = child(cm, NS.P188, "replyLst");
    if (!list) {
      list = doc.createElementNS(NS.P188, "p188:replyLst");
      cm.insertBefore(list, child(cm, NS.P188, "txBody") ?? child(cm, NS.P188, "extLst"));
    }
    const reply = doc.createElementNS(NS.P188, "p188:reply");
    const id = stamp(reply, authorId, date);
    reply.appendChild(createBody(doc, text));
    list.appendChild(reply);
    session.touch(path);
    return id;
  },

  async update(session, slidePart, { commentId, text }) {
    const { path, doc, el } = await requireComment(session, slidePart, commentId);
    const body = child(el, NS.P188, "txBody");
    if (body) setBodyText(doc, body, text);
    else el.insertBefore(createBody(doc, text), child(el, NS.P188, "extLst"));
    session.touch(path);
  },

  async setDone(session, slidePart, { commentId, done }) {
    const { path, cm } = await requireComment(session, slidePart, commentId);
    if (done) cm.setAttribute("status", MODERN_STATUS_RESOLVED);
    else cm.removeAttribute("status");
    session.touch(path);
  },

  /** 删根批注（回复随之删掉）或单条回复；删空后部件、关系、内容类型、幻灯片登记一起去掉。 */
  async remove(session, slidePart, commentId) {
    const { path, doc, cm, el } = await requireComment(session, slidePart, commentId);
    const parent = el.parentNode;
    parent.removeChild(el);
    if (el !== cm && elementChildren(parent).length === 0) cm.removeChild(parent);
    if (children(doc.documentElement, NS.P188, "cm").length === 0) {
      await dropPart(session, { source: slidePart, part: path });
      session.write(slidePart, withoutCommentRel((await session.read(slidePart)) ?? ""));
      return;
    }
    session.touch(path);
  },
};
