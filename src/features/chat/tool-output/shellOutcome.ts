/**
 * 终端工具结果末尾的 `[shell_end …]` 行：命令怎么结束的（宿主判定，sidecar 翻译成这一行）。
 *
 * 键名与取值来自 codegen（`SHELL_END_*`，真源 `src-tauri/src/ipc/constants/shell_outcome.rs`）。
 * 老会话没有这一行：解析得 null，卡片完全走旧逻辑，渲染逐字节不变。
 *
 * sidecar 另在 `tool_result` 帧上带结构化的 `shell_outcome`（与宿主 outcome 同形，只取它自己追加的末行），
 * 前端存进结果段 `metadata.shellOutcome`；卡片用 `resolveShellEnd` 优先读它，没有时再解析文本行。
 */
import { SHELL_END_LINE } from "../../../generated/ipc_constants";

export interface ShellEnd {
  reason: string;
  code: number | null;
  codeSource: string;
  waitSecs: number | null;
  suspectedFailure: boolean;
  hint: string;
  /** PowerShell oneshot：原生命令失败但退出码仍为 0 时那条原生命令的码（bare_exit / native_masked）。 */
  lastNativeCode: number | null;
  pattern: string;
}

const LINE_OPEN = `[${SHELL_END_LINE.TAG} `;
const LINE_CLOSE = "]";
const PATTERN_PREFIX = ` ${SHELL_END_LINE.PATTERN}=`;
const PAIR_SEPARATOR = "=";
const INTEGER_RE = /^-?\d+$/;

function toInt(value: string | undefined): number | null {
  return value !== undefined && INTEGER_RE.test(value) ? Number(value) : null;
}

/** 解析一行 `[shell_end …]`；不是这种行（或缺 reason）返回 null。pattern 永远是最后一个键、取到行尾。 */
export function parseShellEndLine(line: string): ShellEnd | null {
  const trimmed = line.trim();
  if (!trimmed.startsWith(LINE_OPEN) || !trimmed.endsWith(LINE_CLOSE)) return null;
  let body = ` ${trimmed.slice(LINE_OPEN.length, -LINE_CLOSE.length)}`;
  let pattern = "";
  const patternAt = body.indexOf(PATTERN_PREFIX);
  if (patternAt >= 0) {
    pattern = body.slice(patternAt + PATTERN_PREFIX.length);
    body = body.slice(0, patternAt);
  }
  const fields = new Map<string, string>();
  for (const pair of body.trim().split(/\s+/)) {
    const at = pair.indexOf(PAIR_SEPARATOR);
    if (at > 0) fields.set(pair.slice(0, at), pair.slice(at + 1));
  }
  const reason = fields.get(SHELL_END_LINE.REASON);
  if (!reason) return null;
  return {
    reason,
    code: toInt(fields.get(SHELL_END_LINE.CODE)),
    codeSource: fields.get(SHELL_END_LINE.CODE_SOURCE) ?? "",
    waitSecs: toInt(fields.get(SHELL_END_LINE.WAIT_SECS)),
    suspectedFailure: fields.get(SHELL_END_LINE.SUSPECTED_FAILURE) === SHELL_END_LINE.TRUE,
    hint: fields.get(SHELL_END_LINE.HINT) ?? "",
    lastNativeCode: toInt(fields.get(SHELL_END_LINE.LAST_NATIVE_CODE)),
    pattern,
  };
}

function intOrNull(value: unknown): number | null {
  return typeof value === "number" && Number.isInteger(value) ? value : null;
}

function stringOr(value: unknown, fallback: string): string {
  return typeof value === "string" ? value : fallback;
}

/** 帧上 / 段 metadata 里的结构化 outcome（snake_case，与宿主同形）→ `ShellEnd`；不是对象或缺 reason 为 null。 */
export function shellEndFromOutcome(value: unknown): ShellEnd | null {
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  const record = value as Record<string, unknown>;
  const reason = record[SHELL_END_LINE.REASON];
  if (typeof reason !== "string" || !reason) return null;
  return {
    reason,
    code: intOrNull(record[SHELL_END_LINE.CODE]),
    codeSource: stringOr(record[SHELL_END_LINE.CODE_SOURCE], ""),
    waitSecs: intOrNull(record[SHELL_END_LINE.WAIT_SECS]),
    suspectedFailure: record[SHELL_END_LINE.SUSPECTED_FAILURE] === true,
    hint: stringOr(record[SHELL_END_LINE.HINT], ""),
    lastNativeCode: intOrNull(record[SHELL_END_LINE.LAST_NATIVE_CODE]),
    pattern: stringOr(record[SHELL_END_LINE.PATTERN], ""),
  };
}

/** 结构化 outcome 优先；没有（老会话、老 sidecar）时解析输出末尾的文本行。 */
export function resolveShellEnd(structured: unknown, output: string | undefined): ShellEnd | null {
  return shellEndFromOutcome(structured) ?? findShellEnd(output);
}

/** 整段工具结果里最后一行 `[shell_end …]`。 */
export function findShellEnd(output: string | undefined): ShellEnd | null {
  if (!output) return null;
  const lines = output.split(/\r?\n/);
  for (let i = lines.length - 1; i >= 0; i -= 1) {
    const parsed = parseShellEndLine(lines[i]);
    if (parsed) return parsed;
  }
  return null;
}
