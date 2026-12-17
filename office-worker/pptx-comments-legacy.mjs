/**
 * 经典批注（ECMA-376）写入：ppt/commentAuthors.xml + 每页 ppt/comments/commentN.xml。
 * 回复是单独一条 p:cm，带 p15:threadingInfo/p15:parentCm 指向根批注；格式里没有「已解决」。
 */
import {
  CONTENT_TYPE,
  EMU_PER_LEGACY_POS_UNIT,
  LEGACY_AUTHOR_COLOR_COUNT,
  LEGACY_FIRST_AUTHOR_ID,
  LEGACY_FIRST_INDEX,
  LEGACY_THREADING_EXT_URI,
  NS,
  PART,
  PPTX_COMMENT_FORMAT,
  REL_TYPE,
  XML_DECL,
} from "./pptx-comments-constants.mjs";
import { child, children, initialsOf } from "./pptx-comments-dom.mjs";
import { authorsPartPath, legacyCommentId, legacyParentId, slideCommentParts } from "./pptx-comments-read.mjs";
import { addOverride, createPart, dropPart, nextPartName } from "./pptx-package.mjs";
import { commentNotFound } from "./pptx-comments-errors.mjs";

const ROOT_NS = `xmlns:a="${NS.A}" xmlns:r="${NS.R}" xmlns:p="${NS.P}"`;
const EMPTY_AUTHORS = `${XML_DECL}<p:cmAuthorLst ${ROOT_NS}></p:cmAuthorLst>`;
const EMPTY_COMMENTS = `${XML_DECL}<p:cmLst ${ROOT_NS}></p:cmLst>`;

async function authorsDoc(session) {
  const path = await authorsPartPath(session, PPTX_COMMENT_FORMAT.LEGACY);
  if (path && (await session.exists(path))) return { path, doc: await session.dom(path) };
  const part = path ?? PART.LEGACY_AUTHORS;
  if (path) {
    session.write(part, EMPTY_AUTHORS);
    await addOverride(session, part, CONTENT_TYPE.LEGACY_AUTHORS);
  } else {
    await createPart(session, {
      source: PART.PRESENTATION,
      part,
      type: REL_TYPE.LEGACY_AUTHORS,
      contentType: CONTENT_TYPE.LEGACY_AUTHORS,
      xml: EMPTY_AUTHORS,
    });
  }
  return { path: part, doc: await session.dom(part) };
}

/** 按名字找作者，没有就新加（id = 现有最大值 + 1）；返回 p:cmAuthor 元素。 */
function ensureAuthor(doc, name) {
  const list = children(doc.documentElement, NS.P, "cmAuthor");
  const found = list.find((el) => el.getAttribute("name") === name);
  if (found) return found;
  const maxId = list.reduce((max, el) => Math.max(max, Number(el.getAttribute("id")) || 0), LEGACY_FIRST_AUTHOR_ID - 1);
  const el = doc.createElementNS(NS.P, "p:cmAuthor");
  el.setAttribute("id", String(maxId + 1));
  el.setAttribute("name", name);
  el.setAttribute("initials", initialsOf(name));
  el.setAttribute("lastIdx", String(LEGACY_FIRST_INDEX - 1));
  el.setAttribute("clrIdx", String(list.length % LEGACY_AUTHOR_COLOR_COUNT));
  doc.documentElement.appendChild(el);
  return el;
}

async function commentsDoc(session, slidePart, create) {
  const parts = await slideCommentParts(session, slidePart);
  if (parts.legacy && (await session.exists(parts.legacy))) return { path: parts.legacy, doc: await session.dom(parts.legacy) };
  if (!create) return null;
  const part = nextPartName(session.names(), PART.COMMENTS_DIR, PART.LEGACY_COMMENT_PREFIX);
  await createPart(session, {
    source: slidePart,
    part,
    type: REL_TYPE.LEGACY_COMMENTS,
    contentType: CONTENT_TYPE.LEGACY_COMMENTS,
    xml: EMPTY_COMMENTS,
  });
  return { path: part, doc: await session.dom(part) };
}

function legacyIdOf(cm) {
  return legacyCommentId(cm.getAttribute("authorId"), cm.getAttribute("idx"));
}

function findComment(doc, commentId) {
  return children(doc.documentElement, NS.P, "cm").find((cm) => legacyIdOf(cm) === commentId) ?? null;
}

function toLegacyUnits(emu) {
  return String(Math.round(Number(emu || 0) / EMU_PER_LEGACY_POS_UNIT));
}

function threadingExt(doc, root) {
  const extLst = doc.createElementNS(NS.P, "p:extLst");
  const ext = doc.createElementNS(NS.P, "p:ext");
  ext.setAttribute("uri", LEGACY_THREADING_EXT_URI);
  const info = doc.createElementNS(NS.P15, "p15:threadingInfo");
  info.setAttribute("timeZoneBias", String(new Date().getTimezoneOffset()));
  const parent = doc.createElementNS(NS.P15, "p15:parentCm");
  parent.setAttribute("authorId", root.getAttribute("authorId"));
  parent.setAttribute("idx", root.getAttribute("idx"));
  info.appendChild(parent);
  ext.appendChild(info);
  extLst.appendChild(ext);
  return extLst;
}

/** 追加一条 p:cm；返回新批注 id。pos 为 { x, y }（EMU，相对幻灯片）。 */
async function appendComment(session, slidePart, { author, date, text, pos, root }) {
  const authors = await authorsDoc(session);
  const authorEl = ensureAuthor(authors.doc, author);
  const idx = Number(authorEl.getAttribute("lastIdx") || 0) + 1;
  authorEl.setAttribute("lastIdx", String(idx));
  session.touch(authors.path);
  const target = await commentsDoc(session, slidePart, true);
  const { doc } = target;
  const cm = doc.createElementNS(NS.P, "p:cm");
  cm.setAttribute("authorId", authorEl.getAttribute("id"));
  cm.setAttribute("dt", date);
  cm.setAttribute("idx", String(idx));
  const posEl = doc.createElementNS(NS.P, "p:pos");
  posEl.setAttribute("x", root ? child(root, NS.P, "pos")?.getAttribute("x") ?? "0" : toLegacyUnits(pos.x));
  posEl.setAttribute("y", root ? child(root, NS.P, "pos")?.getAttribute("y") ?? "0" : toLegacyUnits(pos.y));
  const textEl = doc.createElementNS(NS.P, "p:text");
  textEl.appendChild(doc.createTextNode(text));
  cm.appendChild(posEl);
  cm.appendChild(textEl);
  if (root) cm.appendChild(threadingExt(doc, root));
  doc.documentElement.appendChild(cm);
  session.touch(target.path);
  return legacyCommentId(authorEl.getAttribute("id"), idx);
}

async function requireComment(session, slidePart, commentId) {
  const target = await commentsDoc(session, slidePart, false);
  const cm = target ? findComment(target.doc, commentId) : null;
  if (!cm) throw commentNotFound(commentId);
  return { ...target, cm };
}

export const legacyWriter = {
  format: PPTX_COMMENT_FORMAT.LEGACY,

  async has(session, slidePart, commentId) {
    const target = await commentsDoc(session, slidePart, false);
    return Boolean(target && findComment(target.doc, commentId));
  },

  add(session, slidePart, input) {
    return appendComment(session, slidePart, { ...input, root: null });
  },

  async reply(session, slidePart, input) {
    const { doc, cm } = await requireComment(session, slidePart, input.parentId);
    const rootId = legacyParentId(cm);
    const root = rootId ? findComment(doc, rootId) ?? cm : cm;
    return appendComment(session, slidePart, { ...input, root });
  },

  async update(session, slidePart, { commentId, text, date }) {
    const { path, cm } = await requireComment(session, slidePart, commentId);
    const textEl = child(cm, NS.P, "text");
    while (textEl.firstChild) textEl.removeChild(textEl.firstChild);
    textEl.appendChild(cm.ownerDocument.createTextNode(text));
    if (date) cm.setAttribute("dt", date);
    session.touch(path);
  },

  /** 删根批注时连同全部回复；删空后整个部件、关系、内容类型一起去掉。 */
  async remove(session, slidePart, commentId) {
    const { path, doc } = await requireComment(session, slidePart, commentId);
    const doomed = new Set([commentId]);
    const all = children(doc.documentElement, NS.P, "cm");
    for (const cm of all) if (doomed.has(legacyParentId(cm))) doomed.add(legacyIdOf(cm));
    for (const cm of all) if (doomed.has(legacyIdOf(cm))) doc.documentElement.removeChild(cm);
    if (children(doc.documentElement, NS.P, "cm").length === 0) {
      await dropPart(session, { source: slidePart, part: path });
      return;
    }
    session.touch(path);
  },
};

