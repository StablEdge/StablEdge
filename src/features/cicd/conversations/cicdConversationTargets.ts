/**
 * 新建 CI/CD 对话时「绑哪个项目、哪个仓库」的纯逻辑（方案 §13.1）。
 *
 * 只认本地项目（SSH / 联调组宿主会拒绝）。项目里可绑定的仓库由宿主 `cicd_repo_candidates`
 * 列出：项目根本身是仓库时排第一，再列项目内的独立子仓库——项目文件夹本身不是仓库、
 * 只装着一批独立仓库时也能选。只有一个候选时直接绑定，否则让用户选。
 */
import type { WorkspaceInfo, WorkspaceStateResponse } from "../../../generated/commands";
import { WORKSPACE_KIND_LOCAL } from "../../../components/Layout/workspaceSidebar/constants";

export interface CicdConversationTarget {
  workspaceUuid: string;
  repoRoot: string;
}

export function isLocalWorkspace(ws: Pick<WorkspaceInfo, "kind">): boolean {
  return ws.kind === WORKSPACE_KIND_LOCAL;
}

/** 当前活动项目是本地项目时返回它；全局 / SSH / 联调组返回 `null`（需要用户选项目）。 */
export function activeLocalWorkspace(state: WorkspaceStateResponse | null): WorkspaceInfo | null {
  const ws = state?.active_workspace;
  return ws && isLocalWorkspace(ws) ? ws : null;
}

/** 候选只有一个时直接用它；没有或有多个时返回 `null`（需要用户选仓库或提示没有仓库）。 */
export function soleRepo(candidates: readonly string[]): string | null {
  return candidates.length === 1 ? candidates[0] : null;
}

function trimSeparators(path: string): string {
  return path.replace(/[\\/]+$/, "");
}

/**
 * 仓库在列表里的显示名：项目根本身返回空串（由调用方显示「项目根目录」），
 * 子仓库显示相对项目根的路径（统一用 `/`）。
 */
export function repoLabel(projectRoot: string, repoRoot: string): string {
  const base = trimSeparators(projectRoot).replace(/\\/g, "/");
  const repo = trimSeparators(repoRoot).replace(/\\/g, "/");
  if (repo.toLowerCase() === base.toLowerCase()) return "";
  const prefix = `${base}/`;
  return repo.toLowerCase().startsWith(prefix.toLowerCase()) ? repo.slice(prefix.length) : repo;
}

/** 选择框里可选的项目：本地项目。 */
export function pickableWorkspaces(workspaces: readonly WorkspaceInfo[]): WorkspaceInfo[] {
  return workspaces.filter(isLocalWorkspace);
}
