/**
 * 备注块里属性值和正文的转义。块是一段 HTML 注释：`--` 会提前结束注释，换行会打散
 * 「一个标签一行」的格式，所以写入时都换成实体；读的时候也接受 Agent 手写的原始字符。
 */

const ESCAPES: ReadonlyArray<[RegExp, string]> = [
  [/&/g, "&amp;"],
  [/</g, "&lt;"],
  [/>/g, "&gt;"],
  [/"/g, "&quot;"],
  [/-(?=-)/g, "&#45;"],
  [/\r?\n/g, "&#10;"],
];
const UNESCAPES: Readonly<Record<string, string>> = {
  "&lt;": "<",
  "&gt;": ">",
  "&quot;": '"',
  "&#45;": "-",
  "&#10;": "\n",
  "&amp;": "&",
};
const UNESCAPE_RE = /&(lt|gt|quot|#45|#10|amp);/g;

export function escapeValue(value: string): string {
  return ESCAPES.reduce(
    (text, [pattern, replacement]) => text.replace(pattern, replacement),
    value,
  );
}

export function unescapeValue(value: string): string {
  return value.replace(UNESCAPE_RE, (entity) => UNESCAPES[entity] ?? entity);
}
