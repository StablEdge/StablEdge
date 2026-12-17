/**
 * `git_status` 响应 → 按成员根分区保存的快照（`gitStore.byMember` 的值）。
 * 非仓库时只保留不可用原因，其余字段置空，避免把上一次仓库状态留在界面上。
 */
import type {
  GitChange,
  GitChangeKind,
  GitExternalOp,
  GitOperation,
  GitRemoteInfo,
  GitStatusResponse,
  GitTracking,
} from "../generated/commands";

export interface MemberGitSnapshot {
  memberRoot: string;
  changedByPath: Record<string, GitChangeKind>;
  repoRoot: string | null;
  isRepo: boolean;
  branch: string | null;
  userName: string | null;
  hasRemote: boolean;
  /** 当前分支的上游与领先 / 落后（非仓库为 null）。 */
  tracking: GitTracking | null;
  /** 游离 HEAD 时展示的短提交号。 */
  headShort: string | null;
  /** 当前 HEAD 的完整提交号（CI 状态按它查询）。 */
  headCommit: string | null;
  /** 改动文件列表（绝对路径，宿主给出的顺序），提交弹窗据此展示与勾选。 */
  changes: GitChange[];
  /** 仓库进行中状态（§4.8.2）：合并中 / 有冲突 / 外部 rebase 等。 */
  operation: GitOperation;
  externalOp: GitExternalOp | null;
  /** 未合并（冲突）文件的绝对路径。 */
  conflicts: string[];
  remotes: GitRemoteInfo[];
  unavailableReason: string | null;
  version: number;
}

export function snapshotFromStatus(
  memberRoot: string,
  resp: GitStatusResponse,
  version: number,
): MemberGitSnapshot {
  const repo = resp.is_repo;
  const changes = repo ? resp.changes : [];
  const changedByPath: Record<string, GitChangeKind> = {};
  for (const change of changes) changedByPath[change.path] = change.status;
  return {
    memberRoot,
    changedByPath,
    repoRoot: repo ? (resp.repo_root ?? memberRoot) : null,
    isRepo: repo,
    branch: repo ? (resp.branch ?? null) : null,
    userName: repo ? (resp.user_name ?? null) : null,
    hasRemote: repo && resp.has_remote,
    tracking: repo ? resp.tracking : null,
    headShort: repo ? (resp.head_short ?? null) : null,
    headCommit: repo ? (resp.head_commit ?? null) : null,
    changes,
    operation: repo ? (resp.operation ?? "none") : "none",
    externalOp: repo ? (resp.external_op ?? null) : null,
    conflicts: repo ? (resp.conflicts ?? []) : [],
    remotes: repo ? resp.remotes : [],
    unavailableReason: repo ? null : (resp.unavailable_reason ?? null),
    version,
  };
}
