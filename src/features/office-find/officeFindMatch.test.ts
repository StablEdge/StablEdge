import { describe, expect, it } from "vitest";
import { OFFICE_FIND_MATCH_CAP } from "./constants";
import { capCount, findMatchOffsets, isWordChar, normalizeQuery } from "./officeFindMatch";

const loose = { matchCase: false, wholeWord: false };

describe("officeFindMatch", () => {
  it("默认不区分大小写，命中不重叠", () => {
    expect(findMatchOffsets("Foo foo FOO", "foo", loose)).toEqual([0, 4, 8]);
    expect(findMatchOffsets("aaaa", "aa", loose)).toEqual([0, 2]);
  });

  it("不换行空格与普通空格互相命中", () => {
    expect(findMatchOffsets("a\u00a0b a b", "a b", loose)).toEqual([0, 4]);
    expect(findMatchOffsets("a b", "a\u00a0b", { matchCase: true, wholeWord: false })).toEqual([0]);
  });

  it("区分大小写时只命中原样", () => {
    expect(findMatchOffsets("Foo foo FOO", "foo", { matchCase: true, wholeWord: false })).toEqual([
      4,
    ]);
  });

  it("全字匹配跳过词内命中，换位置继续找", () => {
    const options = { matchCase: false, wholeWord: true };
    expect(findMatchOffsets("cat concat cat_x cat.", "cat", options)).toEqual([0, 17]);
  });

  it("中文没有词边界，全字匹配照常按子串命中", () => {
    const options = { matchCase: false, wholeWord: true };
    expect(findMatchOffsets("季度报告和年度报告", "报告", options)).toEqual([2, 7]);
    expect(findMatchOffsets("Q3季度", "Q3", options)).toEqual([0]);
  });

  it("只有空白的查找词视为没输入，含空格的查找词原样保留", () => {
    expect(normalizeQuery("   ", loose)).toBe("");
    expect(findMatchOffsets("a b  a b", "a b", loose)).toEqual([0, 5]);
  });

  it("limit 封顶", () => {
    expect(findMatchOffsets("x".repeat(10), "x", loose, 3)).toEqual([0, 1, 2]);
  });

  it("isWordChar 不把中日韩文字算成词字符", () => {
    expect(isWordChar("a")).toBe(true);
    expect(isWordChar("9")).toBe(true);
    expect(isWordChar("中")).toBe(false);
    expect(isWordChar("か")).toBe(false);
    expect(isWordChar(" ")).toBe(false);
    expect(isWordChar(undefined)).toBe(false);
  });

  it("capCount 超过上限标 truncated", () => {
    expect(capCount(12)).toEqual({ total: 12, truncated: false });
    expect(capCount(OFFICE_FIND_MATCH_CAP + 1)).toEqual({
      total: OFFICE_FIND_MATCH_CAP,
      truncated: true,
    });
  });
});
