/**
 * 待办卡的数据：读现有的三个 store（同事派来 / 待接入 / 任务），不自己拉——它们由
 * `useIssueHostEvents` 全局刷新，别处处理掉的会自动消失、换成下一件。
 *
 * - 设置里关了「待办卡」就是空列表；
 * - `dismissed`：这个空白页里点过「稍后」或已经接收走的，不再出现（只在内存里，下次新开对话照常出现）；
 * - `held`：正在接收、退场动画还没播完的，数据先没了也留着上一次的样子，免得卡片一下子跳掉。
 */
import { useMemo, useRef } from "react";
import { usePendingOffers } from "../../issues/colleague/pendingOffersStore";
import { useIntakeStore } from "../../issues/intake/intakeStore";
import type { IntakeItem } from "../../../generated/commands";
import { useIssuesStore } from "../../issues/issuesStore";
import { PREF_KEY_EXAMPLES_TODO, useExampleTogglePref } from "./examplePrefs";
import { keepHeldTodos, todoCandidatesOf, type TodoCandidate } from "./todoCandidates";

const NO_INTAKE: readonly IntakeItem[] = [];
const NO_TODOS: readonly TodoCandidate[] = [];

export function useTodoCandidates(
  dismissed: ReadonlySet<string>,
  held: ReadonlySet<string>,
): readonly TodoCandidate[] {
  const enabled = useExampleTogglePref(PREF_KEY_EXAMPLES_TODO);
  const offers = usePendingOffers();
  const intake = useIntakeStore((s) => s.listing?.items) ?? NO_INTAKE;
  const issues = useIssuesStore((s) => s.issues);
  const previous = useRef<readonly TodoCandidate[]>(NO_TODOS);

  return useMemo(() => {
    if (!enabled) return NO_TODOS;
    const fresh = todoCandidatesOf({ offers, intake, issues });
    const kept = keepHeldTodos(fresh, previous.current, held);
    previous.current = kept;
    return kept.filter((todo) => !dismissed.has(todo.id));
  }, [enabled, offers, intake, issues, dismissed, held]);
}
