import { useEffect, useMemo, useState } from "react";
import { currentAccountScopeGeneration } from "../../platform/accountScope";
import { invokeCmd } from "../../platform/invoke";
import { CMD } from "../../platform/commands";
import { useChatStore } from "../../stores/chatStore";
import { useWorkspaceStore } from "../../stores/workspaceStore";
import { SEARCH_DEBOUNCE_MS } from "./constants";
import {
  groupDefaultThreads,
  groupSearchedThreads,
  type ConversationSearchFilters,
  type GroupedSearchProject,
} from "./searchGrouping";

export function useConversationSearch(
  query: string,
  filters: ConversationSearchFilters,
): { loading: boolean; groups: GroupedSearchProject[]; searching: boolean; error: boolean } {
  const threads = useChatStore((s) => s.threads);
  const workspaceState = useWorkspaceStore((s) => s.state);
  const workspaces = useMemo(() => workspaceState?.workspaces ?? [], [workspaceState]);
  const [loading, setLoading] = useState(false);
  const [response, setResponse] = useState<{
    key: string;
    hits: Parameters<typeof groupSearchedThreads>[0];
  }>();
  const generation = currentAccountScopeGeneration();
  const [error, setError] = useState(false);
  const normalized = query.trim();
  const searching = normalized.length > 0;
  const key = JSON.stringify([generation, normalized]);

  const defaultGroups = useMemo(
    () => (searching ? [] : groupDefaultThreads(threads, workspaces, filters)),
    [filters, searching, threads, workspaces],
  );

  useEffect(() => {
    if (!searching || generation < 0) {
      setLoading(false);
      setError(false);
      setResponse(undefined);
      return;
    }
    setLoading(true);
    setError(false);
    setResponse(undefined);
    let cancelled = false;
    const current = () => !cancelled && generation === currentAccountScopeGeneration();
    const timer = window.setTimeout(() => {
      if (!current()) return;
      invokeCmd(CMD.THREAD_SEARCH, { query: normalized })
        .then((result) => {
          if (current()) setResponse({ key, hits: result });
        })
        .catch(() => {
          if (current()) setError(true);
        })
        .finally(() => {
          if (current()) setLoading(false);
        });
    }, SEARCH_DEBOUNCE_MS);
    return () => {
      cancelled = true;
      window.clearTimeout(timer);
    };
  }, [generation, key, normalized, searching]);

  // 筛选、工作区和侧栏列表变化只重分组，不重新扫库。
  const groups = useMemo(
    () =>
      searching && response?.key === key
        ? groupSearchedThreads(response.hits, workspaces, filters)
        : defaultGroups,
    [defaultGroups, filters, key, response, searching, workspaces],
  );

  return { loading, groups, searching, error };
}
