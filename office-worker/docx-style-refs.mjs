/**
 * STYLEREF 域（页眉 / 页脚里常见的「本页章节名」），按 Word 的规则：
 * - 域代码里的样式名在这里解析成段落样式 id：不分大小写比样式名，也认样式 id；数字 N 与常见的本地化写法
 *   （「标题 N」「Überschrift N」等）= 内置样式 heading N。认不出的样式（或字符样式）不标 field，显示存的旧值。
 * - 正文段落记下自己的样式 id；收尾时只给被页眉 / 页脚 STYLEREF 引用的样式的段落输出 style.styleId，
 *   版面层按它找每页的标题段（docxStyleRefPages.ts）。没有 STYLEREF 的文档输出不变。
 * WPS 不支持 STYLEREF（一律显示「错误！未定义样式。」），这里不跟 WPS。
 */
import { unescapeXml } from "./docx-xml.mjs";

const HEADING_RE = /^(?:heading|标题|überschrift|titre|título|titolo|kop|заголовок)\s*([1-9])$/i;
const STYLE_RE = /<w:style\b([^>]*)>([\s\S]*?)<\/w:style>/g;
const paragraphStyleIds = new WeakMap();

/** 样式表 → (STYLEREF 参数) => 段落样式 id | null。 */
export function styleRefResolver(stylesXml) {
  const byName = new Map();
  const ids = new Set();
  for (const m of String(stylesXml ?? "").matchAll(STYLE_RE)) {
    if (!/\bw:type="paragraph"/.test(m[1])) continue;
    const id = m[1].match(/\bw:styleId="([^"]*)"/)?.[1];
    if (!id) continue;
    ids.add(id);
    const name = m[2].match(/<w:name\b[^>]*\bw:val="([^"]*)"/)?.[1];
    const key = name ? unescapeXml(name).toLowerCase() : null;
    if (key && !byName.has(key)) byName.set(key, id);
  }
  return (ref) => {
    const text = String(ref ?? "").trim();
    const level = text.match(/^[1-9]$/)?.[0] ?? text.match(HEADING_RE)?.[1];
    const key = level ? `heading ${level}` : text.toLowerCase();
    return byName.get(key) ?? (ids.has(text) ? text : null);
  };
}

/** worker 标出的域：STYLEREF 的参数换成样式 id，认不出时返回 null（不标）；其余原样返回。 */
export function resolveStyleRefField(field, resolve) {
  if (field?.kind !== "styleRef") return field;
  const id = resolve ? resolve(field.argument) : null;
  return id ? { ...field, argument: id } : null;
}

/** 解析段落时记下它的样式 id（没写 pStyle 的是默认段落样式）。 */
export function noteParagraphStyleId(block, styleId) {
  if (styleId) paragraphStyleIds.set(block, styleId);
}

function collectStyleRefIds(blocks, out) {
  for (const block of blocks ?? []) {
    if (block.kind === "table") {
      for (const row of block.rows ?? []) {
        for (const cell of row.cells ?? []) collectStyleRefIds([...(cell.paragraphs ?? []), ...(cell.blocks ?? [])], out);
      }
      continue;
    }
    for (const run of block.runs ?? []) if (run.field?.kind === "styleRef") out.add(run.field.argument);
    for (const anchor of block.anchors ?? []) collectStyleRefIds(anchor.blocks, out);
  }
  return out;
}

/** 收尾：页眉 / 页脚里有 STYLEREF 时，正文里那些样式的段落输出 style.styleId（原地改写）。 */
export function markStyleRefTargets(bodyBlocks, partBlocks) {
  const wanted = collectStyleRefIds(partBlocks, new Set());
  if (wanted.size === 0) return;
  for (const block of bodyBlocks) {
    const id = block.kind === "paragraph" ? paragraphStyleIds.get(block) : null;
    if (id && wanted.has(id)) block.style.styleId = id;
  }
}
