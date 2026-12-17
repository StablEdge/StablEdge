import {
  AGENT_RESPONSE_TAG,
  ANNOTATION_BLOCK_BEGIN,
  ANNOTATION_BLOCK_END,
  ANNOTATION_BLOCK_PREFIX,
  ANNOTATION_COLORS,
  ANNOTATION_ID_LENGTH,
  ANNOTATION_ID_PREFIX,
  DEFAULT_ANNOTATION_COLOR,
  LEGACY_MARK_TAG,
  USER_MARK_TAG,
  type AnnotationColor,
} from "./constants";
import { escapeValue, unescapeValue } from "./annotationEscape";

export type AnnotationRole = "user" | "agent";

/** 对话串里开头那条之后的一句：用户追问或 Agent 回复。 */
export interface AnnotationReply {
  id: string;
  role: AnnotationRole;
  text: string;
  createdAt: string;
}

/** 一条高亮备注（对话串的开头）。quote + prefix/suffix 是在渲染后正文里找回原文的锚点。 */
export interface MarkdownAnnotation {
  id: string;
  color: AnnotationColor;
  quote: string;
  prefix: string;
  suffix: string;
  note: string;
  createdAt: string;
  replies: AnnotationReply[];
}

export interface SplitAnnotations {
  /** 去掉备注块后的正文，交给 Markdown 渲染。 */
  body: string;
  annotations: MarkdownAnnotation[];
}

/** 块里的一个标签；`start` / `end` 是它在整份文件里的字符偏移，用来算行号。 */
export interface AnnotationEntry {
  tag: string;
  attrs: Readonly<Record<string, string>>;
  text: string;
  start: number;
  end: number;
}

export interface AnnotationBlock {
  /** 块在文件里的起止偏移（含开头与结尾标记）。 */
  start: number;
  end: number;
  entries: AnnotationEntry[];
}

const TAG_NAMES = [USER_MARK_TAG, AGENT_RESPONSE_TAG, LEGACY_MARK_TAG].join("|");
const ENTRY_RE = new RegExp(`<(${TAG_NAMES})\\b([^>]*)>([\\s\\S]*?)<\\/\\1>`, "g");
const ATTR_RE = /data-([a-z]+)="([^"]*)"/g;

function isAnnotationColor(value: string): value is AnnotationColor {
  return (ANNOTATION_COLORS as readonly string[]).includes(value);
}

function parseAttrs(attrText: string): Record<string, string> {
  const attrs: Record<string, string> = {};
  for (const [, name, value] of attrText.matchAll(ATTR_RE)) attrs[name] = unescapeValue(value);
  return attrs;
}

/** 找到文件末尾的备注块并拆出其中的标签；没有完整的块时返回 null。 */
export function findAnnotationBlock(content: string): AnnotationBlock | null {
  const start = content.lastIndexOf(ANNOTATION_BLOCK_PREFIX);
  if (start < 0) return null;
  const innerStart = start + ANNOTATION_BLOCK_PREFIX.length;
  const innerEnd = content.indexOf(ANNOTATION_BLOCK_END, innerStart);
  if (innerEnd < 0) return null;
  const entries: AnnotationEntry[] = [];
  const inner = content.slice(innerStart, innerEnd);
  for (const match of inner.matchAll(ENTRY_RE)) {
    const [whole, tag, attrText, text] = match;
    const offset = innerStart + (match.index ?? 0);
    entries.push({
      tag,
      attrs: parseAttrs(attrText),
      text,
      start: offset,
      end: offset + whole.length,
    });
  }
  return { start, end: innerEnd + ANNOTATION_BLOCK_END.length, entries };
}

function rootFrom(entry: AnnotationEntry): MarkdownAnnotation | null {
  const { attrs } = entry;
  if (!attrs.id || !attrs.quote) return null;
  return {
    id: attrs.id,
    color: isAnnotationColor(attrs.color ?? "")
      ? (attrs.color as AnnotationColor)
      : DEFAULT_ANNOTATION_COLOR,
    quote: attrs.quote,
    prefix: attrs.prefix ?? "",
    suffix: attrs.suffix ?? "",
    note: unescapeValue(entry.text),
    createdAt: attrs.created ?? "",
    replies: [],
  };
}

export interface ThreadEntries {
  root: MarkdownAnnotation;
  /** 开头标注和它的全部追问 / 回复在块里的标签，按出现顺序。 */
  entries: AnnotationEntry[];
}

/**
 * 块里的标签 → 对话串。Agent 手写回复时可能漏 `data-for` 或 `data-id`：漏 `data-for` 的
 * 挂到上一条开头标注，漏 `data-id` 的按位置补一个稳定 id，保证下次保存时不会丢。
 */
export function groupThreadEntries(entries: readonly AnnotationEntry[]): ThreadEntries[] {
  const threads: ThreadEntries[] = [];
  const byId = new Map<string, ThreadEntries>();
  let last: ThreadEntries | null = null;
  for (const entry of entries) {
    const isRoot =
      entry.tag === LEGACY_MARK_TAG || (entry.tag === USER_MARK_TAG && !entry.attrs.for);
    if (isRoot && entry.attrs.quote) {
      const root = rootFrom(entry);
      if (!root || byId.has(root.id)) continue;
      last = { root, entries: [entry] };
      threads.push(last);
      byId.set(root.id, last);
      continue;
    }
    if (entry.tag === LEGACY_MARK_TAG) continue;
    const parent = entry.attrs.for ? byId.get(entry.attrs.for) : last;
    if (!parent) continue;
    const role: AnnotationRole = entry.tag === AGENT_RESPONSE_TAG ? "agent" : "user";
    const { replies } = parent.root;
    replies.push({
      id: entry.attrs.id || `${parent.root.id}-${role}-${replies.length + 1}`,
      role,
      text: unescapeValue(entry.text).trim(),
      createdAt: entry.attrs.created ?? "",
    });
    parent.entries.push(entry);
  }
  return threads;
}

function lineBreakOf(content: string): string {
  return content.includes("\r\n") ? "\r\n" : "\n";
}

/** 从文件内容里拆出正文与备注；没有备注块时 body 就是原文。 */
export function splitAnnotations(content: string): SplitAnnotations {
  const block = findAnnotationBlock(content);
  if (!block) return { body: content, annotations: [] };
  // 写入时在正文和块之间补了一个空行，这里去掉它，保证读写往返不改变正文。
  const before = content.slice(0, block.start).replace(/(\r?\n)$/, "");
  const after = content.slice(block.end).replace(/^\r?\n/, "");
  return {
    body: before + after,
    annotations: groupThreadEntries(block.entries).map((thread) => thread.root),
  };
}

function serializeTag(tag: string, attrs: ReadonlyArray<[string, string]>, text: string): string {
  const attrText = attrs.map(([name, value]) => `data-${name}="${escapeValue(value)}"`).join(" ");
  return `<${tag} ${attrText}>${escapeValue(text)}</${tag}>`;
}

function serializeThread(annotation: MarkdownAnnotation): string[] {
  const root = serializeTag(
    USER_MARK_TAG,
    [
      ["id", annotation.id],
      ["color", annotation.color],
      ["quote", annotation.quote],
      ["prefix", annotation.prefix],
      ["suffix", annotation.suffix],
      ["created", annotation.createdAt],
    ],
    annotation.note,
  );
  const replies = annotation.replies.map((reply) =>
    serializeTag(
      reply.role === "agent" ? AGENT_RESPONSE_TAG : USER_MARK_TAG,
      [
        ["id", reply.id],
        ["for", annotation.id],
        ["created", reply.createdAt],
      ],
      reply.text,
    ),
  );
  return [root, ...replies];
}

/** 把备注写回正文末尾（一律写 v2）；没有备注时返回不带备注块的正文。 */
export function joinAnnotations(body: string, annotations: readonly MarkdownAnnotation[]): string {
  if (annotations.length === 0) return body;
  const eol = lineBreakOf(body);
  const trimmed = body.endsWith(eol) ? body : body + eol;
  const lines = [
    ANNOTATION_BLOCK_BEGIN,
    ...annotations.flatMap(serializeThread),
    ANNOTATION_BLOCK_END,
  ];
  return `${trimmed}${eol}${lines.join(eol)}${eol}`;
}

/** 对话串最后一句是用户说的（或还没人回复）：等 Agent 回。 */
export function isAwaitingReply(annotation: MarkdownAnnotation): boolean {
  const last = annotation.replies[annotation.replies.length - 1];
  return !last || last.role === "user";
}

export function hasAgentReply(annotation: MarkdownAnnotation): boolean {
  return annotation.replies.some((reply) => reply.role === "agent");
}

export function createAnnotationId(prefix: string = ANNOTATION_ID_PREFIX): string {
  return prefix + crypto.randomUUID().replace(/-/g, "").slice(0, ANNOTATION_ID_LENGTH);
}
