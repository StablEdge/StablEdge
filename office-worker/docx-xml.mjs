// docx 正则级 XML 小工具：inspect 与写入路径共用，不含任何样式语义。

export function toBuffer(base64) {
  return Buffer.from(String(base64), "base64");
}

export function escapeXml(value) {
  return String(value)
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;");
}

export function attr(xml, name) {
  return xml.match(new RegExp(`\\b(?:\\w+:)?${name}="([^"]*)"`))?.[1] ?? "";
}

// 数值属性：显式写了值（含 0）才返回数字，否则 undefined。
// 不能用 `Number(...) || undefined`——w:ind w:firstLineChars="0" 这类显式 0 是
// “取消继承样式的缩进”，吞掉 0 会让样式表里的缩进错误地保留。
export function numAttr(xml, name) {
  const raw = xml.match(new RegExp(`\\b(?:\\w+:)?${name}="([^"]*)"`))?.[1];
  if (raw === undefined || raw === "") return undefined;
  const value = Number(raw);
  return Number.isFinite(value) ? value : undefined;
}

export function nodes(xml, tag) {
  return [...xml.matchAll(new RegExp(`<w:${tag}(?:\\s[^>]*)?>[\\s\\S]*?<\\/w:${tag}>`, "g"))];
}

/** 容器（单元格 / 批注）里的段落扫描，同样兼容自闭合空段 `<w:p/>`。 */
export const PARAGRAPH_SCAN_RE = /<w:p(?:\s[^>]*)?\/>|<w:p(?:\s[^>]*)?>[\s\S]*?<\/w:p>/g;

export function unescapeXml(value) {
  return String(value)
    .replaceAll("&lt;", "<")
    .replaceAll("&gt;", ">")
    .replaceAll("&quot;", "\"")
    .replaceAll("&apos;", "'")
    .replaceAll("&amp;", "&");
}

export function textOf(xml) {
  return [...xml.matchAll(/<w:t(?:\s[^>]*)?>[\s\S]*?<\/w:t>|<w:p?tab\b[^>]*\/>|<w:br\b[^>]*\/>|<w:cr\b[^>]*\/>/g)]
    .map((m) => {
      const token = m[0];
      // 绝对位置制表符 w:ptab 也是一个制表符；停靠位置另算（docx-ptab.mjs）。
      if (token.startsWith("<w:tab") || token.startsWith("<w:ptab")) return "\t";
      if (token.startsWith("<w:br")) {
        // 分页符/分栏符不是文本换行：作为段落分页标记单独解析（见 hasLeadingPageBreak）。
        const type = attr(token, "type");
        return type === "page" || type === "column" ? "" : "\n";
      }
      if (token.startsWith("<w:cr")) return "\n";
      return unescapeXml(token.replace(/^<w:t(?:\s[^>]*)?>/, "").replace(/<\/w:t>$/, ""));
    })
    .join("");
}

/** 段内是否有显式分页符（w:br type="page"）。Word 中它使后续内容另起一页。 */
export function hasPageBreak(pXml) {
  return /<w:br\b[^>]*\bw:type="page"[^>]*\/>/.test(pXml);
}

// 单元格可能包含多个段落（如多行代码/结构块），需按段落用换行拼接，
// 否则会被挤成一行，内容与高度都会与 Word 不一致。
export function cellTextOf(cellXml) {
  const paras = [...cellXml.matchAll(/<w:p(?:\s[^>]*)?>[\s\S]*?<\/w:p>/g)];
  if (paras.length <= 1) return textOf(cellXml);
  return paras.map((m) => textOf(m[0])).join("\n");
}

export function nodeXml(xml, tag) {
  return xml.match(new RegExp(`<w:${tag}(?:\\s[^>]*)?>[\\s\\S]*?<\\/w:${tag}>`))?.[0] ?? "";
}

export function emptyNodeXml(xml, tag) {
  return xml.match(new RegExp(`<w:${tag}\\b[^>]*/>`))?.[0] ?? "";
}

/**
 * 第一个 `<w:tag>` 元素（自闭合或成对），按同名标签数嵌套找配对的闭合标签；没有或不闭合返回 ""。
 * 与 nodeXml 的区别：w:rPr 里的 w:rPrChange 还套着一层 w:rPr，非贪婪匹配会截在内层闭合处。
 */
export function balancedNodeXml(xml, tag) {
  const re = new RegExp(`<(/?)w:${tag}(?=[\\s/>])[^>]*?(/?)>`, "g");
  let start = -1;
  let depth = 0;
  for (const m of String(xml).matchAll(re)) {
    const closing = m[1] === "/";
    const selfClosing = m[2] === "/";
    if (start < 0) {
      if (closing) continue;
      if (selfClosing) return m[0];
      start = m.index;
      depth = 1;
      continue;
    }
    if (closing) depth -= 1;
    else if (!selfClosing) depth += 1;
    if (depth === 0) return xml.slice(start, m.index + m[0].length);
  }
  return "";
}

/**
 * 全部顶层成对 `<w:tag>…</w:tag>`（按同名标签嵌套配对，跳过自闭合），返回 `{ xml, index }`。
 * 与 nodes 的区别同 balancedNodeXml：w:sectPrChange 里那层旧 w:sectPr 不会截断外层。
 */
export function pairedNodesXml(xml, tag) {
  const re = new RegExp(`<(/?)w:${tag}(?=[\\s/>])[^>]*?(/?)>`, "g");
  const out = [];
  let start = -1;
  let depth = 0;
  for (const m of String(xml).matchAll(re)) {
    if (m[2] === "/") continue;
    if (m[1] !== "/") {
      if (depth === 0) start = m.index;
      depth += 1;
    } else if (depth > 0) {
      depth -= 1;
      if (depth === 0) out.push({ xml: xml.slice(start, m.index + m[0].length), index: start });
    }
  }
  return out;
}

const PROPERTY_CHANGE_TAGS = "rPrChange|pPrChange|tcPrChange|tblPrChange|trPrChange|sectPrChange";
const PROPERTY_REVISION_RE = new RegExp(
  `<w:(${PROPERTY_CHANGE_TAGS})\\b[^>]*\\/>|<w:(${PROPERTY_CHANGE_TAGS})(?:\\s[^>]*)?>[\\s\\S]*?<\\/w:\\2>`,
  "g",
);

/**
 * 去掉格式修订（w:rPrChange / w:pPrChange / w:tcPrChange / w:tblPrChange / w:trPrChange / w:sectPrChange）：
 * 里面是修订前的旧格式，不是当前格式。
 */
export function stripPropertyRevisions(xml) {
  return String(xml).replace(PROPERTY_REVISION_RE, "");
}

/** 当前格式：按嵌套配对取整个属性元素（rPr / pPr / tcPr / tblPr / trPr / sectPr），再去掉修订前的旧格式。 */
export function currentProps(xml, tag) {
  return stripPropertyRevisions(balancedNodeXml(xml, tag));
}

/**
 * 段落自己的属性：w:pPr 去掉里面那层 w:rPr（段落标记的字符属性）。
 * 两层有同名元素（snapToGrid、spacing、shd …），按标签名在整个 w:pPr 里找会把标记的字符属性当成段落属性。
 */
export function paragraphOwnProps(pPr) {
  const xml = String(pPr ?? "");
  if (!xml.includes("<w:rPr")) return xml;
  const mark = balancedNodeXml(xml, "rPr");
  return mark ? xml.replace(mark, "") : xml;
}

export function mergeStyle(...styles) {
  const out = {};
  for (const style of styles) {
    if (!style) continue;
    for (const [key, value] of Object.entries(style)) {
      if (value !== undefined) out[key] = value;
    }
  }
  return out;
}

export function boolProp(styleXml, tag) {
  const xml = styleXml.match(new RegExp(`<w:${tag}\\b[^>]*(?:/>|>[\\s\\S]*?<\\/w:${tag}>)`))?.[0] ?? "";
  if (!xml) return undefined;
  const value = attr(xml, "val");
  // ST_OnOff：0 / false / off 为关；none 不是 ST_OnOff 取值，但 WPS 实测按“关”处理（w:b w:val="none" 不加粗）。
  return !(value === "0" || value === "false" || value === "off" || value === "none");
}

/**
 * 颜色值（ST_HexColorRGB）→ 6 位大写十六进制；不是颜色（auto、空、非十六进制）时返回 ""。
 * 不规范的写法按 WPS 容错：带 # 前缀去掉；不足 6 位按数值左补 0（t_tdf57589：#f00ff 画成 0F00FF 蓝、#fffff 画成 0FFFFF 青）。
 */
export function normalizeHex(value) {
  const raw = String(value || "").trim().replace(/^#/, "");
  return /^[0-9a-fA-F]{1,6}$/.test(raw) ? raw.padStart(6, "0").toUpperCase() : "";
}

const MIN_BORDER_EIGHTH_PT = 2;

/** 边框粗细（1/8 磅）：没写或不是数字时 fallback；写了但小于 2（含 0）按最细的 2 画（WPS 照画，t_tdf57589 的 sz="0" 单元格边框）。 */
export function borderSizeEighthPt(edgeXml, fallback) {
  const raw = attr(edgeXml, "sz");
  const size = raw === "" ? NaN : Number(raw);
  if (!Number.isFinite(size)) return fallback;
  return Math.max(MIN_BORDER_EIGHTH_PT, size);
}
