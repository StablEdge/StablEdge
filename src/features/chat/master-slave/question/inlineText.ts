/**
 * 问题正文的行内标记：只认反引号行内代码与 http(s) 链接，其余一律按纯文本显示。
 * 问题正文来自 Agent，不渲染完整 Markdown，避免标题 / 图片 / HTML 进到卡片里。
 */
export type InlinePart =
  | { kind: "text"; value: string }
  | { kind: "code"; value: string }
  | { kind: "link"; value: string };

// 中文正文里链接后常紧跟全角标点且不留空格，全角标点一律不算进链接。
const INLINE_PATTERN =
  /`([^`\n]+)`|(https?:\/\/[^\s`<>()，。；：！？、（）]*[^\s`<>().,;:!?，。；：！？、（）])/g;

export function parseInline(text: string): InlinePart[] {
  const parts: InlinePart[] = [];
  let last = 0;
  for (const match of text.matchAll(INLINE_PATTERN)) {
    const index = match.index ?? 0;
    if (index > last) parts.push({ kind: "text", value: text.slice(last, index) });
    if (match[1] !== undefined) parts.push({ kind: "code", value: match[1] });
    else parts.push({ kind: "link", value: match[2] });
    last = index + match[0].length;
  }
  if (last < text.length) parts.push({ kind: "text", value: text.slice(last) });
  return parts;
}
