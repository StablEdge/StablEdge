import type { MemberGitSnapshot } from "../../stores/gitStatusSnapshot";
import { GIT_SNAPSHOT_CACHE_MAX_WORKSPACES, WORKSPACE_CACHE_GLOBAL_KEY } from "./constants";
import { LruMap } from "./lruMap";

/** 离开某个工作区时留下的 git 状态，切回来先显示它，再后台刷新。 */
export interface GitWorkspaceSnapshot {
  /** 存入时的工作区签名（类型 + uuid）；切回时签名变了，只作废这一份。 */
  signature: string;
  byMember: Record<string, MemberGitSnapshot>;
  lastRoot: string | null;
}

export interface GitSnapshotCache {
  save(workspaceKey: string, snapshot: GitWorkspaceSnapshot): void;
  /** 取出可用的缓存；签名对不上时删掉这一份并返回 null。 */
  restore(workspaceKey: string, signature: string): GitWorkspaceSnapshot | null;
  forget(workspaceKey: string): void;
  /** 只保留仍存在的工作区（全局模式的缓存始终保留）。 */
  retain(workspaceKeys: ReadonlySet<string>): void;
  clear(): void;
  /** 从最久未用到最近使用（测试与诊断用）。 */
  keys(): string[];
}

export function createGitSnapshotCache(maxWorkspaces: number): GitSnapshotCache {
  const entries = new LruMap<string, GitWorkspaceSnapshot>(maxWorkspaces);
  return {
    save: (workspaceKey, snapshot) => {
      if (Object.keys(snapshot.byMember).length === 0) entries.delete(workspaceKey);
      else entries.set(workspaceKey, snapshot);
    },
    restore: (workspaceKey, signature) => {
      const cached = entries.get(workspaceKey);
      if (!cached) return null;
      if (cached.signature === signature) return cached;
      entries.delete(workspaceKey);
      return null;
    },
    forget: (workspaceKey) => entries.delete(workspaceKey),
    retain: (workspaceKeys) => {
      for (const key of entries.keys()) {
        if (key !== WORKSPACE_CACHE_GLOBAL_KEY && !workspaceKeys.has(key)) entries.delete(key);
      }
    },
    clear: () => entries.clear(),
    keys: () => entries.keys(),
  };
}

/** 本窗口共用的 git 快照缓存：只在内存里，不落盘。 */
export const gitSnapshotCache: GitSnapshotCache = createGitSnapshotCache(
  GIT_SNAPSHOT_CACHE_MAX_WORKSPACES,
);
