/**
 * 把 UB 通知文本里夹带的少量 HTML（`<b>`、`<br>`、`<p>` 等）转成纯文本，只用于展示。
 *
 * - 纯字符串处理，不经 innerHTML / DOMParser，不执行任何内容；
 * - 只有「`<` 或 `</` 紧跟字母开头的标签名」才算标签，`a < b`、`1<2` 原样保留；
 * - `<br>`、`</p>`、`</div>`、`</li>` 换成换行（预览行按单行显示时换行自然折叠成空格，详情按 pre-wrap 分行）；
 * - 先去标签再解码实体，`&lt;b&gt;` 解码成字面 `<b>` 文字，不会被当成标签再删掉。
 */

/** 属性：名字 + 可选的 `=值`（双引号 / 单引号 / 不带引号）。 */
const TAG_ATTRIBUTE = String.raw`\s+[A-Za-z_:][-\w:.]*(?:\s*=\s*(?:"[^"]*"|'[^']*'|[^\s"'=<>\x60]+))?`;
/** 一个完整的开始 / 结束 / 自闭合标签。 */
const HTML_TAG_PATTERN = new RegExp(
  String.raw`<\/?[A-Za-z][A-Za-z0-9-]*(?:${TAG_ATTRIBUTE})*\s*\/?>`,
  "g",
);
/** 换成换行的标签：`<br>` 及块级元素的结束标签。 */
const LINE_BREAK_TAG_PATTERN = new RegExp(
  String.raw`<br(?:${TAG_ATTRIBUTE})*\s*\/?>|<\/(?:p|div|li|h[1-6]|tr)\s*>`,
  "gi",
);
/** HTML 注释。 */
const HTML_COMMENT_PATTERN = /<!--[\s\S]*?-->/g;
/** 命名实体 / 十进制 / 十六进制数字实体。 */
const HTML_ENTITY_PATTERN = /&(?:#(\d{1,7})|#[xX]([0-9a-fA-F]{1,6})|([A-Za-z]+));/g;
/** 支持的命名实体（`&nbsp;` 按普通空格处理）。 */
const NAMED_HTML_ENTITIES: Readonly<Record<string, string>> = {
  amp: "&",
  lt: "<",
  gt: ">",
  quot: '"',
  apos: "'",
  nbsp: " ",
};
/** 快速判断：不含 `<` 和 `&` 的文本不可能有标签或实体。 */
const MARKUP_HINT_PATTERN = /[<&]/;
/** 换行前后多余的空格 / 制表符。 */
const SPACES_AROUND_NEWLINE_PATTERN = /[ \t]*\n[ \t]*/g;
/** 三个及以上连续换行。 */
const EXCESS_NEWLINES_PATTERN = /\n{3,}/g;
const LINE_BREAK = "\n";
const MAX_CODE_POINT = 0x10ffff;
const SURROGATE_MIN = 0xd800;
const SURROGATE_MAX = 0xdfff;

function decodeCodePoint(match: string, codePoint: number): string {
  if (codePoint === 0 || codePoint > MAX_CODE_POINT) return match;
  if (codePoint >= SURROGATE_MIN && codePoint <= SURROGATE_MAX) return match;
  return String.fromCodePoint(codePoint);
}

function decodeEntity(match: string, dec?: string, hex?: string, name?: string): string {
  if (dec !== undefined) return decodeCodePoint(match, Number.parseInt(dec, 10));
  if (hex !== undefined) return decodeCodePoint(match, Number.parseInt(hex, 16));
  if (name !== undefined) {
    const key = name.toLowerCase();
    return Object.hasOwn(NAMED_HTML_ENTITIES, key) ? NAMED_HTML_ENTITIES[key] : match;
  }
  return match;
}

/** 去掉 HTML 标签并解码常见实体；不含标签 / 实体的文本原样返回（同一引用）。 */
export function stripInlineHtml(text: string): string {
  if (!MARKUP_HINT_PATTERN.test(text)) return text;
  const withoutTags = text
    .replace(HTML_COMMENT_PATTERN, "")
    .replace(LINE_BREAK_TAG_PATTERN, LINE_BREAK)
    .replace(HTML_TAG_PATTERN, "");
  const tagsRemoved = withoutTags !== text;
  const decoded = withoutTags.replace(HTML_ENTITY_PATTERN, decodeEntity);
  if (!tagsRemoved) return decoded;
  return decoded
    .replace(SPACES_AROUND_NEWLINE_PATTERN, LINE_BREAK)
    .replace(EXCESS_NEWLINES_PATTERN, LINE_BREAK + LINE_BREAK)
    .trim();
}
