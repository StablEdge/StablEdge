/** 场景里写在 SVG 上的文字：估算宽度、放不下就截短，完整文字放在 title 和无障碍名里。 */
const WIDE_CHAR = /[\u2E80-\uFFFF]/;
const NARROW_CHAR_RATIO = 0.6;
const ELLIPSIS = "…";

/** 中日韩字一个字号宽，其余约六成。 */
export function textWidth(text: string, fontSize: number): number {
  let width = 0;
  for (const char of text) width += WIDE_CHAR.test(char) ? fontSize : fontSize * NARROW_CHAR_RATIO;
  return width;
}

export function fitText(text: string, maxWidth: number, fontSize: number): string {
  if (textWidth(text, fontSize) <= maxWidth) return text;
  let result = "";
  for (const char of text) {
    if (textWidth(result + char + ELLIPSIS, fontSize) > maxWidth) break;
    result += char;
  }
  return result + ELLIPSIS;
}
