import { describe, expect, it } from "vitest";
import { stripSpacesExceptBetweenAlnum } from "./stripSpacesExceptBetweenAlnum";

/** 参考实现：原 lookbehind 写法（Node 支持；macOS 12 的 WebKit 15.x 不支持，故业务代码不再使用）。 */
const reference = (text: string): string =>
  text.replace(/\s+(?![A-Za-z0-9])|(?<![A-Za-z0-9])\s+/g, "");

function makeRng(seed: number): () => number {
  let s = seed >>> 0;
  return () => {
    s = (s * 1664525 + 1013904223) >>> 0;
    return s / 0x100000000;
  };
}

/** 随机字母表：空白（含全角空格、NBSP）、ASCII 字母数字、中文、符号与代理对字符。 */
const ALPHABET = Array.from("   \n\r\t\u3000\u00a0aZ09中_-$\\é😀");

describe("stripSpacesExceptBetweenAlnum", () => {
  it.each([
    "",
    " ",
    "  ",
    "b a",
    "b  a",
    "b   a",
    "b \u3000a",
    "b\ta",
    "b\na",
    "b\r\na",
    " a",
    "a ",
    " a ",
    "中 a",
    "a 中",
    "中 中",
    "查下 claude code",
    "查下  claude  code",
    "a b c",
    "1 2",
    "a _",
    "_ a",
    "é a",
    "a é",
    "😀 a",
    "a 😀",
    "a  ",
    "  a",
    "a b  c d",
  ])("与原正则一致：%j", (input) => {
    expect(stripSpacesExceptBetweenAlnum(input)).toBe(reference(input));
  });

  it("随机字符串与参考实现完全相同", () => {
    const rand = makeRng(20261030);
    for (let i = 0; i < 50000; i += 1) {
      const len = Math.floor(rand() * 16);
      let text = "";
      for (let j = 0; j < len; j += 1) text += ALPHABET[Math.floor(rand() * ALPHABET.length)];
      const actual = stripSpacesExceptBetweenAlnum(text);
      const expected = reference(text);
      if (actual !== expected) expect(actual, JSON.stringify(text)).toBe(expected);
    }
  });
});
