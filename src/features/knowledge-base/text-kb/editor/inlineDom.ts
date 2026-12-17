/**
 * 行内 Markdown ⇄ 可编辑块的 DOM。编辑态用 `contentEditable` 显示排好版的文字，
 * 用户看不到 `**`、`[]()` 等符号；保存时再从 DOM 走回 Markdown。
 */
import { CLOUD_LINK_SCHEME } from "../../cloud-link/constants";
import { escapeInlineText, parseInline, type InlineNode } from "./inlineMarkdown";

export const RAW_ATOM_ATTR = "data-md-raw";
export const LINK_HREF_ATTR = "data-md-href";
export const SOFT_BREAK_ATTR = "data-md-soft";
export const RAW_ATOM_CLASS = "kb-inline-raw";
const CODE_TICK = "`";
const NBSP_RE = /\u00a0/g;
/** 可点击的链接地址；另放行知识库云盘链接 `stabledge-cloud:`。 */
const SAFE_HREF_RE = new RegExp(`^(https?:|mailto:|${CLOUD_LINK_SCHEME}:|#)`, "i");

function escapeHtml(text: string): string {
  return text
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

function nodesToHtml(nodes: readonly InlineNode[]): string {
  return nodes
    .map((node) => {
      switch (node.type) {
        case "text":
          return escapeHtml(node.value);
        case "strong":
          return `<strong>${nodesToHtml(node.children)}</strong>`;
        case "em":
          return `<em>${nodesToHtml(node.children)}</em>`;
        case "code":
          return `<code>${escapeHtml(node.value)}</code>`;
        case "link": {
          const href = SAFE_HREF_RE.test(node.href) ? ` title="${escapeHtml(node.href)}"` : "";
          return `<a ${LINK_HREF_ATTR}="${escapeHtml(node.href)}"${href}>${nodesToHtml(node.children)}</a>`;
        }
        case "raw":
          return `<span contenteditable="false" class="${RAW_ATOM_CLASS}" ${RAW_ATOM_ATTR}="${escapeHtml(node.value)}">${escapeHtml(node.label)}</span>`;
        case "break":
          return node.hard ? "<br>" : `<br ${SOFT_BREAK_ATTR}="1">`;
      }
    })
    .join("");
}

export function inlineMarkdownToHtml(inlineMd: string): string {
  return nodesToHtml(parseInline(inlineMd));
}

/** 分隔符必须紧贴文字：把内侧首尾空白挪到分隔符外面（`** a**` 不是加粗）。 */
function wrap(delim: string, inner: string): string {
  const match = /^(\s*)([\s\S]*?)(\s*)$/.exec(inner);
  const [, lead = "", core = "", trail = ""] = match ?? [];
  if (!core) return inner;
  return `${lead}${delim}${core}${delim}${trail}`;
}

function codeSpan(text: string): string {
  const longest = Math.max(0, ...(text.match(/`+/g) ?? []).map((run) => run.length));
  const ticks = CODE_TICK.repeat(longest + 1);
  const pad = text.startsWith(CODE_TICK) || text.endsWith(CODE_TICK) ? " " : "";
  return text ? `${ticks}${pad}${text}${pad}${ticks}` : "";
}

function elementToMarkdown(el: Element, isFirst: boolean): string {
  const raw = el.getAttribute(RAW_ATOM_ATTR);
  if (raw !== null) return raw;
  const tag = el.tagName.toLowerCase();
  if (tag === "br") return el.hasAttribute(SOFT_BREAK_ATTR) ? "\n" : "\\\n";
  if (tag === "code") return codeSpan((el.textContent ?? "").replace(NBSP_RE, " "));
  const inner = childrenToMarkdown(el);
  if (tag === "strong" || tag === "b") return wrap("**", inner);
  if (tag === "em" || tag === "i") return wrap("*", inner);
  if (tag === "a") {
    const href = el.getAttribute(LINK_HREF_ATTR) ?? el.getAttribute("href") ?? "";
    return href && !/[\s()]/.test(href) ? `[${inner}](${href})` : inner;
  }
  // 粘贴或浏览器自动插入的块级元素：按硬换行处理。
  if (tag === "div" || tag === "p") return (isFirst ? "" : "\\\n") + inner;
  return inner;
}

function childrenToMarkdown(parent: Node): string {
  let out = "";
  parent.childNodes.forEach((child, index) => {
    if (child.nodeType === Node.TEXT_NODE) {
      const text = (child.nodeValue ?? "").replace(NBSP_RE, " ").replace(/\r?\n/g, " ");
      out += escapeInlineText(text);
    } else if (child.nodeType === Node.ELEMENT_NODE) {
      out += elementToMarkdown(child as Element, index === 0);
    }
  });
  return out;
}

/** 可编辑块的 DOM → 行内 Markdown；末尾多余的换行（浏览器补的 `<br>`）去掉。 */
export function domToInlineMarkdown(root: Node): string {
  return childrenToMarkdown(root).replace(/(\\\n|\n)+$/, "");
}
