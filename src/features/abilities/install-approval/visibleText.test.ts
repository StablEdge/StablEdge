import { describe, expect, it } from "vitest";
import { toVisibleText } from "./visibleText";

describe("toVisibleText", () => {
  it("把控制字符、零宽字符和 bidi 控制符转成字面 \\uXXXX", () => {
    const cases: [string, string][] = [
      ["\u0000", "\\u0000"],
      ["\t", "\\u0009"],
      ["\r", "\\u000D"],
      ["\u001F", "\\u001F"],
      ["\u007F", "\\u007F"],
      ["\u200B", "\\u200B"],
      ["\u200F", "\\u200F"],
      ["\u202A", "\\u202A"],
      ["\u202E", "\\u202E"],
      ["\u2060", "\\u2060"],
      ["\u2064", "\\u2064"],
      ["\u2066", "\\u2066"],
      ["\u2069", "\\u2069"],
      ["\uFEFF", "\\uFEFF"],
    ];
    for (const [input, expected] of cases) {
      expect(toVisibleText(`a${input}b`)).toBe(`a${expected}b`);
    }
  });

  it("保留换行、普通文本、中文与区间外的相邻码位", () => {
    const plain = "npx -y\n@scope/pkg 中文 \u2065 \u2070 \u202F 😀";
    expect(toVisibleText(plain)).toBe(plain);
  });
});
