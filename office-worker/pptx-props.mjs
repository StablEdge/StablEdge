/**
 * DrawingML 属性元素（a:rPr / a:endParaRPr / a:pPr）的就地改写：只动起始标签上的属性
 * 和指定子元素，其余属性与子元素原样保留。子元素按 schema 顺序插入（PowerPoint 严格校验）。
 */
import { directChildren, escapeAttr } from "./ooxml-scan.mjs";
import { RUN_PROPS_CHILD_ORDER } from "./pptx-constants.mjs";

const START_TAG_RE = /^<[^>]*?(\/?)>/;

function startTag(xml) {
  return xml.match(START_TAG_RE)?.[0] ?? "";
}

/** 只改起始标签：属性存在则替换值，不存在则追加；value 为 null 时删除该属性。 */
export function setStartAttr(xml, name, value) {
  const tag = startTag(xml);
  const attrRe = new RegExp(`\\s${name}="[^"]*"`);
  let next;
  if (value === null || value === undefined) next = tag.replace(attrRe, "");
  else if (attrRe.test(tag)) next = tag.replace(attrRe, ` ${name}="${escapeAttr(value)}"`);
  else next = tag.replace(/\s*(\/?)>$/, ` ${name}="${escapeAttr(value)}"$1>`);
  return `${next}${xml.slice(tag.length)}`;
}

function groupOf(name) {
  return RUN_PROPS_CHILD_ORDER.findIndex((group) => group.includes(name));
}

function expand(xml) {
  const tag = startTag(xml);
  if (!tag.endsWith("/>")) return xml;
  const name = tag.match(/^<([^\s/>]+)/)[1];
  return `${tag.replace(/\s*\/>$/, ">")}</${name}>`;
}

/**
 * 删掉 removeNames 里的子元素，再按 schema 顺序插入 insertXml（以 insertName 定位顺序）。
 * insertXml 为空时只删除。
 */
export function replaceChild(propsXml, removeNames, insertName, insertXml) {
  const xml = expand(propsXml);
  const tag = startTag(xml);
  const closeAt = xml.lastIndexOf("</");
  const kept = directChildren(xml).filter((c) => !removeNames.includes(c.name));
  if (insertXml) {
    const group = groupOf(insertName);
    const at = kept.findIndex((c) => groupOf(c.name) > group);
    kept.splice(at === -1 ? kept.length : at, 0, { xml: insertXml });
  }
  return `${tag}${kept.map((c) => c.xml).join("")}${xml.slice(closeAt)}`;
}

/** 元素内第一个 tag 子元素（直接子元素），没有返回 null。 */
export function firstChild(xml, tag) {
  return directChildren(xml).find((c) => c.name === tag) ?? null;
}
