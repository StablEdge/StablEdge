/**
 * 格式修订（w:rPrChange / w:pPrChange / w:tcPrChange / w:trPrChange / w:tblPrChange / w:sectPrChange）的
 * 可读摘要：只读模型用，不做样式语义解析。
 *
 * 产出 { id, author, date, before, changes }：
 * - before：修订前属性的一行摘要，如 `i, sz(val=20)`；没有旧属性时为空串。
 * - changes：逐项差异 [{ property, before, after }]，property 是 OOXML 子元素本地名（b / sz / jc / shd …），
 *   值是该元素的属性串（`val=20`、`val=clear fill=FF0000`），无属性的开关元素为 `on`，缺席为 null。
 *   第 2 期按 property 映射成界面文案；修订标记（ins / del / cellIns …）与嵌套的修订元素不参与比较。
 */
import { balancedNodeXml, stripPropertyRevisions, unescapeXml } from "./docx-xml.mjs";
import { revisionMeta } from "./docx-review-scan.mjs";

const TAG_RE = /<(\/?)(?:\w+:)?(\w+)\b([^>]*?)(\/?)>/g;
const ATTR_RE = /\s(?:\w+:)?(\w+)="([^"]*)"/g;
const SKIPPED = new Set([
  "ins",
  "del",
  "moveFrom",
  "moveTo",
  "cellIns",
  "cellDel",
  "cellMerge",
  "rPrChange",
  "pPrChange",
  "tcPrChange",
  "trPrChange",
  "tblPrChange",
  "sectPrChange",
]);
/** 段落属性里另有归属的子元素：段落标记格式（markFormatChange）与节属性（sectionFormat）。 */
const SKIPPED_IN_PPR = new Set(["rPr", "sectPr"]);

/** 根元素的直接子元素 [{ name, xml }]（按嵌套配对）。 */
function children(elementXml) {
  const open = elementXml.match(/^<[^>]*>/)?.[0] ?? "";
  if (!open || open.endsWith("/>")) return [];
  const inner = elementXml.slice(open.length).replace(/<\/[^>]+>$/, "");
  const out = [];
  let depth = 0;
  let start = -1;
  let name = "";
  for (const m of inner.matchAll(TAG_RE)) {
    const closing = m[1] === "/";
    const selfClosing = m[4] === "/";
    if (depth === 0) {
      if (closing) continue;
      if (selfClosing) out.push({ name: m[2], xml: m[0] });
      else [start, name, depth] = [m.index, m[2], 1];
      continue;
    }
    if (closing) {
      depth -= 1;
      if (depth === 0) out.push({ name, xml: inner.slice(start, m.index + m[0].length) });
    } else if (!selfClosing) depth += 1;
  }
  return out;
}

function describe(elementXml) {
  const open = elementXml.match(/^<[^>]*>/)?.[0] ?? "";
  const parts = [...open.matchAll(ATTR_RE)].map(([, key, value]) => `${key}=${unescapeXml(value)}`);
  const nested = children(elementXml).map((child) => {
    const value = describe(child.xml);
    return value === "on" ? child.name : `${child.name}(${value})`;
  });
  if (nested.length > 0) parts.push(nested.join("; "));
  return parts.length > 0 ? parts.join(" ") : "on";
}

function propertyMap(propsXml, rootTag) {
  const map = new Map();
  if (!propsXml) return map;
  for (const child of children(propsXml)) {
    if (SKIPPED.has(child.name) || (rootTag === "pPr" && SKIPPED_IN_PPR.has(child.name))) continue;
    const value = describe(child.xml);
    map.set(child.name, map.has(child.name) ? `${map.get(child.name)}; ${value}` : value);
  }
  return map;
}

function summarize(map) {
  return [...map].map(([name, value]) => (value === "on" ? name : `${name}(${value})`)).join(", ");
}

/**
 * propsXml：按嵌套配对取到的整个属性元素（含 `<rootTag>Change`）；没有格式修订返回 undefined。
 * rootTag：rPr / pPr / tcPr / trPr / tblPr / sectPr。
 */
export function formatChangeOf(propsXml, rootTag) {
  if (!propsXml || !propsXml.includes(`${rootTag}Change`)) return undefined;
  const change = balancedNodeXml(propsXml, `${rootTag}Change`);
  if (!change) return undefined;
  const open = change.match(/^<[^>]*>/)[0];
  const old = open.endsWith("/>") ? "" : balancedNodeXml(change.slice(open.length), rootTag);
  const before = propertyMap(old, rootTag);
  const after = propertyMap(stripPropertyRevisions(propsXml), rootTag);
  const names = [...new Set([...before.keys(), ...after.keys()])].sort();
  const changes = names
    .filter((name) => before.get(name) !== after.get(name))
    .map((name) => ({ property: name, before: before.get(name) ?? null, after: after.get(name) ?? null }));
  return { ...revisionMeta(open), before: summarize(before), changes };
}
