/**
 * 防注入的 Markdown 小工具：动态长度的代码围栏、结构标签转义、截断、附件写法。
 */
import {
  ATTACHMENT_LINK_MODE,
  EXPORT_I18N,
  MIN_FENCE_LENGTH,
  STRUCTURAL_TAGS,
  type ExportT,
} from "./constants";

const BACKTICK_RUN_RE = /`+/g;
const STRUCTURAL_TAG_RE = new RegExp(`<(\\s*/?\\s*)(${STRUCTURAL_TAGS.join("|")})\\b`, "gi");
const FENCE_LINE_RE = /^ {0,3}(`{3,}|~{3,})/;
const MARKDOWN_INLINE_SPECIAL_RE = /[\\`*_[\]<>#|!]/g;

/** 内容里最长的连续反引号 + 1，至少 `MIN_FENCE_LENGTH`。 */
export function fenceFor(content: string): string {
  let longest = 0;
  for (const run of content.match(BACKTICK_RUN_RE) ?? []) longest = Math.max(longest, run.length);
  return "`".repeat(Math.max(MIN_FENCE_LENGTH, longest + 1));
}

/** 把内容放进代码围栏；围栏长度按内容动态计算，内容里的反引号无法提前闭合它。 */
export function fenced(content: string, lang = ""): string {
  const fence = fenceFor(content);
  return `${fence}${lang}\n${content}\n${fence}`;
}

function escapeStructuralTags(line: string): string {
  return line.replace(STRUCTURAL_TAG_RE, "&lt;$1$2");
}

/**
 * 用户 / 助手正文：Markdown 原样输出，只把正文里的 `<details>` / `</summary>` 等结构标签转义，
 * 免得和导出器自己写的折叠块错位。代码围栏里的内容不转义；正文末尾没闭合的围栏替它补上，
 * 不让它吞掉后面的段落。
 */
export function safeMarkdownBody(text: string): string {
  const lines = text.split("\n");
  let open: string | null = null;
  const out = lines.map((line) => {
    const fence = FENCE_LINE_RE.exec(line)?.[1];
    if (open === null) {
      if (fence) {
        open = fence;
        return line;
      }
      return escapeStructuralTags(line);
    }
    if (
      fence &&
      fence[0] === open[0] &&
      fence.length >= open.length &&
      !line.trim().slice(fence.length)
    ) {
      open = null;
    }
    return line;
  });
  if (open !== null) out.push(open);
  return out.join("\n");
}

/** 行内文本（标题、文件名、工具名）：转义 Markdown 与 HTML 特殊字符。 */
export function escapeInline(text: string): string {
  return text.replace(/\r?\n/g, " ").replace(MARKDOWN_INLINE_SPECIAL_RE, "\\$&");
}

/** `<summary>` 里的文本：HTML 转义。 */
export function escapeHtml(text: string): string {
  return text.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
}

/** 按码点截断；返回截断后的文本与原长（未截断时 `originalLength` 为 null）。 */
export function truncateChars(
  text: string,
  max: number,
): { text: string; originalLength: number | null } {
  const chars = Array.from(text);
  if (chars.length <= max) return { text, originalLength: null };
  return { text: chars.slice(0, max).join(""), originalLength: chars.length };
}

export function truncatedNote(t: ExportT, originalLength: number): string {
  return `*${t(EXPORT_I18N.truncated, { length: originalLength })}*`;
}

function fileUrl(path: string): string {
  const normalized = path.replace(/\\/g, "/");
  const withRoot = normalized.startsWith("/") ? normalized : `/${normalized}`;
  return `file://${encodeURI(withRoot).replace(/[()<>]/g, (c) => encodeURIComponent(c))}`;
}

/**
 * 附件的唯一写法入口。`ATTACHMENT_LINK_MODE` 为 `name` 时只写文件名（不泄露本机路径），
 * 为 `absolute` 时写成 `file:///` 链接。
 */
export function formatAttachment(name: string, path: string): string {
  const label = escapeInline(name || path.split(/[\\/]/).pop() || path);
  if (ATTACHMENT_LINK_MODE === "absolute" && path) return `[${label}](<${fileUrl(path)}>)`;
  return label;
}
