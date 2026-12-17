import { useState, type ReactNode } from "react";
import { ChevronDown, ChevronRight, CircleStop, Terminal } from "../../../shared/ui/icons";
import { useTranslation } from "react-i18next";
import {
  TOOL_ICON_SIZE_SMALL,
  TOOL_INPUT_FIELD_COMMAND,
  TOOL_INPUT_FIELD_SCRIPT_PATH,
  TOOL_NAME_TERMINAL,
  TOOL_STATUS_RUNNING,
} from "../constants";
import { useToolLabel } from "../../../entities/tool-label";
import {
  extractJsonString,
  isFailedToolStatus,
  parseActionName,
  type ToolCallStatus,
} from "./ToolCallCards";
import {
  parseTerminalOutput,
  tokenizeShellCommand,
  type ParsedTerminalOutput,
  type ShellTokenKind,
} from "./terminalOutput";
import { useLiveShellOutput } from "./useLiveShellOutput";
import { LiveTerminalView } from "./LiveTerminalView";
import { useTerminalStore } from "../../../stores/terminalStore";
import type { LiveSegment } from "../../../generated/commands";
import { useTerminalSessionOpener } from "../../../features/terminal-workspace/terminalSessionOpener";
import { useTerminalSession } from "./useTerminalSession";
import { ActivityShimmer } from "../../../shared/ui/ActivityShimmer";
import { TOOL_ACTIVITY_GROUP_CLASS } from "../../../features/chat/tool-activity/constants";
import { TerminalStatusTag } from "./TerminalStatusTag";
import { shellEndFromOutcome } from "../../../features/chat/tool-output/shellOutcome";
import { TailClampBox } from "../../../shared/ui/TailClampBox";
import {
  CHAT_TERMINAL_BODY_CLASS,
  CHAT_TERMINAL_CLASS,
  CHAT_TERMINAL_HEADER_CLASS,
  CHAT_TERMINAL_HEADER_ACTION_CLASS,
  CHAT_TERMINAL_LIVE_TAIL_HEIGHT_CLASS,
  CHAT_TERMINAL_OUTPUT_FULL_CLASS,
  CHAT_TERMINAL_TAIL_FADE_MIN_CHARS,
  CHAT_TERMINAL_TAIL_LINES,
} from "../../../features/chat/surface/chatTerminalStyles";

export { TerminalKillCompact, TerminalWaitCompact } from "./TerminalCompactCards";

/** 命令高亮：色值在 index.css 的 --syntax-*（VS Code Light+ / Dark+）。 */
const TOKEN_CLASS: Record<ShellTokenKind, string> = {
  cmd: "text-syntax-fn",
  string: "text-syntax-string",
  flag: "text-fg-muted",
  number: "text-syntax-number",
  variable: "text-syntax-variable",
  operator: "text-fg-subtle",
  text: "text-fg",
};

/** 终端只有一个区域：命令就是输出的第一行，与输出同字号、同底色。 */
export function ShellCommand({ command, prompt = "$" }: { command: string; prompt?: string }) {
  return (
    <div data-testid="terminal-command" className="break-all whitespace-pre-wrap">
      <span className="select-none text-fg-subtle">{prompt} </span>
      {tokenizeShellCommand(command).map((token, index) => (
        <span key={index} className={TOKEN_CLASS[token.kind]}>
          {token.text}
        </span>
      ))}
    </div>
  );
}

function hasOutput(parsed: ParsedTerminalOutput): boolean {
  return parsed.sections.length > 0 || parsed.truncated;
}

/** 输出明显多于预览行数时才给顶部渐隐，短输出的第一行不该被淡掉。 */
function exceedsTail(parsed: ParsedTerminalOutput): boolean {
  let lines = parsed.truncated ? 1 : 0;
  let chars = 0;
  for (const section of parsed.sections) {
    lines += section.text.split("\n").length;
    chars += section.text.length;
  }
  return lines > CHAT_TERMINAL_TAIL_LINES || chars > CHAT_TERMINAL_TAIL_FADE_MIN_CHARS;
}

function TerminalOutput({ parsed }: { parsed: ParsedTerminalOutput }) {
  const { t } = useTranslation("chat");
  if (!hasOutput(parsed)) return null;
  return (
    <div className="break-all whitespace-pre-wrap">
      {parsed.sections.map((section, index) => (
        <div
          key={index}
          className={section.kind === "stderr" ? "text-danger" : "text-fg-secondary"}
        >
          {section.text}
        </div>
      ))}
      {parsed.truncated && <div className="text-fg-subtle">{t("tool.terminalTruncated")}</div>}
    </div>
  );
}

/** 实时片段按流合并成输出段；片段自带换行，段尾换行交给块级元素表达。 */
function liveSegmentsToParsed(segments: LiveSegment[]): ParsedTerminalOutput {
  const sections: ParsedTerminalOutput["sections"] = [];
  for (const segment of segments) {
    const last = sections[sections.length - 1];
    if (last && last.kind === segment.stream) last.text += segment.text;
    else sections.push({ kind: segment.stream, text: segment.text });
  }
  for (const section of sections) section.text = section.text.replace(/\r?\n$/, "");
  return { sections, exitCode: null, truncated: false, shellId: "", shellEnd: null };
}

/**
 * terminal 的 execute / read / write：头部沿用工具卡，展开区是终端样式——`$` 提示符 +
 * 高亮命令，下接去掉 `[stdout]` 等标记的输出，stderr 标红，非零退出码进头部。
 *
 * 「活着的终端」：oneshot 执行中按工具调用 id 拉宿主实时输出；常驻会话的 execute 卡
 * 在会话仍在时内嵌只读 xterm 跟随输出，并可结束进程。
 *
 * 输出区常驻显示，默认只露出最后几行（尾部预览），不随运行 / 失败 / 结束自动展开收起——
 * 卡片高度变化会把贴底的对话拽动。点头部切到「全部」（展开到内容真实高度，无内部滚动），
 * 再点回到预览。
 * 命令在预览时只出现在头部（单行截断），展开全部时头部让位、正文首行给出完整高亮命令。
 */
export function TerminalToolCard({
  icon,
  input,
  output,
  status,
  toolCallId,
  shellOutcome,
}: {
  icon: ReactNode;
  input: string;
  output?: string;
  status: ToolCallStatus;
  toolCallId?: string;
  /** 结果段的结构化结束原因；有就优先于输出末尾的 `[shell_end]` 文本行。 */
  shellOutcome?: unknown;
}) {
  const { t } = useTranslation("chat");
  const toolName = useToolLabel();
  const action = extractJsonString(input, "action") || "execute";
  const [showAll, setShowAll] = useState(false);
  const [liveViewGone, setLiveViewGone] = useState(false);
  // 轮次已结束却没有结果时 status 为「已中断」：不算 running，实时轮询与「等待输出…」随之停止，
  // 已拉到的实时片段保留显示。
  const running = status === TOOL_STATUS_RUNNING;
  const persistentMode = extractJsonString(input, "mode") === "persistent";
  const liveSegments = useLiveShellOutput(
    toolCallId,
    running && !output && action === "execute" && !persistentMode,
  );
  const parsed = parseTerminalOutput(output ?? "");
  const shellId = parsed.shellId || extractJsonString(input, "shell_id");
  const ownsSession = action === "execute" && Boolean(parsed.shellId);
  const session = useTerminalSession(shellId);
  const sessionRunning = session?.status === "running";
  const opener = useTerminalSessionOpener();
  const failed = isFailedToolStatus(status) || (parsed.exitCode !== null && parsed.exitCode !== 0);
  // script_path 执行时没有 command，退回显示脚本路径（实际命令见输出首行）。
  const command =
    extractJsonString(input, TOOL_INPUT_FIELD_COMMAND) ||
    extractJsonString(input, TOOL_INPUT_FIELD_SCRIPT_PATH);
  const written = extractJsonString(input, "input");
  const showLiveTerminal = ownsSession && session !== null && !liveViewGone;
  const liveOneshot = !output && liveSegments.length > 0;
  const waiting = running && !output && action === "execute";
  const shownOutput = liveOneshot ? liveSegmentsToParsed(liveSegments) : parsed;
  const hasBody =
    showLiveTerminal ||
    waiting ||
    hasOutput(shownOutput) ||
    Boolean(written) ||
    (showAll && Boolean(command));
  const toggle = () => setShowAll((value) => !value);
  const fallbackLabel = toolName(
    TOOL_NAME_TERMINAL,
    action === "read" || action === "write" ? action : "execute",
  );
  const label = parseActionName(input) || fallbackLabel;

  // 结束原因 > 非零退出码 > 常驻会话状态 > 工具状态（老会话没有结束原因，顺序与以前一致）。
  const statusTag = (
    <TerminalStatusTag
      shellEnd={shellEndFromOutcome(shellOutcome) ?? parsed.shellEnd}
      exitCode={parsed.exitCode}
      status={status}
      failed={failed}
      sessionStatus={session?.status ?? null}
      sessionCard={Boolean(shellId)}
    />
  );

  return (
    <div className={CHAT_TERMINAL_CLASS} data-testid="terminal-tool-card">
      <div
        role="button"
        tabIndex={0}
        onClick={toggle}
        onKeyDown={(event) => {
          if (event.key === "Enter" || event.key === " ") toggle();
        }}
        className={CHAT_TERMINAL_HEADER_CLASS}
        aria-expanded={showAll}
        title={t(showAll ? "tool.terminalShowTail" : "tool.terminalShowAll")}
      >
        <ActivityShimmer active={running} className={TOOL_ACTIVITY_GROUP_CLASS}>
          <span className="inline-flex shrink-0 text-fg-subtle">{icon}</span>
          <span className="shrink-0 font-medium text-fg-secondary">{label}</span>
        </ActivityShimmer>
        <span
          data-testid="terminal-header-command"
          className={`min-w-0 flex-1 truncate font-mono text-fg-subtle ${showAll && command ? "invisible" : ""}`}
        >
          {command || shellId}
        </span>
        <span className="ml-auto inline-flex shrink-0 items-center gap-2 text-fg-subtle">
          {statusTag}
          {shellId && <span className="text-micro">{t("tool.persistentTerminal")}</span>}
          {sessionRunning && (
            <button
              type="button"
              data-testid="terminal-open-session"
              onClick={(event) => {
                event.stopPropagation();
                opener.open(shellId);
              }}
              className={`${CHAT_TERMINAL_HEADER_ACTION_CLASS} hover:text-fg`}
            >
              <Terminal size={TOOL_ICON_SIZE_SMALL} />
              {t("tool.terminalOpenSession")}
            </button>
          )}
          {ownsSession && sessionRunning && (
            <button
              type="button"
              data-testid="terminal-kill-session"
              onClick={(event) => {
                event.stopPropagation();
                void useTerminalStore.getState().kill(shellId);
              }}
              className={`${CHAT_TERMINAL_HEADER_ACTION_CLASS} hover:text-danger`}
            >
              <CircleStop size={TOOL_ICON_SIZE_SMALL} />
              {t("tool.terminalKillSession")}
            </button>
          )}
          {showAll ? (
            <ChevronDown size={TOOL_ICON_SIZE_SMALL} />
          ) : (
            <ChevronRight size={TOOL_ICON_SIZE_SMALL} />
          )}
        </span>
      </div>
      {opener.element}
      {hasBody && (
        <div className={CHAT_TERMINAL_BODY_CLASS} data-testid="terminal-body">
          {showAll && command && <ShellCommand command={command} />}
          {showLiveTerminal ? (
            <LiveTerminalView
              shellId={shellId}
              onUnavailable={() => setLiveViewGone(true)}
              heightClassName={CHAT_TERMINAL_LIVE_TAIL_HEIGHT_CLASS}
              fitContent={showAll}
              tailPreview={!showAll}
            />
          ) : (
            // 实时输出、等待提示与最终输出共用这一个容器，跑完切换时高度不跳。
            <TailClampBox
              data-testid="terminal-output-box"
              lines={CHAT_TERMINAL_TAIL_LINES}
              expanded={showAll}
              expandedClassName={CHAT_TERMINAL_OUTPUT_FULL_CLASS}
              fade={exceedsTail(shownOutput)}
            >
              {action === "write" && written && <ShellCommand command={written} prompt=">" />}
              {waiting && !liveOneshot ? (
                <div className="text-fg-subtle">{t("tool.terminalWaitingOutput")}</div>
              ) : (
                <TerminalOutput parsed={shownOutput} />
              )}
            </TailClampBox>
          )}
        </div>
      )}
    </div>
  );
}
