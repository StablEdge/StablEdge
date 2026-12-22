import { splitLinesKeepEol } from "../../../shared/text/splitLinesKeepEol";
import { CHAT_MARKDOWN_ROW_CHAR_LIMIT } from "./constants";

/**
 * 在空行语义边界切分超长 Markdown。代码围栏内绝不切分；若单个围栏自身超过软
 * 上限，则作为一个完整 row 返回。
 */
export function splitMarkdownRenderRows(content: string): string[] {
  if (content.length <= CHAT_MARKDOWN_ROW_CHAR_LIMIT) return [content];
  // 不用 split(/(?<=\n)/)：macOS 12 自带 WebKit 15.x 不支持正则 lookbehind。
  const lines = splitLinesKeepEol(content);
  const rows: string[] = [];
  let current = "";
  let inFence = false;
  for (const line of lines) {
    const isFence = /^\s*```/.test(line);
    if (
      !inFence &&
      current.length >= CHAT_MARKDOWN_ROW_CHAR_LIMIT &&
      current.trim().length > 0 &&
      (line.trim().length === 0 || current.length >= CHAT_MARKDOWN_ROW_CHAR_LIMIT * 2)
    ) {
      rows.push(current);
      current = "";
    }
    current += line;
    if (isFence) inFence = !inFence;
  }
  if (current.length > 0) rows.push(current);
  return rows.length > 0 ? rows : [content];
}
