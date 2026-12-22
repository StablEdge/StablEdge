import type {
  TerminalSessionInfo,
  TerminalShellKind,
  TerminalStatus,
} from "../../generated/commands";
import { formatDate, getLocale } from "../../i18n";
import { isMacOS } from "../../platform/os";
import { tEditor } from "../../i18n/t";

function userShellLabel(shell: TerminalShellKind): string {
  if (shell === "cmd") return "CMD";
  // macOS 本地用户终端实际起的是 zsh（宿主 `terminal/zsh_integration.rs`），shell 枚举仍是 bash。
  if (shell === "bash") return isMacOS() ? "zsh" : "Bash";
  return "PowerShell";
}

/** 标签 / 详情区展示的 shell 名称：Agent 会话统一为 Agent Shell，SSH 远端会话为 SSH。 */
export function terminalShellLabel(
  session: Pick<TerminalSessionInfo, "owner" | "shell" | "kind">,
): string {
  if (session.owner === "agent") return "Agent Shell";
  if (session.kind === "ssh") return "SSH";
  return userShellLabel(session.shell);
}

/** 从 cwd 取末级目录名作为 tab 后缀。 */
export function folderNameFromCwd(cwd: string | undefined | null): string {
  const trimmed = (cwd ?? "").trim().replace(/[\\/]+$/, "");
  if (!trimmed) return "";
  const parts = trimmed.split(/[/\\]/);
  return parts[parts.length - 1] ?? trimmed;
}

/** 终端 tab 标题：`{Shell} {folder}`。 */
export function terminalTabTitle(session: TerminalSessionInfo | null | undefined): string {
  if (!session) return "Terminal";
  const shell = terminalShellLabel(session);
  const folder = folderNameFromCwd(session.cwd);
  return folder ? `${shell} ${folder}` : shell;
}

export function terminalStatusLabel(status: TerminalStatus | undefined): string {
  if (!status) return tEditor("terminal.unknown");
  const key = `terminal.status.${status}` as const;
  const label = tEditor(key);
  return label === key ? status : label;
}

export function terminalOwnerLabel(owner: TerminalSessionInfo["owner"] | undefined): string {
  if (!owner) return tEditor("terminal.unknown");
  const key = `terminal.owner.${owner}` as const;
  const label = tEditor(key);
  return label === key ? owner : label;
}

export function formatTerminalStartedAt(ms: number | undefined): string {
  if (!ms) return tEditor("terminal.unknown");
  try {
    return formatDate(new Date(ms), getLocale(), {
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
      hour: "2-digit",
      minute: "2-digit",
      second: "2-digit",
    });
  } catch {
    return tEditor("terminal.unknown");
  }
}

export function formatProcessId(pid: number | null | undefined): string {
  if (pid == null || pid <= 0) return tEditor("terminal.unknown");
  return String(pid);
}
