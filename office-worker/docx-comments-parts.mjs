/**
 * 批注写入用的部件访问：comments / commentsExtended / commentsIds / people / commentsExtensible。
 * 路径按 document.xml.rels 解析；缺的部件按需新建（emptyReviewPart），并补上关系与 [Content_Types].xml 的 Override。
 * 另管 w14:paraId / w16cid:durableId 的分配（8 位十六进制、小于 0x80000000、与包内已有值不重复）。
 */
import { CONTENT_TYPES, DOCUMENT_RELS } from "./docx-constants.mjs";
import { emptyReviewPart, registerPart, reviewPartPaths } from "./docx-parts.mjs";
import { W15_NS, W16CEX_NS, W16CID_NS, elementChildren, parseXml, serializeXml } from "./docx-dom.mjs";

export const PARA_ID_RE = /\b(?:w14|w15|w16cid):paraId="([0-9A-Fa-f]{1,8})"/g;
const DURABLE_ID_RE = /\bdurableId="([0-9A-Fa-f]{1,8})"/g;
const HEX_LIMIT = 0x80000000;

/** 部件根元素下的扩展条目：part → [命名空间, 元素名, 键属性]。 */
export const ENTRY_SPECS = {
  commentsExtended: [W15_NS, "w15:commentEx", "paraId"],
  commentsIds: [W16CID_NS, "w16cid:commentId", "paraId"],
  commentsExtensible: [W16CEX_NS, "w16cex:commentExtensible", "durableId"],
  people: [W15_NS, "w15:person", "author"],
};

/** 按 re 扫出 texts 里已用的值，返回从最大值 + 1 起依次发号的函数（跨段替换的新段落也用）。 */
export function hexAllocator(texts, re) {
  let max = 0;
  const used = new Set();
  for (const text of texts) {
    for (const m of String(text ?? "").matchAll(re)) {
      const value = parseInt(m[1], 16);
      used.add(value);
      if (value < HEX_LIMIT) max = Math.max(max, value);
    }
  }
  let next = max + 1;
  return () => {
    while (used.has(next) || next >= HEX_LIMIT || next === 0) next = next >= HEX_LIMIT ? 1 : next + 1;
    used.add(next);
    return next.toString(16).toUpperCase().padStart(8, "0");
  };
}

/** session：docx-review-session；docXml：当前 document.xml。 */
export async function openCommentParts(session, docXml) {
  const relsXml = await session.read(DOCUMENT_RELS);
  const paths = reviewPartPaths(relsXml);
  const texts = [docXml];
  for (const name of session.names) texts.push(await session.read(name));
  const docs = new Map();
  const dirty = new Set();
  let registry = null;
  const parts = {
    paths,
    paraId: hexAllocator(texts, PARA_ID_RE),
    durableId: hexAllocator(texts, DURABLE_ID_RE),
    /** 部件 DOM；不存在且 create 为 false 时返回 null。 */
    async get(name, create = false) {
      if (docs.get(name)) return docs.get(name);
      const xml = await session.read(paths[name]);
      if (!xml && !create) return null;
      const doc = parseXml(xml || emptyReviewPart(name), paths[name]);
      docs.set(name, doc);
      if (!xml) dirty.add(name);
      return doc;
    },
    /** 标记部件已改（save 时写回）。 */
    touch(name) {
      dirty.add(name);
    },
    /** 写回改过的部件；它们在 rels / [Content_Types].xml 里缺的关系与 Override 顺手补上。 */
    async save() {
      for (const name of dirty) {
        session.write(paths[name], serializeXml(docs.get(name)));
        const files = registry ?? { rels: relsXml, contentTypes: await session.read(CONTENT_TYPES) };
        registry = registerPart(files, name, paths[name]);
      }
      if (registry?.changed) {
        session.write(DOCUMENT_RELS, serializeXml(registry.relsDoc));
        session.write(CONTENT_TYPES, serializeXml(registry.contentTypesDoc));
      }
    },
  };
  return parts;
}

/** 扩展部件里按键属性找条目（如 commentEx 的 w15:paraId）。 */
export function findEntries(doc, part, values) {
  if (!doc) return [];
  const [ns, qname, key] = ENTRY_SPECS[part];
  const local = qname.split(":")[1];
  const wanted = new Set(values);
  return elementChildren(doc.documentElement).filter(
    (el) => el.namespaceURI === ns && el.localName === local && wanted.has(el.getAttributeNS(ns, key)),
  );
}

/** 新建扩展条目并追加到部件根元素下。attrs 的键不带前缀。 */
export function appendEntry(doc, part, attrs) {
  const [ns, qname] = ENTRY_SPECS[part];
  const prefix = qname.split(":")[0];
  const el = doc.createElementNS(ns, qname);
  for (const [name, value] of Object.entries(attrs)) {
    if (value !== undefined && value !== null) el.setAttributeNS(ns, `${prefix}:${name}`, String(value));
  }
  doc.documentElement.appendChild(el);
  return el;
}

/** people.xml 里补一条作者（已有同名作者不动）。presenceInfo 按 Word 本地账户的写法。 */
export function ensurePerson(doc, author) {
  if (findEntries(doc, "people", [author]).length > 0) return false;
  const person = appendEntry(doc, "people", { author });
  const presence = doc.createElementNS(W15_NS, "w15:presenceInfo");
  presence.setAttributeNS(W15_NS, "w15:providerId", "None");
  presence.setAttributeNS(W15_NS, "w15:userId", author);
  person.appendChild(presence);
  return true;
}

