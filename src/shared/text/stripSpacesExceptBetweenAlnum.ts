const ASCII_ALNUM_RE = /^[A-Za-z0-9]$/;

function isAsciiAlnum(ch: string): boolean {
  return ASCII_ALNUM_RE.test(ch);
}

/**
 * 删除空白，只保留「夹在两个 ASCII 字母 / 数字之间的单个空白」（「查下 claude code」→「查下claude code」）。
 *
 * 与 `text.replace(/\s+(?![A-Za-z0-9])|(?<![A-Za-z0-9])\s+/g, "")` 结果完全一致。不用那条正则是因为
 * lookbehind `(?<!…)` 在 macOS 12 自带的 WebKit 15.x（Safari < 16.4）里不支持。
 *
 * 原正则的回溯语义：对一段连续空白，第一分支 `\s+(?!alnum)` 在后面紧跟字母数字时会回退一格、
 * 先删掉除最后一个之外的空白，剩下那个空白的前一个字符是空白，于是被第二分支删掉——所以长度
 * ≥2 的空白段总是整段删除；长度为 1 时，仅当前后都是 ASCII 字母数字才两个分支都不命中而保留。
 */
export function stripSpacesExceptBetweenAlnum(text: string): string {
  return text.replace(/\s+/g, (run: string, offset: number, whole: string) =>
    run.length === 1 &&
    isAsciiAlnum(whole.charAt(offset - 1)) &&
    isAsciiAlnum(whole.charAt(offset + 1))
      ? run
      : "",
  );
}
