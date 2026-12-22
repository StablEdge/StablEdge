import { describe, expect, it, vi } from "vitest";

vi.mock("katex/dist/katex.min.css", () => ({}));

import { INLINE_DOLLAR_RULE, markdownMathConfig } from "./markdownMath";

/**
 * 参考实现：原单 `$` 行内公式正则（含 lookbehind `(?<!\s)`）。Node 支持，但 macOS 12 自带的
 * WebKit 15.x（Safari < 16.4）不支持，因此业务代码改写成了无 lookbehind 的等价形式。
 */
const REFERENCE_RULE = /^\$(?![\s$])((?:\\[\s\S]|[^\\$\n])+?)(?<!\s)\$(?!\d)/;

type Tokenizer = (src: string) => { raw: string; text: string } | undefined;

const inlineExtension = markdownMathConfig.extensions?.find(
  (ext) => "level" in ext && ext.level === "inline",
) as unknown as { tokenizer: Tokenizer };

function execAll(rule: RegExp, src: string): string[] | null {
  const m = rule.exec(src);
  return m ? [...m].map((g) => g ?? "") : null;
}

function makeRng(seed: number): () => number {
  let s = seed >>> 0;
  return () => {
    s = (s * 1664525 + 1013904223) >>> 0;
    return s / 0x100000000;
  };
}

/** 随机字母表：`$`、反斜杠、各类空白、字母数字、中文与 TeX 符号（重复项提高出现概率）。 */
const ALPHABET = Array.from("$$\\\\  \n\r\tax19中\u3000{^");

const HAND_CASES = [
  "",
  "$",
  "$$",
  "$x$",
  "$E=mc^2$",
  "$x $",
  "$ x$",
  "$x$1",
  "$x$ 1",
  "$5 和 $10",
  "$a\\$b$",
  "$a\\ $",
  "$a\\ $b$",
  "$a \\$",
  "$a \\$ b$",
  "$a\\\\$",
  "$a\\\\ $",
  "$a\nb$",
  "$a\\\nb$",
  "$a\\\n$",
  "$a\\\n$x$",
  "$a\r$",
  "$a\t$",
  "$a\u3000$",
  "$中文$",
  "$a $b$",
  "$a $b $c$",
  "$a$2$b$",
  "$a$2 $b$",
  "$\\$",
  "$\\$$",
  "$\\\\$",
  "$\\ $",
  "$\\ x$",
  "$a\\",
  "$1$",
  "$ $",
  "$a b c$",
  "$x^{2} $y$",
  "$a  $ b$",
  "$a\\$ $b$",
];

describe("单 $ 行内公式规则（无 lookbehind 改写）", () => {
  it("新正则不含 lookbehind", () => {
    expect(INLINE_DOLLAR_RULE.source).not.toMatch(/\(\?<[=!]/);
  });

  it.each(HAND_CASES)("exec 结果与原正则一致：%j", (src) => {
    expect(execAll(INLINE_DOLLAR_RULE, src)).toEqual(execAll(REFERENCE_RULE, src));
  });

  it("随机串上 exec 结果（整体匹配与捕获组）完全相同", () => {
    const rand = makeRng(20261030);
    for (let i = 0; i < 100000; i += 1) {
      const len = Math.floor(rand() * 14);
      let s = rand() < 0.85 ? "$" : "";
      for (let j = 0; j < len; j += 1) s += ALPHABET[Math.floor(rand() * ALPHABET.length)];
      const expected = execAll(REFERENCE_RULE, s);
      const actual = execAll(INLINE_DOLLAR_RULE, s);
      if (JSON.stringify(actual) !== JSON.stringify(expected)) {
        expect(actual, JSON.stringify(s)).toEqual(expected);
      }
    }
  });

  it.each(HAND_CASES.filter((s) => s.startsWith("$") && !s.startsWith("$$")))(
    "tokenizer 的 raw / text 与原正则一致：%j",
    (src) => {
      const ref = execAll(REFERENCE_RULE, src);
      const token = inlineExtension.tokenizer(src);
      const expected = ref && ref[1]!.trim() ? { raw: ref[0], text: ref[1]!.trim() } : undefined;
      expect(token ? { raw: token.raw, text: token.text } : undefined).toEqual(expected);
    },
  );
});
