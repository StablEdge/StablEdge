import { describe, expect, it } from "vitest";
import { splitWrapTokens } from "./splitWrapTokens";

/** 参考实现：原 lookbehind 写法（Node 支持；macOS 12 的 WebKit 15.x 不支持，故业务代码不再使用）。 */
const reference = (text: string): string[] =>
  text.split(/(?<=\s)|(?=[\u2E80-\u9FFF\uF900-\uFAFF])/u);

function makeRng(seed: number): () => number {
  let s = seed >>> 0;
  return () => {
    s = (s * 1664525 + 1013904223) >>> 0;
    return s / 0x100000000;
  };
}

/** 随机字母表：空白（含全角空格、NBSP）、ASCII、中文、日文、兼容表意字、符号与代理对字符。 */
const ALPHABET = Array.from("   \t\u3000\u00a0aZ09中文あ\uF900_-$é😀𠀀");

describe("splitWrapTokens", () => {
  it.each([
    "",
    " ",
    "  ",
    "a",
    "ab cd",
    "ab  cd ",
    " ab",
    "中文",
    "a中b",
    "中 文",
    "hello 世界 foo",
    "😀中",
    "𠀀a",
    "\u3000中",
  ])("matches the lookbehind split for %j", (text) => {
    expect(splitWrapTokens(text)).toEqual(reference(text));
  });

  it("matches the lookbehind split on random input", () => {
    const rng = makeRng(20261203);
    for (let i = 0; i < 2000; i += 1) {
      const length = Math.floor(rng() * 12);
      let text = "";
      for (let j = 0; j < length; j += 1) text += ALPHABET[Math.floor(rng() * ALPHABET.length)];
      expect(splitWrapTokens(text), JSON.stringify(text)).toEqual(reference(text));
    }
  });
});
