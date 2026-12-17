import { useState } from "react";
import { useTranslation } from "react-i18next";
import type { CompositeMemberInput } from "../../generated/commands";
import { ERROR_CODE } from "../../platform/errorCodes";
import { CommandError } from "../../platform/invoke";
import { useChatStore } from "../../stores/chatStore";
import { useWorkspaceStore, type ScopedWorkspaceReconcilePlan } from "../../stores/workspaceStore";
import { showUndoToast } from "../../shared/ui/undoToastStore";
import { useRepoInitStore } from "../git-actions/repoInitStore";
import {
  PROJECT_CREATE_MODE,
  PROJECT_CREATED_NEW_CHAT_ACTION,
  PROJECT_CREATED_TOAST_TEST_ID,
  type ProjectCreateMode,
} from "./constants";
import {
  ExistingProjectError,
  existingProjectFromPlan,
  relocatedProjectFromPlan,
  restoreArchivedProject,
  type ExistingProject,
  type RelocatedProject,
} from "./existingProject";
import { latestThreadInProject, revealCreatedProject } from "./projectCreationOutcome";

export type ProjectCreatedHandler = (workspaceUuid: string) => void | Promise<unknown>;

export type ProjectCreationOptions = {
  /** 「打开该项目」：缺省切到该项目最近的对话（没有就新建一条）；输入框选择器传绑定草稿。 */
  onOpenExisting?: ProjectCreatedHandler;
  /** 恢复已归档项目；缺省调宿主 `workspace_set_archived`。 */
  restoreArchived?: (workspaceUuid: string) => Promise<void>;
};

export type ProjectCreationController = {
  creating: boolean;
  saving: boolean;
  error: string | null;
  /** 选的目录已经是项目：弹窗在文件夹字段下报错，并给出「打开该项目」。 */
  existingProject: ExistingProject | null;
  pendingReconcile: ScopedWorkspaceReconcilePlan | null;
  /** 待确认的是搬走的旧项目：确认框问「恢复之前的项目」；否则 null，照旧问重绑定。 */
  pendingRelocated: RelocatedProject | null;
  openCreate: () => void;
  cancelCreate: () => void;
  confirmLocal: (
    path: string,
    name: string,
    initGit: boolean,
    mode: ProjectCreateMode,
  ) => Promise<void>;
  confirmRemote: (
    profileId: string,
    remotePath: string,
    name: string,
    mode: ProjectCreateMode,
  ) => Promise<void>;
  confirmComposite: (
    name: string,
    members: CompositeMemberInput[],
    mode: ProjectCreateMode,
  ) => Promise<void>;
  /** 确认重绑定后按用户原来点的那个按钮（`mode`）继续。 */
  confirmPendingReconcile: () => Promise<void>;
  cancelPendingReconcile: () => void;
  /** 打开 `existingProject`：已归档的先恢复；只打开项目，不另外新建对话。 */
  openExistingProject: () => Promise<void>;
};

type PendingReconcile = {
  scopedPlan: ScopedWorkspaceReconcilePlan;
  mode: ProjectCreateMode;
  /** 用户在弹窗里填的名称，确认后给「已创建项目」轻提示用。 */
  name: string;
  relocated: RelocatedProject | null;
};

function errorText(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

/** 旧项目名下有对话在运行时宿主在 confirm 里拒绝恢复（preview 不查），返回运行中的对话数。 */
function runningThreadCount(error: unknown): number | null {
  if (!CommandError.is(error) || error.code !== ERROR_CODE.WORKSPACE_RELOCATE_THREAD_RUNNING) {
    return null;
  }
  return error.details?.runningThreadIds?.length ?? 0;
}

/**
 * 新建项目的完整流程（本地目录 dry-run 重绑定 / SSH 远程 / 多项目联调），侧栏、标题栏「文件」
 * 与输入框的项目选择器共用。创建成功后把新项目 uuid 交给 `onCreated`，再按 `mode`：
 * `startChat` 新建一条绑定它的对话并切过去（侧栏「＋」同一条路径），`create` 让侧栏里的
 * 新项目闪一下。需要用户确认重绑定时，等用户在确认框里确认后才继续。
 */
export function useProjectCreation(
  onCreated?: ProjectCreatedHandler,
  options: ProjectCreationOptions = {},
): ProjectCreationController {
  const { t } = useTranslation("workspace");
  const refreshThreadList = useChatStore((s) => s.refreshThreadList);
  const createThread = useChatStore((s) => s.createThread);
  const switchThread = useChatStore((s) => s.switchThread);
  const previewReconcile = useWorkspaceStore((s) => s.previewReconcile);
  const confirmReconcile = useWorkspaceStore((s) => s.confirmReconcile);
  const registerRemoteProject = useWorkspaceStore((s) => s.registerRemoteProject);
  const createCompositeProject = useWorkspaceStore((s) => s.createCompositeProject);
  const { onOpenExisting, restoreArchived = restoreArchivedProject } = options;

  const [creating, setCreating] = useState(false);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [existingProject, setExistingProject] = useState<ExistingProject | null>(null);
  const [pending, setPending] = useState<PendingReconcile | null>(null);

  const finishCreated = async (
    workspaceUuid: string | null,
    mode: ProjectCreateMode,
    name: string,
    restored = false,
  ) => {
    if (!workspaceUuid) return;
    if (onCreated) await onCreated(workspaceUuid);
    if (mode === PROJECT_CREATE_MODE.START_CHAT) {
      createThread(workspaceUuid);
      return;
    }
    revealCreatedProject(workspaceUuid);
    showUndoToast({
      // 「已恢复」复用侧栏归档撤销提示的同一条文案（C 块 `archive.projectRestored`）。
      message: t(restored ? "archive.projectRestored" : "sidebar.projectCreated", { name }),
      actions: [
        {
          key: PROJECT_CREATED_NEW_CHAT_ACTION,
          label: t("sidebar.newConversation"),
          onSelect: () => createThread(workspaceUuid),
        },
      ],
      testId: PROJECT_CREATED_TOAST_TEST_ID,
    });
  };

  const runCreate = async (
    action: () => Promise<string | null>,
    mode: ProjectCreateMode,
    name: string,
  ) => {
    if (saving) return;
    setSaving(true);
    setError(null);
    setExistingProject(null);
    try {
      const workspaceUuid = await action();
      setCreating(false);
      await finishCreated(workspaceUuid, mode, name);
    } catch (e) {
      if (e instanceof ExistingProjectError) setExistingProject(e.project);
      else setError(errorText(e));
    } finally {
      setSaving(false);
    }
  };

  const confirmLocal = (path: string, name: string, initGit: boolean, mode: ProjectCreateMode) =>
    runCreate(
      async () => {
        const scopedPlan = await previewReconcile(path, name);
        const existing = existingProjectFromPlan(scopedPlan.plan);
        if (existing) throw new ExistingProjectError(existing);
        // 勾了「初始化 Git 仓库」：等项目成为当前项目时由状态栏执行（宿主只允许在当前项目里 init）。
        if (initGit) useRepoInitStore.getState().requestOnOpen(path);
        if (scopedPlan.plan.requiresConfirmation) {
          setPending({
            scopedPlan,
            mode,
            name,
            relocated: relocatedProjectFromPlan(scopedPlan.plan),
          });
          return null;
        }
        const result = await confirmReconcile(scopedPlan, false);
        await refreshThreadList();
        return result.workspaceUuid;
      },
      mode,
      name,
    );

  const confirmPendingReconcile = async () => {
    if (!pending || saving) return;
    setSaving(true);
    try {
      const { relocated } = pending;
      // 搬走的旧项目已归档时，宿主在同一事务里取消归档，否则确认完侧栏里看不见它。
      const result = await confirmReconcile(pending.scopedPlan, true, {
        restoreArchived: relocated?.archived === true,
      });
      await refreshThreadList();
      setPending(null);
      await finishCreated(
        result.workspaceUuid,
        pending.mode,
        relocated?.name ?? pending.name,
        relocated !== null,
      );
    } catch (e) {
      const running = runningThreadCount(e);
      window.alert(
        running === null
          ? t("sidebar.reconcileFailed", { error: errorText(e) })
          : t("sidebar.relocateThreadRunning", { count: running }),
      );
    } finally {
      setSaving(false);
    }
  };

  const openExistingProject = async () => {
    const project = existingProject;
    if (!project || saving) return;
    setSaving(true);
    setError(null);
    try {
      if (project.archived) await restoreArchived(project.uuid);
      if (onOpenExisting) {
        await onOpenExisting(project.uuid);
      } else {
        const latest = latestThreadInProject(useChatStore.getState().threads, project.uuid);
        if (latest) switchThread(latest);
        else createThread(project.uuid);
      }
      // 恢复或切换失败时弹窗留着显示「创建失败：…」，链接还能重试（恢复是幂等的）。
      setCreating(false);
      setExistingProject(null);
    } catch (e) {
      setError(errorText(e));
    } finally {
      setSaving(false);
    }
  };

  return {
    creating,
    saving,
    error,
    existingProject,
    pendingReconcile: pending?.scopedPlan ?? null,
    pendingRelocated: pending?.relocated ?? null,
    openCreate: () => {
      setError(null);
      setExistingProject(null);
      setCreating(true);
    },
    cancelCreate: () => {
      setCreating(false);
      setError(null);
      setExistingProject(null);
    },
    confirmLocal,
    confirmRemote: (profileId, remotePath, name, mode) =>
      runCreate(
        async () => (await registerRemoteProject(profileId, remotePath, name)).uuid,
        mode,
        name,
      ),
    confirmComposite: (name, members, mode) =>
      runCreate(async () => (await createCompositeProject(name, members)).uuid, mode, name),
    confirmPendingReconcile,
    cancelPendingReconcile: () => setPending(null),
    openExistingProject,
  };
}
