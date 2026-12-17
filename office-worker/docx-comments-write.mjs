/**
 * 批注写入：新建、回复、改正文、标记已解决 / 重新打开、删除（连同全部回复与锚点）。
 *
 * - comments.xml：w:comment（w:id 与修订共用会话的号段，全文唯一）；正文每行一个 w:p，带 w14:paraId /
 *   w14:textId，首段开头放 w:annotationRef。所有文字都以 DOM 文本节点 / 属性写入，由序列化转义。
 * - commentsExtended.xml：w15:commentEx（w15:paraId = 批注最后一段的 paraId，回复带 w15:paraIdParent，w15:done）。
 * - commentsIds.xml：w16cid:commentId（paraId → durableId）；commentsExtensible.xml 已存在时同步
 *   w16cex:commentExtensible（durableId、dateUtc），不存在不新建。people.xml：缺的作者补上。
 * - 回复一律挂在线程根批注下（Word 的线程是两层）。
 * 每个函数返回 document.xml 是否有改动（只改批注部件时返回 false）。
 */
import { W14_NS, W15_NS, W16CID_NS, createW, elementChildren, remove, wAttr, wChildren } from "./docx-dom.mjs";
import { appendEntry, ensurePerson, findEntries, openCommentParts } from "./docx-comments-parts.mjs";
import { addAnchors, addReplyAnchors, removeAnchors } from "./docx-comments-anchor.mjs";
import { contentNodes } from "./docx-run-units.mjs";
import { revisionStamp } from "./docx-review-session.mjs";
import { OFFICE_WORKER_ERROR, OfficeWorkerError } from "./worker-errors.mjs";

const TEXT_ID = "77777777";

function invalid(message) {
  return new OfficeWorkerError(OFFICE_WORKER_ERROR.OP_INVALID, message);
}

function commentText(op) {
  if (typeof op.text !== "string") throw invalid("text must be a string");
  return op.text.replace(/\r\n?/g, "\n");
}

function commentId(op, field) {
  const id = op[field];
  if (typeof id !== "string" || !id) throw invalid(`${field} must be a non-empty string`);
  return id;
}

function paraIdOf(p) {
  return p?.getAttributeNS(W14_NS, "paraId") ?? "";
}

function lastParagraph(comment) {
  return wChildren(comment, "p").at(-1) ?? null;
}

/** 正文 → 批注段落（每行一段）。 */
function commentParagraphs(doc, parts, text) {
  return text.split("\n").map((line, index) => {
    const p = createW(doc, "p");
    p.setAttributeNS(W14_NS, "w14:paraId", parts.paraId());
    p.setAttributeNS(W14_NS, "w14:textId", TEXT_ID);
    if (index === 0) {
      const ref = createW(doc, "r");
      ref.appendChild(createW(doc, "annotationRef"));
      p.appendChild(ref);
    }
    if (line) {
      const run = createW(doc, "r");
      for (const node of contentNodes(doc, line)) run.appendChild(node);
      p.appendChild(run);
    }
    return p;
  });
}

/** 批注最后一段的 paraId；没有就补一个（老文档的批注可能没有 paraId）。 */
function ensureParaId(parts, comment) {
  let p = lastParagraph(comment);
  if (!p) {
    p = createW(comment.ownerDocument, "p");
    comment.appendChild(p);
  }
  if (!paraIdOf(p)) {
    p.setAttributeNS(W14_NS, "w14:paraId", parts.paraId());
    p.setAttributeNS(W14_NS, "w14:textId", TEXT_ID);
    parts.touch("comments");
  }
  return paraIdOf(p);
}

async function thread(parts) {
  const comments = await parts.get("comments");
  const all = comments ? wChildren(comments.documentElement, "comment") : [];
  const extended = await parts.get("commentsExtended");
  const parentParaId = new Map();
  for (const el of extended ? elementChildren(extended.documentElement) : []) {
    const parent = el.getAttributeNS(W15_NS, "paraIdParent");
    if (parent) parentParaId.set(el.getAttributeNS(W15_NS, "paraId"), parent);
  }
  const byParaId = new Map(all.map((el) => [paraIdOf(lastParagraph(el)), el]).filter(([paraId]) => paraId));
  const parentOf = (el) => {
    const parent = byParaId.get(parentParaId.get(paraIdOf(lastParagraph(el))));
    return parent && parent !== el ? parent : null;
  };
  const find = (id) => {
    const el = all.find((c) => wAttr(c, "id") === id);
    if (!el) throw new OfficeWorkerError(OFFICE_WORKER_ERROR.TARGET_NOT_FOUND, `comment ${id} not found`);
    return el;
  };
  return { comments, all, parentOf, find };
}

async function appendComment(ctx, parts, op, stamp, parentParaId) {
  const text = commentText(op);
  if (op.initials !== undefined && op.initials !== null && typeof op.initials !== "string") throw invalid("initials must be a string");
  const comments = await parts.get("comments", true);
  const id = ctx.ids.next();
  const el = createW(comments, "comment", { id, author: stamp.author, date: stamp.date, initials: op.initials || undefined });
  for (const p of commentParagraphs(comments, parts, text)) el.appendChild(p);
  comments.documentElement.appendChild(el);
  parts.touch("comments");
  const paraId = paraIdOf(lastParagraph(el));
  const extended = await parts.get("commentsExtended", true);
  appendEntry(extended, "commentsExtended", { paraId, paraIdParent: parentParaId, done: "0" });
  parts.touch("commentsExtended");
  const durableId = parts.durableId();
  appendEntry(await parts.get("commentsIds", true), "commentsIds", { paraId, durableId });
  parts.touch("commentsIds");
  const extensible = await parts.get("commentsExtensible");
  if (extensible) {
    appendEntry(extensible, "commentsExtensible", { durableId, dateUtc: stamp.date });
    parts.touch("commentsExtensible");
  }
  if (ensurePerson(await parts.get("people", true), stamp.author)) parts.touch("people");
  return id;
}

/** docx_add_comment：{ paragraph_id, start?, end?, text, author, initials?, date? }。 */
export async function addComment(ctx, op) {
  const stamp = revisionStamp(op, "comment");
  commentText(op);
  const parts = await openCommentParts(ctx.session, ctx.docXml);
  const id = await appendComment(ctx, parts, op, stamp, undefined);
  addAnchors(ctx, op, id);
  await parts.save();
  return true;
}

/** docx_reply_comment：{ parent_id, text, author, initials?, date? }；回复挂在线程根批注下。 */
export async function replyComment(ctx, op) {
  const stamp = revisionStamp(op, "comment");
  const parentId = commentId(op, "parent_id");
  const parts = await openCommentParts(ctx.session, ctx.docXml);
  const { find, parentOf } = await thread(parts);
  let root = find(parentId);
  for (let up = parentOf(root); up; up = parentOf(root)) root = up;
  const rootParaId = ensureParaId(parts, root);
  const id = await appendComment(ctx, parts, op, stamp, rootParaId);
  const docChanged = addReplyAnchors(ctx.doc, wAttr(root, "id"), id);
  await parts.save();
  return docChanged;
}

/** docx_update_comment：{ comment_id, text }；替换正文，保留最后一段的 paraId（扩展部件按它关联）。 */
export async function updateComment(ctx, op) {
  const id = commentId(op, "comment_id");
  const text = commentText(op);
  const parts = await openCommentParts(ctx.session, ctx.docXml);
  const { comments, find } = await thread(parts);
  const el = find(id);
  const keep = paraIdOf(lastParagraph(el));
  while (el.firstChild) el.removeChild(el.firstChild);
  const paragraphs = commentParagraphs(comments, parts, text);
  if (keep) paragraphs.at(-1).setAttributeNS(W14_NS, "w14:paraId", keep);
  for (const p of paragraphs) el.appendChild(p);
  parts.touch("comments");
  await parts.save();
  return false;
}

/** docx_set_comment_done：{ comment_id, done }；只改这条批注自己的 w15:done。 */
export async function setCommentDone(ctx, op) {
  const id = commentId(op, "comment_id");
  if (typeof op.done !== "boolean") throw invalid("done must be a boolean");
  const parts = await openCommentParts(ctx.session, ctx.docXml);
  const { find } = await thread(parts);
  const paraId = ensureParaId(parts, find(id));
  const extended = await parts.get("commentsExtended", true);
  const entry = findEntries(extended, "commentsExtended", [paraId])[0] ?? appendEntry(extended, "commentsExtended", { paraId });
  const value = op.done ? "1" : "0";
  if (entry.getAttributeNS(W15_NS, "done") !== value) {
    entry.setAttributeNS(W15_NS, "w15:done", value);
    parts.touch("commentsExtended");
  }
  await parts.save();
  return false;
}

/** docx_delete_comment：{ comment_id }；连同全部回复、扩展条目和正文锚点一起删。 */
export async function deleteComment(ctx, op) {
  const id = commentId(op, "comment_id");
  const parts = await openCommentParts(ctx.session, ctx.docXml);
  const { all, find, parentOf } = await thread(parts);
  const doomed = new Set([find(id)]);
  let grew = true;
  while (grew) {
    const replies = all.filter((el) => !doomed.has(el) && doomed.has(parentOf(el)));
    for (const el of replies) doomed.add(el);
    grew = replies.length > 0;
  }
  const paraIds = [...doomed].flatMap((el) => wChildren(el, "p").map(paraIdOf)).filter(Boolean);
  for (const el of doomed) remove(el);
  parts.touch("comments");
  const dropEntries = (part, doc, keys) => {
    const entries = findEntries(doc, part, keys);
    for (const el of entries) remove(el);
    if (entries.length > 0) parts.touch(part);
    return entries;
  };
  dropEntries("commentsExtended", await parts.get("commentsExtended"), paraIds);
  const idEntries = dropEntries("commentsIds", await parts.get("commentsIds"), paraIds);
  const durableIds = idEntries.map((el) => el.getAttributeNS(W16CID_NS, "durableId"));
  dropEntries("commentsExtensible", await parts.get("commentsExtensible"), durableIds);
  const docChanged = removeAnchors(ctx.doc, [...doomed].map((el) => wAttr(el, "id")));
  await parts.save();
  return docChanged;
}

