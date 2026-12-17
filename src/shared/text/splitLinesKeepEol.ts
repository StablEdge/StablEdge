/**
 * 按 `\n` 切分文本，每段保留自身结尾的换行符；拼回去与原文逐字相同。
 *
 * 与 `text.split(/(?<=\n)/)` 结果完全一致（空串 → `[""]`；结尾的 `\n` 不会额外产生空段；
 * `\r\n` 中的 `\r` 留在前一段里）。不用那条正则是因为 lookbehind `(?<=…)` 在 macOS 12
 * 自带的 WebKit 15.x（Safari < 16.4）里不支持，Vite/esbuild 也无法降级，运行到就抛
 * SyntaxError。
 */
export function splitLinesKeepEol(text: string): string[] {
  const parts: string[] = [];
  let start = 0;
  let newline = text.indexOf("\n");
  // 只在「换行符之后且不在串尾」的位置切：与 String.prototype.split 跳过串尾空匹配的规则一致。
  while (newline !== -1 && newline + 1 < text.length) {
    parts.push(text.slice(start, newline + 1));
    start = newline + 1;
    newline = text.indexOf("\n", start);
  }
  parts.push(text.slice(start));
  return parts;
}
