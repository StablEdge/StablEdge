import { useCallback, useEffect, useMemo, useState } from "react";
import type { UserQuestionAnchor } from "../../../components/Chat/useQuestionNav";
import { buildNavRowLayout, type NavRowLayout } from "./navRowLayout";
import { buildNavRows, findSourceRuns, runContaining, type NavSourceRun } from "./navRows";

const NO_EXPLICIT: ReadonlyMap<string, boolean> = new Map();

export interface NavRowModel {
  layout: NavRowLayout;
  /** 引用恒定：按组首 id 记下用户点出的展开 / 收起。 */
  toggleGroup: (groupId: string, expanded: boolean) => void;
}

/**
 * 导航的行模型与来源组的展开状态。
 *
 * 组的展开态：用户点过的按组首问题 id 记（导航内部状态）；没点过的组在当前项落在组里时
 * 自动展开，当前项离开后回到收起。只有「自动展开的那个组」换了才重建行与前缀和，组外的
 * 当前项变化不重建。问题列表换新后丢掉已不存在的组：切到别的对话时全部清空。
 */
export function useNavRowModel(
  questions: readonly UserQuestionAnchor[],
  switchTurnIds: ReadonlyMap<string, unknown>,
  activeIdx: number,
): NavRowModel {
  const hasSwitch = useCallback(
    (idx: number) => switchTurnIds.has(questions[idx].turnId),
    [questions, switchTurnIds],
  );
  const runs = useMemo(() => findSourceRuns(questions, hasSwitch), [hasSwitch, questions]);
  const [explicit, setExplicit] = useState<ReadonlyMap<string, boolean>>(NO_EXPLICIT);

  // 没有要丢的组就不调 setState：空更新也会让下一次更新多跑一遍导航函数。
  useEffect(() => {
    if (explicit.size === 0) return;
    const ids = new Set(runs.map((run) => run.id));
    if ([...explicit.keys()].every((id) => ids.has(id))) return;
    setExplicit((prev) => new Map([...prev].filter(([id]) => ids.has(id))));
  }, [explicit, runs]);

  const activeRun = runContaining(runs, activeIdx);
  const autoOpenId = activeRun && !explicit.has(activeRun.id) ? activeRun.id : null;
  const rows = useMemo(
    () =>
      buildNavRows(
        questions,
        hasSwitch,
        runs,
        (run: NavSourceRun) => explicit.get(run.id) ?? run.id === autoOpenId,
      ),
    [autoOpenId, explicit, hasSwitch, questions, runs],
  );
  const layout = useMemo(() => buildNavRowLayout(rows, questions.length), [questions.length, rows]);

  const toggleGroup = useCallback((groupId: string, expanded: boolean) => {
    setExplicit((prev) => new Map(prev).set(groupId, !expanded));
  }, []);

  return { layout, toggleGroup };
}
