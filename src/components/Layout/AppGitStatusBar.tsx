import { useEffect } from "react";
import { Folder, UserRound } from "../../shared/ui/icons";
import { useTranslation } from "react-i18next";
import { useGitStore } from "../../stores/gitStore";
import { useEditorStore } from "../../stores/editorStore";
import { useWorkspaceStore } from "../../stores/workspaceStore";
import {
  useFollowedRoot,
  useThreadWorktreeStore,
} from "../../features/thread-worktree/threadWorktreeStore";
import {
  BranchPicker,
  CommitDialog,
  ConflictPanel,
  EnableRepoButton,
  ForgeBadges,
  GitActionDialogs,
  GitIdentityDialog,
  GitNoticeLine,
  MergePromptDialog,
  MrCreateDialog,
  RepoStateChips,
  SyncIndicator,
  useGitRepoChangedRefresh,
} from "../../features/git-actions";
import { CicdBadge, CicdRunDialog, useCicdEvents } from "../../features/cicd";
import { WORKSPACE_KIND_COMPOSITE, WORKSPACE_KIND_SSH } from "./workspaceSidebar/constants";
import {
  isPathInsideMember,
  localGitMembers,
  resolveMemberForPath,
} from "../../stores/compositeGitRouting";
import type { CompositeMemberInfo } from "../../generated/commands";

/** Zustand selector 必须返回稳定引用：每次 `?? []` 都会触发无限重渲染。 */
const EMPTY_COMPOSITE_MEMBERS: CompositeMemberInfo[] = [];

function sameDir(left: string, right: string): boolean {
  return isPathInsideMember(left, { path: right }) && isPathInsideMember(right, { path: left });
}

function baseName(path: string): string {
  return (
    path
      .replace(/[\\/]+$/, "")
      .split(/[\\/]/)
      .pop() ?? path
  );
}

/**
 * 窗口级 Git 状态栏：项目 → 分支 → 用户。
 *
 * 与 VS Code 一样固定在整个父容器底部，不属于任一工作区。一个项目（或联调组
 * 成员）下可能有多个仓库，分支与用户按当前打开文件所在的仓库展示；没有可归属的
 * 仓库时只显示仓库数量，不伪造统一分支。
 */
export function AppGitStatusBar() {
  const { t } = useTranslation("workspace");
  const workspaceState = useWorkspaceStore((state) => state.state);
  const loadWorkspaces = useWorkspaceStore((state) => state.load);
  const activeWorkspace = workspaceState?.active_workspace ?? null;
  const rootPath = useFollowedRoot(activeWorkspace?.path ?? workspaceState?.projects_home ?? null);
  const followedProject = useFollowedRoot(activeWorkspace?.path);
  const isComposite = activeWorkspace?.kind === WORKSPACE_KIND_COMPOSITE;
  const compositeMembers = useWorkspaceStore((state) => {
    const uuid = state.state?.active_workspace?.uuid;
    if (!uuid) return EMPTY_COMPOSITE_MEMBERS;
    return state.compositeMembers[uuid] ?? EMPTY_COMPOSITE_MEMBERS;
  });
  const loadCompositeMembers = useWorkspaceStore((state) => state.loadCompositeMembers);
  const activeKey = useEditorStore((state) => state.activeKey);
  const activeWorktree = useThreadWorktreeStore((state) => state.active);
  const snapshot = useGitStore(
    (state) =>
      state.snapshotForPath(activeKey) ?? (isComposite ? null : state.snapshotForPath(rootPath)),
  );
  const repoCount = useGitStore(
    (state) =>
      Object.values(state.byMember).filter(
        (member) =>
          member.isRepo &&
          (isComposite
            ? compositeMembers.some((m) => isPathInsideMember(member.memberRoot, m))
            : !!rootPath && isPathInsideMember(member.memberRoot, { path: rootPath })),
      ).length,
  );

  useGitRepoChangedRefresh();
  useCicdEvents();

  useEffect(() => {
    if (!workspaceState) void loadWorkspaces();
  }, [workspaceState, loadWorkspaces]);

  useEffect(() => {
    if (isComposite && activeWorkspace && compositeMembers.length === 0) {
      void loadCompositeMembers(activeWorkspace.uuid);
    }
  }, [activeWorkspace, compositeMembers.length, isComposite, loadCompositeMembers]);

  useEffect(() => {
    if (isComposite) {
      const refresh = () => void useGitStore.getState().refresh();
      refresh();
      window.addEventListener("focus", refresh);
      return () => window.removeEventListener("focus", refresh);
    }
    if (!rootPath) return;
    const refresh = () => void useGitStore.getState().refresh(rootPath);
    refresh();
    window.addEventListener("focus", refresh);
    return () => window.removeEventListener("focus", refresh);
  }, [rootPath, isComposite, compositeMembers.length]);

  const localCount = localGitMembers(compositeMembers).length;
  const activeMember =
    isComposite && activeKey ? resolveMemberForPath(activeKey, compositeMembers) : null;
  const projectRoot = activeMember?.path ?? (isComposite ? null : followedProject) ?? null;
  const repoRoot = snapshot?.isRepo ? snapshot.memberRoot : null;
  const nestedRepo = repoRoot && projectRoot && !sameDir(repoRoot, projectRoot) ? repoRoot : null;
  const projectBase = activeMember?.name ?? activeWorkspace?.name ?? null;
  const projectName =
    projectBase && nestedRepo ? `${projectBase} / ${baseName(nestedRepo)}` : projectBase;
  const projectTitle = [
    activeMember ? `${activeWorkspace?.name ?? ""} / ${activeMember.name}` : null,
    repoRoot ?? activeMember?.path ?? activeWorkspace?.path,
  ]
    .filter(Boolean)
    .join("\n");
  const summaryCount = isComposite ? repoCount || localCount : repoCount;
  // 工作树相关操作按原项目根来：状态栏跟到工作树时换回它的原项目。
  const opRoot = snapshot?.isRepo ? snapshot.memberRoot : null;
  const originRoot =
    opRoot && activeWorktree && sameDir(activeWorktree.projectRoot, opRoot)
      ? activeWorktree.originRoot
      : opRoot;
  // 项目还不是仓库：只给「启用版本管理」，分支 / 同步 / 提交 / 推送入口都不显示。
  // 联调组、SSH、全局模式、对话工作树、本机没有 git、目录里已有子仓库时不提供。
  const enableRoot =
    activeWorkspace &&
    !isComposite &&
    activeWorkspace.kind !== WORKSPACE_KIND_SSH &&
    !activeWorktree &&
    followedProject &&
    snapshot &&
    !snapshot.isRepo &&
    !snapshot.unavailableReason &&
    repoCount === 0
      ? followedProject
      : null;

  return (
    <footer
      data-app-git-status
      className="sd-system-ui flex h-[22px] shrink-0 items-center gap-3 bg-transparent px-2 text-micro leading-none text-fg-muted"
    >
      {projectName ? (
        <span className="flex min-w-0 items-center gap-1" title={projectTitle}>
          <Folder size={12} className="shrink-0" aria-hidden="true" />
          <span className="max-w-64 truncate">{projectName}</span>
        </span>
      ) : null}
      {snapshot?.isRepo && opRoot && originRoot ? (
        <>
          <BranchPicker root={opRoot} originRoot={originRoot} snapshot={snapshot} />
          <RepoStateChips root={opRoot} snapshot={snapshot} />
          <SyncIndicator root={opRoot} snapshot={snapshot} />
          <ForgeBadges root={opRoot} snapshot={snapshot} />
          <CicdBadge root={opRoot} snapshot={snapshot} />
          {snapshot.userName ? (
            <span className="flex min-w-0 items-center gap-1" title={snapshot.userName}>
              <UserRound size={12} className="shrink-0" aria-hidden="true" />
              <span className="max-w-48 truncate">{snapshot.userName}</span>
            </span>
          ) : null}
        </>
      ) : enableRoot ? (
        <EnableRepoButton root={enableRoot} />
      ) : summaryCount > 0 ? (
        <span className="truncate">
          {t(isComposite ? "files.status.compositeRepos" : "files.status.repoCount", {
            count: summaryCount,
          })}
        </span>
      ) : null}
      <GitNoticeLine />
      <GitActionDialogs />
      <GitIdentityDialog />
      <CommitDialog />
      <ConflictPanel />
      <MergePromptDialog />
      <MrCreateDialog />
      <CicdRunDialog />
    </footer>
  );
}
