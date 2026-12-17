import type { DocxRun } from "../../../generated/commands";
import type { DocxReviewView } from "../constants";
import { EAST_ASIAN_CHAR_RE } from "./docxLayout";
import { runReviewDisplay } from "./review/docxReviewModel";

/**
 * 字体栈与按字符选字体槽位：
 * - CSS 字体栈 = 请求字体 + inspect 下发的回退（fontFallbacks：缺字体时系统替换表 / 字符集缺省字体 / 宋体，
 *   东亚槽位西文字体时追加 CJK 缺省字体），浏览器按顺序取第一个已安装且有字形的字体；
 * - 槽位选择按 Word 的字符分类：东亚字符 → eastAsia；ASCII → ascii；其余西文 → hAnsi；复杂文种 → cs；
 *   w:hint="eastAsia" 时歧义字符改归东亚（WPS 实测：Times New Roman+宋体、Arial+黑体 × 10.5/16pt，
 *   见 office-worker/probes/fidelity 的 hint 样例；é 等带调字母不受影响）。
 */

const fallbackRegistry = new Map<string, string[]>();
/** 西文槽位（ascii / hAnsi）另有回退栈的缺字体（inspect 的 latinFontFallbacks）。 */
const latinFallbackRegistry = new Map<string, string[]>();

type FallbackMap = Partial<Record<string, string[]>> | null | undefined;

function fill(registry: Map<string, string[]>, fallbacks: FallbackMap): void {
  if (!fallbacks) return;
  for (const [name, stack] of Object.entries(fallbacks)) {
    if (Array.isArray(stack)) registry.set(name.toLowerCase(), stack);
  }
}

/**
 * 注册 inspect 下发的回退栈（键为文档里出现的字体名，大小写不敏感）。
 * latinFallbacks：西文槽位另有栈的字体（缺字体时汉字走 SimSun、西文走 Arial，WPS 实测）。
 */
export function registerDocxFontFallbacks(
  fallbacks: FallbackMap,
  latinFallbacks?: FallbackMap,
): void {
  fill(fallbackRegistry, fallbacks);
  fill(latinFallbackRegistry, latinFallbacks);
}

/** 这个字体在西文槽位上是否用另一条回退栈。 */
export function hasLatinFallback(name: string | null | undefined): boolean {
  return Boolean(name && latinFallbackRegistry.get(name.toLowerCase())?.length);
}

function quoteFont(name: string): string {
  return `"${name.replace(/["\\]/g, "")}"`;
}

/**
 * 字体名 → CSS font-family 值（请求名在前，回退依次在后，逐个加引号）；无字体名返回 undefined。
 * 没有回退的字体原样输出（与引入回退栈前的渲染结果逐字一致）。
 * latin：西文槽位的字段（splitFontSegments 的 latin），有西文栈时用它。
 */
export function cssFontFamily(name: string | null | undefined, latin = false): string | undefined {
  if (!name) return undefined;
  const key = name.toLowerCase();
  const stack = (latin && latinFallbackRegistry.get(key)) || fallbackRegistry.get(key);
  if (!stack?.length) return name;
  return [name, ...stack].map(quoteFont).join(", ");
}

/**
 * w:hint="eastAsia" 时归东亚字体的歧义字符：拉丁-1 符号、拼音用的带调字母与音标、声调符号、希腊字母（Α–Ω、α–ω）、西里尔，
 * 以及 U+2000–22FF 整段（通用标点、上下标、货币、类字母符号、数字形式、箭头、数学运算符）。
 * y32_hint_slot / y32_hint_slot2（WPS 实测，Times New Roman+宋体 / Calibri+黑体 × 10.5 / 16pt，每个字写 / 不写 hint
 * 各排一段，由第 1 行字数反推字宽）：≥ ≤ ≠ ≈ ∞ ∑ √ ∩ Ⅰ ⅰ ⅱ ⅓ € ₁ α β π μ Δ Ω ˇ ˉ ˊ ˋ ˙ 写 hint 后都是东亚字体的 1em，
 * ā ē ě ī ń ň ō ū ɑ ɡ 是东亚字体的 0.5em，ƒ 在 Calibri+黑体 下由 0.3em 变 0.55em；
 * à á è é ê ì í ò ó ù ú ü ñ ç œ ł č ǎ ǐ ǒ ǔ ǖ ǘ ǚ ǜ £ © µ 写不写都用西文字体。
 * 东亚字体里没有的字（⁰ ₁，黑体的 ™）WPS 另有缺字回退，宽度与浏览器的回退不同，未处理。
 * 带调字母、音标、声调符号按实测到的字逐个列，没测过的不动；希腊字母测了 6 个、按整张字母表算。
 */
const HINT_EAST_ASIAN_RE =
  /[\u00A1\u00A4\u00A7\u00A8\u00AA\u00AD\u00AF\u00B0-\u00B4\u00B6-\u00BA\u00BC-\u00BF\u00D7\u00F7\u0101\u0113\u011B\u012B\u0144\u0148\u014D\u016B\u0192\u0251\u0261\u02C7\u02C9-\u02CB\u02D9\u0391-\u03A9\u03B1-\u03C9\u0400-\u04FF\u2000-\u22FF]/;
/** 复杂文种：希伯来、阿拉伯（含叙利亚 / 它拿等相邻区段）、泰文与对应的表现形式区。 */
const COMPLEX_SCRIPT_RE = /[\u0590-\u08FF\u0E00-\u0E7F\uFB1D-\uFDFF\uFE70-\uFEFF]/;

export type DocxFontSlot = "eastAsia" | "ascii" | "hAnsi" | "cs";

export function fontSlotOf(ch: string, hint: string | null | undefined): DocxFontSlot {
  if (EAST_ASIAN_CHAR_RE.test(ch)) return "eastAsia";
  if (hint === "eastAsia" && HINT_EAST_ASIAN_RE.test(ch)) return "eastAsia";
  if (COMPLEX_SCRIPT_RE.test(ch)) return "cs";
  if (ch.charCodeAt(0) < 0x80) return "ascii";
  return "hAnsi";
}

/** 槽位 → 该 run 的字体名（缺槽位按 Word 的顺序回落：hAnsi→ascii，cs→西文，西文→主字体）。 */
export function slotFontOf(run: DocxRun, slot: DocxFontSlot): string | null {
  const style = run.style;
  const latin = style.latinFontFamily ?? style.fontFamily ?? null;
  if (slot === "eastAsia") return style.fontFamily ?? latin;
  if (slot === "hAnsi") return style.hAnsiFontFamily ?? latin;
  if (slot === "cs") return style.csFontFamily ?? latin;
  return latin;
}

/** 一段文字两端紧邻的字（可以在别的 run 里）是不是「西文槽位的非空白字」；段首 / 段末为 false。 */
export interface DocxSpaceEdges {
  before: boolean;
  after: boolean;
}
export type DocxRunSpaceEdges = Record<"text" | "deleted", DocxSpaceEdges>;

const NO_EDGES: DocxSpaceEdges = { before: false, after: false };
const SPACE = " ";
const NO_BREAK_SPACE = "\u00a0";
const WHITESPACE_RE = /\s/;

const latinNeighbor = (ch: string | undefined, hint: string | null | undefined): boolean =>
  ch !== undefined && !WHITESPACE_RE.test(ch) && fontSlotOf(ch, hint) !== "eastAsia";

/**
 * 按槽位字体切分文本。
 * 半角空格（y29，WPS 实测 Times New Roman+宋体 / Calibri+黑体 × 10.5 / 16pt）：前后紧邻的两个字都是西文槽位的
 * 非空白字时用西文字体，其余（挨着汉字 / 全角标点、挨着另一个空格、段首）用东亚字体（宋体 / 黑体的空格 0.5em）；
 * 邻字跨 run 照样算（edges），与空格所在 run 的 hint 无关。不间断空格 U+00A0 按 hAnsi 槽位的西文字体排（h4_tail_space_c15，
 * 宋体 + Times 14pt 段末 4 个：WPS 每个 0.25em，是 Times 的空格；跟随前面的汉字用宋体则是 1em）。其余空白跟随前一段。
 * hint 归东亚的弯引号 / 间隔号按东亚字体的自然步进（全角 1em）排版：真实文档的 WPS PDF 里
 * 这类引号均为 0.99～1.02em；探针样例里的 0.562em 来自连续 8 个同向引号的标点挤压，不是 hint 规则。
 */
export interface DocxFontSegment {
  text: string;
  font: string | null;
  /** 西文槽位且该字体另有西文回退栈（cssFontFamily 的 latin）；其余情况不出现。 */
  latin?: true;
}

export function splitFontSegments(
  run: DocxRun,
  text: string,
  edges: DocxSpaceEdges = NO_EDGES,
): DocxFontSegment[] {
  const hint = run.style.fontHint;
  const segments: DocxFontSegment[] = [];
  const chars = Array.from(text);
  chars.forEach((ch, i) => {
    const last = segments[segments.length - 1];
    let slot: DocxFontSlot;
    if (ch === SPACE) {
      const before = i === 0 ? edges.before : latinNeighbor(chars[i - 1], hint);
      const after = i === chars.length - 1 ? edges.after : latinNeighbor(chars[i + 1], hint);
      slot = before && after ? "ascii" : "eastAsia";
    } else if (last && ch !== NO_BREAK_SPACE && WHITESPACE_RE.test(ch)) {
      last.text += ch;
      return;
    } else {
      slot = fontSlotOf(ch, hint);
    }
    const font = slotFontOf(run, slot);
    const latin = (slot === "ascii" || slot === "hAnsi") && hasLatinFallback(font);
    if (last && last.font === font && Boolean(last.latin) === latin) last.text += ch;
    else segments.push(latin ? { text: ch, font, latin } : { text: ch, font });
  });
  return segments;
}

const firstChar = (text: string): string => String.fromCodePoint(text.codePointAt(0)!);
const lastChar = (text: string): string => {
  const tail = text.charCodeAt(text.length - 1);
  return text.slice(tail >= 0xdc00 && tail <= 0xdfff ? -2 : -1);
};

/**
 * 段落里每个 run 的正文 / 被删文字两端的邻字（按当前修订视图显示的文字顺序：正文在前、被删文字在后）。
 * 没有任何一段文字以半角空格开头或结尾时返回 null（邻字用不上）。
 */
export function paragraphSpaceEdges(
  runs: readonly DocxRun[],
  view: DocxReviewView,
): Map<string, DocxRunSpaceEdges> | null {
  const parts: { text: string; hint: string | null | undefined; edges: DocxSpaceEdges }[] = [];
  const out = new Map<string, DocxRunSpaceEdges>();
  let needed = false;
  for (const run of runs) {
    const display = runReviewDisplay(run, view);
    const hint = run.style.fontHint;
    const entry: DocxRunSpaceEdges = { text: { ...NO_EDGES }, deleted: { ...NO_EDGES } };
    out.set(run.id, entry);
    for (const [text, edges] of [
      [display.text, entry.text],
      [display.deletedText ?? "", entry.deleted],
    ] as const) {
      if (!text) continue;
      needed ||= text.startsWith(SPACE) || text.endsWith(SPACE);
      parts.push({ text, hint, edges });
    }
  }
  if (!needed) return null;
  parts.forEach((part, i) => {
    const prev = parts[i - 1];
    const next = parts[i + 1];
    part.edges.before = prev ? latinNeighbor(lastChar(prev.text), prev.hint) : false;
    part.edges.after = next ? latinNeighbor(firstChar(next.text), next.hint) : false;
  });
  return out;
}
