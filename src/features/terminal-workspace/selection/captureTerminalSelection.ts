import type { IBufferRange } from "@xterm/xterm";
import type { TerminalSessionInfo } from "../../../generated/commands";
import { terminalTabTitle } from "../../../components/editor/terminalDisplay";
import {
  anchorLines,
  countLines,
  terminalBodyIncluded,
  type TerminalReference,
} from "./terminalReference";

/** 只用到 xterm 的选区读取能力，便于测试替身。 */
export interface TerminalSelectionSource {
  hasSelection(): boolean;
  getSelection(): string;
  getSelectionPosition(): IBufferRange | undefined;
}

export interface CapturedTerminalSelection {
  /** 完整选中文字，「复制」用它，不受正文上限影响。 */
  text: string;
  ref: TerminalReference;
}

/**
 * xterm 的 `getSelectionPosition` 实际返回 0 起的缓冲区坐标（与类型注释的 1 起不符），
 * 终点列是开区间：终点落在某行第 0 列表示那一行其实没选中。
 */
function lineRange(position: IBufferRange | undefined): { start: number; end: number } {
  if (!position) return { start: 0, end: 0 };
  const start = position.start.y + 1;
  const endRow =
    position.end.x === 0 && position.end.y > position.start.y ? position.end.y - 1 : position.end.y;
  return { start, end: Math.max(start, endRow + 1) };
}

/** 读当前终端选区，连同会话归属一起做成对话引用；没选中或会话信息缺失时返回 null。 */
export function captureTerminalSelection(
  term: TerminalSelectionSource,
  session: TerminalSessionInfo | null,
): CapturedTerminalSelection | null {
  if (!session || !term.hasSelection()) return null;
  const text = term.getSelection().replace(/\s+$/, "");
  if (!text.trim()) return null;
  const { start, end } = lineRange(term.getSelectionPosition());
  const lines = countLines(text);
  const included = terminalBodyIncluded({ lines, chars: text.length });
  const ref: TerminalReference = {
    title: terminalTabTitle(session),
    shellId: session.shell_id,
    owner: session.owner,
    threadId: session.owner === "agent" ? (session.thread_id ?? null) : null,
    shell: session.kind === "ssh" ? "ssh" : session.shell,
    cwd: session.cwd,
    logPath: session.log_path,
    lineStart: start,
    lineEnd: end,
    lines,
    chars: text.length,
    text: included ? text : "",
    ...anchorLines(text),
  };
  return { text, ref };
}
