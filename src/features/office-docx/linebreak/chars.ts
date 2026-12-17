import {
  LB_APOSTROPHE,
  LB_ASCII_HANG_CHARS,
  LB_BREAK_AFTER_ASCII,
  LB_CLOSE_CHARS,
  LB_CURLY_QUOTES,
  LB_HANG_CHARS,
  LB_HINT_EAST_ASIAN_CHARS,
  LB_NO_END_CHARS,
  LB_NEWLINE_CHAR,
  LB_NO_START_CHARS,
  LB_OPEN_CHARS,
  LB_TAB_CHAR,
  LB_WEAK_NO_END_CHARS,
  LB_WEAK_NO_START_CHARS,
  LB_WORD_LETTER_RE,
} from "./constants";

/** 断行规则用的字符分类（各类的边界来自 WPS 实测，样例见 office-worker/probes/fidelity/gen）。 */

const NO_START = new Set(LB_NO_START_CHARS);
const NO_END = new Set(LB_NO_END_CHARS);
const WEAK_NO_START = new Set(LB_WEAK_NO_START_CHARS);
const WEAK_NO_END = new Set(LB_WEAK_NO_END_CHARS);
const CLOSE = new Set(LB_CLOSE_CHARS);
const OPEN = new Set(LB_OPEN_CHARS);
const HANG = new Set(LB_HANG_CHARS);
const ASCII_HANG = new Set(LB_ASCII_HANG_CHARS);
const CURLY = new Set(LB_CURLY_QUOTES);
const HINT_EA = new Set(LB_HINT_EAST_ASIAN_CHARS);

const ASCII_LIMIT = 0x80;
const CJK_EXT_A_START = 0x3400;
const CJK_UNIFIED_END = 0x9fff;
const CJK_COMPAT_START = 0xf900;
const CJK_COMPAT_END = 0xfaff;
const CJK_SYMBOLS_START = 0x3000;
const CJK_SYMBOLS_END = 0x303f;
const FULLWIDTH_START = 0xff00;
const FULLWIDTH_END = 0xffef;
const ASCII_ALNUM_RE = /^[0-9A-Za-z]$/;
const ASCII_DIGIT_RE = /^[0-9]$/;

const codeOf = (ch: string): number => ch.codePointAt(0) ?? 0;

export function isIdeograph(ch: string): boolean {
  const c = codeOf(ch);
  return (
    (c >= CJK_EXT_A_START && c <= CJK_UNIFIED_END) || (c >= CJK_COMPAT_START && c <= CJK_COMPAT_END)
  );
}

/** 全角字：表意字、CJK 符号、全角形式、全角标点（含弯引号）。字符网格增量只加在全角字上。 */
export function isWide(ch: string): boolean {
  const c = codeOf(ch);
  return (
    isIdeograph(ch) ||
    (c >= CJK_SYMBOLS_START && c <= CJK_SYMBOLS_END) ||
    (c >= FULLWIDTH_START && c <= FULLWIDTH_END) ||
    CLOSE.has(ch) ||
    OPEN.has(ch)
  );
}

export const isAscii = (ch: string): boolean => codeOf(ch) < ASCII_LIMIT;
export const isAsciiAlnum = (ch: string): boolean => ASCII_ALNUM_RE.test(ch);
export const isAsciiDigit = (ch: string): boolean => ASCII_DIGIT_RE.test(ch);
export const isClosePunct = (ch: string): boolean => CLOSE.has(ch);
export const isOpenPunct = (ch: string): boolean => OPEN.has(ch);
export const isHangPunct = (ch: string): boolean => HANG.has(ch);
export const isAsciiHangPunct = (ch: string): boolean => ASCII_HANG.has(ch);
/** 西文词里的字：ASCII，以及拉丁 / 西里尔 / 希腊字母（y25）。两个这样的字之间不断行。 */
const isWordChar = (ch: string): boolean => isAscii(ch) || LB_WORD_LETTER_RE.test(ch);
export const isSqueezablePunct = (ch: string): boolean => HANG.has(ch) || OPEN.has(ch);

/**
 * 行尾空格（半角空格与全角空格 U+3000）：总能留在本行、不占行宽、不参与对齐，下一行不以它开头。
 * y14_ideo_space_tail（宋体 / 仿宋 × 10.5 / 16pt，左对齐 / 居中）：一行放满后的 1–2 个 U+3000 在 WPS 里
 * 不另起一行，段中的也不推到下一行行首（下一行 x 与首行同）；居中行按去掉行尾空格的宽度居中。
 */
export const isLineEndSpace = (ch: string): boolean => ch === " " || ch === "\u3000";

export const isTab = (ch: string): boolean => ch === LB_TAB_CHAR;
export const isNewline = (ch: string): boolean => ch === LB_NEWLINE_CHAR;

/** 排版槽位是否为东亚（全角字，弯引号除外；hint=eastAsia 时歧义字符也归东亚）。 */
export function isEastAsianSlot(ch: string, hint: string | null | undefined): boolean {
  if (hint === "eastAsia" && HINT_EA.has(ch)) return true;
  return isWide(ch) && !CURLY.has(ch);
}

/** chars[i] 前面是行尾禁则字符（开括号 / 开引号等）：推走 chars[i] 就得连它一起推走。 */
export function followsLineEndForbidden(
  chars: readonly string[],
  i: number,
  kinsoku: boolean,
): boolean {
  if (i <= 0 || i >= chars.length) return false;
  const a = chars[i - 1]!;
  return kinsoku ? NO_END.has(a) : WEAK_NO_END.has(a);
}

/**
 * 断行用的字串上不能在其前断行的位置（注音 run 第二个字起，见 rubyChars）。按字串登记（breakLines 建字串时登记一次），
 * canBreakBefore 的各个调用点（断行、行尾压缩、西文词收缩）拿到的都是同一个字串，不用逐层传参。
 */
const gluedPositions = new WeakMap<readonly string[], ReadonlySet<number>>();

export function registerGluedPositions(chars: readonly string[], glued: ReadonlySet<number>): void {
  if (glued.size > 0) gluedPositions.set(chars, glued);
}

/** 在 chars[i] 之前能否断行（禁则 + 西文词不拆 + 空格后可断 + 注音不拆）。 */
export function canBreakBefore(chars: readonly string[], i: number, kinsoku: boolean): boolean {
  if (i <= 0 || i >= chars.length) return false;
  if (gluedPositions.get(chars)?.has(i)) return false;
  const a = chars[i - 1]!;
  const b = chars[i]!;
  // 文字换行留在它前面的字所在行（一行放满后的 w:br 不另起空行，y16 full-line）；制表符后可断。
  if (isLineEndSpace(b) || isNewline(b)) return false;
  if (isLineEndSpace(a) || isNewline(a) || isTab(a)) return true;
  if (kinsoku && (NO_START.has(b) || NO_END.has(a))) return false;
  if (!kinsoku && (WEAK_NO_START.has(b) || WEAK_NO_END.has(a))) return false;
  if (a === LB_APOSTROPHE && i >= 2 && isWordChar(chars[i - 2]!) && isWordChar(b)) return false;
  if (isWide(a) || isWide(b) || LB_BREAK_AFTER_ASCII.includes(a)) return true;
  return !(isWordChar(a) && isWordChar(b));
}
