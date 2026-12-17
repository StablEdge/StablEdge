/** 角色编辑器「资料」页签的数据：列出角色的私有资料文件夹、上传、删除。解析与检索在 sidecar。 */
import { useCallback, useEffect, useState } from "react";
import type { KnowledgeFile, KnowledgeListing } from "../../generated/commands";
import { requireAccountScopeToken } from "../../platform/accountScope";
import { CMD } from "../../platform/commands";
import { invokeCmd } from "../../platform/invoke";
import { LIBRARY_STATUS } from "./constants";
import type { LibraryStatus } from "./types";

export interface RoleKnowledgeState {
  status: LibraryStatus;
  listing: KnowledgeListing | null;
  error: unknown;
  /** 上传中（宿主复制完还要等 sidecar 建索引）。 */
  importing: boolean;
  importPaths: (paths: string[]) => Promise<void>;
  remove: (name: string) => Promise<void>;
}

export function filterKnowledgeFiles(files: KnowledgeFile[], query: string): KnowledgeFile[] {
  const words = query.toLowerCase().split(/\s+/).filter(Boolean);
  if (words.length === 0) return files;
  return files.filter((file) => words.every((word) => file.name.toLowerCase().includes(word)));
}

/** 文件扩展名（大写，最多 4 个字符），没有扩展名时为空。 */
export function fileBadge(name: string): string {
  const dot = name.lastIndexOf(".");
  return dot > 0 ? name.slice(dot + 1, dot + 5).toUpperCase() : "";
}

/** `roleId` 为 `null`（还没保存的新角色）时不读。 */
export function useRoleKnowledge(roleId: string | null): RoleKnowledgeState {
  const [status, setStatus] = useState<LibraryStatus>(LIBRARY_STATUS.IDLE);
  const [listing, setListing] = useState<KnowledgeListing | null>(null);
  const [error, setError] = useState<unknown>(null);
  const [importing, setImporting] = useState(false);

  useEffect(() => {
    if (!roleId) return;
    let alive = true;
    setStatus(LIBRARY_STATUS.LOADING);
    invokeCmd(CMD.TEAM_ROLE_KNOWLEDGE_LIST, { roleId })
      .then((next) => {
        if (!alive) return;
        setListing(next);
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

  const importPaths = useCallback(
    async (paths: string[]) => {
      if (!roleId || paths.length === 0) return;
      setImporting(true);
      try {
        const next = await invokeCmd(CMD.TEAM_ROLE_KNOWLEDGE_IMPORT, {
          roleId,
          paths,
          scopeToken: requireAccountScopeToken(),
        });
        setListing(next);
      } finally {
        setImporting(false);
      }
    },
    [roleId],
  );

  const remove = useCallback(
    async (name: string) => {
      if (!roleId) return;
      const next = await invokeCmd(CMD.TEAM_ROLE_KNOWLEDGE_DELETE, {
        roleId,
        name,
        scopeToken: requireAccountScopeToken(),
      });
      setListing(next);
    },
    [roleId],
  );

  return { status, listing, error, importing, importPaths, remove };
}
