/**
 * pptx 包内部件的读写会话：部件缓存、关系（*.rels）与 [Content_Types].xml 的增删。
 * 批注写入会新建 / 删除部件，这些都经这里，最后 commit 一次写回 zip。
 */
import { elementChildren, parseXml, serializeXml } from "./docx-dom.mjs";
import { NS, PART, XML_DECL } from "./pptx-comments-constants.mjs";
import { ZIP_PART_OPTIONS } from "./zip-options.mjs";

const REMOVED = Symbol("removed");
const EXTERNAL = "External";

export function dirOf(part) {
  const at = part.lastIndexOf("/");
  return at < 0 ? "" : part.slice(0, at);
}

export function relsPathOf(part) {
  const dir = dirOf(part);
  const name = part.slice(dir.length ? dir.length + 1 : 0);
  return `${dir ? `${dir}/` : ""}_rels/${name}.rels`;
}

/** 关系 Target（相对源部件所在目录，或以 / 开头的包内绝对路径）→ zip 内路径。 */
export function resolveTarget(sourcePart, target) {
  const raw = String(target ?? "");
  const segments = raw.startsWith("/") ? [] : dirOf(sourcePart).split("/").filter(Boolean);
  for (const piece of raw.replace(/^\/+/, "").split("/")) {
    if (piece === "..") segments.pop();
    else if (piece && piece !== ".") segments.push(piece);
  }
  return segments.join("/");
}

/** 从 sourcePart 指向 targetPart 的相对 Target。 */
export function relativeTarget(sourcePart, targetPart) {
  const from = dirOf(sourcePart).split("/").filter(Boolean);
  const to = targetPart.split("/");
  let same = 0;
  while (same < from.length && same < to.length - 1 && from[same] === to[same]) same += 1;
  return [...from.slice(same).map(() => ".."), ...to.slice(same)].join("/");
}

export function createPackageSession(zip) {
  const cache = new Map();
  const docs = new Map();
  const read = async (path) => {
    if (cache.has(path)) return cache.get(path) === REMOVED ? null : cache.get(path);
    const file = zip.file(path);
    return file ? file.async("string") : null;
  };
  const session = {
    names: () => Object.keys(zip.files).filter((n) => cache.get(n) !== REMOVED).concat(
      [...cache.keys()].filter((n) => !zip.files[n] && cache.get(n) !== REMOVED),
    ),
    read,
    write(path, xml) {
      docs.delete(path);
      cache.set(path, xml);
    },
    remove(path) {
      docs.delete(path);
      cache.set(path, REMOVED);
    },
    async exists(path) {
      return (await read(path)) !== null;
    },
    /** 部件 DOM（改完调 touch 才会写回）；不存在且 fallback 为空时返回 null。 */
    async dom(path, fallback = null) {
      if (docs.has(path)) return docs.get(path);
      const xml = (await read(path)) ?? fallback;
      if (xml === null) return null;
      const doc = parseXml(xml, path);
      docs.set(path, doc);
      return doc;
    },
    touch(path) {
      const doc = docs.get(path);
      cache.set(path, serializeXml(doc));
      docs.set(path, doc);
    },
    commit() {
      for (const [path, value] of cache) {
        if (value === REMOVED) zip.remove(path);
        else zip.file(path, value, ZIP_PART_OPTIONS);
      }
    },
  };
  return session;
}

const EMPTY_RELS = `${XML_DECL}<Relationships xmlns="${NS.RELS}"></Relationships>`;

/** sourcePart 的关系列表：[{ id, type, target, path }]（不含外部链接）。 */
export async function partRelations(session, sourcePart) {
  const doc = await session.dom(relsPathOf(sourcePart));
  if (!doc) return [];
  return elementChildren(doc.documentElement)
    .filter((el) => el.getAttribute("TargetMode") !== EXTERNAL)
    .map((el) => ({
      id: el.getAttribute("Id"),
      type: el.getAttribute("Type"),
      target: el.getAttribute("Target"),
      path: resolveTarget(sourcePart, el.getAttribute("Target")),
    }));
}

export async function relatedPath(session, sourcePart, type) {
  return (await partRelations(session, sourcePart)).find((rel) => rel.type === type)?.path ?? null;
}

/** 加一条关系，返回新 Id（rIdN，N 取未占用的最小值）。 */
export async function addRelation(session, sourcePart, type, targetPart) {
  const path = relsPathOf(sourcePart);
  const doc = await session.dom(path, EMPTY_RELS);
  const used = new Set(elementChildren(doc.documentElement).map((el) => el.getAttribute("Id")));
  let n = 1;
  while (used.has(`rId${n}`)) n += 1;
  const rel = doc.createElementNS(NS.RELS, "Relationship");
  rel.setAttribute("Id", `rId${n}`);
  rel.setAttribute("Type", type);
  rel.setAttribute("Target", relativeTarget(sourcePart, targetPart));
  doc.documentElement.appendChild(rel);
  session.touch(path);
  return `rId${n}`;
}

/** 删掉 sourcePart 指向 targetPart 的关系；返回被删关系的 Id 列表。 */
export async function removeRelationsTo(session, sourcePart, targetPart) {
  const path = relsPathOf(sourcePart);
  const doc = await session.dom(path);
  if (!doc) return [];
  const removed = [];
  for (const el of elementChildren(doc.documentElement)) {
    if (el.getAttribute("TargetMode") === EXTERNAL) continue;
    if (resolveTarget(sourcePart, el.getAttribute("Target")) !== targetPart) continue;
    removed.push(el.getAttribute("Id"));
    doc.documentElement.removeChild(el);
  }
  if (removed.length) session.touch(path);
  return removed;
}

function overridesOf(doc) {
  return elementChildren(doc.documentElement).filter((el) => el.localName === "Override");
}

export async function addOverride(session, part, contentType) {
  const doc = await session.dom(PART.CONTENT_TYPES);
  const name = `/${part}`;
  if (overridesOf(doc).some((el) => el.getAttribute("PartName").toLowerCase() === name.toLowerCase())) return;
  const el = doc.createElementNS(NS.CT, "Override");
  el.setAttribute("PartName", name);
  el.setAttribute("ContentType", contentType);
  doc.documentElement.appendChild(el);
  session.touch(PART.CONTENT_TYPES);
}

export async function removeOverride(session, part) {
  const doc = await session.dom(PART.CONTENT_TYPES);
  const name = `/${part}`.toLowerCase();
  const hits = overridesOf(doc).filter((el) => el.getAttribute("PartName").toLowerCase() === name);
  for (const el of hits) doc.documentElement.removeChild(el);
  if (hits.length) session.touch(PART.CONTENT_TYPES);
}

/** 新建部件：写内容、加关系与 Override，返回关系 Id。 */
export async function createPart(session, { source, part, type, contentType, xml }) {
  session.write(part, xml);
  await addOverride(session, part, contentType);
  return addRelation(session, source, type, part);
}

/** 删掉部件及其关系、Override（部件自己的 .rels 一并删掉）。 */
export async function dropPart(session, { source, part }) {
  session.remove(part);
  if (await session.exists(relsPathOf(part))) session.remove(relsPathOf(part));
  await removeOverride(session, part);
  return removeRelationsTo(session, source, part);
}

/** dir 下 prefix<数字>.xml 里没被占用的下一个文件名。 */
export function nextPartName(names, dir, prefix, extra = "") {
  const used = new Set(names);
  let n = 1;
  while (used.has(`${dir}${prefix}${extra}${n}${PART.XML_EXT}`)) n += 1;
  return `${dir}${prefix}${extra}${n}${PART.XML_EXT}`;
}
