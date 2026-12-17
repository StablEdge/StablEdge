import { attr, boolProp, emptyNodeXml, nodeXml, numAttr } from "./docx-xml.mjs";

/**
 * 断行 / 字距相关的段落与 run 属性（B 批自算断行用）。全部是可选字段：
 * 文档（含样式链）没写时不输出，老文档的 inspect 结果逐字不变。
 */

/**
 * 段落级断行开关（ST_OnOff，可被 w:val="0" 显式关闭；undefined = 继承，缺省 Word 视为开）。
 * wordWrap=0 时 WPS 把段末行尾空格算进行宽（h3_trailing_space）。
 */
const PARAGRAPH_FLAGS = ["overflowPunct", "kinsoku", "autoSpaceDE", "autoSpaceDN", "adjustRightInd", "wordWrap"];

const TAB_CLEAR = "clear";

/** w:tabs 的原始条目（含 clear），按文档顺序；样式链合并时直接拼接，最终在 resolveTabStops 里结算。 */
function parseTabStops(pPr) {
  const tabsXml = nodeXml(pPr, "tabs");
  if (!tabsXml) return undefined;
  const out = [];
  for (const m of tabsXml.matchAll(/<w:tab\b[^>]*\/>/g)) {
    const posTwips = numAttr(m[0], "pos");
    if (posTwips === undefined) continue;
    out.push({ kind: attr(m[0], "val") || "left", posTwips, leader: attr(m[0], "leader") || null });
  }
  return out;
}

export function parseParagraphLayoutProps(pPr) {
  const out = {};
  for (const flag of PARAGRAPH_FLAGS) out[flag] = boolProp(pPr, flag);
  out.tabs = parseTabStops(pPr);
  return out;
}

/** w:w 的值：ST_TextScale 为整数百分数，Strict 文档可能写成 "80%"。 */
function scaleOf(wXml) {
  const raw = attr(wXml, "val").replace("%", "");
  if (!raw) return undefined;
  const value = Number(raw);
  return Number.isFinite(value) ? value : undefined;
}

/**
 * 字符间距 w:spacing（twips）/ 缩放 w:w（%）/ 字距调整阈值 w:kern（半磅）；显式 0 也保留（取消样式里继承的值）。
 * 东亚语言 w:lang/@w:eastAsia：WPS 只在它是东亚语言时做行尾标点悬挂（r11）。
 * 字符属性里的 w:snapToGrid：写 0 的字不按字符网格加宽（y48）；行网格不归它管。
 * 上标 / 下标 w:vertAlign：沿样式链继承，baseline 也留着（取消继承来的上标），最后只输出上标 / 下标。
 */
export function parseRunLayoutProps(rPr) {
  return {
    characterSpacingTwips: numAttr(emptyNodeXml(rPr, "spacing"), "val"),
    characterScale: scaleOf(emptyNodeXml(rPr, "w")),
    kernHalfPt: numAttr(emptyNodeXml(rPr, "kern"), "val"),
    langEastAsia: attr(emptyNodeXml(rPr, "lang"), "eastAsia") || undefined,
    snapToGrid: boolProp(rPr, "snapToGrid"),
    vertAlign: attr(emptyNodeXml(rPr, "vertAlign"), "val") || undefined,
  };
}

/** 段落样式逐层合并时制表位拼接（不覆盖），其余字段由 mergeStyle 处理。 */
export function concatTabLayers(...styles) {
  const layers = styles.flatMap((style) => style?.tabs ?? []);
  return layers.length ? layers : undefined;
}

/** 按 ECMA-376 结算制表位：后层同位置覆盖前层，clear 去掉前层同位置的制表位；按位置排序。 */
export function resolveTabStops(raw) {
  const byPos = new Map();
  for (const tab of raw ?? []) {
    if (tab.kind === TAB_CLEAR) byPos.delete(tab.posTwips);
    else byPos.set(tab.posTwips, tab);
  }
  return [...byPos.values()].sort((a, b) => a.posTwips - b.posTwips);
}

const definedFields = (merged, keys) =>
  Object.fromEntries(keys.filter((key) => merged[key] !== undefined).map((key) => [key, merged[key]]));

export function finalParagraphLayoutFields(merged) {
  const tabs = resolveTabStops(merged.tabs);
  return { ...definedFields(merged, PARAGRAPH_FLAGS), ...(tabs.length ? { tabs } : {}) };
}

const VERT_ALIGNS = new Set(["superscript", "subscript"]);

export function finalRunLayoutFields(merged) {
  return {
    ...definedFields(merged, ["characterSpacingTwips", "characterScale", "kernHalfPt", "langEastAsia"]),
    // 只在显式关掉时输出（缺省 = 对齐字符网格），没写的文档输出逐字不变。
    ...(merged.snapToGrid === false ? { snapToGrid: false } : {}),
    ...(VERT_ALIGNS.has(merged.vertAlign) ? { vertAlign: merged.vertAlign } : {}),
  };
}

const COMPRESS_DEFAULT = "doNotCompress";

/**
 * word/settings.xml 里影响断行的文档级设置；都没写时返回 null（inspect 不输出 layoutSettings）。
 * compatibilityMode 取 w:compat/w:compatSetting（缺省由前端按 Word 规则视为 12）。
 */
export function parseLayoutSettings(settingsXml) {
  const xml = String(settingsXml ?? "");
  const compat = xml.match(/<w:compatSetting\b[^>]*\bw:name="compatibilityMode"[^>]*\/>/)?.[0] ?? "";
  const compatMode = numAttr(compat, "val");
  const spacingControl = emptyNodeXml(xml, "characterSpacingControl");
  const characterSpacingControl = spacingControl ? attr(spacingControl, "val") || COMPRESS_DEFAULT : undefined;
  const defaultTabStopTwips = numAttr(emptyNodeXml(xml, "defaultTabStop"), "val");
  // 写了就是不做相邻标点挤压（r13）；没写时不输出，前端按 Word 缺省（挤）处理。
  const noPunctuationKerning = boolProp(xml, "noPunctuationKerning");
  // 写了才让单元格里的行对齐文档网格；没写时单元格行高不吸附网格（y6–y8）。
  const adjustLineHeightInTable = boolProp(xml, "adjustLineHeightInTable");
  // 写了 WPS 就不做行尾标点悬挂（y21：compat 12 / 14 / 15 × 七种可悬挂标点）。
  const useAltKinsokuLineBreakRules = boolProp(xml, "useAltKinsokuLineBreakRules");
  const out = definedFields(
    {
      compatMode,
      characterSpacingControl,
      defaultTabStopTwips,
      noPunctuationKerning,
      adjustLineHeightInTable,
      useAltKinsokuLineBreakRules,
    },
    [
      "compatMode",
      "characterSpacingControl",
      "defaultTabStopTwips",
      "noPunctuationKerning",
      "adjustLineHeightInTable",
      "useAltKinsokuLineBreakRules",
    ],
  );
  return Object.keys(out).length ? out : null;
}
