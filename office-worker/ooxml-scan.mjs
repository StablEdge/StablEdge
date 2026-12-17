// pptx / docx 写入路径共用的 XML 小工具：转义、反转义、直接子元素扫描。

const TAG_RE =
  /<!--[\s\S]*?-->|<\?[\s\S]*?\?>|<!\[CDATA\[[\s\S]*?\]\]>|<(\/?)([A-Za-z_][\w:.-]*)\b[^>]*?(\/?)>/g;

export function escapeText(value) {
  return String(value)
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;");
}

export function escapeAttr(value) {
  return escapeText(value).replaceAll("\"", "&quot;");
}

export function unescapeText(value) {
  return String(value)
    .replaceAll("&lt;", "<")
    .replaceAll("&gt;", ">")
    .replaceAll("&quot;", "\"")
    .replaceAll("&apos;", "'")
    .replaceAll("&amp;", "&");
}

/**
 * 根元素的直接子元素：`[{ name, start, end, xml }]`，start/end 是在 xml 中的偏移。
 * 子元素序号与浏览器 DOMParser 的 `element.children` 一致（不计文本与注释），
 * 前端 PPT 模型的 run id 就按这个序号编（见 pptxParagraph.ts）。
 */
export function directChildren(xml) {
  const out = [];
  let depth = 0;
  let current = null;
  for (const match of xml.matchAll(TAG_RE)) {
    const [token, closing, name, selfClosing] = match;
    if (!name) continue;
    const at = match.index ?? 0;
    if (closing) {
      depth -= 1;
      if (depth === 1 && current) {
        out.push({ ...current, end: at + token.length });
        current = null;
      }
      continue;
    }
    if (depth === 1 && !current) {
      if (selfClosing) {
        out.push({ name, start: at, end: at + token.length });
        continue;
      }
      current = { name, start: at };
    }
    if (!selfClosing) depth += 1;
  }
  return out.map((child) => ({ ...child, xml: xml.slice(child.start, child.end) }));
}

/**
 * 名为 name 的元素在 xml 中的所有最外层出现（不进入同名元素内部），兼容自闭合。
 * 比 `<x>[\s\S]*?</x>` 惰性正则可靠：不会把 `<p:spTree>` / `<p:spPr>` 误当 `<p:sp>`，
 * 也不会漏掉 `<a:p/>` 这类自闭合空段。
 */
export function outermostElements(xml, name) {
  const out = [];
  let depth = 0;
  let start = -1;
  for (const match of xml.matchAll(TAG_RE)) {
    const [token, closing, tag, selfClosing] = match;
    if (tag !== name) continue;
    const at = match.index ?? 0;
    if (closing) {
      depth -= 1;
      if (depth === 0 && start >= 0) {
        out.push({ start, end: at + token.length });
        start = -1;
      }
    } else if (selfClosing) {
      if (depth === 0) out.push({ start: at, end: at + token.length });
    } else {
      if (depth === 0) start = at;
      depth += 1;
    }
  }
  return out.map((item) => ({ ...item, xml: xml.slice(item.start, item.end) }));
}

/** 自闭合根元素 `<x:p .../>` 展开成 `<x:p ...></x:p>`，便于往里插子元素。 */
export function expandSelfClosing(xml, tag) {
  const match = xml.match(new RegExp(`^<${tag}((?:\\s[^>]*?)?)\\s*/>$`));
  return match ? `<${tag}${match[1]}></${tag}>` : xml;
}
