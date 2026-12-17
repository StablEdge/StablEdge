/**
 * 「已自动接收」的判定：命中待接入规则、宿主已经建成任务的单（`decidedBy = auto`）。待办页的合并
 * 列表、「待接受」统一条目（`pendingItem.ts`）和待接入 store 都用这里，只有这一处口径。
 *
 * 这些单是静默执行的结果，界面只展示、不用再点接受，也不计入待处理件数和角标。
 * 只依赖取值常量和折叠判定，待接入 store 引用它不会绕成环。
 */
import type { IntakeItem } from "../../../generated/commands";
import { isNotifyQuiet } from "../intake/notifyQuiet";
import {
  AUTO_ACCEPTED_WINDOW_MS,
  INTAKE_DECIDED_BY_AUTO,
  INTAKE_STATE_ACCEPTED,
} from "./pendingItemConstants";

type AutoAcceptedFields = Pick<IntakeItem, "state" | "decidedBy" | "decidedAt">;

/** 自动接收的单，不看是多久以前的。 */
export function isAutoAccepted(item: AutoAcceptedFields): boolean {
  return item.state === INTAKE_STATE_ACCEPTED && item.decidedBy === INTAKE_DECIDED_BY_AUTO;
}

/** 自动接收、还在保留期内的单。 */
export function isRecentAutoAccepted(item: AutoAcceptedFields, now: number): boolean {
  return (
    isAutoAccepted(item) &&
    item.decidedAt !== null &&
    now - item.decidedAt <= AUTO_ACCEPTED_WINDOW_MS
  );
}

function decidedAtOf(item: IntakeItem): number {
  return item.decidedAt ?? item.updatedAt;
}

/**
 * 列表「已自动接收」子段要列的单：保留期内、没被折叠的，最近接收的在前。
 * 折叠的外部单不列，和 `pendingItem.ts` 同一口径。
 */
export function recentAutoAccepted(items: readonly IntakeItem[], now: number): IntakeItem[] {
  return items
    .filter((item) => isRecentAutoAccepted(item, now) && !isNotifyQuiet(item))
    .sort((a, b) => decidedAtOf(b) - decidedAtOf(a));
}
