/**
 * 按工作区的前端内存缓存（34-3）：文件树子项 + 展开状态、git 快照。
 * 只在内存里，不落盘；工作区被移除时丢对应的一份，登出 / 切换账号时全部清空。
 */
import { gitSnapshotCache } from "./gitSnapshotCache";
import { workspaceTreeCache } from "./workspaceTreeCache";

export { LruMap } from "./lruMap";
export { mergeDirEntries, type DirEntriesMerge } from "./mergeDirEntries";
export {
  createWorkspaceTreeCache,
  workspaceTreeCache,
  type DirChildrenCache,
  type WorkspaceTreeCache,
} from "./workspaceTreeCache";
export {
  createGitSnapshotCache,
  gitSnapshotCache,
  type GitSnapshotCache,
  type GitWorkspaceSnapshot,
} from "./gitSnapshotCache";
export { WORKSPACE_CACHE_GLOBAL_KEY } from "./constants";

/** 工作区被删除：丢掉它的文件树与 git 缓存。 */
export function forgetWorkspaceCaches(workspaceUuid: string): void {
  workspaceTreeCache.forgetWorkspace(workspaceUuid);
  gitSnapshotCache.forget(workspaceUuid);
}

/** 工作区列表刷新后：不在列表里的工作区（别的窗口删掉的）一并丢掉。 */
export function retainWorkspaceCaches(workspaceUuids: Iterable<string>): void {
  const keep = new Set(workspaceUuids);
  workspaceTreeCache.retainWorkspaces(keep);
  gitSnapshotCache.retain(keep);
}

/** 登出 / 切换账号：清空全部缓存。 */
export function clearWorkspaceCaches(): void {
  workspaceTreeCache.clear();
  gitSnapshotCache.clear();
}
