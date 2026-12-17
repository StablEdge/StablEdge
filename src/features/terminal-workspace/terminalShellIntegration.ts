import type { IDisposable, Terminal } from "@xterm/xterm";
import { CMD } from "../../platform/commands";
import { invokeCmd } from "../../platform/invoke";
import { TERMINAL_INTEGRATION_MARKER, TERMINAL_OSC_SHELL_INTEGRATION } from "./constants";

function decodeUtf8Base64(value: string): string | null {
  try {
    const binary = atob(value);
    const bytes = Uint8Array.from(binary, (char) => char.charCodeAt(0));
    return new TextDecoder().decode(bytes);
  } catch {
    return null;
  }
}

/**
 * 消费 StableEdge 注入的 OSC 633 标记。命令只在 shell 返回完成标记后写入，
 * 因而不会把用户尚未回车的编辑内容、补全或方向键误判为历史。
 *
 * `onCommandCompleted` 在每条非空命令收到完成标记时同步触发（与历史落库成败无关），
 * 供调用方刷新文件工作区等「命令可能已改动磁盘」的联动；`onRecorded` 则只在历史
 * 成功写入后触发。
 */
export function registerTerminalShellIntegration(
  terminal: Terminal,
  options: {
    shellId: string;
    getCwd: () => string;
    onRecorded?: () => void;
    onCommandCompleted?: (info: { command: string; exitCode: number | null }) => void;
  },
): IDisposable {
  let pendingCommand: string | null = null;
  const parser = terminal.parser;
  if (!parser) return { dispose: () => {} };
  return parser.registerOscHandler(TERMINAL_OSC_SHELL_INTEGRATION, (data) => {
    const parts = data.split(";");
    if (parts[1] !== TERMINAL_INTEGRATION_MARKER) return false;
    if (parts[0] === "E") {
      pendingCommand = decodeUtf8Base64(parts.slice(2).join(";"));
      return true;
    }
    if (parts[0] !== "D") return true;
    const command = pendingCommand;
    pendingCommand = null;
    if (!command?.trim()) return true;
    const parsedCode = Number.parseInt(parts[2] ?? "", 10);
    const exitCode = Number.isFinite(parsedCode) ? parsedCode : null;
    options.onCommandCompleted?.({ command, exitCode });
    void invokeCmd(CMD.TERMINAL_HISTORY_RECORD, {
      shellId: options.shellId,
      command,
      cwd: options.getCwd(),
      exitCode,
    })
      .then(() => options.onRecorded?.())
      .catch(() => {});
    return true;
  });
}
