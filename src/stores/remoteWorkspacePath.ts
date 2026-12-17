/**
 * 路径是否落在激活的 SSH 远端工作区里（单个 SSH 工作区，或联调组里的 SSH 成员）。
 * 口径同宿主 fs 命令的 SFTP 分流（`commands/file_manager/fs_dispatch.rs::remote_profile_for`：激活的远端根 + 前缀）；
 * 归属判定复用联调组的成员路由（`compositeGitRouting.ts::resolveMemberForPath`），不另写前缀规则。
 */
import {
  WORKSPACE_KIND_COMPOSITE,
  WORKSPACE_KIND_SSH,
} from "../components/Layout/workspaceSidebar/constants";
import { resolveMemberForPath, type GitPathMember } from "./compositeGitRouting";
import { useWorkspaceStore } from "./workspaceStore";

type WorkspaceSlice = Pick<
  ReturnType<typeof useWorkspaceStore.getState>,
  "state" | "compositeMembers"
>;

function activeMembers(workspace: WorkspaceSlice): readonly GitPathMember[] {
  const active = workspace.state?.active_workspace ?? null;
  if (!active) return [];
  if (active.kind === WORKSPACE_KIND_COMPOSITE)
    return workspace.compositeMembers[active.uuid] ?? [];
  return [{ path: active.path, kind: active.kind }];
}

/** 也可当 workspaceStore 的 selector 用（传入 store 状态），工作区切换后跟着重算。 */
export function isRemoteWorkspacePath(
  path: string,
  workspace: WorkspaceSlice = useWorkspaceStore.getState(),
): boolean {
  const member = resolveMemberForPath(path, activeMembers(workspace), { includeSsh: true });
  return member?.kind === WORKSPACE_KIND_SSH;
}
