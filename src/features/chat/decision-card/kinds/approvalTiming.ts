import { useTranslation } from "react-i18next";
import type { DeadlineChipInput } from "../useDecisionDeadline";

/**
 * 审批家族的计时入参：倒数只在 ToolPermissionCard 里算一份（`useDecisionDeadline`），
 * MCP、安装、定时这些专用卡只拿剩余秒数和限时类别，不各自起计时器。
 */
export type ApprovalTiming = {
  /** 剩余秒数；不限时、已结束或没给时限时为 null。 */
  remainingSeconds: number | null;
  /** 「不自动过期」开关管的类别。 */
  category: string;
};

/** 审批卡倒计时短标悬停里那句完整的话（chat 命名空间，带 `{{seconds}}`）。 */
export const APPROVAL_DEADLINE_TEXT_KEY = "permission.timeoutRemaining";

/** 把剩余秒数换成卡头短标的入参；不计时或已数到 0（卡片随即显示成过期）时为 null。 */
export function useApprovalDeadlineChip(timing: ApprovalTiming): DeadlineChipInput | null {
  const { t } = useTranslation("chat");
  const { remainingSeconds } = timing;
  if (remainingSeconds === null || remainingSeconds <= 0) return null;
  return {
    remaining: remainingSeconds,
    fullText: t(APPROVAL_DEADLINE_TEXT_KEY, { seconds: remainingSeconds }),
  };
}
