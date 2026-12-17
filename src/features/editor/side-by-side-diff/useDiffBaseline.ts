import { useCallback, useEffect, useState } from "react";
import type { EditChange } from "../../../generated/commands";
import { editChangeForPath, useEditChangesStore } from "../../../stores/editChangesStore";
import { useGitStore } from "../../../stores/gitStore";
import type { DiffBase } from "./constants";
import { loadDiffBaseline, resolveDiffBase, type DiffBaseline } from "./diffBase";

export type DiffBaselineState =
  | { status: "loading" }
  | { status: "ready"; baseline: DiffBaseline | null };

export interface UseDiffBaselineResult {
  state: DiffBaselineState;
  /** 实际生效的基准（用户没选过时按是否有本对话改动自动决定）。 */
  base: DiffBase;
  /** 本对话对此文件的改动记录；没有时只能对比 Git HEAD。 */
  change: EditChange | undefined;
  /** 按 hunk 保留后，用新基线就地替换左侧（不等改动栏刷新回来）。 */
  replaceBaseline: (original: string) => void;
}

/**
 * 拉取对比视图左侧的基准。与单栏行号槽同一套触发：打开 / 改动记录变化 / git 代次变化
 * 都重新拉，保留 / 撤销 hunk 之后改动栏的统计会变，左侧随之对齐。
 */
export function useDiffBaseline(
  path: string,
  threadId: string | null,
  requested: DiffBase | null,
): UseDiffBaselineResult {
  const change = useEditChangesStore((s) => editChangeForPath(s, threadId, path));
  const usable = change && !change.binary ? change : undefined;
  const base = resolveDiffBase(requested, !!usable);
  const changeKey = usable
    ? `${usable.path}|${usable.kind}|${usable.added}|${usable.removed}`
    : null;
  const changePath = usable?.path ?? null;
  const gitVersion = useGitStore((s) => s.snapshotForPath(path)?.version ?? s.version);
  const [state, setState] = useState<DiffBaselineState>({ status: "loading" });

  useEffect(() => {
    let alive = true;
    loadDiffBaseline({ base, threadId, changePath, path })
      .then((baseline) => alive && setState({ status: "ready", baseline }))
      .catch(() => alive && setState({ status: "ready", baseline: null }));
    return () => {
      alive = false;
    };
  }, [base, threadId, changePath, changeKey, path, gitVersion]);

  const replaceBaseline = useCallback((original: string) => {
    setState((prev) =>
      prev.status === "ready" && prev.baseline
        ? { status: "ready", baseline: { ...prev.baseline, original } }
        : prev,
    );
  }, []);

  return { state, base, change: usable, replaceBaseline };
}
