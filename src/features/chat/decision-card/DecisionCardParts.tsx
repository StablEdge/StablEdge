import type { ReactNode } from "react";
import { useState } from "react";
import { useTranslation } from "react-i18next";
import { ChevronDown, ChevronRight, Timer } from "../../../shared/ui/icons";
import { StatusTag, type StatusTagTone } from "../../../shared/ui/StatusTag";
import {
  CHAT_BLOCK_CLASS,
  CHAT_BLOCK_HEADER_TRAIL_CLASS,
  CHAT_BLOCK_ICON_CLASS,
  CHAT_BLOCK_TITLE_CLASS,
  CHAT_BUTTON_ICON_SIZE,
} from "../surface/chatSurfaceStyles";
import {
  DEADLINE_CHIP_CLASS,
  DECISION_HEADER_CLASS,
  DECISION_KIND_CLASS,
  DECISION_SUMMARY_CLASS,
  DECISION_SUMMARY_PROMINENT_CLASS,
  OUTCOME_ICON_SIZE,
  OUTCOME_ROW_CLASS,
} from "./constants";
import { DECISION_STATUS_META, isDecisionWaiting, type DecisionStatus } from "./decisionStatus";
import { dedupeSummaryNode } from "./dedupeSummary";
import { TimeoutHintPopover } from "./TimeoutHintPopover";
import { joinHintLines } from "./timeoutHintText";

/**
 * 倒计时短标「58 秒」。悬停显示完整的话（由卡片传入，如「58 秒内未确认将自动取消本次工具调用」）
 * 和设置直达链接；点短标本身也直达设置。
 */
export function DeadlineChip({ remaining, fullText }: { remaining: number; fullText: string }) {
  const { t } = useTranslation("chat");
  const lines = [fullText];
  return (
    <TimeoutHintPopover lines={lines}>
      <span
        role="timer"
        data-testid="decision-deadline"
        aria-description={joinHintLines(lines)}
        className={DEADLINE_CHIP_CLASS}
      >
        <Timer size={CHAT_BUTTON_ICON_SIZE} />
        {t("decision.deadline.short", { seconds: remaining })}
      </span>
    </TimeoutHintPopover>
  );
}

export type DecisionHeaderProps = {
  icon: ReactNode;
  title: ReactNode;
  /** 标题后面的摘要（命令、文件名、类别），一行截断。 */
  summary?: ReactNode;
  /** 摘要额外的 class，如命令用等宽字。 */
  summaryClassName?: string;
  /**
   * 摘要是这张卡的主角（定时任务标题）：标题收成弱化的类别词、摘要用正文字号加粗
   * （设计稿 schedule-card-slim ①）。
   */
  summaryProminent?: boolean;
  /** 标题和右侧之间的附加信息（如多题进度「1/3」）。 */
  meta?: ReactNode;
  status: DecisionStatus;
  /** 状态标签的悬停补充；状态词本身固定读状态表。 */
  statusTitle?: string;
  deadline?: { remaining: number; fullText: string } | null;
};

export function DecisionHeader({
  icon,
  title,
  summary,
  summaryClassName,
  summaryProminent = false,
  meta,
  status,
  statusTitle,
  deadline,
}: DecisionHeaderProps) {
  const { t } = useTranslation("chat");
  const statusMeta = DECISION_STATUS_META[status];
  const summaryClass = summaryProminent ? DECISION_SUMMARY_PROMINENT_CLASS : DECISION_SUMMARY_CLASS;
  // 等待中不挂「待确认」：卡上有按钮和倒计时，标签是重复信息（用户 12-01 定）；其余状态照旧。
  const showStatus = !isDecisionWaiting(status);
  // 摘要开头复述标题时去掉（「修改记忆 · 修改记忆：…」→「修改记忆 · …」）。
  const shown = dedupeSummaryNode(title, summary);
  return (
    <div className={DECISION_HEADER_CLASS} data-testid="decision-card-header">
      <span className={`inline-flex ${CHAT_BLOCK_ICON_CLASS}`}>{icon}</span>
      <span
        className={summaryProminent ? DECISION_KIND_CLASS : `shrink-0 ${CHAT_BLOCK_TITLE_CLASS}`}
      >
        {title}
      </span>
      {shown ? <span className={`${summaryClass} ${summaryClassName ?? ""}`}>{shown}</span> : null}
      {meta}
      <span className={CHAT_BLOCK_HEADER_TRAIL_CLASS}>
        {deadline ? (
          <DeadlineChip remaining={deadline.remaining} fullText={deadline.fullText} />
        ) : null}
        {showStatus ? (
          <StatusTag tone={statusMeta.tone} title={statusTitle}>
            {t(statusMeta.labelKey)}
          </StatusTag>
        ) : null}
      </span>
    </div>
  );
}

export type DecisionOutcomeRowProps = {
  /** 结局；图标和状态词都读状态表。 */
  status: DecisionStatus;
  /** 状态词与色调的覆盖（状态表里没有的细分结局，如「已被他人处理」）；不给读状态表。 */
  label?: ReactNode;
  tone?: StatusTagTone;
  /** 结局行的标题，一般就是卡头标题。 */
  title: ReactNode;
  summary?: ReactNode;
  summaryClassName?: string;
  /** 展开后显示的原内容；不给就不能展开。 */
  children?: ReactNode;
  /** 一出现就展开（如安装 MCP 批准后要直接看到「信任并启用」）；不受控时的初值。 */
  defaultOpen?: boolean;
  /** 给了就是受控：展开由调用方决定，点击只回调 `onOpenChange`；没给就是不受控，初值取 `defaultOpen`。 */
  open?: boolean;
  onOpenChange?: (open: boolean) => void;
  testId?: string;
  /** 根节点追加的布局类（如插件续跑结局行的上间距）；外观仍由外壳决定，和 `DecisionCard` 一致。 */
  className?: string;
};

/**
 * 结局行：卡片结束后收成一行「图标 · 结局词 · 摘要 · 状态标签」，可展开看当时的内容。
 * 用户 11-17 定：审批卡批准后不再整卡消失，在原位留这一行；工具行末尾的 ✓ 照留。
 *
 * 结局行替换整张卡，所以自己带雾块底。默认收起；`defaultOpen` 让它一开始就展开，
 * `open` + `onOpenChange` 由调用方控制（如安装 MCP 的下一步做完后自动收起）。
 */
export function DecisionOutcomeRow({
  status,
  label,
  tone,
  title,
  summary,
  summaryClassName,
  children,
  defaultOpen = false,
  open: controlledOpen,
  onOpenChange,
  testId,
  className,
}: DecisionOutcomeRowProps) {
  const { t } = useTranslation("chat");
  const [ownOpen, setOwnOpen] = useState(defaultOpen);
  const open = controlledOpen ?? ownOpen;
  const setOpen = (next: boolean) => {
    if (controlledOpen === undefined) setOwnOpen(next);
    onOpenChange?.(next);
  };
  const meta = DECISION_STATUS_META[status];
  const Icon = meta.icon;
  const expandable = children !== undefined && children !== null;
  const Chevron = open ? ChevronDown : ChevronRight;
  const shown = dedupeSummaryNode(title, summary);
  const row = (
    <>
      <Icon size={OUTCOME_ICON_SIZE} className="shrink-0 text-fg-subtle" />
      <span className="shrink-0 font-medium text-fg-secondary">{title}</span>
      {shown ? (
        <span className={`${DECISION_SUMMARY_CLASS} ${summaryClassName ?? ""}`}>{shown}</span>
      ) : null}
      <span className={CHAT_BLOCK_HEADER_TRAIL_CLASS}>
        <StatusTag tone={tone ?? meta.tone}>{label ?? t(meta.labelKey)}</StatusTag>
        {expandable ? <Chevron size={OUTCOME_ICON_SIZE} className="text-fg-subtle" /> : null}
      </span>
    </>
  );
  return (
    <div
      className={className ? `${CHAT_BLOCK_CLASS} ${className}` : CHAT_BLOCK_CLASS}
      data-testid={testId ?? "decision-outcome"}
      data-decision-status={status}
    >
      {expandable ? (
        <button
          type="button"
          aria-expanded={open}
          onClick={() => setOpen(!open)}
          className={`${OUTCOME_ROW_CLASS} hover:bg-chat-hover`}
        >
          {row}
        </button>
      ) : (
        <div className={OUTCOME_ROW_CLASS}>{row}</div>
      )}
      {expandable && open ? <div data-testid="decision-outcome-detail">{children}</div> : null}
    </div>
  );
}
