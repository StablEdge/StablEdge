import { useMemo, useState } from "react";
import type { ThreadQuestion } from "./questionApi";
import { matchesFilter } from "./questionModel";
import type { QuestionFilter } from "./constants";

interface StickyState {
  scope: string;
  filter: QuestionFilter;
  ids: ReadonlySet<string>;
}

const EMPTY_IDS: ReadonlySet<string> = new Set();

function sameIds(a: ReadonlySet<string>, b: ReadonlySet<string>): boolean {
  if (a.size !== b.size) return false;
  for (const id of a) if (!b.has(id)) return false;
  return true;
}

/**
 * 当前筛选下要显示的问题：已经显示着的问题状态变了（如刚答完从「待回答」变成「已答」）
 * 仍留在原位，直到切换筛选或换了问题表，避免回答后卡片瞬间消失、列表整体重排跳动。
 * 从表里删掉的问题照常消失。`matcher` 是筛选口径（默认只算问题的 `matchesFilter`）。
 */
export function useStickyQuestionList<Q extends ThreadQuestion>(
  questions: readonly Q[],
  filter: QuestionFilter,
  scope: string,
  matcher: (question: ThreadQuestion, filter: QuestionFilter) => boolean = matchesFilter,
): Q[] {
  const [state, setState] = useState<StickyState>({ scope, filter, ids: EMPTY_IDS });
  const sameView = state.scope === scope && state.filter === filter;
  const kept = sameView ? state.ids : EMPTY_IDS;
  const visible = useMemo(
    () => questions.filter((question) => matcher(question, filter) || kept.has(question.id)),
    [questions, filter, kept, matcher],
  );
  const ids = new Set(visible.map((question) => question.id));
  if (!sameView || !sameIds(ids, state.ids)) {
    // 渲染期间按上一次的结果推导（React 推荐的「随 props 调整 state」写法）。
    setState({ scope, filter, ids });
  }
  return visible;
}
