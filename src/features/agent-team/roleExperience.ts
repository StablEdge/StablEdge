/** 角色编辑器「经验」页签的数据：读角色的经验、按词筛选、删除。经验只在验收通过时由 sidecar 记下。 */
import { useCallback, useEffect, useState } from "react";
import type { RoleExperience } from "../../generated/commands";
import { requireAccountScopeToken } from "../../platform/accountScope";
import { CMD } from "../../platform/commands";
import { invokeCmd } from "../../platform/invoke";
import { LIBRARY_STATUS } from "./constants";
import type { LibraryStatus } from "./types";

export interface RoleExperienceState {
  status: LibraryStatus;
  /** 最近改过的在前。 */
  entries: RoleExperience[];
  maxEntries: number;
  error: unknown;
  remove: (experienceId: string) => Promise<void>;
}

/** 每个空白分隔的词都要出现在标题、正文或某个关键词里，不分大小写。 */
export function filterRoleExperience(entries: RoleExperience[], query: string): RoleExperience[] {
  const words = query.toLowerCase().split(/\s+/).filter(Boolean);
  if (words.length === 0) return entries;
  return entries.filter((entry) => {
    const text = `${entry.title}\n${entry.body}`.toLowerCase();
    const keywords = entry.keywords.map((keyword) => keyword.toLowerCase());
    return words.every(
      (word) => text.includes(word) || keywords.some((keyword) => keyword.includes(word)),
    );
  });
}

/** `roleId` 为 `null`（还没保存的新角色）时不读。 */
export function useRoleExperience(roleId: string | null): RoleExperienceState {
  const [status, setStatus] = useState<LibraryStatus>(LIBRARY_STATUS.IDLE);
  const [entries, setEntries] = useState<RoleExperience[]>([]);
  const [maxEntries, setMaxEntries] = useState(0);
  const [error, setError] = useState<unknown>(null);

  useEffect(() => {
    if (!roleId) return;
    let alive = true;
    setStatus(LIBRARY_STATUS.LOADING);
    invokeCmd(CMD.TEAM_ROLE_EXPERIENCE_LIST, { roleId })
      .then((list) => {
        if (!alive) return;
        setEntries(list.entries);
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
    async (experienceId: string) => {
      if (!roleId) return;
      await invokeCmd(CMD.TEAM_ROLE_EXPERIENCE_DELETE, {
        roleId,
        experienceId,
        scopeToken: requireAccountScopeToken(),
      });
      setEntries((current) => current.filter((entry) => entry.id !== experienceId));
    },
    [roleId],
  );

  return { status, entries, maxEntries, error, remove };
}
