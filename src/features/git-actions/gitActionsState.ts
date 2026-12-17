/**
 * Git 状态栏写操作 store（`gitActionsStore`）的状态与动作签名。
 *
 * 叶子模块：`gitActionsStore` 与拆出去的 `gitWorktreeActions` 都用它，放在这里断开两者之间的模块循环。
 */
import type {
  GitBranchesResponse,
  GitStashEntry,
  GitWorktreeInfo,
  OpenBranchWorktreeRequest,
  PullMode,
  SwitchBranchRequest,
} from "../../generated/commands";
import type { GitNotice } from "./gitActionsNotice";
import type { ActivityConfirm, BranchTarget, DirtyPrompt, GitOp } from "./gitActionsTypes";

export interface GitActionsState {
  busyByRoot: Record<string, GitOp>;
  branchesByRoot: Record<string, GitBranchesResponse>;
  worktreesByRoot: Record<string, GitWorktreeInfo[]>;
  notice: GitNotice | null;
  activityConfirm: ActivityConfirm | null;
  dirtyPrompt: DirtyPrompt | null;
  divergedRoot: string | null;
  restorePrompt: { root: string; entry: GitStashEntry } | null;

  loadBranches: (root: string) => Promise<void>;
  loadWorktrees: (originRoot: string) => Promise<void>;
  fetch: (root: string) => Promise<void>;
  pull: (root: string, mode: PullMode, confirmed?: boolean) => Promise<void>;
  /** 分支面板点了一个分支：有改动先问怎么处理，否则直接切换。 */
  requestSwitch: (root: string, originRoot: string, target: BranchTarget) => Promise<void>;
  switchBranch: (
    root: string,
    originRoot: string,
    request: SwitchBranchRequest,
    confirmed?: boolean,
  ) => Promise<void>;
  restoreStash: (root: string, commit: string, confirmed?: boolean) => Promise<void>;
  /** 为分支打开工作树，并在当前窗口新开一个对话绑定进去。 */
  openInWorktree: (originRoot: string, request: OpenBranchWorktreeRequest) => Promise<void>;
  closeWorktree: (originRoot: string, id: string, confirmed?: boolean) => Promise<void>;
  unbindThread: (originRoot: string, threadId: string) => Promise<void>;
  setDiverged: (root: string | null) => void;
  dismissNotice: () => void;
  dismissDirty: () => void;
  dismissActivity: () => void;
  dismissRestore: () => void;
}
