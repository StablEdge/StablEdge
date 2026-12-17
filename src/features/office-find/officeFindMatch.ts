/**
 * Office 查找的匹配规则（纯函数，PPT / Word 共用；Excel 在 worker 里按同一口径实现）。
 *
 * - 不区分大小写时逐码元折叠（长度不变，偏移能直接映射回原文 / DOM）。
 * - 全字匹配只对字母、数字生效：中日韩文字没有词边界，照常按子串匹配。
 * - 不换行空格（Word 里常见）当普通空格：用户输入的空格能查到它，反之亦然（长度不变）。
 */
import { foldCase } from "../conversation-find/searchText";
import { OFFICE_FIND_MATCH_CAP } from "./constants";

export interface OfficeFindOptions {
  matchCase: boolean;
  wholeWord: boolean;
}

export interface OfficeFindCount {
  total: number;
  /** 数到上限就停了，真实数量更多。 */
  truncated: boolean;
}

const WORD_CHAR_RE = /[\p{L}\p{N}_]/u;
const CJK_CHAR_RE = /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}]/u;
const NBSP_RE = /[\u00a0\u202f]/g;

function unifySpaces(text: string): string {
  return text.replace(NBSP_RE, " ");
}

/** 参与「全字」判断的字符：字母、数字、下划线，但不含中日韩文字。 */
export function isWordChar(ch: string | undefined): boolean {
  if (!ch) return false;
  return WORD_CHAR_RE.test(ch) && !CJK_CHAR_RE.test(ch);
}

/** 查找词规范化：全是空白时视为没输入；其余原样保留（Office 里空格也是要查的内容）。 */
export function normalizeQuery(query: string, options: OfficeFindOptions): string {
  if (query.trim().length === 0) return "";
  const unified = unifySpaces(query);
  return options.matchCase ? unified : foldCase(unified);
}

/** 按选项把被查文本折叠成与 needle 同一口径（长度不变）。 */
export function prepareHaystack(text: string, options: OfficeFindOptions): string {
  const unified = unifySpaces(text);
  return options.matchCase ? unified : foldCase(unified);
}

function boundaryOk(hay: string, start: number, needle: string): boolean {
  const end = start + needle.length;
  if (isWordChar(needle[0]) && isWordChar(hay[start - 1])) return false;
  if (isWordChar(needle[needle.length - 1]) && isWordChar(hay[end])) return false;
  return true;
}

/**
 * 已规范化的文本里所有不重叠命中的起点（长度都是 needle.length）。
 * `limit` 用于计数封顶：找到这么多个就停。
 */
export function findOffsetsInPrepared(
  hay: string,
  needle: string,
  wholeWord: boolean,
  limit = Number.POSITIVE_INFINITY,
): number[] {
  if (!needle) return [];
  const offsets: number[] = [];
  let from = 0;
  while (offsets.length < limit && from <= hay.length - needle.length) {
    const index = hay.indexOf(needle, from);
    if (index < 0) break;
    if (!wholeWord || boundaryOk(hay, index, needle)) {
      offsets.push(index);
      from = index + needle.length;
    } else {
      from = index + 1;
    }
  }
  return offsets;
}

/** 原文 → 命中起点。 */
export function findMatchOffsets(
  text: string,
  query: string,
  options: OfficeFindOptions,
  limit?: number,
): number[] {
  const needle = normalizeQuery(query, options);
  return findOffsetsInPrepared(prepareHaystack(text, options), needle, options.wholeWord, limit);
}

/** 把逐段的命中数汇总成计数，超过上限标 truncated。 */
export function capCount(total: number): OfficeFindCount {
  return total > OFFICE_FIND_MATCH_CAP
    ? { total: OFFICE_FIND_MATCH_CAP, truncated: true }
    : { total, truncated: false };
}
