/**
 * 用户消息正文里的 `@名字` 什么时候算「@同事」提及（U-04）。
 *
 * 用户消息不走 Markdown 渲染，`renderUserContent` 直接按正则把 `@name` 切成提及 chip；
 * 专注把终端输出包在代码块里发进来，`tester@se-desk-u2404` 这类提示符、邮箱都会被误认。
 * 两条规则：
 * 1. 结构排除：围栏代码块（``` / ~~~，含专注的终端输出块）和行内代码里的 `@` 一律不算；
 * 2. 前一个字符兜底：`@` 紧跟在 ASCII 字母、数字、`_`、`.`、`-`（以及另一个 `@`）后面不算，
 *    行首、空白、标点后面才算。中文后面照常算（「请@张三」是中文常见写法），
 *    与 `hydrateEditable` 还原 chip 时的边界口径一致。
 */

/** 文本里的半开区间 `[start, end)`。 */
export interface TextRange {
  start: number;
  end: number;
}

const MENTION_BLOCKER_RE = /[\w.@-]/;
/** CommonMark：围栏前最多 3 个空格缩进，至少 3 个 ` 或 ~。 */
const FENCE_OPEN_RE = /^ {0,3}(`{3,}|~{3,})/;
const INLINE_CODE_RE = /(`+)[^`\n][^\n]*?\1(?!`)/g;

function isFenceClose(line: string, fence: string): boolean {
  const trimmed = line.trim();
  return trimmed.length >= fence.length && [...trimmed].every((char) => char === fence[0]);
}

function inlineCodeRanges(line: string, offset: number): TextRange[] {
  return [...line.matchAll(INLINE_CODE_RE)].map((match) => ({
    start: offset + (match.index ?? 0),
    end: offset + (match.index ?? 0) + match[0].length,
  }));
}

/** 找出围栏代码块（未闭合的延续到文末）和行内代码所占的区间。 */
export function findCodeRanges(text: string): TextRange[] {
  const ranges: TextRange[] = [];
  let offset = 0;
  let fence: string | null = null;
  let fenceStart = 0;
  for (const line of text.split("\n")) {
    const lineEnd = offset + line.length;
    if (fence === null) {
      const open = line.match(FENCE_OPEN_RE);
      if (open) {
        fence = open[1];
        fenceStart = offset;
      } else {
        ranges.push(...inlineCodeRanges(line, offset));
      }
    } else if (isFenceClose(line, fence)) {
      ranges.push({ start: fenceStart, end: lineEnd });
      fence = null;
    }
    offset = lineEnd + 1;
  }
  if (fence !== null) ranges.push({ start: fenceStart, end: text.length });
  return ranges;
}

/** `text[index]` 处的 `@` 能否当提及：不在代码里，且前一个字符不是名字 / 主机名字符。 */
export function isMentionAt(
  text: string,
  index: number,
  codeRanges: readonly TextRange[],
): boolean {
  if (index > 0 && MENTION_BLOCKER_RE.test(text[index - 1])) return false;
  return !codeRanges.some((range) => index >= range.start && index < range.end);
}
