import { useTranslation } from "react-i18next";
import type { WorkspaceInfo } from "../../generated/commands";
import { NewProjectModal } from "../../components/Layout/workspaceSidebar/NewProjectModal";
import { ConfirmModal } from "../../components/Layout/projectFiles/ConfirmModal";
import { RECONCILE_NAME_PLACEHOLDER, RECONCILE_NAME_SEPARATOR } from "./constants";
import type { ProjectCreationController } from "./useProjectCreation";

export type ProjectCreationDialogsProps = {
  controller: ProjectCreationController;
  workspaces: WorkspaceInfo[];
  /** 是否提供「创建并开始对话」；输入框的项目选择器里传 false（那里当前草稿就是要绑的对话）。 */
  offerStartChat?: boolean;
};

/** 新建项目弹窗 + 重绑定确认框；状态全部来自 `useProjectCreation`。 */
export function ProjectCreationDialogs({
  controller,
  workspaces,
  offerStartChat = true,
}: ProjectCreationDialogsProps) {
  const { t } = useTranslation("workspace");
  const { creating, saving, error, existingProject, pendingReconcile, pendingRelocated } =
    controller;
  return (
    <>
      {creating && (
        <NewProjectModal
          saving={saving}
          error={error}
          existingProject={existingProject}
          workspaces={workspaces}
          offerStartChat={offerStartChat}
          onConfirmLocal={(path, name, initGit, mode) =>
            void controller.confirmLocal(path, name, initGit, mode)
          }
          onConfirmRemote={(profileId, remotePath, name, mode) =>
            void controller.confirmRemote(profileId, remotePath, name, mode)
          }
          onConfirmComposite={(name, members, mode) =>
            void controller.confirmComposite(name, members, mode)
          }
          onOpenExistingProject={() => void controller.openExistingProject()}
          onCancel={controller.cancelCreate}
        />
      )}
      {pendingRelocated && (
        <ConfirmModal
          title={t("sidebar.relocateTitle")}
          message={[
            t("sidebar.relocateConfirm", {
              name: pendingRelocated.name,
              path: pendingRelocated.oldPath,
              count: pendingRelocated.threadCount,
            }),
            pendingRelocated.oldPathExists ? t("sidebar.relocateOldPathExists") : "",
          ]
            .filter(Boolean)
            .join(" ")}
          confirmLabel={t("sidebar.relocateApply")}
          onConfirm={() => void controller.confirmPendingReconcile()}
          onCancel={controller.cancelPendingReconcile}
        />
      )}
      {pendingReconcile && !pendingRelocated && (
        <ConfirmModal
          title={t("sidebar.reconcileTitle")}
          message={t("sidebar.reconcileConfirm", {
            count: pendingReconcile.plan.boundThreadCount + pendingReconcile.plan.orphanThreadCount,
            path: pendingReconcile.plan.canonicalPath,
            existingNames:
              pendingReconcile.plan.existingNames.join(RECONCILE_NAME_SEPARATOR) ||
              RECONCILE_NAME_PLACEHOLDER,
            requestedName: pendingReconcile.plan.requestedName || RECONCILE_NAME_PLACEHOLDER,
          })}
          confirmLabel={t("sidebar.reconcileApply")}
          onConfirm={() => void controller.confirmPendingReconcile()}
          onCancel={controller.cancelPendingReconcile}
        />
      )}
    </>
  );
}
