import type { TerminalShellKind } from "../../generated/commands";
import { isLinuxHost } from "../../platform/hostPlatform";

/** 默认终端 shell（新建终端 / agent 未显式指定时使用）。值为 `TerminalShellKind`。 */
export const PREF_KEY_TERMINAL_DEFAULT_SHELL = "terminal.shell.defaultKind";
export const PREF_KEY_TERMINAL_POWERSHELL_COMMAND_LINE = "terminal.shell.powerShellCommandLine";
export const PREF_KEY_TERMINAL_CMD_COMMAND_LINE = "terminal.shell.cmdCommandLine";

/** Windows 安装默认：PowerShell（需求：windows 安装默认选项为 power shell）。 */
export const DEFAULT_TERMINAL_SHELL: TerminalShellKind = "power_shell";
/** 用户交互终端默认加载 PowerShell Profile，与系统终端 / IDE 终端行为一致。 */
export const DEFAULT_TERMINAL_POWERSHELL_COMMAND_LINE = "powershell.exe -NoLogo -NoExit";
/** 用户交互终端默认允许 CMD AutoRun 初始化。 */
export const DEFAULT_TERMINAL_CMD_COMMAND_LINE = "cmd.exe /Q /K";
const LEGACY_TERMINAL_POWERSHELL_COMMAND_LINE = "powershell.exe -NoLogo -NoProfile -NoExit";
const LEGACY_TERMINAL_CMD_COMMAND_LINE = "cmd.exe /Q /D /K";

/**
 * 从 UI 偏好解析「默认终端 shell」；非法 / 缺省回退 PowerShell。
 *
 * Linux 上没有 PowerShell / CMD，固定返回 bash，不看偏好（宿主 `terminal_create` 也做同样的兜底）。
 * `linux` 只为测试留的注入点。
 */
export function defaultTerminalShell(
  values: Record<string, string>,
  linux = isLinuxHost(),
): TerminalShellKind {
  if (linux) return "bash";
  const raw = values[PREF_KEY_TERMINAL_DEFAULT_SHELL];
  if (raw === "cmd" || raw === "power_shell" || raw === "bash") return raw;
  return DEFAULT_TERMINAL_SHELL;
}

export function terminalCommandLineFor(
  shell: TerminalShellKind | undefined,
  values: Record<string, string>,
): string | undefined {
  if (shell === "cmd") {
    const configured = values[PREF_KEY_TERMINAL_CMD_COMMAND_LINE];
    return !configured || configured === LEGACY_TERMINAL_CMD_COMMAND_LINE
      ? DEFAULT_TERMINAL_CMD_COMMAND_LINE
      : configured;
  }
  if (shell === "power_shell") {
    const configured = values[PREF_KEY_TERMINAL_POWERSHELL_COMMAND_LINE];
    return !configured || configured === LEGACY_TERMINAL_POWERSHELL_COMMAND_LINE
      ? DEFAULT_TERMINAL_POWERSHELL_COMMAND_LINE
      : configured;
  }
  return undefined;
}
