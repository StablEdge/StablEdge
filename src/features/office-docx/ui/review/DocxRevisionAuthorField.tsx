import { useState } from "react";
import { UserPen } from "../../../../shared/ui/icons";
import { useTranslation } from "react-i18next";

import { ActionButton } from "../../../../shared/ui/ActionButton";
import { ACTION_BUTTON_VARIANT } from "../../../../shared/ui/actionButtonConstants";
import { FIELD_INPUT_CLASS } from "../../../../shared/ui/fieldControlStyles";
import { DOCX_REVISION_AUTHOR_MAX_LENGTH } from "../../constants";

const ICON_SIZE = 14;
const INPUT_WIDTH_CLASS = "w-36 flex-none";

interface DocxRevisionAuthorFieldProps {
  author: string;
  defaultAuthor: string;
  onChange: (name: string) => void;
}

/**
 * 修订人：显示当前名字，点开就地改名（回车或失焦生效，Esc 取消，清空恢复默认）。
 * 只在本次运行内有效，名字只作为文本显示。
 */
export function DocxRevisionAuthorField({
  author,
  defaultAuthor,
  onChange,
}: DocxRevisionAuthorFieldProps) {
  const { t } = useTranslation("editor");
  const [draft, setDraft] = useState<string | null>(null);
  const label = t("office.docx.review.authorLabel", { name: author });

  if (draft === null) {
    return (
      <ActionButton
        variant={ACTION_BUTTON_VARIANT.GHOST}
        title={t("office.docx.review.authorHint")}
        icon={<UserPen size={ICON_SIZE} aria-hidden />}
        onClick={() => setDraft(author)}
      >
        <span className="max-w-40 truncate">{label}</span>
      </ActionButton>
    );
  }

  const commit = () => {
    onChange(draft);
    setDraft(null);
  };
  return (
    <input
      autoFocus
      aria-label={t("office.docx.review.authorInput")}
      title={t("office.docx.review.authorHint")}
      placeholder={defaultAuthor}
      maxLength={DOCX_REVISION_AUTHOR_MAX_LENGTH}
      value={draft}
      className={`${FIELD_INPUT_CLASS} ${INPUT_WIDTH_CLASS}`}
      onChange={(event) => setDraft(event.target.value)}
      onBlur={commit}
      onKeyDown={(event) => {
        if (event.key === "Enter") commit();
        if (event.key === "Escape") setDraft(null);
      }}
    />
  );
}
