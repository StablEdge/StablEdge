import { useState, type ReactNode } from "react";
import { Check, Pencil, Reply, RotateCcw, Trash2 } from "../../../../../shared/ui/icons";
import { useTranslation } from "react-i18next";

import { ConfirmModal } from "../../../../Layout/projectFiles/ConfirmModal";
import { ActionButton } from "../../../../../shared/ui/ActionButton";
import { ACTION_BUTTON_VARIANT } from "../../../../../shared/ui/actionButtonConstants";
import { PPTX_COMMENT_FORMAT } from "./pptxCommentConstants";
import type { PptxCommentEntry } from "./pptxCommentTypes";
import type { PptxCommentEditing } from "./usePptxCommentActions";

const ICON_SIZE = 14;
const ICON_BUTTON_CLASS = "px-1.5";

interface PptxCommentActionsProps {
  entry: PptxCommentEntry;
  slideIndex: number;
  /** 根批注才有：是否已解决（回复不传，不显示解决按钮）。 */
  resolved?: boolean;
  editing: PptxCommentEditing;
  /** 根批注才有回复按钮。 */
  onReply?: () => void;
  onEdit: () => void;
}

/**
 * 操作：回复、解决 / 重新打开（只有新版格式有）、编辑、删除（删根批注连同回复，要确认）。
 */
export function PptxCommentActions({
  entry,
  slideIndex,
  resolved,
  editing,
  onReply,
  onEdit,
}: PptxCommentActionsProps) {
  const { t } = useTranslation("editor");
  const [confirmingDelete, setConfirmingDelete] = useState(false);
  const isRoot = entry.parentId === null;
  const canResolve = isRoot && entry.format === PPTX_COMMENT_FORMAT.MODERN;
  const resolveLabel = resolved
    ? t("office.pptx.comments.reopen")
    : t("office.pptx.comments.resolve");
  const button = (label: string, icon: ReactNode, onClick: () => void) => (
    <ActionButton
      variant={ACTION_BUTTON_VARIANT.GHOST}
      className={ICON_BUTTON_CLASS}
      disabled={editing.busy}
      aria-label={label}
      title={label}
      icon={icon}
      onClick={(event) => {
        event.stopPropagation();
        onClick();
      }}
    />
  );

  return (
    <>
      {isRoot && onReply
        ? button(t("office.pptx.comments.reply"), <Reply size={ICON_SIZE} aria-hidden />, onReply)
        : null}
      {canResolve
        ? button(
            resolveLabel,
            resolved ? (
              <RotateCcw size={ICON_SIZE} aria-hidden />
            ) : (
              <Check size={ICON_SIZE} aria-hidden />
            ),
            () =>
              void editing.run({
                kind: "resolve",
                slideIndex,
                commentId: entry.id,
                done: !resolved,
              }),
          )
        : null}
      {button(t("office.pptx.comments.edit"), <Pencil size={ICON_SIZE} aria-hidden />, onEdit)}
      {button(t("office.pptx.comments.delete"), <Trash2 size={ICON_SIZE} aria-hidden />, () =>
        setConfirmingDelete(true),
      )}
      {confirmingDelete ? (
        <ConfirmModal
          title={t("office.pptx.comments.deleteTitle")}
          message={
            isRoot
              ? t("office.pptx.comments.deleteThreadMessage")
              : t("office.pptx.comments.deleteReplyMessage")
          }
          confirmLabel={t("office.pptx.comments.delete")}
          confirming={editing.busy}
          onCancel={() => setConfirmingDelete(false)}
          onConfirm={() => {
            setConfirmingDelete(false);
            void editing.run({ kind: "delete", slideIndex, commentId: entry.id });
          }}
        />
      ) : null}
    </>
  );
}
