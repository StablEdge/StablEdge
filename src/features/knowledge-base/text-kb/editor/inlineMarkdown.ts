/**
 * 行内 Markdown 子集：加粗、斜体、行内代码、链接（方案 3.2）。
 * 不认识的行内语法（图片、双链、HTML、实体、删除线）解析为不可拆分的 `raw` 原子，
 * 编辑时整体保留、写回时原样输出（方案 B2 过渡方案）。
 */

export type InlineNode =
  | { type: "text"; value: string }
  | { type: "strong"; children: InlineNode[] }
  | { type: "em"; children: InlineNode[] }
  | { type: "code"; value: string }
  | { type: "link"; href: string; children: InlineNode[] }
  | { type: "raw"; value: string; label: string }
  | { type: "break"; hard: boolean };

const ESCAPABLE_RE = /[!-/:-@[-`{-~]/;
const HARD_BREAK_SPACES_RE = /^ {2,}\n/;
const IMAGE_RE = /^!\[((?:\\.|[^\]\\])*)\]\([^)]*\)/;
const WIKI_LINK_RE = /^\[\[([^\]\n]+)\]\]/;
const LINK_RE = /^\[((?:\\.|[^\]\\\n])*)\]\(([^()\s]+)\)/;
const AUTOLINK_RE = /^<([a-zA-Z][a-zA-Z0-9+.-]*:[^<>\s]*)>/;
const HTML_TAG_RE = /^<\/?[a-zA-Z][^<>]*>/;
const ENTITY_RE = /^&(#\d+|#x[0-9a-fA-F]+|[a-zA-Z][a-zA-Z0-9]*);/;
const STRIKE_RE = /^~~(?=\S)([^~\n]*?\S)~~/;
const WORD_CHAR_RE = /[\p{L}\p{N}]/u;

function findClosing(src: string, from: number, delim: string): number {
  for (let j = from; j < src.length; j += 1) {
    if (src[j] === "\\") {
      j += 1;
      continue;
    }
    if (src[j] === "`") {
      const run = /^`+/.exec(src.slice(j))?.[0] ?? "`";
      const close = src.indexOf(run, j + run.length);
      if (close > 0) j = close + run.length - 1;
      continue;
    }
    if (!src.startsWith(delim, j)) continue;
    // 单字符分隔符不能吃掉双字符分隔符的一半：`*a **b** c*` 里中间的 `**` 要整体跳过。
    if (delim.length === 1 && src[j + 1] === delim) {
      j += 1;
      continue;
    }
    if (/\s/.test(src[j - 1] ?? " ")) continue;
    if (delim[0] === "_" && WORD_CHAR_RE.test(src[j + delim.length] ?? "")) continue;
    return j;
  }
  return -1;
}

function tryEmphasis(src: string, i: number): { node: InlineNode; end: number } | null {
  const ch = src[i];
  if (ch !== "*" && ch !== "_") return null;
  if (ch === "_" && WORD_CHAR_RE.test(src[i - 1] ?? "")) return null;
  const delim = src[i + 1] === ch ? ch + ch : ch;
  const start = i + delim.length;
  if (/\s/.test(src[start] ?? " ")) return null;
  const close = findClosing(src, start + 1, delim);
  if (close < 0) return null;
  const children = parseInline(src.slice(start, close));
  const node: InlineNode =
    delim.length === 2 ? { type: "strong", children } : { type: "em", children };
  return { node, end: close + delim.length };
}

function tryCode(src: string, i: number): { node: InlineNode; end: number } | null {
  const run = /^`+/.exec(src.slice(i))?.[0];
  if (!run) return null;
  let search = i + run.length;
  while (search < src.length) {
    const close = src.indexOf(run, search);
    if (close < 0) return null;
    if (src[close + run.length] !== "`") {
      let value = src.slice(i + run.length, close);
      if (value.length > 2 && value.startsWith(" ") && value.endsWith(" ")) {
        value = value.slice(1, -1);
      }
      return { node: { type: "code", value }, end: close + run.length };
    }
    search = close + run.length + 1;
  }
  return null;
}

function tryAtom(rest: string): { node: InlineNode; length: number } | null {
  const matchers: Array<[RegExp, (m: RegExpExecArray) => string]> = [
    [IMAGE_RE, (m) => m[1]],
    [WIKI_LINK_RE, (m) => m[1]],
    [AUTOLINK_RE, (m) => m[1]],
    [HTML_TAG_RE, (m) => m[0]],
    [ENTITY_RE, (m) => m[0]],
    [STRIKE_RE, (m) => m[1]],
  ];
  for (const [re, label] of matchers) {
    const m = re.exec(rest);
    if (m) return { node: { type: "raw", value: m[0], label: label(m) }, length: m[0].length };
  }
  return null;
}

export function parseInline(src: string): InlineNode[] {
  const nodes: InlineNode[] = [];
  let text = "";
  const flush = () => {
    if (text) nodes.push({ type: "text", value: text });
    text = "";
  };
  const push = (node: InlineNode) => {
    flush();
    nodes.push(node);
  };
  let i = 0;
  while (i < src.length) {
    const ch = src[i];
    const rest = src.slice(i);
    if (ch === "\\" && src[i + 1] === "\n") {
      push({ type: "break", hard: true });
      i += 2;
      continue;
    }
    if (ch === "\\" && ESCAPABLE_RE.test(src[i + 1] ?? "")) {
      text += src[i + 1];
      i += 2;
      continue;
    }
    const hard = HARD_BREAK_SPACES_RE.exec(rest);
    if (hard || ch === "\n") {
      push({ type: "break", hard: Boolean(hard) });
      i += hard ? hard[0].length : 1;
      continue;
    }
    const atom = tryAtom(rest);
    if (atom) {
      push(atom.node);
      i += atom.length;
      continue;
    }
    const link = ch === "[" ? LINK_RE.exec(rest) : null;
    if (link) {
      push({ type: "link", href: link[2], children: parseInline(link[1]) });
      i += link[0].length;
      continue;
    }
    const span = ch === "`" ? tryCode(src, i) : tryEmphasis(src, i);
    if (span) {
      push(span.node);
      i = span.end;
      continue;
    }
    text += ch;
    i += 1;
  }
  flush();
  return nodes;
}

/** 行内节点的纯文本（转代码块、生成摘要时用）。 */
export function inlineToPlain(nodes: readonly InlineNode[]): string {
  return nodes
    .map((node) => {
      if (node.type === "text" || node.type === "code") return node.value;
      if (node.type === "raw") return node.value;
      if (node.type === "break") return "\n";
      return inlineToPlain(node.children);
    })
    .join("");
}

/** 纯文本转为行内 Markdown：转义会被识别为语法的字符。 */
export function escapeInlineText(text: string): string {
  return text
    .replace(/[\\`*_[\]<]/g, "\\$&")
    .replace(/~(?=~)/g, "\\~")
    .replace(/&(?=#?[a-zA-Z0-9]+;)/g, "\\&");
}

/** 标题只有一行：换行折成空格。 */
export function toSingleLine(inlineMd: string): string {
  return inlineMd.replace(/(\\|[ ]{2,})?\r?\n/g, " ").trim();
}
