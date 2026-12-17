import { useEffect, useMemo } from "react";
import type { AgentOutputCursor, AgentOutputRow } from "../../generated/commands";
import { useArtifactOutputStore, type ArtifactPanelFilter } from "../../stores/artifactOutputStore";
import {
  artifactDateGroupBoundaries,
  groupArtifactsByDate,
  type ArtifactDateGroup,
} from "./dateGroups";

export interface ArtifactListSource {
  /** 当前页签要显示的产物（「全部」或本对话），已按新到旧排好。 */
  visible: AgentOutputRow[];
  groups: ArtifactDateGroup[];
  nextCursor: AgentOutputCursor | null;
  loading: boolean;
  error: boolean;
  loadMore: () => Promise<void>;
}

/**
 * 产物面板的数据源：「全部」走全局分页；「本对话」按 thread_id 直接向宿主分页，
 * 分组标题的数字用宿主返回的本对话真实计数。
 */
export function useArtifactListSource(
  filter: ArtifactPanelFilter,
  threadId: string | null,
): ArtifactListSource {
  const items = useArtifactOutputStore((state) => state.items);
  const nextCursor = useArtifactOutputStore((state) => state.nextCursor);
  const loading = useArtifactOutputStore((state) => state.loading);
  const error = useArtifactOutputStore((state) => state.error);
  const loadInitial = useArtifactOutputStore((state) => state.loadInitial);
  const loadMore = useArtifactOutputStore((state) => state.loadMore);
  const threadView = useArtifactOutputStore((state) => state.threadView);
  const loadThreadInitial = useArtifactOutputStore((state) => state.loadThreadInitial);
  const loadThreadMore = useArtifactOutputStore((state) => state.loadThreadMore);
  const threadMode = filter === "thread";

  useEffect(() => {
    void loadInitial();
  }, [loadInitial]);

  // 每次切到「本对话」或换了对话都重拉第一页，计数随之刷新。
  useEffect(() => {
    if (!threadMode || !threadId) return;
    void loadThreadInitial(threadId, artifactDateGroupBoundaries());
  }, [threadMode, threadId, loadThreadInitial]);

  const viewMatches = threadMode && !!threadId && threadView.threadId === threadId;
  const visible = useMemo(
    () => (threadMode ? (viewMatches ? threadView.items : []) : items),
    [threadMode, viewMatches, threadView.items, items],
  );
  const groupCounts = viewMatches ? threadView.groupCounts : null;
  const groups = useMemo(
    () => groupArtifactsByDate(visible, new Date(), groupCounts),
    [visible, groupCounts],
  );

  if (!threadMode) return { visible, groups, nextCursor, loading, error, loadMore };
  return {
    visible,
    groups,
    nextCursor: viewMatches ? threadView.nextCursor : null,
    // 没对话可查时不算加载中；对话已选但视图还没对上，按加载中显示骨架。
    loading: threadId ? !viewMatches || threadView.loading : false,
    error: viewMatches && threadView.error,
    loadMore: loadThreadMore,
  };
}
