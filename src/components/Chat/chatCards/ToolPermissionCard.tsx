import { useEffect } from "react";
import { useTranslation } from "react-i18next";
import { TimerOff } from "../../../shared/ui/icons";
import type { ApprovalScope, ToolPermissionApprovalScope } from "../../../entities/chat/types";
import {
  APPROVAL_ENDED_REASON,
  type ApprovalEndedReason,
} from "../../../entities/chat/approvalExpiry";
import {
  DecisionCard,
  useApprovalDeadlineChip,
  useDecisionDeadline,
} from "../../../features/chat/decision-card";
import { CHAT_BLOCK_ICON_SIZE } from "../../../features/chat/surface/chatSurfaceStyles";
import { useChatStore } from "../../../stores/chatStore";
import {
  approvalCategoryOf,
  type ApprovalCardInput,
  type ApprovalMatchInput,
  type ApprovalStatus,
} from "./approvalInput";
import { isSingleCallApproval, resolveApprovalKind } from "./approvalDecisionKinds";
import { GenericApprovalCard } from "./GenericApprovalCard";
import { approvalSubject, useApprovalLabels } from "./approvalLabels";
import { ApprovalOutcome } from "./ApprovalOutcome";

/** 失效卡底部说明：超时 / 流已结束各有一句，原因不明或前端自己判的过期用通用说明。 */
function expiredHintKey(reason: ApprovalEndedReason | undefined): string {
  if (reason === APPROVAL_ENDED_REASON.TIMEOUT) return "permission.expiredReason.timeout";
  if (reason === APPROVAL_ENDED_REASON.STREAM_ENDED) return "permission.expiredReason.streamEnded";
  return "permission.expiredHint";
}

/**
 * 工具确认卡的入口：倒数在这里算一份，过期在这里处理；其余按 `approvalDecisionKinds`
 * 注册表认卡——待确认时专用卡（MCP、安装、定时……）自己画整张卡，其余落到
 * `GenericApprovalCard`，正文由那种卡的 `Body` 给；已允许 / 已拒绝留一行结局（`ApprovalOutcome`）。
 */
export function ToolPermissionCard({
  timeoutSeconds,
  timeoutCategory,
  approvalMode = "standard",
  turnWideAllowed = false,
  createdAt,
  expiredReason,
  ...rest
}: {
  approvalId: string;
  toolName: string;
  toolInput: Record<string, unknown>;
  status: ApprovalStatus;
  kind?: string;
  timeoutSeconds?: number;
  /** 段的创建时刻（毫秒）：截止时间按它算，不从挂载时刻重数；没有时从挂载起倒数。 */
  createdAt?: number;
  /** 限时类别；底部开关据此把同类卡片设为不限时。 */
  timeoutCategory?: string;
  approvalMode?: "standard" | "once" | "always";
  /** 放行记账类别；决定"本轮都允许⟨类别⟩"的措辞。 */
  sessionKey?: string;
  subagentLabel?: string;
  /** 该类别能否被「本轮全部允许」买断；为假时不给总放行按钮。 */
  turnWideAllowed?: boolean;
  /** `single_call` 时只允许对当前调用做允许/拒绝决定。 */
  approvalScope?: ToolPermissionApprovalScope;
  /** MCP 工具确认卡的载荷（`kind === "mcp_tool"` 时）。 */
  mcp?: unknown;
  /** 长期记忆合卡（Q-286）：同组还在等的卡数（含这张）。 */
  groupSize?: number;
  /** 失效原因：认得的原因换成对应说明，其余照旧显示通用说明。 */
  expiredReason?: ApprovalEndedReason;
  onApprove: (approved: boolean, scope?: ApprovalScope) => void;
}) {
  const { t } = useTranslation("chat");
  const base: ApprovalMatchInput = { ...rest, approvalMode, turnWideAllowed };
  const { status } = base;
  const category = timeoutCategory ?? approvalCategoryOf(base);
  // 倒数只在这里算一份，MCP / 安装 / 定时这些专用卡拿 `timing` 里的剩余秒数；
  // 用户把这一类改成不限时后，sidecar 同步撤掉了截止时间，hook 里也停表。
  const deadline = useDecisionDeadline({
    seconds: timeoutSeconds,
    category,
    active: status === "pending",
    startedAt: createdAt,
  });
  const expireApproval = useChatStore((s) => s.expireApproval);
  const { approvalId } = base;
  const overdue = deadline.expired && status === "pending";
  // 前端已判过期（倒数到 0，或挂载时就已过截止时间）：把段里的 status 也落成 expired 并保存，
  // 侧栏、提醒条和下次加载都以它为准。action 只把 pending 改成 expired，重复调用无害。
  useEffect(() => {
    if (overdue) void expireApproval(approvalId);
  }, [overdue, approvalId, expireApproval]);
  const input: ApprovalCardInput = {
    ...base,
    timing: { remainingSeconds: deadline.remaining, category },
  };
  const chip = useApprovalDeadlineChip(input.timing);
  const labels = useApprovalLabels(input);
  const entry = resolveApprovalKind(input);

  // 未被认领：这条必须自己说话。工具卡片那边只有 ✓ / X 两种表达，而这里的真相是
  // "你的决定没送达、工具也没执行"——静默收起会让用户以为放行已经生效。
  if (status === "expired" || deadline.expired) {
    const subject = approvalSubject(entry, input, labels);
    return (
      <DecisionCard
        testId="tool-permission-expired"
        icon={<TimerOff size={CHAT_BLOCK_ICON_SIZE} />}
        title={t("permission.expired")}
        summary={subject.text}
        summaryClassName={subject.className}
        status="expired"
        footerHint={t(expiredHintKey(expiredReason))}
        timeoutCategory={category}
        timeoutExpired
      />
    );
  }

  // 用户 11-17 定：结束后不再整卡消失，原位留一行结局；工具行末尾的 ✓ / X 照留。
  if (status === "approved" || status === "denied") {
    const outcome = status === "approved" ? "approved" : "rejected";
    return <ApprovalOutcome entry={entry} input={input} labels={labels} status={outcome} />;
  }

  const { Card } = entry;
  if (Card) return <Card key={input.approvalId} {...input} />;
  return (
    <GenericApprovalCard
      entry={entry}
      input={input}
      labels={labels}
      deadline={chip}
      singleCallOnly={isSingleCallApproval(entry, input)}
    />
  );
}
