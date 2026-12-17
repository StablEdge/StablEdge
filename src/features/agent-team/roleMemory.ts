/** 角色编辑器「记忆」页签的数据：读角色自己的记忆、按词筛选、删除。写入只在角色工作时由网关完成。 */
import { useCallback, useEffect, useState } from "react";
import type { RoleMemoryEntry } from "../../generated/commands";
import { requireAccountScopeToken } from "../../platform/accountScope";
import { CMD } from "../../platform/commands";
import { invokeCmd } from "../../platform/invoke";
import { LIBRARY_STATUS } from "./constants";
import type { LibraryStatus } from "./types";

export interface RoleMemoryState {
  status: LibraryStatus;
  /** 新记下的在前。 */
  entries: RoleMemoryEntry[];
  maxEntries: number;
  error: unknown;
  remove: (memoryId: string) => Promise<void>;
}

/** 与宿主检索同一口径：每个空白分隔的词都要出现在正文或某个标签里，不分大小写。 */
export function filterRoleMemory(entries: RoleMemoryEntry[], query: string): RoleMemoryEntry[] {
  const words = query.toLowerCase().split(/\s+/).filter(Boolean);
  if (words.length === 0) return entries;
  return entries.filter((entry) => {
    const text = entry.text.toLowerCase();
    const tags = entry.tags.map((tag) => tag.toLowerCase());
    return words.every((word) => text.includes(word) || tags.some((tag) => tag.includes(word)));
  });
}

/** `roleId` 为 `null`（还没保存的新角色）时不读。 */
export function useRoleMemory(roleId: string | null): RoleMemoryState {
  const [status, setStatus] = useState<LibraryStatus>(LIBRARY_STATUS.IDLE);
  const [entries, setEntries] = useState<RoleMemoryEntry[]>([]);
  const [maxEntries, setMaxEntries] = useState(0);
  const [error, setError] = useState<unknown>(null);

  useEffect(() => {
    if (!roleId) return;
    let alive = true;
    setStatus(LIBRARY_STATUS.LOADING);
    invokeCmd(CMD.TEAM_ROLE_MEMORY_LIST, { roleId })
      .then((list) => {
        if (!alive) return;
        setEntries([...list.entries].sort((a, b) => b.createdAt - a.createdAt));
        setMaxEntries(list.maxEntries);
        setStatus(LIBRARY_STATUS.READY);
      })
      .catch((failure: unknown) => {
        if (!alive) return;
        setError(failure);
        setStatus(LIBRARY_STATUS.FAILED);
      });
    return () => {
      alive = false;
    };
  }, [roleId]);

  const remove = useCallback(
    async (memoryId: string) => {
      if (!roleId) return;
      await invokeCmd(CMD.TEAM_ROLE_MEMORY_DELETE, {
        roleId,
        memoryId,
        scopeToken: requireAccountScopeToken(),
      });
      setEntries((current) => current.filter((entry) => entry.id !== memoryId));
    },
    [roleId],
  );

  return { status, entries, maxEntries, error, remove };
}
