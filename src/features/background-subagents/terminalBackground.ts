/**
 * 终端后台等待（`terminal` 的 wait 带 `background=true`）复用后台子代理的轮询与提示条，登记的
 * kind 是 `terminal`。它常在 agent 这一轮还在干活时就开始，所以工具一返回就启动轮询，提示条
 * 立刻出现，而不是等这一轮结束。
 */
import { WORKER_KIND } from "../../generated/ipc_constants";

export const TERMINAL_JOB_KIND = WORKER_KIND.TERMINAL;
/** `cicd` 工具的 `wait`：后台等待一次 CI/CD 运行结束，同样复用这套轮询与提示条。 */
export const CI_JOB_KIND = WORKER_KIND.CI;
/** `sleep` 工具：Agent 挂的定时唤醒，到点自动续上；`shell_id` 存唤醒时刻（epoch 毫秒）。 */
export const SLEEP_JOB_KIND = WORKER_KIND.SLEEP;
export const SLEEP_TOOL_NAME = "sleep";

/** 会把等待挂到后台的工具（返回 `{background: true, status: "running"}`）。 */
const BACKGROUND_WAIT_TOOLS: ReadonlySet<string> = new Set(["terminal", "cicd", SLEEP_TOOL_NAME]);

type StartListener = (threadId: string) => void;
let startListener: StartListener | null = null;

/** 轮询器安装时登记；流处理只通知，不直接依赖轮询器（它反过来依赖 chatStore）。 */
export function setTerminalBackgroundStartListener(listener: StartListener | null): void {
  startListener = listener;
}

export function notifyTerminalBackgroundStart(threadId: string): void {
  startListener?.(threadId);
}

export function isTerminalBackgroundStart(toolName: string, output: unknown): boolean {
  if (
    !BACKGROUND_WAIT_TOOLS.has(toolName) ||
    typeof output !== "string" ||
    !output.includes('"background"')
  ) {
    return false;
  }
  try {
    const parsed = JSON.parse(output) as { background?: unknown; status?: unknown };
    return parsed.background === true && parsed.status === "running";
  } catch {
    return false;
  }
}
