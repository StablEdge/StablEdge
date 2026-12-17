import { attr, boolProp, emptyNodeXml, normalizeHex, numAttr, paragraphOwnProps } from "./docx-xml.mjs";
import { parseParagraphLayoutProps, parseRunLayoutProps } from "./docx-layout-props.mjs";
import { parseParagraphBorderProps } from "./docx-paragraph-borders.mjs";
import { onOffAttr } from "./docx-paragraph-spacing.mjs";

export function parseTheme(themeXml) {
  const colors = new Map();
  // 取 clrScheme 的“内层内容”再遍历子节点：否则带反向引用的正则会先整体匹配外层
  // <a:clrScheme>…</a:clrScheme>（clrScheme 也符合 [A-Za-z0-9]+），导致 dk1/lt1/accent
  // 等子色全部漏解析。
  const scheme = themeXml.match(/<a:clrScheme\b[^>]*>([\s\S]*?)<\/a:clrScheme>/)?.[1] ?? "";
  for (const color of scheme.matchAll(/<a:([A-Za-z0-9]+)\b[^>]*>([\s\S]*?)<\/a:\1>/g)) {
    const srgb = attr(color[2].match(/<a:srgbClr\b[^>]*\/>/)?.[0] ?? "", "val");
    const sys = attr(color[2].match(/<a:sysClr\b[^>]*\/>/)?.[0] ?? "", "lastClr");
    const resolved = normalizeHex(srgb || sys);
    if (resolved) colors.set(color[1], resolved);
  }
  return colors;
}

let themeFonts = { majorLatin: "", minorLatin: "", majorEa: "", minorEa: "" };

/** inspect 每次解析文档后刷新主题字体（拆模块前是 docx.mjs 内的模块级变量直接赋值）。 */
export function setThemeFonts(fonts) {
  themeFonts = fonts;
}

/** 主题里按脚本登记的东亚字体（a:font script=…）缺省取简体中文。 */
const DEFAULT_EA_SCRIPT = "Hans";
/** 东亚语言（BCP 47 主标签 / 地区）→ 主题字体的脚本代码（ECMA-376 20.1.4.1.16 的 script 取值）。 */
const EA_LANG_SCRIPT = { ja: "Jpan", ko: "Hang" };
const EA_HANT_REGIONS = new Set(["tw", "hk", "mo"]);

/**
 * settings.xml 的 w:themeFontLang w:eastAsia 决定主题东亚字体取哪个脚本的字体（a:ea 为空时）：
 * r_feasibility 声明 ja-JP，WPS 标题用主题 Jpan 字体（ＭＳ ゴシック），不是 Hans 的宋体。
 * 没写或认不出时按简体中文（与改动前一致）。
 */
export function themeEastAsiaScript(settingsXml) {
  const tag = String(settingsXml ?? "").match(/<w:themeFontLang\b[^>]*\/?>/)?.[0] ?? "";
  const lang = attr(tag, "eastAsia").toLowerCase();
  if (!lang) return DEFAULT_EA_SCRIPT;
  const [primary, ...rest] = lang.split(/[-_]/);
  if (EA_LANG_SCRIPT[primary]) return EA_LANG_SCRIPT[primary];
  if (primary === "zh" && (rest.includes("hant") || rest.some((part) => EA_HANT_REGIONS.has(part)))) return "Hant";
  return DEFAULT_EA_SCRIPT;
}

/**
 * script：东亚字体取哪个脚本的登记（themeEastAsiaScript）；installed：字体名 → 是否已安装（不传按已安装）。
 * 该脚本没登记、或登记的字体没装时退回简体中文的登记（WPS 实测 s2_python_docx：ja-JP 下正文的主题 Jpan 字体
 * ＭＳ 明朝 没装，WPS 用 Hans 的宋体排；标题的 ＭＳ ゴシック 装了，照用）；两者都没装时仍取简体中文（与改动前一致）。
 */
export function parseThemeFonts(themeXml, script = DEFAULT_EA_SCRIPT, installed = () => true) {
  const scheme = themeXml.match(/<a:fontScheme\b[\s\S]*?<\/a:fontScheme>/)?.[0] ?? "";
  const block = (tag) => scheme.match(new RegExp(`<a:${tag}>[\\s\\S]*?<\\/a:${tag}>`))?.[0] ?? "";
  const latin = (x) => attr(x.match(/<a:latin\b[^>]*\/>/)?.[0] ?? "", "typeface");
  const scriptFont = (x, code) => attr(x.match(new RegExp(`<a:font\\b[^>]*script="${code}"[^>]*\\/>`))?.[0] ?? "", "typeface");
  const eastAsian = (x) => {
    const ea = attr(x.match(/<a:ea\b[^>]*\/>/)?.[0] ?? "", "typeface");
    if (ea) return ea;
    const fallback = scriptFont(x, DEFAULT_EA_SCRIPT);
    const wanted = script === DEFAULT_EA_SCRIPT ? "" : scriptFont(x, script);
    if (!wanted) return fallback;
    if (!fallback || installed(wanted)) return wanted;
    return fallback;
  };
  const cs = (x) => attr(x.match(/<a:cs\b[^>]*\/>/)?.[0] ?? "", "typeface");
  const major = block("majorFont");
  const minor = block("minorFont");
  return {
    majorLatin: latin(major),
    minorLatin: latin(minor),
    majorEa: eastAsian(major),
    minorEa: eastAsian(minor),
    majorCs: cs(major),
    minorCs: cs(minor),
  };
}

function resolveThemeFont(name) {
  if (!name) return "";
  const group = name.startsWith("major") ? "major" : name.startsWith("minor") ? "minor" : "";
  if (!group) return "";
  if (name.includes("EastAsia")) return themeFonts[`${group}Ea`];
  // majorBidi / minorBidi：复杂文种主题字体（a:cs）。
  if (name.includes("Bidi")) return themeFonts[`${group}Cs`] ?? "";
  return themeFonts[`${group}Latin`];
}

export function themeColorKey(name) {
  return {
    background1: "lt1",
    text1: "dk1",
    background2: "lt2",
    text2: "dk2",
    accent1: "accent1",
    accent2: "accent2",
    accent3: "accent3",
    accent4: "accent4",
    accent5: "accent5",
    accent6: "accent6",
    hyperlink: "hlink",
    followedHyperlink: "folHlink",
  }[name] ?? name;
}

function hexToHsl(hex) {
  const [r, g, b] = [0, 2, 4].map((i) => parseInt(hex.slice(i, i + 2), 16) / 255);
  const max = Math.max(r, g, b);
  const min = Math.min(r, g, b);
  const l = (max + min) / 2;
  const d = max - min;
  if (d === 0) return [0, 0, l];
  const s = d / (1 - Math.abs(2 * l - 1));
  let h;
  if (max === r) h = ((g - b) / d) % 6;
  else if (max === g) h = (b - r) / d + 2;
  else h = (r - g) / d + 4;
  return [(h * 60 + 360) % 360, s, l];
}

function hslToHex(h, s, l) {
  const c = (1 - Math.abs(2 * l - 1)) * s;
  const x = c * (1 - Math.abs(((h / 60) % 2) - 1));
  const m = l - c / 2;
  const [r, g, b] =
    h < 60 ? [c, x, 0] : h < 120 ? [x, c, 0] : h < 180 ? [0, c, x] : h < 240 ? [0, x, c] : h < 300 ? [x, 0, c] : [c, 0, x];
  return [r, g, b]
    .map((v) => Math.round(Math.min(1, Math.max(0, v + m)) * 255).toString(16).padStart(2, "0"))
    .join("")
    .toUpperCase();
}

/**
 * 主题色明暗（w:themeTint / w:themeShade、w:themeFillTint / w:themeFillShade，十六进制 00–FF）。
 * WPS 实测（主题 accent1/accent2/text1 × 多档取值）：按 HSL 亮度调整，
 * tint：L' = L·t + (1 − t)；shade：L' = L·s；t、s = 值 / 255，色相与饱和度不变。
 */
export function applyTintShade(hex, tint, shade) {
  const t = tint ? parseInt(tint, 16) : NaN;
  const s = shade ? parseInt(shade, 16) : NaN;
  if (!Number.isFinite(t) && !Number.isFinite(s)) return hex;
  let [h, sat, l] = hexToHsl(hex);
  if (Number.isFinite(t)) l = l * (t / 255) + (1 - t / 255);
  if (Number.isFinite(s)) l = l * (s / 255);
  return hslToHex(h, sat, l);
}

function themeColorOf(theme, themeName, tint, shade) {
  const base = theme.get(themeColorKey(themeName));
  return base ? applyTintShade(base, tint, shade) : "";
}

export function resolveColor(xml, theme) {
  const direct = normalizeHex(attr(xml, "val"));
  const themeName = attr(xml, "themeColor");
  // 带 themeColor 时以主题色为准（w:val 只是给不认主题的读者的回退值）。
  const themed = themeName ? themeColorOf(theme, themeName, attr(xml, "themeTint"), attr(xml, "themeShade")) : "";
  if (themed) return themed;
  if (direct && direct !== "AUTO") return direct;
  return "";
}

/** 底纹填充的主题色（w:shd w:themeFill + themeFillTint / themeFillShade）。 */
export function resolveThemeFill(shdXml, theme) {
  const themeName = attr(shdXml, "themeFill");
  if (!themeName) return "";
  return themeColorOf(theme, themeName, attr(shdXml, "themeFillTint"), attr(shdXml, "themeFillShade"));
}

/** 底纹填充色（w:shd）：fill → 主题填充 → 图案色；都没有（含 fill="auto"）时 null。单元格、段落共用。 */
export function shadingColorOf(shdXml, theme) {
  if (!shdXml) return null;
  const fill = normalizeHex(attr(shdXml, "fill"));
  if (fill) return fill;
  const themeFill = resolveThemeFill(shdXml, theme);
  if (themeFill) return themeFill;
  const direct = resolveColor(shdXml, theme);
  return direct || null;
}

/**
 * 段落底纹（w:pPr/w:shd）：没写 = undefined（继承样式链），写了但没有填充色（auto / nil）= null（取消继承来的底纹）。
 * 不传 theme 时主题色的底纹按没有颜色处理。
 */
function paragraphShading(styleXml, theme) {
  const shdXml = emptyNodeXml(styleXml, "shd");
  if (!shdXml) return undefined;
  if (attr(shdXml, "val") === "nil") return null;
  return shadingColorOf(shdXml, theme ?? new Map()) ?? null;
}

/** 下划线：类型（w:u w:val，none 表示关闭）与颜色（w:color / w:themeColor）。 */
function parseUnderline(uXml, theme) {
  if (!uXml) return {};
  const kind = attr(uXml, "val") || "single";
  if (kind === "none") return { underline: false, underlineStyle: "none" };
  const out = { underline: true, underlineStyle: kind };
  const direct = normalizeHex(attr(uXml, "color"));
  const themeName = attr(uXml, "themeColor");
  const themed = themeName
    ? themeColorOf(theme, themeName, attr(uXml, "themeTint"), attr(uXml, "themeShade"))
    : "";
  // 颜色是 w:u 自身的属性：本层写了 w:u 却没写颜色 = 自动色，不继承样式里的下划线颜色。
  out.underlineColor = themed || (direct && direct !== "AUTO" ? direct : "");
  return out;
}

export function parseRunStyle(styleXml, theme) {
  const colorXml = emptyNodeXml(styleXml, "color");
  const sizeXml = emptyNodeXml(styleXml, "sz");
  const fontXml = emptyNodeXml(styleXml, "rFonts");
  const style = {};
  const bold = boolProp(styleXml, "b");
  const italic = boolProp(styleXml, "i");
  const underline = parseUnderline(emptyNodeXml(styleXml, "u"), theme);
  const color = resolveColor(colorXml, theme);
  const sizeHalfPt = Number(attr(sizeXml, "val")) || undefined;
  // Word 按字符脚本选字体：eastAsia / ascii / hAnsi / cs 四个槽位各自独立继承
  // （只写了 w:ascii 的 run 不会覆盖样式里的 eastAsia），合并后在 finalRunStyle 里得出主字体。
  // ECMA-376：*Theme 属性存在时优先于字面属性（WPS 实测行高印证：Heading 同时带
  // eastAsiaTheme 与 eastAsia="YaHei" 时按主题宋体的度量排行高）。
  const slot = (themeAttr, literalAttr) =>
    resolveThemeFont(attr(fontXml, themeAttr)) || attr(fontXml, literalAttr) || undefined;
  const fonts = {
    eastAsiaFont: slot("eastAsiaTheme", "eastAsia"),
    asciiFont: slot("asciiTheme", "ascii"),
    hAnsiFont: slot("hAnsiTheme", "hAnsi"),
    csFont: slot("cstheme", "cs"),
    // w:hint="eastAsia"：引号、破折号、拉丁-1 符号等歧义字符改用东亚字体。
    fontHint: attr(fontXml, "hint") || undefined,
  };
  if (bold !== undefined) style.bold = bold;
  if (italic !== undefined) style.italic = italic;
  Object.assign(style, underline);
  if (color) style.color = color;
  if (sizeHalfPt) style.sizeHalfPt = sizeHalfPt;
  for (const [key, value] of Object.entries(fonts)) if (value) style[key] = value;
  for (const [key, value] of Object.entries(parseRunLayoutProps(styleXml))) {
    if (value !== undefined) style[key] = value;
  }
  return style;
}

/** 段落边框色（w:color / w:themeColor）；auto 或没写时取主题 dk1（与表格边框同口径），都没有返回 ""。 */
function paragraphBorderColor(edgeXml, theme) {
  if (!theme) return normalizeHex(attr(edgeXml, "color"));
  const themed = themeColorOf(theme, attr(edgeXml, "themeColor"), attr(edgeXml, "themeTint"), attr(edgeXml, "themeShade"));
  return themed || normalizeHex(attr(edgeXml, "color")) || theme.get("dk1") || "";
}

/** theme：解析段落边框颜色用；不传时主题色的边框按没有颜色处理。 */
export function parseParagraphStyle(pPrXml, theme) {
  // 段落标记的字符属性（w:pPr/w:rPr）不是段落属性：y48 实测其中的 snapToGrid=0 不关行网格。
  const styleXml = paragraphOwnProps(pPrXml);
  const jcXml = emptyNodeXml(styleXml, "jc");
  const spacingXml = emptyNodeXml(styleXml, "spacing");
  const indXml = emptyNodeXml(styleXml, "ind");
  return {
    align: attr(jcXml, "val") || undefined,
    marginTopTwips: numAttr(spacingXml, "before"),
    marginBottomTwips: numAttr(spacingXml, "after"),
    // 段前 / 段后「自动」、按行数写的段距（1/100 行）与 contextualSpacing：只在 docx-paragraph-spacing.mjs 结算时用，不进 inspect 输出。
    beforeAutospacing: onOffAttr(spacingXml, "beforeAutospacing"),
    afterAutospacing: onOffAttr(spacingXml, "afterAutospacing"),
    beforeLines: numAttr(spacingXml, "beforeLines"),
    afterLines: numAttr(spacingXml, "afterLines"),
    contextualSpacing: boolProp(styleXml, "contextualSpacing"),
    lineTwips: numAttr(spacingXml, "line"),
    lineRule: attr(spacingXml, "lineRule") || undefined,
    leftIndentTwips: numAttr(indXml, "left"),
    rightIndentTwips: numAttr(indXml, "right"),
    firstLineIndentTwips: numAttr(indXml, "firstLine"),
    // 字符单位缩进（1/100 字符）：OOXML 规定 *Chars 优先于 twips 值，随字号缩放。
    leftIndentChars: numAttr(indXml, "leftChars"),
    rightIndentChars: numAttr(indXml, "rightChars"),
    firstLineIndentChars: numAttr(indXml, "firstLineChars"),
    // 悬挂缩进：首行相对其余行左移。与 firstLine 互斥且优先。
    hangingIndentTwips: numAttr(indXml, "hanging"),
    hangingIndentChars: numAttr(indXml, "hangingChars"),
    // 分页控制开关（可被 w:val="0" 显式关闭，undefined 表示继承）。
    pageBreakBefore: boolProp(styleXml, "pageBreakBefore"),
    keepNext: boolProp(styleXml, "keepNext"),
    keepLines: boolProp(styleXml, "keepLines"),
    // 孤行控制（缺省 true）：段落跨页时页首/页尾至少保留 2 行。
    widowControl: boolProp(styleXml, "widowControl"),
    // 行是否对齐文档的行网格（缺省 true，段落可显式关闭；字符网格不归它管，见 run 的 snapToGrid）。
    snapToGrid: boolProp(styleXml, "snapToGrid"),
    // 段落底纹填充色（去掉段落标记 rPr 后的 w:shd；那里的 w:shd 是段落标记的字符底纹）。
    shadingColor: paragraphShading(styleXml, theme),
    // 断行开关与制表位（docx-layout-props.mjs）。
    ...parseParagraphLayoutProps(styleXml),
    // 段落边框按边摊平（borderTop …），只在 docx-paragraph-borders.mjs 结算时用，不进 inspect 输出。
    ...parseParagraphBorderProps(styleXml, (edgeXml) => paragraphBorderColor(edgeXml, theme)),
  };
}
