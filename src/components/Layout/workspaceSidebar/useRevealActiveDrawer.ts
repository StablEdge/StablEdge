import { useEffect, useRef, type Dispatch, type SetStateAction } from "react";

interface RevealInput {
  activeThreadId: string | null;
  /** 当前对话所在抽屉的展开 key（`drawerKeyForThread`）；没有当前对话时为 `null`。 */
  activeDrawerKey: string | null;
  /** 全量对话（含主从组里藏起来的从对话），用来判断上一条当前对话是否已被删除。 */
  threads: readonly { id: string }[];
  setExpanded: Dispatch<SetStateAction<Record<string, boolean>>>;
}

/**
 * 当前对话换到另一个抽屉时展开那个抽屉，好让用户看见自己在哪。
 *
 * 例外（0090）：上一条当前对话已经不在列表里，说明是删掉它之后由 store 回退选中的，
 * 不是用户切过去的——这时不动任何抽屉的展开 / 收起状态，免得删一条对话就把「全局」
 * 或别的项目撑开。只在抽屉 key 变化时展开，用户手动收起后在同一抽屉里切换不会被重新撑开。
 */
export function useRevealActiveDrawer({
  activeThreadId,
  activeDrawerKey,
  threads,
  setExpanded,
}: RevealInput): void {
  const lastRef = useRef<{ id: string | null; key: string | null } | null>(null);
  useEffect(() => {
    const last = lastRef.current;
    lastRef.current = { id: activeThreadId, key: activeDrawerKey };
    if (!activeDrawerKey || last?.key === activeDrawerKey) return;
    const previousId = last?.id ?? null;
    const fellBackFromDeleted =
      previousId !== null &&
      previousId !== activeThreadId &&
      !threads.some((thread) => thread.id === previousId);
    if (fellBackFromDeleted) return;
    setExpanded((prev) =>
      prev[activeDrawerKey] === true ? prev : { ...prev, [activeDrawerKey]: true },
    );
  }, [activeThreadId, activeDrawerKey, threads, setExpanded]);
}
