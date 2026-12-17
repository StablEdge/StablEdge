import { useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import { useCardUntimed } from "../../../components/Chat/chatCards/useCardUntimed";
import { approvalDeadlineAt } from "../../../entities/chat/approvalDeadline";
import { useCardTimeoutStore } from "../../../stores/cardTimeoutStore";
import { isDeadlineSuspended } from "./approvalOverdue";
import { DEADLINE_TICK_MS, MS_PER_SECOND } from "./constants";

export type DecisionDeadline = {
  /** 剩余秒数；不计时（不限时、已结束、没给时限）时为 null。 */
  remaining: number | null;
  /** 前端已倒数到 0。宿主的过期事件可能晚到，卡片先按过期显示，别让用户点一个已失效的按钮。 */
  expired: boolean;
  /** 这一类卡被用户设为不自动过期。 */
  untimed: boolean;
};

/**
 * 卡片倒计时，全部「待你确认」卡共用一份：合并了提问卡的 useCountdown、
 * 工具确认卡里的 setInterval 和不限时判断。
 *
 * - `seconds` ≤ 0 或缺省：不计时；
 * - `active` 为 false（已回答、已允许……）：停表；
 * - 这一类被设为不自动过期：停表，sidecar 那边也已同步撤掉截止时间。
 * - 给了 `startedAt`（卡片创建时刻，毫秒）：截止时间是 `startedAt + seconds`，重新挂载、隔几小时才打开
 *   都不会从满额重数，已过就挂载即过期。这时不限时只认 sidecar 确认过的设置，没读到设置不判过期
 *   （见 `approvalOverdue`）；开关保存途中的乐观值只先藏起倒数。
 */
export function useDecisionDeadline({
  seconds,
  category,
  active,
  startedAt,
}: {
  seconds: number | null | undefined;
  category: string | undefined;
  active: boolean;
  startedAt?: number;
}): DecisionDeadline {
  const untimed = useCardUntimed(category);
  const expiresAt = startedAt === undefined ? null : approvalDeadlineAt(startedAt, seconds);
  const suspended = useCardTimeoutStore(
    (s) => expiresAt !== null && isDeadlineSuspended(category, startedAt ?? 0, expiresAt, s),
  );
  const stopped = expiresAt === null ? untimed : suspended;
  const timed = active && !stopped && typeof seconds === "number" && seconds > 0;
  const [remaining, setRemaining] = useState<number | null>(() =>
    timed ? startRemaining(seconds, expiresAt) : null,
  );

  useEffect(() => {
    if (!timed || typeof seconds !== "number") {
      setRemaining(null);
      return;
    }
    const end = expiresAt ?? Date.now() + seconds * MS_PER_SECOND;
    const first = startRemaining(seconds, expiresAt);
    setRemaining(first);
    if (first === 0) return;
    const timer = window.setInterval(() => {
      const next = remainingUntil(end);
      setRemaining(next);
      if (next === 0) window.clearInterval(timer);
    }, DEADLINE_TICK_MS);
    return () => window.clearInterval(timer);
  }, [timed, seconds, expiresAt]);

  const counting = timed ? remaining : null;
  return { remaining: untimed ? null : counting, expired: counting === 0, untimed };
}

function remainingUntil(expiresAt: number): number {
  return Math.max(0, Math.ceil((expiresAt - Date.now()) / MS_PER_SECOND));
}

/** 起表时的剩余秒数：有绝对截止时间就按它算（可能已是 0），否则从满额开始。 */
function startRemaining(seconds: number | null | undefined, expiresAt: number | null): number {
  return expiresAt !== null ? remainingUntil(expiresAt) : (seconds ?? 0);
}

/** 卡头倒计时短标的入参；不计时或已数到 0 时为 null（到 0 后由卡片自己决定显示成过期）。 */
export type DeadlineChipInput = { remaining: number; fullText: string };

/**
 * 倒计时 + 卡头短标一步到位：`fullTextKey` 是悬停里那句完整的话（chat 命名空间，带 `{{seconds}}`），
 * 如提问家族的 `question.timeoutRemaining`、工具确认的 `permission.timeoutRemaining`。
 */
export function useDeadlineChip({
  seconds,
  category,
  active,
  fullTextKey,
}: {
  seconds: number | null | undefined;
  category: string | undefined;
  active: boolean;
  fullTextKey: string;
}): { deadline: DecisionDeadline; chip: DeadlineChipInput | null } {
  const { t } = useTranslation("chat");
  const deadline = useDecisionDeadline({ seconds, category, active });
  const { remaining } = deadline;
  const chip =
    remaining !== null && remaining > 0
      ? { remaining, fullText: t(fullTextKey, { seconds: remaining }) }
      : null;
  return { deadline, chip };
}
