import { useState } from "react";
import { Check, X } from "../../shared/ui/icons";
import { useTranslation } from "react-i18next";
import type { WorkspaceInfo } from "../../generated/commands";
import { DangerConfirmDialog } from "../../shared/ui/DangerConfirmDialog";
import { InlineAlert } from "../../shared/ui/InlineAlert";
import {
  WORKSPACE_KIND_COMPOSITE,
  WORKSPACE_KIND_SSH,
} from "../../components/Layout/workspaceSidebar/constants";
import { deleteProjectWithThreads, useProjectThreadStats } from "./deleteProject";
import {
  DELETE_HINT_CLASS,
  DELETE_KEEP_BOX_CLASS,
  DELETE_KEEP_PATH_CLASS,
  DELETE_LIST_CLASS,
  DELETE_LIST_ICON_CLASS,
  DELETE_LIST_ICON_SIZE,
  DELETE_LIST_ITEM_CLASS,
  DELETE_SECTION_HEADING_CLASS,
} from "./constants";

export interface DeleteProjectDialogProps {
  workspace: Pick<WorkspaceInfo, "uuid" | "name" | "path" | "kind">;
  onClose: () => void;
  /** 删除成功之后（弹窗已关）；侧栏 / 设置页据此出轻提示。参数是删掉的对话数。 */
  onDeleted?: (threadCount: number) => void;
}

function keepKey(kind: string): string {
  if (kind === WORKSPACE_KIND_SSH) return "projects.delete.keepRemote";
  if (kind === WORKSPACE_KIND_COMPOSITE) return "projects.delete.keepComposite";
  return "projects.delete.keepLocal";
}

/**
 * 删除项目确认框（设计稿 §3.3）：写明会移除什么（项目记录 + 名下对话）、不会删除什么（磁盘目录），
 * 有对话在跑时顶部给警告条，按钮变成「停止并删除」。当前项目被删后右侧回到空状态，由 store 处理。
 */
export function DeleteProjectDialog({ workspace, onClose, onDeleted }: DeleteProjectDialogProps) {
  const { t } = useTranslation("settings");
  const { threads, running } = useProjectThreadStats(workspace.uuid);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const hasRunning = running.length > 0;

  const confirm = async () => {
    setBusy(true);
    setError(null);
    const count = threads.length;
    try {
      await deleteProjectWithThreads(workspace.uuid);
      onClose();
      onDeleted?.(count);
    } catch (e) {
      setError(t("projects.delete.failed", { error: e instanceof Error ? e.message : String(e) }));
      setBusy(false);
    }
  };

  return (
    <DangerConfirmDialog
      testId="delete-project-dialog"
      title={t("projects.delete.title", { name: workspace.name })}
      // 「会移除」小标题里已写明不能撤销，不再单独加一句。
      irreversible={false}
      confirmLabel={hasRunning ? t("projects.delete.confirmStop") : t("projects.delete.confirm")}
      cancelLabel={t("projects.delete.cancel")}
      busy={busy}
      error={error}
      onConfirm={() => void confirm()}
      onCancel={onClose}
    >
      {hasRunning ? (
        <InlineAlert tone="warning" data-testid="delete-project-running">
          {running.length === 1
            ? t("projects.delete.runningOne", { title: running[0].title })
            : t("projects.delete.runningMany", {
                title: running[0].title,
                count: running.length,
              })}
        </InlineAlert>
      ) : null}
      <div>
        <div className={DELETE_SECTION_HEADING_CLASS}>{t("projects.delete.removeHeading")}</div>
        <ul className={DELETE_LIST_CLASS}>
          <li className={DELETE_LIST_ITEM_CLASS}>
            <X size={DELETE_LIST_ICON_SIZE} className={`${DELETE_LIST_ICON_CLASS} text-danger`} />
            <span>{t("projects.delete.removeRecord")}</span>
          </li>
          <li className={DELETE_LIST_ITEM_CLASS}>
            <X size={DELETE_LIST_ICON_SIZE} className={`${DELETE_LIST_ICON_CLASS} text-danger`} />
            <span>
              {t("projects.delete.removeThreadsBefore")}
              <b className="font-semibold text-fg">
                {t("projects.delete.removeThreadsCount", { count: threads.length })}
              </b>
              {t("projects.delete.removeThreadsAfter")}
            </span>
          </li>
        </ul>
      </div>
      <div className={DELETE_KEEP_BOX_CLASS}>
        <div className={DELETE_SECTION_HEADING_CLASS}>{t("projects.delete.keepHeading")}</div>
        <ul className={DELETE_LIST_CLASS}>
          <li className={DELETE_LIST_ITEM_CLASS}>
            <Check
              size={DELETE_LIST_ICON_SIZE}
              className={`${DELETE_LIST_ICON_CLASS} text-success`}
            />
            <span className="min-w-0">
              {t(keepKey(workspace.kind))}
              <span className={`block ${DELETE_KEEP_PATH_CLASS}`}>{workspace.path}</span>
            </span>
          </li>
        </ul>
      </div>
      <p className={DELETE_HINT_CLASS}>{t("projects.delete.hint")}</p>
    </DangerConfirmDialog>
  );
}
