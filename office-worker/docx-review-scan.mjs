/**
 * 修订区间扫描：读路径（inspect）与编辑路径（docx-run-text）共用，保证两边的文本口径一致。
 *
 * 文本口径（「最终版」视图）：正文 text 只算接受全部修订后仍在的文字——
 *   w:ins / w:moveTo 里的 run 计入；w:del / w:moveFrom 里的 run 不计入（哪怕里面是 w:t、w:tab、w:br），
 *   它们的文字放进 deletedText（「原始版」视图才显示）。w:delInstrText 是域代码，与 w:instrText 一样不算文字。
 */
import { attr, textOf, unescapeXml } from "./docx-xml.mjs";

/** run 级修订包裹元素（成对）。自闭合的同名元素在段落标记 rPr / 行 trPr 里，不包裹 run。 */
const WRAPPER_RE = /<(\/?)w:(ins|del|moveFrom|moveTo)(?=[\s/>])[^>]*?(\/?)>/g;
const REMOVED_KINDS = new Set(["del", "moveFrom"]);
const DEL_TEXT_OPEN_RE = /<w:delText(?=[\s>/])/g;
const DEL_TEXT_CLOSE_RE = /<\/w:delText>/g;

/** 修订元数据：取元素开标签上的 w:id / w:author / w:date；没有日期为 null。 */
export function revisionMeta(openTag) {
  const date = attr(openTag, "date");
  return { id: attr(openTag, "id"), author: unescapeXml(attr(openTag, "author")), date: date || null };
}

/** xml 里全部 w:ins / w:del / w:moveFrom / w:moveTo 包裹区间（按嵌套配对），按起点升序：外层在前。 */
export function revisionWrappers(xml) {
  const out = [];
  const stack = [];
  for (const m of String(xml).matchAll(WRAPPER_RE)) {
    if (m[3] === "/") continue;
    if (m[1] !== "/") {
      stack.push({ kind: m[2], start: m.index, open: m[0] });
      continue;
    }
    const at = stack.findLastIndex((w) => w.kind === m[2]);
    if (at < 0) continue;
    const [w] = stack.splice(at, 1);
    out.push({ kind: w.kind, start: w.start, end: m.index + m[0].length, open: w.open });
  }
  return out.sort((a, b) => a.start - b.start);
}

/**
 * 位于 pos 的 run 受哪些修订包裹。primary：有删除类（del / moveFrom）包裹时取最内层的删除类，
 * 否则取最内层包裹；parent：除 primary 外最内层的另一层（如 ins 里套 del 时 primary=del、parent=ins）。
 */
export function runRevisionAt(wrappers, pos) {
  const chain = wrappers.filter((w) => w.start <= pos && pos < w.end);
  if (chain.length === 0) return null;
  const removal = chain.findLast((w) => REMOVED_KINDS.has(w.kind));
  const primary = removal ?? chain.at(-1);
  const parent = chain.findLast((w) => w !== primary) ?? null;
  return { primary, parent, removed: Boolean(removal) };
}

/** 段落里位于 pos 的 run 是否在最终版里被删除（del / moveFrom）。编辑路径用。 */
export function removedRunTester(pXml) {
  const removed = revisionWrappers(pXml).filter((w) => REMOVED_KINDS.has(w.kind));
  if (removed.length === 0) return () => false;
  return (pos) => removed.some((w) => w.start <= pos && pos < w.end);
}

/** 被删除 run 的文字（原始版视图）：w:delText 与 w:t 同口径，另含 w:tab / w:br / w:cr。 */
export function deletedTextOf(runXml) {
  return textOf(String(runXml).replace(DEL_TEXT_OPEN_RE, "<w:t").replace(DEL_TEXT_CLOSE_RE, "</w:t>"));
}

/** run 对最终版正文的文字贡献：被删除的 run 贡献空串。 */
export function finalRunText(runXml, removed) {
  return removed ? "" : textOf(runXml);
}

/** 去掉 del / moveFrom 包裹的整段内容（用于整段 / 整格的最终版文字）。没有删除修订时原样返回。 */
export function withoutRemovedContent(xml) {
  const source = String(xml);
  const removed = revisionWrappers(source).filter((w) => REMOVED_KINDS.has(w.kind));
  if (removed.length === 0) return source;
  let out = "";
  let cursor = 0;
  for (const w of removed) {
    if (w.start < cursor) continue;
    out += source.slice(cursor, w.start);
    cursor = w.end;
  }
  return out + source.slice(cursor);
}
