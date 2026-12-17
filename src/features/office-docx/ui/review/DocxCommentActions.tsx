import { useState } from "react";
import { Check, Reply, RotateCcw, Trash2 } from "../../../../shared/ui/icons";
import { useTranslation } from "react-i18next";

import { ConfirmModal } from "../../../../components/Layout/projectFiles/ConfirmModal";
import { ActionButton } from "../../../../shared/ui/ActionButton";
import { ACTION_BUTTON_VARIANT } from "../../../../shared/ui/actionButtonConstants";
import { FIELD_TEXT_INPUT_CLASS } from "../../../../shared/ui/fieldControlStyles";
import { DOCX_COMMENT_INPUT_ROWS } from "../../constants";
import type { DocxReviewEditing } from "./docxReviewContext";
import type { DocxCommentThread } from "./docxReviewModel";

const ICON_SIZE = 14;
const ICON_BUTTON_CLASS = "px-1.5";

interface DocxCommentActionsProps {
  thread: DocxCommentThread;
  editing: DocxReviewEditing;
  onReply: () => void;
}

/** 气泡标题行的操作：回复、解决 / 重新打开、删除（删除连同回复一起删，要确认）。 */
export function DocxCommentActions({ thread, editing, onReply }: DocxCommentActionsProps) {
  const { t } = useTranslation("editor");
  const [confirmingDelete, setConfirmingDelete] = useState(false);
  const resolveLabel = thread.resolved
    ? t("office.docx.review.reopenComment")
    : t("office.docx.review.resolveComment");

  return (
    <>
      <ActionButton
        variant={ACTION_BUTTON_VARIANT.GHOST}
        className={ICON_BUTTON_CLASS}
        disabled={editing.busy}
        aria-label={t("office.docx.review.replyComment")}
        title={t("office.docx.review.replyComment")}
        icon={<Reply size={ICON_SIZE} aria-hidden />}
        onClick={onReply}
      />
      <ActionButton
        variant={ACTION_BUTTON_VARIANT.GHOST}
        className={ICON_BUTTON_CLASS}
        disabled={editing.busy}
        aria-label={resolveLabel}
        title={resolveLabel}
        icon={
          thread.resolved ? (
            <RotateCcw size={ICON_SIZE} aria-hidden />
          ) : (
            <Check size={ICON_SIZE} aria-hidden />
          )
        }
        onClick={() =>
          void editing.run({ kind: "resolve", commentId: thread.id, done: !thread.resolved })
        }
      />
      <ActionButton
        variant={ACTION_BUTTON_VARIANT.GHOST}
        className={ICON_BUTTON_CLASS}
        disabled={editing.busy}
        aria-label={t("office.docx.review.deleteComment")}
        title={t("office.docx.review.deleteComment")}
        icon={<Trash2 size={ICON_SIZE} aria-hidden />}
        onClick={() => setConfirmingDelete(true)}
      />
      {confirmingDelete ? (
        <ConfirmModal
          title={t("office.docx.review.deleteCommentTitle")}
          message={t("office.docx.review.deleteCommentMessage")}
          confirmLabel={t("office.docx.review.deleteComment")}
          confirming={editing.busy}
          onCancel={() => setConfirmingDelete(false)}
          onConfirm={() => {
            setConfirmingDelete(false);
            void editing.run({ kind: "deleteComment", commentId: thread.id });
          }}
        />
      ) : null}
    </>
  );
}

interface DocxCommentInputProps {
  editing: DocxReviewEditing;
  label: string;
  submitLabel: string;
  onSubmit: (text: string) => Promise<boolean>;
  onCancel: () => void;
}

/** 批注 / 回复输入框：纯文本，提交成功后关闭；空白内容不能提交。 */
export function DocxCommentInput({
  editing,
  label,
  submitLabel,
  onSubmit,
  onCancel,
}: DocxCommentInputProps) {
  const { t } = useTranslation("editor");
  const [text, setText] = useState("");
  const blank = text.trim().length === 0;
  const submit = async () => {
    if (blank || editing.busy) return;
    if (await onSubmit(text)) onCancel();
  };

  return (
    <div className="mt-2 flex flex-col gap-1.5" onClick={(event) => event.stopPropagation()}>
      <textarea
        autoFocus
        aria-label={label}
        placeholder={label}
        rows={DOCX_COMMENT_INPUT_ROWS}
        value={text}
        disabled={editing.busy}
        className={`${FIELD_TEXT_INPUT_CLASS} resize-none text-caption`}
        onChange={(event) => setText(event.target.value)}
        onKeyDown={(event) => {
          if (event.key === "Escape") onCancel();
        }}
      />
      <div className="flex justify-end gap-1.5">
        <ActionButton variant={ACTION_BUTTON_VARIANT.GHOST} onClick={onCancel}>
          {t("office.docx.review.cancel")}
        </ActionButton>
        {blank ? null : (
          <ActionButton
            variant={ACTION_BUTTON_VARIANT.PRIMARY}
            disabled={editing.busy}
            onClick={() => void submit()}
          >
            {submitLabel}
          </ActionButton>
        )}
      </div>
    </div>
  );
}
