import { createFontFallback, LATIN_SLOT, parseFontTable, systemFontMap } from "./docx-font-fallback.mjs";
import { fontMetricsFor } from "./docx-fonts.mjs";
import { layoutMetricsTable } from "./docx-layout-metrics.mjs";
import { measuredLayoutMetrics, measuredWesternFromEastAsian } from "./docx-layout-metrics-data.mjs";
import { attr } from "./docx-xml.mjs";

const FONT_TABLE_DEFAULT = "word/fontTable.xml";

/** document.xml.rels 里 fontTable 关系的目标部件（相对 word/），没有时用 Word 缺省路径。 */
function fontTablePath(relsXml) {
  for (const rel of String(relsXml).matchAll(/<Relationship\b[^>]*\/>/g)) {
    if (!attr(rel[0], "Type").endsWith("/fontTable")) continue;
    const target = attr(rel[0], "Target").replace(/^\/+/, "");
    return target.startsWith("word/") ? target : `word/${target}`;
  }
  return FONT_TABLE_DEFAULT;
}

/** 遍历模型里所有 run 样式与单元格样式（含单元格内段落、单元格内嵌块）。 */
function forEachStyle(blocks, visit) {
  for (const block of blocks ?? []) {
    if (block.kind === "paragraph") {
      for (const run of block.runs ?? []) visit(run.style);
    } else if (block.kind === "table") {
      for (const row of block.rows ?? []) {
        for (const cell of row.cells ?? []) {
          if (cell.style) visit(cell.style);
          for (const paragraph of cell.paragraphs ?? []) for (const run of paragraph.runs ?? []) visit(run.style);
          forEachStyle(cell.blocks, visit);
        }
      }
    }
  }
}

/**
 * 文档实际用到的字体（东亚 / 西文 / 复杂文种槽位）→ 度量与回退栈。
 * - fontMetrics：请求字体已安装用它自己的度量；缺字体先查自有实测表：有行高就用，实测「按回退字体排」的
 *   直接用回退栈第一个已安装字体的度量；实测表没量过的再查 WPS 自带的缺字体排版度量表（这时才读），
 *   还没有就用回退栈的度量（前端按请求名查行高）。回退用到的字体也各自下发一份度量。
 *   两张表各有开关，互相独立。度量取自回退栈、而西文字由西文回退栈里的非东亚字体来画时，
 *   附 westernLineFont：有字的纯西文行按那款字体的度量排。
 * - fontFallbacks：{ 请求名: [追加在其后的已安装字体…] }，只列有回退的字体；全文都没有时不输出该字段。
 * - latinFontFallbacks：西文槽位用到的字体、其西文回退栈与 fontFallbacks 不同时才列（前端西文字段用它）；
 *   例：缺字体同时用在东亚与西文槽位时，汉字走 SimSun、西文走 Arial（WPS 实测），一条合并的栈表达不了。
 */
export async function documentFonts(blocks, styles, zip, relsXml, options = {}) {
  const usage = new Map();
  const add = (name, slot) => {
    if (!name) return;
    if (!usage.has(name)) usage.set(name, new Set());
    usage.get(name).add(slot);
  };
  const defaults = styles.defaultRun ?? {};
  add(defaults.eastAsiaFont ?? defaults.asciiFont ?? defaults.hAnsiFont, "eastAsia");
  add(defaults.asciiFont, LATIN_SLOT);
  add(defaults.hAnsiFont, LATIN_SLOT);
  add(defaults.csFont, "cs");
  forEachStyle(blocks, (style) => {
    // 主字体也画 CJK 字段（渲染层按脚本切分），按东亚槽位解析回退。
    add(style.fontFamily, "eastAsia");
    add(style.latinFontFamily, LATIN_SLOT);
    add(style.hAnsiFontFamily, LATIN_SLOT);
    add(style.csFontFamily, "cs");
  });
  // 注册表读取（子进程）与系统字体扫描（同步）并行：先发起读取，再取请求字体的度量（首次触发扫描）。
  const systemPending = options.system ? Promise.resolve(options.system) : systemFontMap();
  const metricsFor = options.metricsFor ?? fontMetricsFor;
  const requestedMetrics = metricsFor([...usage.keys()]);
  const fontTableXml = (await zip.file(fontTablePath(relsXml))?.async("string")) ?? "";
  const system = await systemPending;
  const resolve = createFontFallback(system, parseFontTable(fontTableXml), options);
  const measured = options.measuredMetrics ?? measuredLayoutMetrics();
  const westernFromEastAsian = options.westernFromEastAsian ?? measuredWesternFromEastAsian();
  let wpsTable = options.layoutMetrics ?? null;
  const layoutMetricsOf = (key) =>
    measured.has(key) ? measured.get(key) : (wpsTable ??= layoutMetricsTable(system.layoutAppRoot)).get(key);
  const fontFallbacks = {};
  const latinFontFallbacks = {};
  const names = new Set();
  for (const [name, slots] of usage) {
    const stack = [...new Set([...slots].flatMap((slot) => resolve(name, slot)))];
    if (!stack.length) continue;
    fontFallbacks[name] = stack;
    for (const fallback of stack) names.add(fallback);
    if (!slots.has(LATIN_SLOT)) continue;
    const latin = resolve(name, LATIN_SLOT);
    if (latin.length && latin.join("\u0000") !== stack.join("\u0000")) latinFontFallbacks[name] = latin;
  }
  const fontMetrics = { ...requestedMetrics, ...metricsFor([...names].filter((name) => !requestedMetrics[name])) };
  for (const [name, stack] of Object.entries(fontFallbacks)) {
    if (fontMetrics[name]) continue;
    const layout = layoutMetricsOf(name.toLowerCase());
    if (layout) {
      fontMetrics[name] = layout;
      continue;
    }
    const used = stack.find((fallback) => fontMetrics[fallback]);
    if (!used) continue;
    // 西文字由西文回退里的非东亚字体来画时，纯西文行按它的度量排（WPS 实测 bb3 / bb4：缺失的方正舒体 /
    // STSong 纯西文行 12pt 13.8、16pt 18.36，即 Arial 的行高；汉字行仍是宋体的 15.6 / 20.76）。
    // 实测表登记的少数字体例外：西文字母仍由东亚回退来画。
    const western = westernFromEastAsian.has(name.toLowerCase())
      ? null
      : latinFontFallbacks[name]?.find((fallback) => fontMetrics[fallback]);
    fontMetrics[name] =
      western && western !== used && fontMetrics[western].hasCjkName !== true
        ? { ...fontMetrics[used], westernLineFont: western }
        : fontMetrics[used];
  }
  if (!Object.keys(fontFallbacks).length) return { fontMetrics };
  return Object.keys(latinFontFallbacks).length
    ? { fontMetrics, fontFallbacks, latinFontFallbacks }
    : { fontMetrics, fontFallbacks };
}
