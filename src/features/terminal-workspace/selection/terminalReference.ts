/**
 * 终端选区引用：在终端里选中一段输出后带进对话的结构化引用。
 *
 * 消息文本里内联成 `<terminal:{...}>`，正文是 JSON 对象，标明终端是用户开的还是 Agent 开的
 * （Agent 开的附所属对话 thread_id）。选区不超过 {@link TERMINAL_REF_BODY_MAX_LINES} 行时
 * 随 marker 带上正文；超过时只带行号范围、首尾行锚点和会话日志路径，模型据此回查。
 *
 * `<` / `>` 以 JSON 的 `\u003c` / `\u003e` 转义：终端输出里的提示符、重定向很常见，
 * 换成全角会改动原文，而 JSON 转义在 parse 时能原样还原。
 */

/** 选区超过这个行数就不附正文，只留行号与锚点。 */
export const TERMINAL_REF_BODY_MAX_LINES = 200;
/** 行数没超但单行极长（如压缩日志）时的兜底上限。 */
export const TERMINAL_REF_BODY_MAX_CHARS = 20000;
/** 首尾锚点行的截断长度。 */
export const TERMINAL_REF_ANCHOR_MAX_CHARS = 200;
const TITLE_MAX_CHARS = 80;

export const TERMINAL_REF_ATTR = "data-terminal-ref";
export const TERMINAL_MARKER_RE = /<terminal:[^>]+>/;
const MARKER_PREFIX = "<terminal:";
const MARKER_SUFFIX = ">";

export type TerminalRefOwner = "user" | "agent";

export interface TerminalReference {
  /** 终端标签标题（如 `PowerShell my-app`）。 */
  title: string;
  shellId: string;
  owner: TerminalRefOwner;
  /** Agent 终端所属对话；用户终端为 null。 */
  threadId: string | null;
  shell: string;
  cwd: string;
  /** 会话日志（已去 ANSI、已脱敏）的绝对路径。 */
  logPath: string;
  /** 选区在终端缓冲区中的起止行（1 起）。 */
  lineStart: number;
  lineEnd: number;
  /** 选中文字的逻辑行数（折行算一行）。 */
  lines: number;
  chars: number;
  /** 选中正文；超限时为空。 */
  text: string;
  /** 首尾非空行，正文未附带时用于在日志里定位。 */
  firstLine: string;
  lastLine: string;
}

interface TerminalRefWire {
  title: string;
  shell_id: string;
  owner: TerminalRefOwner;
  thread_id: string | null;
  shell: string;
  cwd: string;
  log_path: string;
  line_start: number;
  line_end: number;
  lines: number;
  chars: number;
  body_included: boolean;
  text?: string;
  first_line?: string;
  last_line?: string;
}

export function countLines(text: string): number {
  return text ? text.split(/\r?\n/).length : 0;
}

export function terminalBodyIncluded(ref: Pick<TerminalReference, "lines" | "chars">): boolean {
  return (
    ref.chars > 0 &&
    ref.lines <= TERMINAL_REF_BODY_MAX_LINES &&
    ref.chars <= TERMINAL_REF_BODY_MAX_CHARS
  );
}

function clip(value: string, max: number): string {
  return value.length > max ? `${value.slice(0, max)}…` : value;
}

/** 取首尾非空行作锚点。 */
export function anchorLines(text: string): { firstLine: string; lastLine: string } {
  const lines = text.split(/\r?\n/).map((line) => line.trim());
  const nonEmpty = lines.filter(Boolean);
  return {
    firstLine: clip(nonEmpty[0] ?? "", TERMINAL_REF_ANCHOR_MAX_CHARS),
    lastLine: clip(nonEmpty[nonEmpty.length - 1] ?? "", TERMINAL_REF_ANCHOR_MAX_CHARS),
  };
}

function escapeMarkerJson(json: string): string {
  return json.replace(/</g, "\\u003c").replace(/>/g, "\\u003e");
}

export function serializeTerminalRef(ref: TerminalReference): string {
  return escapeMarkerJson(JSON.stringify(ref));
}

export function parseTerminalRef(raw: string): TerminalReference | null {
  try {
    return normalize(JSON.parse(raw));
  } catch {
    return null;
  }
}

function normalize(data: unknown): TerminalReference | null {
  if (!data || typeof data !== "object") return null;
  const r = data as Record<string, unknown>;
  const str = (v: unknown) => (typeof v === "string" ? v : "");
  const num = (v: unknown) => (typeof v === "number" && Number.isFinite(v) ? v : 0);
  const shellId = str(r.shellId ?? r.shell_id);
  const owner = r.owner === "agent" || r.owner === "user" ? r.owner : null;
  if (!shellId || !owner) return null;
  const threadId = str(r.threadId ?? r.thread_id);
  return {
    title: str(r.title),
    shellId,
    owner,
    threadId: owner === "agent" && threadId ? threadId : null,
    shell: str(r.shell),
    cwd: str(r.cwd),
    logPath: str(r.logPath ?? r.log_path),
    lineStart: num(r.lineStart ?? r.line_start),
    lineEnd: num(r.lineEnd ?? r.line_end),
    lines: num(r.lines),
    chars: num(r.chars),
    text: str(r.text),
    firstLine: str(r.firstLine ?? r.first_line),
    lastLine: str(r.lastLine ?? r.last_line),
  };
}

export function serializeTerminalMarker(ref: TerminalReference): string {
  const title = ref.title.replace(/\s+/g, " ").trim();
  const included = terminalBodyIncluded(ref) && Boolean(ref.text);
  const wire: TerminalRefWire = {
    title: clip(title, TITLE_MAX_CHARS),
    shell_id: ref.shellId,
    owner: ref.owner,
    thread_id: ref.owner === "agent" ? ref.threadId : null,
    shell: ref.shell,
    cwd: ref.cwd,
    log_path: ref.logPath,
    line_start: ref.lineStart,
    line_end: ref.lineEnd,
    lines: ref.lines,
    chars: ref.chars,
    body_included: included,
    ...(included ? { text: ref.text } : { first_line: ref.firstLine, last_line: ref.lastLine }),
  };
  return `${MARKER_PREFIX}${escapeMarkerJson(JSON.stringify(wire))}${MARKER_SUFFIX}`;
}

export function parseTerminalMarker(marker: string): TerminalReference | null {
  if (!marker.startsWith(MARKER_PREFIX) || !marker.endsWith(MARKER_SUFFIX)) return null;
  return parseTerminalRef(marker.slice(MARKER_PREFIX.length, -MARKER_SUFFIX.length));
}
