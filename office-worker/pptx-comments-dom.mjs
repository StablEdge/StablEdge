/**
 * PPT 批注部件的 DOM 小工具与公共口径：按命名空间取子元素、批注正文、对象左上角坐标、作者缩写。
 * 读（inspect）与写共用，保证 comment_id / 坐标口径一致。
 */
import { randomUUID } from "node:crypto";
import { elementChildren } from "./docx-dom.mjs";
import { DEFAULT_TEXT_LANG, LINE_BREAK, NS } from "./pptx-comments-constants.mjs";

export function children(el, ns, local) {
  return elementChildren(el).filter((c) => c.namespaceURI === ns && (!local || c.localName === local));
}

export function child(el, ns, local) {
  return children(el, ns, local)[0] ?? null;
}

/** a:txBody 风格正文：段落以 \n 连接，段内 a:t 依次拼接、a:br 记为换行。 */
export function bodyText(body) {
  if (!body) return "";
  return children(body, NS.A, "p")
    .map((p) =>
      elementChildren(p)
        .map((el) => {
          if (el.namespaceURI !== NS.A) return "";
          if (el.localName === "br") return LINE_BREAK;
          if (el.localName === "r" || el.localName === "fld") return child(el, NS.A, "t")?.textContent ?? "";
          return "";
        })
        .join(""),
    )
    .join(LINE_BREAK);
}

/** 把 body 下的 a:p 换成 text 按行拆出的段落（a:bodyPr / a:lstStyle 等其余子元素不动）。 */
export function setBodyText(doc, body, text) {
  for (const p of children(body, NS.A, "p")) body.removeChild(p);
  for (const line of String(text).split(LINE_BREAK)) {
    const p = doc.createElementNS(NS.A, "a:p");
    if (line) {
      const r = doc.createElementNS(NS.A, "a:r");
      const rPr = doc.createElementNS(NS.A, "a:rPr");
      rPr.setAttribute("lang", DEFAULT_TEXT_LANG);
      const t = doc.createElementNS(NS.A, "a:t");
      t.appendChild(doc.createTextNode(line));
      r.appendChild(rPr);
      r.appendChild(t);
      p.appendChild(r);
    }
    body.appendChild(p);
  }
}

const MS_PER_MINUTE = 60_000;
const CNVPR_ID_RE = (id) => new RegExp(`<p:cNvPr\\b[^>]*\\sid="${String(id).replace(/[^0-9]/g, "")}"`);
const OFF_RE = /<a:off\s[^>]*?x="(-?\d+)"[^>]*?y="(-?\d+)"/;

/** 幻灯片上 cNvPr@id 为 shapeId 的对象左上角（EMU）；找不到返回 null。 */
export function shapeOffsetEmu(slideXml, shapeId) {
  if (shapeId === null || shapeId === undefined || !/^\d+$/.test(String(shapeId))) return null;
  const hit = CNVPR_ID_RE(shapeId).exec(slideXml);
  if (!hit) return null;
  const off = OFF_RE.exec(slideXml.slice(hit.index));
  return off ? { x: Number(off[1]), y: Number(off[2]) } : null;
}

/** 作者缩写：取名字每个词的首字（最多两个）；中文名取第一个字。 */
export function initialsOf(name) {
  const words = String(name ?? "").trim().split(/\s+/).filter(Boolean);
  if (words.length === 0) return "";
  if (words.length === 1) return Array.from(words[0])[0].toUpperCase();
  return words.slice(0, 2).map((w) => Array.from(w)[0].toUpperCase()).join("");
}

/** 批注时间：本地时间，ISO 毫秒、不带时区（PowerPoint / WPS 的写法）。 */
export function localIsoMillis(date = new Date()) {
  const shifted = new Date(date.getTime() - date.getTimezoneOffset() * MS_PER_MINUTE);
  return shifted.toISOString().replace(/Z$/, "");
}

/** 新 GUID（大写、带花括号，PowerPoint 的写法）。 */
export function newGuid() {
  return `{${randomUUID().toUpperCase()}}`;
}
