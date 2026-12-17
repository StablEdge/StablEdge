import { useTranslation } from "react-i18next";
import { TOOL_STATUS_FAILED, TOOL_STATUS_NOT_EXECUTED } from "../constants";
import { StatusTag } from "../../../shared/ui/StatusTag";
import type { ShellEnd } from "../../../features/chat/tool-output/shellOutcome";
import {
  exitTooltipKey,
  shellEndBadge,
  shellEndFailed,
  shellEndIsCommandLevel,
  type ShellEndBadge,
} from "../../../features/chat/tool-output/shellOutcomeBadge";
import { ToolStatusIcon, type ToolCallStatus } from "./ToolCallCards";

const EXIT_TOOLTIP_KEY = "tool.terminalExitTooltip";
const SESSION_RUNNING = "running";

/** 一个结束原因徽标（终端卡头部与 wait / kill 紧凑行共用）。 */
export function ShellEndTag({ badge }: { badge: ShellEndBadge }) {
  const { t } = useTranslation("chat");
  return (
    <StatusTag
      tone={badge.tone}
      title={badge.titleKey ? t(badge.titleKey, badge.params) : undefined}
    >
      {t(badge.labelKey, badge.params)}
    </StatusTag>
  );
}

function SessionTag({ status }: { status: string }) {
  const { t } = useTranslation("chat");
  const running = status === SESSION_RUNNING;
  return (
    <StatusTag tone={running ? "run" : "off"}>
      {t(running ? "tool.terminalSessionRunning" : "tool.terminalSessionEnded")}
    </StatusTag>
  );
}

/**
 * 终端卡头部状态：有 `[shell_end]` 且它给出徽标时按结束原因显示；否则走旧逻辑——
 * 非零退出码 → 「退出码 N」，常驻会话 → 会话状态，其余 → 工具状态图标。
 * 老会话没有 `[shell_end]`，因此渲染与引入 ShellOutcome 之前完全一致。
 *
 * 常驻会话里「命令跑完 / 命中关键字」只说明命令，不说明 shell 本身：会话还在登记表里时
 * 两个徽标并排（命令退出码 + 会话状态）。
 */
export function TerminalStatusTag({
  shellEnd,
  exitCode,
  status,
  failed,
  sessionStatus,
  sessionCard,
}: {
  shellEnd: ShellEnd | null;
  exitCode: number | null;
  status: ToolCallStatus;
  failed: boolean;
  /** 会话仍在登记表里时它的状态（running / exited / killed …）；不在时为 null。 */
  sessionStatus: string | null;
  /** 这张卡属于常驻会话（有 shell_id）：still_running 交给会话徽标。 */
  sessionCard: boolean;
}) {
  const { t } = useTranslation("chat");
  const badge = shellEnd ? shellEndBadge(shellEnd, sessionCard) : null;
  if (badge) {
    const withSession =
      sessionCard &&
      sessionStatus !== null &&
      shellEnd !== null &&
      shellEndIsCommandLevel(shellEnd);
    return (
      <>
        <ShellEndTag badge={badge} />
        {withSession && <SessionTag status={sessionStatus} />}
      </>
    );
  }
  if (exitCode !== null && exitCode !== 0) {
    return (
      <StatusTag
        tone="bad"
        title={t(exitTooltipKey(shellEnd) ?? EXIT_TOOLTIP_KEY, { code: exitCode })}
      >
        {t("tool.terminalExit", { code: exitCode })}
      </StatusTag>
    );
  }
  if (sessionCard && sessionStatus !== null) return <SessionTag status={sessionStatus} />;
  // 未执行已是失败一类，不再改写成「失败」，标签照实显示「未执行」。
  const shownFailed = status !== TOOL_STATUS_NOT_EXECUTED && (failed || shellEndFailed(shellEnd));
  return <ToolStatusIcon status={shownFailed ? TOOL_STATUS_FAILED : status} />;
}
