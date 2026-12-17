/**
 * 嵌套结构的成对扫描与遮蔽（读路径 inspect、写路径 docx-write / docx-run-text、修订定位 docx-review-locate 共用）。
 *
 * - 成对扫描：按同组标签计嵌套深度找顶层元素（段落里的文本框段落、单元格里的嵌套表格都不会截断外层）；
 *   自闭合元素在顶层也算一个（如空段 `<w:p/>`）。
 * - mc:AlternateContent：取第一个 mc:Choice，没有 Choice 时取 mc:Fallback；没被选中的分支整段遮蔽，
 *   同一内容（Choice 的 DrawingML 文本框与 Fallback 的 VML 文本框）不会读两遍。
 * - 文本框内容（w:txbxContent）：段落自身的 run / 文字口径里整段遮蔽，另作锚定对象解析。
 * - 注音字（w:ruby 里的 w:rt）：同样整段遮蔽，正文只算被注字；注音另读进 run.ruby（docx-ruby.mjs）。
 * 遮蔽 = 等长空格替换：偏移不变，遮蔽后串上找到的位置可直接切原串。
 * 不含 mc:AlternateContent / w:txbxContent / w:ruby 的 XML 原样返回（与改动前逐字一致）。
 */

function tagRe(names) {
  return new RegExp(`<(/?)(${names.join("|")})(?=[\\s/>])[^>]*?(/?)>`, "g");
}

/**
 * xml 里 names（带前缀的限定名，如 "w:p"）这组标签的全部顶层元素：{ name, start, end, openEnd }。
 * 同组标签共用一个嵌套深度（段落与表格互相嵌套）；多余的闭合标签忽略，没闭合的尾部不算。
 */
export function topLevelElements(xml, names) {
  const out = [];
  let depth = 0;
  let open = null;
  for (const m of String(xml).matchAll(tagRe(names))) {
    const closing = m[1] === "/";
    const selfClosing = m[3] === "/";
    if (closing) {
      if (depth === 0) continue;
      depth -= 1;
      if (depth === 0) out.push({ ...open, end: m.index + m[0].length });
    } else if (selfClosing) {
      if (depth === 0) out.push({ name: m[2], start: m.index, end: m.index + m[0].length, openEnd: m.index + m[0].length });
    } else {
      if (depth === 0) open = { name: m[2], start: m.index, openEnd: m.index + m[0].length };
      depth += 1;
    }
  }
  return out;
}

function blankRanges(xml, ranges) {
  if (ranges.length === 0) return xml;
  const sorted = [...ranges].sort((a, b) => a.start - b.start);
  let out = "";
  let cursor = 0;
  for (const { start, end } of sorted) {
    if (end <= cursor) continue;
    const from = Math.max(start, cursor);
    out += xml.slice(cursor, from) + " ".repeat(end - from);
    cursor = end;
  }
  return out + xml.slice(cursor);
}

/** 全部 mc:AlternateContent（任意深度）里没被选中的分支区间。 */
function unchosenBranches(xml) {
  const ranges = [];
  const visit = (source, offset) => {
    for (const ac of topLevelElements(source, ["mc:AlternateContent"])) {
      const inner = source.slice(ac.openEnd, ac.end);
      const branches = topLevelElements(inner, ["mc:Choice", "mc:Fallback"]);
      const chosen = branches.find((b) => b.name === "mc:Choice") ?? branches.find((b) => b.name === "mc:Fallback");
      for (const branch of branches) {
        const abs = { start: offset + ac.openEnd + branch.start, end: offset + ac.openEnd + branch.end };
        if (branch === chosen) visit(xml.slice(abs.start, abs.end), abs.start);
        else ranges.push(abs);
      }
    }
  };
  visit(String(xml), 0);
  return ranges;
}

/** 只遮蔽 mc:AlternateContent 没被选中的分支。 */
export function maskAlternateContent(xml) {
  const source = String(xml);
  if (!source.includes("mc:AlternateContent")) return source;
  return blankRanges(source, unchosenBranches(source));
}

/**
 * 段落 / 单元格的遮蔽视图：
 * - alternate：只遮蔽未选中的 AlternateContent 分支（锚定对象从这里解析）；
 * - masked：再遮蔽全部顶层 w:txbxContent 与注音字 w:rt（run 扫描与文字口径用这份）。
 */
export function nestedViews(xml) {
  const source = String(xml);
  const ruby = source.includes("<w:ruby");
  if (!source.includes("mc:AlternateContent") && !source.includes("w:txbxContent") && !ruby) {
    return { alternate: source, masked: source };
  }
  const alternate = maskAlternateContent(source);
  const boxes = topLevelElements(alternate, ["w:txbxContent"]);
  const rubyTexts = ruby ? topLevelElements(alternate, ["w:rt"]) : [];
  return { alternate, masked: blankRanges(alternate, [...boxes, ...rubyTexts]) };
}

/** 段落 run 扫描 / 文字口径用的遮蔽串（见 nestedViews）。 */
export function maskNested(xml) {
  return nestedViews(xml).masked;
}

/**
 * 顶层块（段落 / 表格）成对扫描：[{ tag: "p"|"tbl", index, xml }]，xml 是原串切片。
 * 自闭合空段 `<w:p/>` 也是块（python-docx 等生成器常见，每个空段在 Word 中占一整行）。
 * 未选中的 AlternateContent 分支里的块不算；文本框、单元格里的段落与表格是嵌套块，不在顶层。
 */
export function scanBlocks(xml) {
  const source = String(xml);
  return topLevelElements(maskAlternateContent(source), ["w:p", "w:tbl"]).map((el) => ({
    tag: el.name.slice(2),
    index: el.start,
    xml: source.slice(el.start, el.end),
  }));
}

/**
 * 顶层成对子元素（如表格的 w:tr、行的 w:tc）：[{ index, xml }]，嵌套表格里的同名元素不算；
 * 自闭合的同名元素不算（与改动前的非贪婪扫描一致：空行 / 空格没有内容）。
 */
export function scanChildren(xml, tag) {
  const source = String(xml);
  return topLevelElements(source, [`w:${tag}`])
    .filter((el) => el.end !== el.openEnd)
    .map((el) => ({ index: el.start, xml: source.slice(el.start, el.end) }));
}
