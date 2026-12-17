/**
 * 删除项目的确认框与删除动作。侧栏「删除项目…」和设置 › 项目共用，
 * 文案在 settings 命名空间的 `projects.delete.*`；确认框外壳是 `shared/ui/DangerConfirmDialog`。
 */
export { DeleteProjectDialog, type DeleteProjectDialogProps } from "./DeleteProjectDialog";
export {
  deleteProjectWithThreads,
  isThreadRunning,
  projectThreadStats,
  useProjectThreadStats,
  type ProjectThreadStats,
} from "./deleteProject";
