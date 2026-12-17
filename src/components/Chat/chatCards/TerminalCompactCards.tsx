import { useEffect, useState } from "react";
import { CircleStop, Timer } from "../../../shared/ui/icons";
import { useTranslation } from "react-i18next";
import { TOOL_ICON_SIZE_SMALL, TOOL_NAME_TERMINAL, TOOL_STATUS_RUNNING } from "../constants";
import { useToolLabel } from "../../../entities/tool-label";
import { useTerminalSessionOpener } from "../../../features/terminal-workspace/terminalSessionOpener";
import {
  CompactToolCallCard,
  extractJsonNumber,
  extractJsonString,
  parseActionName,
  type ToolCallStatus,
} from "./ToolCallCards";
import { useTerminalSession } from "./useTerminalSession";
import { shellEndCompactBadge } from "./ShellEndCompactBadge";

/** 与 `shell_tool.SHELL_WAIT_DEFAULT_TIMEOUT_SECONDS` / `SHELL_EXECUTE_MAX_TIMEOUT_SECONDS` 对齐。 */
const WAIT_DEFAULT_TIMEOUT_SECONDS = 30;
const WAIT_MAX_TIMEOUT_SECONDS = 3600;
/** 与 `shell_tool.WAIT_UNTIL_COMMAND_DONE` 对齐：agent 要求等到命令跑完。 */
const WAIT_UNTIL_COMMAND_DONE = "command_done";
/** 与 `shell_tool._format_wait` 写的 `[waited: Ns]` 对齐：工具调用本身不带时间戳。 */
const WAITED_PATTERN = /\[waited: (\d+)s\]/;
const SECONDS_PER_MINUTE = 60;
const TICK_MS = 1000;

/**
 * 执行中的 wait 第一次出现的时刻，按工具调用 id 记：卡片滚出视窗或换对话再回来会重挂，
 * 若按挂载时刻起算，已等的时长会归零。
 */
const waitFirstSeenAt = new Map<string, number>();

function useElapsedSeconds(key: string, active: boolean): number {
  const [startedAt] = useState(() => {
    const known = waitFirstSeenAt.get(key);
    if (known !== undefined) return known;
    const now = Date.now();
    if (key) waitFirstSeenAt.set(key, now);
    return now;
  });
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    if (!active) {
      waitFirstSeenAt.delete(key);
      return undefined;
    }
    const timer = window.setInterval(() => setNow(Date.now()), TICK_MS);
    return () => window.clearInterval(timer);
  }, [active, key]);
  return Math.max(0, Math.floor((now - startedAt) / TICK_MS));
}

function formatWaitDuration(
  t: (key: string, options?: Record<string, unknown>) => string,
  seconds: number,
): string {
  if (seconds >= SECONDS_PER_MINUTE) {
    return t("message.durationMinutesSeconds", {
      minutes: Math.floor(seconds / SECONDS_PER_MINUTE),
      seconds: seconds % SECONDS_PER_MINUTE,
    });
  }
  return t("message.durationSeconds", { count: seconds });
}

function waitedSeconds(output: string | undefined): number | null {
  const match = output ? WAITED_PATTERN.exec(output) : null;
  return match ? Number(match[1]) : null;
}

/**
 * terminal wait：单行紧凑。执行中显示已等了多久，结束后显示实际耗时（老记录没有耗时，
 * 回落为设定的最长时长）。会话还活着时可点击：终端区开着就切过去，没开就弹临时终端。
 */
export function TerminalWaitCompact({
  input,
  output,
  status,
  toolCallId,
  shellOutcome,
}: {
  input: string;
  output?: string;
  status: ToolCallStatus;
  toolCallId?: string;
  shellOutcome?: unknown;
}) {
  const { t } = useTranslation("chat");
  const toolName = useToolLabel();
  const opener = useTerminalSessionOpener();
  const shellId = extractJsonString(input, "shell_id");
  const session = useTerminalSession(shellId);
  const timeout = Math.min(
    extractJsonNumber(input, "timeout") ?? WAIT_DEFAULT_TIMEOUT_SECONDS,
    WAIT_MAX_TIMEOUT_SECONDS,
  );
  const background = /"background"\s*:\s*true/.test(input);
  const running = status === TOOL_STATUS_RUNNING;
  const elapsed = useElapsedSeconds(toolCallId ?? "", running && !background);
  const untilDone = extractJsonString(input, "until") === WAIT_UNTIL_COMMAND_DONE;
  const took = waitedSeconds(output);
  const onClick = session?.status === "running" ? () => opener.open(shellId) : undefined;

  let detail: string;
  if (background) {
    detail = t("tool.waitBackground");
  } else if (running) {
    const duration = formatWaitDuration(t, elapsed);
    detail = t(untilDone ? "tool.waitCommandDoneElapsed" : "tool.waitElapsed", { duration });
  } else if (took !== null) {
    detail = t("tool.waitTook", { duration: formatWaitDuration(t, took) });
  } else {
    detail = t("tool.waitFor", { seconds: timeout });
  }
  const label = toolName(TOOL_NAME_TERMINAL, "wait");
  return (
    <>
      <CompactToolCallCard
        icon={<Timer size={TOOL_ICON_SIZE_SMALL} />}
        label={background ? parseActionName(input) || label : label}
        detail={detail}
        badge={shellEndCompactBadge(output, shellOutcome)}
        status={status}
        onClick={onClick}
      />
      {opener.element}
    </>
  );
}

/** terminal kill：单行紧凑。有 `[shell_end]` 时带「已终止」徽标（悬停显示被杀前最后一条命令的退出码）。 */
export function TerminalKillCompact({
  input,
  output,
  status,
  shellOutcome,
}: {
  input: string;
  output?: string;
  status: ToolCallStatus;
  shellOutcome?: unknown;
}) {
  const toolName = useToolLabel();
  return (
    <CompactToolCallCard
      icon={<CircleStop size={TOOL_ICON_SIZE_SMALL} />}
      label={parseActionName(input) || toolName(TOOL_NAME_TERMINAL, "kill")}
      detail={extractJsonString(input, "shell_id")}
      badge={shellEndCompactBadge(output, shellOutcome)}
      status={status}
    />
  );
}
