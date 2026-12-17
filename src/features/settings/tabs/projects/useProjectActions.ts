/**
 * 设置 › 项目的行操作：打开、归档（带撤销）、恢复、在资源管理器中显示。删除走确认框，
 * 这里只记「要删哪一个」。
 *
 * 归档 / 恢复复用侧栏同一套 `workspace-archive/archiveActions`（运行中拒绝、失败提示、带撤销的轻提示
 * 都在里面）；设置页里归档不带「在设置中查看」。其余提示也走共用的 UndoToast，页内挂 `UndoToastHost`。
 */
import { useCallback, useState } from "react";
import { useTranslation } from "react-i18next";
import { showUndoToast } from "../../../../shared/ui/undoToastStore";
import { useChatStore } from "../../../../stores/chatStore";
import { revealPath } from "../../../open-with/openWith";
import { archiveProject, restoreProject } from "../../../workspace-archive/archiveActions";
import { useSettingsHost } from "../../settingsHostContext";
import { PROJECTS_TOAST_TEST_ID } from "./constants";
import { errorText } from "./projectsApi";
import type { ProjectEntry } from "./projectsModel";

type NamedProject = Pick<ProjectEntry, "uuid" | "name" | "path">;

/** 设置页自己的一次性提示（删除、打不开文件夹等），与归档提示共用一个位置，新的顶掉旧的。 */
export function showProjectsToast(message: string): void {
  showUndoToast({ message, testId: PROJECTS_TOAST_TEST_ID });
}

/** 进入项目：回到它最近的一条（没归档的）对话；一条都没有就新建一条。 */
export function openProjectThread(workspaceUuid: string): void {
  const chat = useChatStore.getState();
  const latest = chat.threads
    .filter((thread) => thread.workspaceUuid === workspaceUuid && !thread.archivedAt)
    .sort((a, b) => b.updatedAt - a.updatedAt)[0];
  if (latest) chat.switchThread(latest.id);
  else chat.createThread(workspaceUuid);
}

export function useProjectActions() {
  const { t } = useTranslation("settings");
  const host = useSettingsHost();
  const [pendingDelete, setPendingDelete] = useState<ProjectEntry | null>(null);

  const archive = useCallback(
    (project: NamedProject) =>
      archiveProject({ uuid: project.uuid, name: project.name }, { viewInSettings: false }),
    [],
  );

  const restore = useCallback(
    (project: NamedProject) => restoreProject({ uuid: project.uuid, name: project.name }),
    [],
  );

  const open = useCallback(
    (project: NamedProject) => {
      openProjectThread(project.uuid);
      host.showChat();
    },
    [host],
  );

  const reveal = useCallback(
    (project: NamedProject) => {
      revealPath(project.path).catch((error: unknown) =>
        showProjectsToast(t("projects.notice.revealFailed", { error: errorText(error) })),
      );
    },
    [t],
  );

  return { open, archive, restore, reveal, pendingDelete, setPendingDelete };
}
