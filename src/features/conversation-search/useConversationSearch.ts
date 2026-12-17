import { useEffect, useMemo, useState } from "react";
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
  const [groups, setGroups] = useState<GroupedSearchProject[]>([]);
  const [error, setError] = useState(false);
  const normalized = query.trim();
  const searching = normalized.length > 0;

  const defaultGroups = useMemo(
    () => groupDefaultThreads(threads, workspaces, filters),
    [filters, threads, workspaces],
  );

  useEffect(() => {
    if (!searching) {
      setLoading(false);
      setError(false);
      setGroups(defaultGroups);
      return;
    }
    setLoading(true);
    setError(false);
    const timer = window.setTimeout(() => {
      invokeCmd(CMD.THREAD_SEARCH, { query: normalized })
        .then((hits) => setGroups(groupSearchedThreads(hits, workspaces, filters)))
        .catch(() => {
          setError(true);
          setGroups([]);
        })
        .finally(() => setLoading(false));
    }, SEARCH_DEBOUNCE_MS);
    return () => window.clearTimeout(timer);
  }, [defaultGroups, filters, normalized, searching, workspaces]);

  return { loading, groups, searching, error };
}
