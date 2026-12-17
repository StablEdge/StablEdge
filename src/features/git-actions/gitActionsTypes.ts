/**
 * Git 状态栏写操作（`gitActionsStore`）对外的类型：进行中的操作、占用确认、切换分支时的改动处理提示。
 */
import type {
  OpenBranchWorktreeRequest,
  SwitchBranchRequest,
  WorkspaceActivityItem,
} from "../../generated/commands";

export type GitOp = "branches" | "fetch" | "pull" | "switch" | "restore" | "worktree";

export type ActivityAction = "switch" | "pull" | "restore" | "worktreeClose";

export interface ActivityConfirm {
  root: string;
  action: ActivityAction;
  items: WorkspaceActivityItem[];
  /** 切换分支时可改为「在新工作树中打开」。 */
  worktree?: { originRoot: string; request: OpenBranchWorktreeRequest };
  proceed: () => Promise<void>;
}

export type BranchTarget = Omit<SwitchBranchRequest, "dirtyStrategy">;

export interface DirtyPrompt {
  root: string;
  originRoot: string;
  target: BranchTarget;
}
