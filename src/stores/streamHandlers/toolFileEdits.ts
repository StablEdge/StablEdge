/**
 * file_create / file_modify 工具入参解析（纯函数，可单测）。
 *
 * 同时服务两处：
 * - 流式处理在这两类工具结果回来后，据此刷新已打开标签 / git 状态；
 * - 聊天区的文件操作卡片，据此展示文件名、路径、行/字符摘要并支持点击定位。
 *
 * 入参可能是 JSON 字符串（流式拼接）或已解析对象，路径键容错 path / file / file_path。
 */

export const FILE_CREATE_TOOL = "file_create";
export const FILE_MODIFY_TOOL = "file_modify";
export const TEXT_FILE_TOOL = "text_file";

function fileEditAction(toolName: string, input: unknown): "create" | "modify" | null {
  if (toolName === FILE_CREATE_TOOL) return "create";
  if (toolName === FILE_MODIFY_TOOL) return "modify";
  if (toolName !== TEXT_FILE_TOOL) return null;
  const obj = asObject(input);
  return obj?.action === "create" || obj?.action === "modify" ? obj.action : null;
}

/** 是否为就地写文件的工具（创建 / 修改）。 */
export function isFileEditTool(toolName: string, input?: unknown): boolean {
  return fileEditAction(toolName, input) !== null;
}

/** file_modify 的一处替换。 */
export interface FileTextEdit {
  oldText: string;
  newText: string;
}

/** 解析后的文件编辑信息（路径必有，其余按工具类型可选）。 */
export interface FileEditInfo {
  toolName: string;
  /** 目标文件路径（绝对或工作区相对，原样保留）。 */
  path: string;
  /** file_create 的全文内容（用于行/字符摘要）。 */
  content: string | null;
  /** file_modify 的各处替换：单处 `old_text/new_text` 记为一段，`edits` 按原顺序展开。 */
  edits: FileTextEdit[];
}

/** 两侧共用的分隔行，让多段替换在 diff 里各自成块而不是连成一片。 */
export const FILE_EDIT_SEPARATOR = "⋯";

function parseTextEdits(obj: Record<string, unknown>): FileTextEdit[] {
  const raw = Array.isArray(obj.edits) ? obj.edits : [obj];
  return raw
    .map((e) => asObject(e))
    .filter((e): e is Record<string, unknown> => !!e)
    .map((e) => ({ oldText: str(e.old_text) ?? "", newText: str(e.new_text) ?? "" }))
    .filter((e) => e.oldText || e.newText);
}

function asObject(input: unknown): Record<string, unknown> | null {
  if (input && typeof input === "object" && !Array.isArray(input)) {
    return input as Record<string, unknown>;
  }
  if (typeof input === "string") {
    const s = input.trim();
    if (!s) return null;
    try {
      const v = JSON.parse(s);
      return v && typeof v === "object" && !Array.isArray(v)
        ? (v as Record<string, unknown>)
        : null;
    } catch {
      return null;
    }
  }
  return null;
}

function str(v: unknown): string | null {
  return typeof v === "string" && v.length > 0 ? v : null;
}

/** 解析 file_create / file_modify 入参；非该类工具或缺路径返回 null。 */
export function parseFileEdit(toolName: string, input: unknown): FileEditInfo | null {
  const action = fileEditAction(toolName, input);
  if (!action) return null;
  const obj = asObject(input);
  if (!obj) return null;
  const path = str(obj.path) ?? str(obj.file) ?? str(obj.file_path);
  if (!path) return null;
  return {
    toolName: action === "create" ? FILE_CREATE_TOOL : FILE_MODIFY_TOOL,
    path,
    content: str(obj.content),
    edits: action === "modify" ? parseTextEdits(obj) : [],
  };
}

/** 仅取目标路径；无法解析返回 null。 */
export function extractEditedPath(toolName: string, input: unknown): string | null {
  return parseFileEdit(toolName, input)?.path ?? null;
}

/**
 * 该次编辑的 diff 两侧：`file_create` 是「空原文 vs 新内容」，`file_modify` 是
 * 「被替换原文 vs 替换新文」，多段之间以 {@link FILE_EDIT_SEPARATOR} 行隔开。
 * 两侧都空（参数还没流完）时返回 null。
 *
 * 只用工具入参、不读磁盘：写前确认卡与写后工具卡共用同一口径，也避开了「模型给
 * 工作区相对路径导致读盘落空、diff 两侧全空」这类问题。
 */
export function fileEditDiffSides(
  info: FileEditInfo,
): { original: string; modified: string } | null {
  if (info.toolName === FILE_CREATE_TOOL) {
    const content = info.content ?? "";
    return content ? { original: "", modified: content } : null;
  }
  if (info.edits.length === 0) return null;
  const join = (side: keyof FileTextEdit) =>
    info.edits.map((e) => e[side]).join(`\n${FILE_EDIT_SEPARATOR}\n`);
  return { original: join("oldText"), modified: join("newText") };
}

/**
 * 在给定文件内容中定位该次编辑的首个改动行（1-based），供卡片点击后在编辑器内
 * 直接滚动定位到改动处（而非恒定首行）。
 * - file_create：全文皆新增，定位第 1 行；
 * - file_modify：取第一段 newText（落盘后内容含新文）首个非空行，按行 trim 后匹配其
 *   所在行；newText 为空时退而用 oldText；匹配不到时回退第 1 行。
 */
export function firstEditLine(content: string, info: FileEditInfo): number {
  if (info.toolName === FILE_CREATE_TOOL) return 1;
  const first = info.edits[0];
  const needle = first?.newText || first?.oldText || "";
  const target = needle
    .split(/\r\n|\r|\n/)
    .map((s) => s.trim())
    .find((s) => s.length > 0);
  if (!target) return 1;
  const lines = content.split(/\r\n|\r|\n/);
  const idx = lines.findIndex((l) => l.trim() === target);
  return idx >= 0 ? idx + 1 : 1;
}

/** 本次写入在文件中的 1 起算行号范围（含两端）。 */
export interface FileEditLineRange {
  start: number;
  end: number;
}

/**
 * 从工具结果里取各处写入的行号范围：`file_ops.py` 输出
 * `Modified a.ts (lines 12-18)` / `Modified a.ts (lines 3-4, 20-22)` /
 * `Created a.ts (40 bytes, lines 1-3)`。
 * 旧消息或失败结果里没有这段，返回空数组，由调用方退回 {@link firstEditLine}。
 */
export function parseEditLineRanges(output: string | undefined): FileEditLineRange[] {
  // 旧落盘数据里 output 可能不是字符串（前端空值审查 B2）。
  if (typeof output !== "string") return [];
  const match = output.match(/\blines (\d+-\d+(?:, \d+-\d+)*)\)/);
  if (!match) return [];
  const ranges = match[1].split(", ").map((part) => {
    const [start, end] = part.split("-").map(Number);
    return { start, end };
  });
  return ranges.every((r) => r.start > 0 && r.end >= r.start) ? ranges : [];
}

/** 文本行数（空串记 0；其余按 LF/CR/CRLF 切分计数）。 */
function lineCount(text: string): number {
  if (!text) return 0;
  return text.split(/\r\n|\r|\n/).length;
}

/** 工具卡头部的 `+增 / -删` 行统计。 */
export interface FileEditStats {
  /** 新增行（绿）。 */
  added: number;
  /** 删除行（红）。 */
  removed: number;
}

/**
 * 计算 file_create / file_modify 的增删行统计（纯函数，可单测）。
 * - file_create：全文皆为新增（removed=0）；
 * - file_modify：各段被替换原文行数之和为删除、替换新文行数之和为新增（与卡片内 mini diff 同口径）。
 */
export function fileEditStats(info: FileEditInfo): FileEditStats {
  if (info.toolName === FILE_CREATE_TOOL) {
    return { added: lineCount(info.content ?? ""), removed: 0 };
  }
  return info.edits.reduce(
    (acc, e) => ({
      added: acc.added + lineCount(e.newText),
      removed: acc.removed + lineCount(e.oldText),
    }),
    { added: 0, removed: 0 },
  );
}
