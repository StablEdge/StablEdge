/**
 * 标注引用：把若干条标注对话串带进对话的结构化引用。
 *
 * 消息里内联成 `<annotations:{...}>`，只带文件路径和行号，不带正文和标注内容——
 * Agent 按行号自己读文件，想多看就多读，标注再多也不会撑大消息。`<` / `>` 以 JSON 的
 * `\u003c` / `\u003e` 转义，避免路径或将来的字段里出现 `>` 截断 marker。
 */
import {
  findAnnotationBlock,
  groupThreadEntries,
  isAwaitingReply,
  type AnnotationEntry,
} from "./annotationFormat";
import {
  AGENT_RESPONSE_TAG,
  ANNOTATION_BLOCK_VERSION,
  ANNOTATION_MARKER_PREFIX,
  ANNOTATION_MARKER_SUFFIX,
} from "./constants";

/** 闭区间行号，从 1 开始。 */
export type LineSpan = readonly [number, number];

export interface AnnotationThreadRef {
  id: string;
  /** 这条对话串在备注块里占的行。 */
  lines: LineSpan;
  /** 等 Agent 回复的那一句所在行；已经回复过的为 null。 */
  askLine: number | null;
  /** 被标注的正文行；对不上源文件时为 null。 */
  targetLines: LineSpan | null;
}

export interface AnnotationReference {
  /** 文件绝对路径。 */
  file: string;
  /** 备注块在文件里的行范围。 */
  blockLines: LineSpan;
  threads: AnnotationThreadRef[];
}

interface ThreadWire {
  id: string;
  lines: LineSpan;
  ask_line: number | null;
  target_lines: LineSpan | null;
}

interface AnnotationRefWire {
  file: string;
  format: number;
  block_lines: LineSpan;
  threads: ThreadWire[];
}

function lineOf(content: string, offset: number): number {
  let line = 1;
  for (let i = content.indexOf("\n"); i >= 0 && i < offset; i = content.indexOf("\n", i + 1)) {
    line += 1;
  }
  return line;
}

function askEntry(entries: readonly AnnotationEntry[]): AnnotationEntry | null {
  const last = entries[entries.length - 1];
  return last && last.tag !== AGENT_RESPONSE_TAG ? last : null;
}

/**
 * 按文件当前内容算出这些标注的行号。`content` 必须和磁盘上的文件一致（发送前先存盘），
 * Agent 拿到的行号才对得上。找不到备注块或一条都没对上时返回 null。
 */
export function buildAnnotationReference(
  content: string,
  file: string,
  ids: readonly string[],
  targets: ReadonlyMap<string, LineSpan | null>,
): AnnotationReference | null {
  const block = findAnnotationBlock(content);
  if (!block || !file) return null;
  const wanted = new Set(ids);
  const threads: AnnotationThreadRef[] = [];
  for (const { root, entries } of groupThreadEntries(block.entries)) {
    if (!wanted.has(root.id)) continue;
    const ask = isAwaitingReply(root) ? askEntry(entries) : null;
    threads.push({
      id: root.id,
      lines: [lineOf(content, entries[0].start), lineOf(content, entries[entries.length - 1].end)],
      askLine: ask ? lineOf(content, ask.start) : null,
      targetLines: targets.get(root.id) ?? null,
    });
  }
  if (threads.length === 0) return null;
  return { file, blockLines: [lineOf(content, block.start), lineOf(content, block.end)], threads };
}

function escapeMarkerJson(json: string): string {
  return json.replace(/</g, "\\u003c").replace(/>/g, "\\u003e");
}

function toWire(ref: AnnotationReference): AnnotationRefWire {
  return {
    file: ref.file,
    format: ANNOTATION_BLOCK_VERSION,
    block_lines: ref.blockLines,
    threads: ref.threads.map((thread) => ({
      id: thread.id,
      lines: thread.lines,
      ask_line: thread.askLine,
      target_lines: thread.targetLines,
    })),
  };
}

function isSpan(value: unknown): value is LineSpan {
  return (
    Array.isArray(value) &&
    value.length === 2 &&
    value.every((item) => typeof item === "number" && Number.isInteger(item) && item > 0)
  );
}

function threadFromWire(data: unknown): AnnotationThreadRef | null {
  if (!data || typeof data !== "object") return null;
  const r = data as Record<string, unknown>;
  if (typeof r.id !== "string" || !r.id || !isSpan(r.lines)) return null;
  const ask = r.ask_line ?? r.askLine;
  const target = r.target_lines ?? r.targetLines;
  return {
    id: r.id,
    lines: r.lines,
    askLine: typeof ask === "number" && Number.isInteger(ask) ? ask : null,
    targetLines: isSpan(target) ? target : null,
  };
}

function fromWire(data: unknown): AnnotationReference | null {
  if (!data || typeof data !== "object") return null;
  const r = data as Record<string, unknown>;
  const blockLines = r.block_lines ?? r.blockLines;
  if (typeof r.file !== "string" || !r.file || !isSpan(blockLines) || !Array.isArray(r.threads)) {
    return null;
  }
  const threads = r.threads
    .map(threadFromWire)
    .filter((thread): thread is AnnotationThreadRef => thread !== null);
  return threads.length > 0 ? { file: r.file, blockLines, threads } : null;
}

/** 输入框 chip 属性里存的 JSON（与 marker 同一套字段）。 */
export function serializeAnnotationRef(ref: AnnotationReference): string {
  return escapeMarkerJson(JSON.stringify(toWire(ref)));
}

export function parseAnnotationRef(raw: string): AnnotationReference | null {
  try {
    return fromWire(JSON.parse(raw));
  } catch {
    return null;
  }
}

export function serializeAnnotationMarker(ref: AnnotationReference): string {
  return `${ANNOTATION_MARKER_PREFIX}${serializeAnnotationRef(ref)}${ANNOTATION_MARKER_SUFFIX}`;
}

export function parseAnnotationMarker(marker: string): AnnotationReference | null {
  if (!marker.startsWith(ANNOTATION_MARKER_PREFIX) || !marker.endsWith(ANNOTATION_MARKER_SUFFIX)) {
    return null;
  }
  return parseAnnotationRef(
    marker.slice(ANNOTATION_MARKER_PREFIX.length, -ANNOTATION_MARKER_SUFFIX.length),
  );
}

export function annotationRefFileName(ref: AnnotationReference): string {
  return ref.file.split(/[\\/]/).pop() || ref.file;
}
