import type { ReactNode } from "react";
import { resolveShellEnd } from "../../../features/chat/tool-output/shellOutcome";
import { compactShellEndBadge } from "../../../features/chat/tool-output/shellOutcomeBadge";
import { ShellEndTag } from "./TerminalStatusTag";

/**
 * wait / kill 紧凑行的结束原因徽标：命令退出码、命中关键字、仍在运行、已终止 / 已取消 / 已中断。
 * 只认 `[shell_end]`（结果段带结构化 `shellOutcome` 时优先用它）：老记录里的
 * `[command finished, exit_code: N]` 等文本行不解读。
 * 没有徽标时返回 undefined（而不是渲染 null 的元素），紧凑行就不会多出一个空的徽标槽位，
 * 老会话回放与以前逐字节一致。
 */
export function shellEndCompactBadge(
  output: string | undefined,
  shellOutcome?: unknown,
): ReactNode | undefined {
  const end = resolveShellEnd(shellOutcome, output);
  const badge = end ? compactShellEndBadge(end) : null;
  return badge ? <ShellEndTag badge={badge} /> : undefined;
}
