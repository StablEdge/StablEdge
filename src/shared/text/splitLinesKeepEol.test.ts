import { describe, expect, it } from "vitest";
import { splitLinesKeepEol } from "./splitLinesKeepEol";

/** 参考实现：原 lookbehind 写法（Node 支持；macOS 12 的 WebKit 15.x 不支持，故业务代码不再使用）。 */
const reference = (text: string): string[] => text.split(/(?<=\n)/);

/** 固定种子的伪随机数，保证用例可复现。 */
function makeRng(seed: number): () => number {
  let s = seed >>> 0;
  return () => {
    s = (s * 1664525 + 1013904223) >>> 0;
    return s / 0x100000000;
  };
}

const ALPHABET = ["\n", "\n", "\r", "\r\n", " ", "a", "Z", "1", "$", "\\", "中", "```", "\t"];

describe("splitLinesKeepEol", () => {
  it.each([
    "",
    "\n",
    "\n\n",
    "\n\n\n",
    "a",
    "a\n",
    "\na",
    "a\nb",
    "a\n\nb",
    "a\n\nb\n",
    "a\r\nb\r\n",
    "\r",
    "\r\n",
    "\r\n\r\n",
    "a\rb",
    "  \n\t\n",
    "中文\n第二行\n\n",
    "```\ncode\n```\n",
  ])("与 split(/(?<=\\n)/) 一致：%j", (input) => {
    expect(splitLinesKeepEol(input)).toEqual(reference(input));
  });

  it("随机字符串与参考实现逐项相同，且拼回原文", () => {
    const rand = makeRng(20261030);
    for (let i = 0; i < 20000; i += 1) {
      const len = Math.floor(rand() * 24);
      let text = "";
      for (let j = 0; j < len; j += 1) text += ALPHABET[Math.floor(rand() * ALPHABET.length)];
      const actual = splitLinesKeepEol(text);
      expect(actual).toEqual(reference(text));
      expect(actual.join("")).toBe(text);
    }
  });
});
