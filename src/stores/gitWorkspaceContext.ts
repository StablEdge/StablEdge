/**
 * gitStore 读取当前工作区的辅助函数：签名、缓存键、要刷新的本机根、远端根判定。
 * 只读 workspaceStore，不持有状态。
 */
import { useWorkspaceStore } from "./workspaceStore";
import { localGitMembers } from "./compositeGitRouting";
import { followWorktreeRoot } from "../features/thread-worktree/threadWorktreeStore";
import { WORKSPACE_CACHE_GLOBAL_KEY } from "../features/workspace-cache";
import {
  WORKSPACE_KIND_COMPOSITE,
  WORKSPACE_KIND_SSH,
} from "../components/Layout/workspaceSidebar/constants";

export function normalizeRoot(root: string): string {
  return root.replace(/\\/g, "/").replace(/\/+$/, "").toLocaleLowerCase();
}

/** 快照所属工作区的签名：类型或 uuid 变了，旧快照就不能再用。 */
export function workspaceSignature(): string {
  const state = useWorkspaceStore.getState().state;
  const active = state?.active_workspace ?? null;
  return active ? `${active.kind}:${active.uuid}` : `home:${state?.projects_home ?? ""}`;
}

/** git 快照缓存键：工作区 uuid；全局模式用固定键。 */
export function workspaceCacheKey(): string {
  return useWorkspaceStore.getState().state?.active_workspace?.uuid ?? WORKSPACE_CACHE_GLOBAL_KEY;
}

export function activeLocalRoots(): string[] {
  const workspace = useWorkspaceStore.getState();
  const active = workspace.state?.active_workspace ?? null;
  if (active?.kind === WORKSPACE_KIND_COMPOSITE) {
    const members = workspace.compositeMembers[active.uuid] ?? [];
    return localGitMembers(members).map((member) => member.path);
  }
  if (active?.kind === WORKSPACE_KIND_SSH) return [];
  if (active?.path) return [followWorktreeRoot(active.path) ?? active.path];
  if (workspace.state?.projects_home) return [workspace.state.projects_home];
  return [];
}

/** 本机 git 命令不适用于 SSH 远端路径；避免把 `/home/...` 送进 canonicalize。 */
export function isRemoteGitRoot(root: string): boolean {
  const workspace = useWorkspaceStore.getState();
  const active = workspace.state?.active_workspace ?? null;
  if (active?.kind === WORKSPACE_KIND_SSH) {
    return !active.path || normalizeRoot(active.path) === normalizeRoot(root);
  }
  if (active?.kind === WORKSPACE_KIND_COMPOSITE) {
    const members = workspace.compositeMembers[active.uuid] ?? [];
    const member = members.find((item) => normalizeRoot(item.path) === normalizeRoot(root));
    return member?.kind === WORKSPACE_KIND_SSH;
  }
  return false;
}
