import { useState } from "react";
import { useTranslation } from "react-i18next";
import { InlineAlert } from "../../shared/ui/InlineAlert";
import { PreviewConfirmDialog } from "../../shared/ui/PreviewConfirmDialog";
import { ToneTag } from "../../shared/ui/ToneTag";
import { ISSUE_I18N_NS } from "./constants";
import {
  DETAIL_ROW_CLASS,
  DETAIL_ROW_LABEL_CLASS,
  DETAIL_TEXT_BUTTON_CLASS,
} from "./detail/detailConstants";
import type { IssueTodoInfoLocal } from "./todoInfo";
import { TODO_DELETE_CONFIRM_ENABLED } from "./todoDeleteConstants";

export interface IssueTodoActionsProps {
  todo: IssueTodoInfoLocal;
  busy: boolean;
  onDelete: () => void;
  onRestore: () => void;
  onTogglePrivate: () => void;
}

/**
 * 待办上云（Q242 / Q261），详情右栏最后一组里的两行（详情稿 v13）：「私密」开关（旁边是未同步标记），
 * 以及「删除待办 / 恢复待办」；已删除时上面多一句提示。
 * 删除看 `deletable`、恢复看 `restorable`（接收方在途的派任务不能删但能恢复）；私密每条都能标。
 * 按钮叫「删除待办」，只在能删时显示：同事派任务没结束（`deletable` 为 false）时不出这个按钮
 * （用户 11-14 定；之前是置灰加悬停提示，Q291）。
 * 删除前二次确认（开关 `TODO_DELETE_CONFIRM_ENABLED`，只在这里判断）。
 */
export function IssueTodoActions({
  todo,
  busy,
  onDelete,
  onRestore,
  onTogglePrivate,
}: IssueTodoActionsProps) {
  const { t } = useTranslation(ISSUE_I18N_NS);
  const [confirming, setConfirming] = useState(false);
  const requestDelete = () => {
    if (TODO_DELETE_CONFIRM_ENABLED) setConfirming(true);
    else onDelete();
  };
  const canRestore = todo.restorable && todo.deleted;
  const canDelete = todo.deletable && !todo.deleted;
  return (
    <section className="space-y-0.5" data-testid="issue-todo-actions">
      {todo.deleted && <InlineAlert tone="warning">{t("issues.detail.deleted")}</InlineAlert>}
      <div className={DETAIL_ROW_CLASS}>
        <label className="flex items-center gap-3">
          <span className={DETAIL_ROW_LABEL_CLASS}>{t("issues.detail.private")}</span>
          <input
            type="checkbox"
            checked={todo.private}
            disabled={busy}
            onChange={onTogglePrivate}
          />
        </label>
        {todo.unsynced && (
          <span data-testid="issue-todo-unsynced">
            <ToneTag tone="warning">{t("issues.detail.unsynced")}</ToneTag>
          </span>
        )}
      </div>
      {(canRestore || canDelete) && (
        <div className={DETAIL_ROW_CLASS}>
          {canRestore && (
            <button
              type="button"
              disabled={busy}
              onClick={onRestore}
              className={`${DETAIL_TEXT_BUTTON_CLASS} text-fg-secondary`}
            >
              {t("issues.action.restore")}
            </button>
          )}
          {canDelete && (
            <button
              type="button"
              disabled={busy}
              onClick={requestDelete}
              className={`${DETAIL_TEXT_BUTTON_CLASS} text-danger`}
            >
              {t("issues.action.deleteTodo")}
            </button>
          )}
        </div>
      )}
      {confirming && (
        <PreviewConfirmDialog
          title={t("issues.todoDelete.title")}
          cancelLabel={t("issues.action.cancel")}
          confirmLabel={t("issues.action.delete")}
          danger
          onCancel={() => setConfirming(false)}
          onConfirm={() => {
            setConfirming(false);
            onDelete();
          }}
        >
          <p className="text-body text-fg">{t("issues.todoDelete.body")}</p>
        </PreviewConfirmDialog>
      )}
    </section>
  );
}
