import { useEffect, useState } from "react";
import { MessageSquarePlus } from "../../../../shared/ui/icons";
import { useTranslation } from "react-i18next";

import { ActionButton } from "../../../../shared/ui/ActionButton";
import { ACTION_BUTTON_VARIANT } from "../../../../shared/ui/actionButtonConstants";
import { DocxCommentInput } from "./DocxCommentActions";
import type { DocxReviewEditing } from "./docxReviewContext";
import { commentTargetOfSelection, type DocxCommentTarget } from "./docxSelectionTarget";

const ICON_SIZE = 14;
/** whitespace-normal：挂在工具条里，工具条整体不折行，弹层里的说明文字要恢复正常换行。 */
const PANEL_CLASS =
  "absolute left-0 top-full z-20 mt-1 w-72 whitespace-normal rounded-md border border-line bg-surface-elevated p-2 text-caption text-fg shadow-md";

/**
 * 选中正文同一段里的文字后出现「新建批注」；点开在按钮下方输入批注内容，提交后立即写入文件。
 * 按下按钮时阻止默认行为，免得点击把正文选区清掉。选中的文字只作为文本显示。
 */
export function DocxNewCommentButton({ editing }: { editing: DocxReviewEditing }) {
  const { t } = useTranslation("editor");
  const [selected, setSelected] = useState<DocxCommentTarget | null>(null);
  const [target, setTarget] = useState<DocxCommentTarget | null>(null);

  useEffect(() => {
    const onChange = () => setSelected(commentTargetOfSelection(window.getSelection()));
    document.addEventListener("selectionchange", onChange);
    return () => document.removeEventListener("selectionchange", onChange);
  }, []);

  return (
    <div className="relative">
      {selected || target ? (
        <ActionButton
          variant={ACTION_BUTTON_VARIANT.GHOST}
          disabled={editing.busy}
          icon={<MessageSquarePlus size={ICON_SIZE} aria-hidden />}
          onMouseDown={(event) => event.preventDefault()}
          onClick={() => setTarget(selected ?? target)}
        >
          {t("office.docx.review.newComment")}
        </ActionButton>
      ) : null}
      {target ? (
        <div className={PANEL_CLASS}>
          <p className="truncate text-fg-muted">
            {t("office.docx.review.newCommentQuote", { quote: target.quote })}
          </p>
          <DocxCommentInput
            editing={editing}
            label={t("office.docx.review.commentPlaceholder")}
            submitLabel={t("office.docx.review.newComment")}
            onSubmit={(text) =>
              editing.run({
                kind: "addComment",
                paragraphId: target.paragraphId,
                start: target.start,
                end: target.end,
                text,
                author: editing.author,
              })
            }
            onCancel={() => setTarget(null)}
          />
        </div>
      ) : null}
    </div>
  );
}
