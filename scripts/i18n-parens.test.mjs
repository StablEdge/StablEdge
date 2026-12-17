/**
 * 括号配对门禁（check-i18n-parens）的纯逻辑单测。
 */
import { describe, expect, it } from "vitest";
import { classifyMismatch, countParens, parenMismatches, parenPairIssues } from "./i18n-parens.mjs";

describe("括号配对门禁", () => {
  it.each([
    ["Knowledge base (separate directory)", []],
    ["A (b (c)) d（e）", []],
    ["No parens", []],
    ["Wissensdatenbank (separat). Verzeichnis)", ["extra-close"]],
    ["a ) b ( c", ["extra-close", "unclosed"]],
    ["a (b", ["unclosed"]],
    ["a ((b) c", ["unclosed"]],
    ["a )( b", ["extra-close", "unclosed"]],
    ["a (b) c (d) e (f)", []],
    ["{{count}} commit(s) on branch (main)", []],
    ["a (b）", ["mixed"]],
    ["a （b)", ["mixed"]],
  ])("%s → %j", (text, expected) => {
    expect(parenPairIssues(text)).toEqual(expected);
  });
});

describe("括号计数与门禁比较", () => {
  it("半角加全角左右分别计数", () => {
    expect(countParens("a (b) （c） d)")).toEqual({ open: 2, close: 3 });
  });

  it("parenMismatches 只报括号数不同的 key，复现右括号残尾", () => {
    const base = { a: "Knowledge base (separate directory)", b: "Plain", c: "X (y)" };
    const target = {
      a: "Wissensdatenbank (separat). Verzeichnis)",
      b: "Schlicht",
      c: "X（y）",
    };
    expect(parenMismatches(base, target)).toEqual([
      { key: "a", base: { open: 1, close: 1 }, target: { open: 1, close: 2 } },
    ]);
  });

  it("parenMismatches 跳过非字符串与缺失的 key", () => {
    expect(parenMismatches({ a: "(x)", b: "(y)" }, { a: 1 })).toEqual([]);
  });

  it("classifyMismatch：残尾 / 少于基准 / 多于基准", () => {
    const one = { open: 1, close: 1 };
    expect(classifyMismatch({ base: one, target: { open: 1, close: 2 } })).toBe("dangling");
    expect(classifyMismatch({ base: one, target: { open: 0, close: 0 } })).toBe("fewer");
    expect(classifyMismatch({ base: one, target: { open: 2, close: 2 } })).toBe("more");
  });
});
