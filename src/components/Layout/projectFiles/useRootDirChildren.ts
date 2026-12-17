import { useCallback } from "react";
import type { DirEntry } from "../../../generated/commands";
import { type WorkspaceTreeCache, workspaceTreeCache } from "../../../features/workspace-cache";
import { useDirChildren } from "./useDirChildren";

export interface RootDirChildrenState {
  children: DirEntry[] | null;
  loading: boolean;
  error: string | null;
  /** 重新读取当前根目录（已有数据时为后台校准）。 */
  reload: () => Promise<void>;
}

const ROOT_KEY_SEPARATOR = "\u0000";

/**
 * 根目录数据归属键：工作区 uuid + 根路径。同一工作区跟随到工作树时根路径会变，
 * 远程工作区之间路径也可能重名，所以两者都要参与。
 */
export function rootDirKey(workspaceUuid: string | null, rootPath: string): string {
  return `${workspaceUuid ?? ""}${ROOT_KEY_SEPARATOR}${rootPath}`;
}

/**
 * 项目文件面板的根目录子项：按「工作区 uuid + 根路径」区分数据归属，缓存按工作区隔离。
 *
 * 切换项目后、新根目录的读取 effect 跑起来之前，hook 里还留着上一个项目的子项；
 * 这里在渲染期就按 key 比对，不属于当前项目的数据一律不往外给，改给该工作区的缓存
 * 或 loading，避免哪怕一帧的旧文件树。
 */
export function useRootDirChildren(
  workspaceUuid: string | null,
  rootPath: string | null,
  treeCache: WorkspaceTreeCache = workspaceTreeCache,
): RootDirChildrenState {
  const cache = treeCache.view(workspaceUuid);
  const dir = useDirChildren(cache);
  const { load } = dir;
  const key = rootPath ? rootDirKey(workspaceUuid, rootPath) : null;
  const isCurrent = key !== null && dir.key === key;
  const children = isCurrent ? dir.children : rootPath ? (cache.get(rootPath) ?? null) : null;

  const reload = useCallback(async () => {
    if (rootPath && key) await load(rootPath, key);
  }, [load, rootPath, key]);

  return {
    children,
    loading: isCurrent ? dir.loading : children === null,
    error: isCurrent ? dir.error : null,
    reload,
  };
}
