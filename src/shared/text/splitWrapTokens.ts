/** 中日韩统一表意文字等宽字符的起点范围：在它们前面可以断行。 */
const CJK_BREAK_BEFORE_RE = /[\u2E80-\u9FFF\uF900-\uFAFF]/u;
const WHITESPACE_RE = /\s/u;

/**
 * 自动换行用的断词：在每个空白字符之后、每个中日韩字符之前切开；拼回去与原文逐字相同。
 *
 * 与 `text.split(/(?<=\s)|(?=[\u2E80-\u9FFF\uF900-\uFAFF])/u)` 结果完全一致（空串 → `[""]`；
 * 串首、串尾不切；代理对不拆）。不用那条正则是因为 lookbehind `(?<=…)` 在 macOS 12 自带的
 * WebKit 15.x（Safari < 16.4）里不支持，运行到就抛 SyntaxError（mac 分支，保护清单 §34）。
 */
export function splitWrapTokens(text: string): string[] {
  const tokens: string[] = [];
  let token = "";
  let previous = "";
  for (const ch of text) {
    if (token !== "" && (WHITESPACE_RE.test(previous) || CJK_BREAK_BEFORE_RE.test(ch))) {
      tokens.push(token);
      token = "";
    }
    token += ch;
    previous = ch;
  }
  tokens.push(token);
  return tokens;
}
