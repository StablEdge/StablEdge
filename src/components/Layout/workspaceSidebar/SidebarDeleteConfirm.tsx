import { useTranslation } from "react-i18next";
import { useSubagentChildCount } from "../../../features/chat/useSubagentChildCount";
import { ConfirmModal } from "../projectFiles/ConfirmModal";

export type PendingDelete =
  | { kind: "thread"; id: string; title: string }
  | {
      kind: "project";
      id: string;
      title: string;
      isRemote: boolean;
      isComposite: boolean;
    };

/** 侧栏删除对话 / 项目前的确认框（自 ChatSidebar 拆出）。 */
export function SidebarDeleteConfirm({
  pending,
  onConfirm,
  onCancel,
}: {
  pending: PendingDelete;
  onConfirm: () => void;
  onCancel: () => void;
}) {
  const { t } = useTranslation("workspace");
  // 删对话会连带删它的子代理对话（Q-286-6）；0 条时用原文案。
  const subagents = useSubagentChildCount(pending.kind === "thread" ? pending.id : null);
  const threadMessage =
    subagents > 0
      ? t("thread.deleteConfirmWithSubagents", { title: pending.title, count: subagents })
      : t("thread.deleteConfirm", { title: pending.title });
  const projectKey =
    pending.kind === "project" &&
    (pending.isComposite
      ? "sidebar.deleteProjectConfirmComposite"
      : pending.isRemote
        ? "sidebar.deleteProjectConfirmRemote"
        : "sidebar.deleteProjectConfirmLocal");
  return (
    <ConfirmModal
      title={pending.kind === "thread" ? t("thread.deleteTitle") : t("sidebar.deleteProjectTitle")}
      message={projectKey ? t(projectKey, { title: pending.title }) : threadMessage}
      confirmLabel={t("files.menu.delete")}
      onConfirm={onConfirm}
      onCancel={onCancel}
    />
  );
}
