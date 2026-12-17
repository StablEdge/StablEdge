/**
 * 批注部件解析：comments.xml（作者 / 首字母 / 日期 / 正文）、commentsExtended.xml（w15:paraIdParent 回复关系、
 * w15:done 已解决）、commentsIds.xml（w16cid:durableId）、people.xml（作者身份）。
 * 扩展部件按批注最后一个段落的 w14:paraId 关联（Word 的约定）。锚点由 docx-review.mjs 补上。
 */
import { PARAGRAPH_SCAN_RE, attr, textOf, unescapeXml } from "./docx-xml.mjs";
import { withoutRemovedContent } from "./docx-review-scan.mjs";

const COMMENT_RE = /<w:comment\b[^>]*\/>|<w:comment\b[^>]*>[\s\S]*?<\/w:comment>/g;
const COMMENT_EX_RE = /<w15:commentEx\b[^>]*>/g;
const COMMENT_ID_RE = /<w16cid:commentId\b[^>]*>/g;
const PERSON_RE = /<w15:person\b[^>]*\/>|<w15:person\b[^>]*>[\s\S]*?<\/w15:person>/g;
const PRESENCE_RE = /<w15:presenceInfo\b[^>]*>/;

function openTag(xml) {
  return xml.match(/^<[^>]*>/)?.[0] ?? "";
}

function attrText(tag, name) {
  return unescapeXml(attr(tag, name));
}

function commentParagraphs(commentXml) {
  return [...commentXml.matchAll(PARAGRAPH_SCAN_RE)].map((m) => ({
    text: textOf(withoutRemovedContent(m[0])),
    paraId: attr(openTag(m[0]), "paraId"),
  }));
}

function extendedByParaId(extendedXml) {
  const map = new Map();
  for (const m of String(extendedXml ?? "").matchAll(COMMENT_EX_RE)) {
    const done = attr(m[0], "done");
    map.set(attr(m[0], "paraId"), { parent: attr(m[0], "paraIdParent"), done: done === "1" || done === "true" });
  }
  return map;
}

function durableIdsByParaId(idsXml) {
  const map = new Map();
  for (const m of String(idsXml ?? "").matchAll(COMMENT_ID_RE)) map.set(attr(m[0], "paraId"), attr(m[0], "durableId"));
  return map;
}

/**
 * comments.xml 的全部批注（文件顺序）：
 * { id, author, initials, date, text, paragraphs, done, parentId?, paraId?, durableId? }。
 * text 是各段最终版文字以 "\n" 连接；paragraphs 是逐段文字。
 */
export function parseComments({ commentsXml, extendedXml, idsXml }) {
  if (!commentsXml) return [];
  const extended = extendedByParaId(extendedXml);
  const durableIds = durableIdsByParaId(idsXml);
  const comments = [...commentsXml.matchAll(COMMENT_RE)].map((m) => {
    const tag = openTag(m[0]);
    const paragraphs = commentParagraphs(m[0]);
    const paraId = paragraphs.at(-1)?.paraId || "";
    const comment = {
      id: attr(tag, "id"),
      author: attrText(tag, "author"),
      initials: attrText(tag, "initials"),
      date: attr(tag, "date") || null,
      text: paragraphs.map((p) => p.text).join("\n"),
      paragraphs: paragraphs.map((p) => p.text),
      done: Boolean(extended.get(paraId)?.done),
    };
    if (paraId) comment.paraId = paraId;
    const durableId = paraId ? durableIds.get(paraId) : "";
    if (durableId) comment.durableId = durableId;
    return comment;
  });
  const idByParaId = new Map(comments.filter((c) => c.paraId).map((c) => [c.paraId, c.id]));
  for (const comment of comments) {
    const parentId = idByParaId.get(extended.get(comment.paraId)?.parent);
    if (parentId !== undefined && parentId !== comment.id) comment.parentId = parentId;
  }
  return comments;
}

/** people.xml：[{ author, providerId?, userId? }]。 */
export function parsePeople(peopleXml) {
  return [...String(peopleXml ?? "").matchAll(PERSON_RE)].map((m) => {
    const person = { author: attrText(openTag(m[0]), "author") };
    const presence = m[0].match(PRESENCE_RE)?.[0] ?? "";
    const providerId = attrText(presence, "providerId");
    const userId = attrText(presence, "userId");
    if (providerId) person.providerId = providerId;
    if (userId) person.userId = userId;
    return person;
  });
}
