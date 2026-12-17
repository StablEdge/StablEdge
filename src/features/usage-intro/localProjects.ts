import { useWorkspaceStore } from "../../stores/workspaceStore";

/**
 * 本地登记的项目数（判断老用户用）。主布局要等工作区状态读回来才挂载，这里读到的就是本机的登记；
 * 新装时设项目主目录不会登记项目，所以新用户是 0。
 */
export function countLocalProjects(): number {
  return useWorkspaceStore.getState().state?.workspaces.length ?? 0;
}
