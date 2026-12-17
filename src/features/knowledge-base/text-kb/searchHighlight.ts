/**
 * 搜索结果的 `highlight` 是服务端已转义的 HTML 片段（只含 `<mark>`）。这里拆成纯文本片段交给
 * React 渲染，不使用 innerHTML：即使服务端漏转义，也不会把任何标签插进页面。
 */

export interface HighlightPart {
  text: string;
  marked: boolean;
}

const MARK_RE = /<mark>([\s\S]*?)<\/mark>/gi;
const TAG_RE = /<[^>]*>/g;
const ENTITY_RE = /&(#x[0-9a-f]+|#\d+|amp|lt|gt|quot|apos|nbsp);/gi;
const NAMED_ENTITIES: Record<string, string> = {
  amp: "&",
  lt: "<",
  gt: ">",
  quot: '"',
  apos: "'",
  nbsp: "\u00a0",
};
const HEX_RADIX = 16;
const DEC_RADIX = 10;

function decodeEntities(text: string): string {
  return text.replace(ENTITY_RE, (whole, body: string) => {
    const lower = body.toLowerCase();
    if (lower.startsWith("#x")) return String.fromCodePoint(parseInt(lower.slice(2), HEX_RADIX));
    if (lower.startsWith("#")) return String.fromCodePoint(parseInt(lower.slice(1), DEC_RADIX));
    return NAMED_ENTITIES[lower] ?? whole;
  });
}

function plain(fragment: string): string {
  return decodeEntities(fragment.replace(TAG_RE, ""));
}

export function parseHighlight(html: string): HighlightPart[] {
  const parts: HighlightPart[] = [];
  let cursor = 0;
  for (const match of html.matchAll(MARK_RE)) {
    const index = match.index ?? 0;
    if (index > cursor) parts.push({ text: plain(html.slice(cursor, index)), marked: false });
    parts.push({ text: plain(match[1]), marked: true });
    cursor = index + match[0].length;
  }
  if (cursor < html.length) parts.push({ text: plain(html.slice(cursor)), marked: false });
  return parts.filter((part) => part.text.length > 0);
}
