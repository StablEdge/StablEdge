import { CopyPlus, Loader2, Lock } from "../../../../shared/ui/icons";
import { useTranslation } from "react-i18next";

import { ActionButton } from "../../../../shared/ui/ActionButton";
import { ACTION_BUTTON_VARIANT } from "../../../../shared/ui/actionButtonConstants";
import { DOCX_EDIT_MODE, type DocxEditMode } from "../../model/docxProtection";
import type { DocxProtectedCopy } from "./useDocxProtectedCopy";

const ICON_SIZE = 12;

/** 各保护档位的常驻提示（短句 + 悬停说明）；没有保护时不显示。 */
type ProtectedMode = Exclude<DocxEditMode, typeof DOCX_EDIT_MODE.FULL>;

const BADGE_KEYS: Readonly<Record<ProtectedMode, { label: string; hint: string }>> = {
  [DOCX_EDIT_MODE.READ_ONLY]: {
    label: "office.docx.protection.readOnly",
    hint: "office.docx.protection.readOnlyHint",
  },
  [DOCX_EDIT_MODE.COMMENTS_ONLY]: {
    label: "office.docx.protection.commentsOnly",
    hint: "office.docx.protection.commentsOnlyHint",
  },
  [DOCX_EDIT_MODE.TRACKED_ONLY]: {
    label: "office.docx.protection.trackedOnly",
    hint: "office.docx.protection.trackedOnlyHint",
  },
};

interface DocxProtectionBadgeProps {
  mode: DocxEditMode;
  /** 「复制一份来改」：同目录生成去掉保护的副本并打开；不传时不显示按钮。 */
  copy?: DocxProtectedCopy;
}

/** 文档开了 Word「限制编辑」时，审阅工具栏上的「文档受保护」提示，附「复制一份来改」。 */
export function DocxProtectionBadge({ mode, copy }: DocxProtectionBadgeProps) {
  const { t } = useTranslation("editor");
  if (mode === DOCX_EDIT_MODE.FULL) return null;
  const keys = BADGE_KEYS[mode];
  return (
    <span className="flex items-center gap-1.5">
      <span
        role="status"
        data-docx-protection={mode}
        title={t(keys.hint)}
        className="flex items-center gap-1 text-micro text-warning"
      >
        <Lock size={ICON_SIZE} aria-hidden />
        {t(keys.label)}
      </span>
      {copy && (
        <ActionButton
          variant={ACTION_BUTTON_VARIANT.SOFT}
          disabled={copy.copying}
          title={t("office.docx.protection.copyHint")}
          icon={
            copy.copying ? (
              <Loader2 size={ICON_SIZE} className="animate-spin" aria-hidden />
            ) : (
              <CopyPlus size={ICON_SIZE} aria-hidden />
            )
          }
          onClick={() => void copy.make()}
        >
          {t("office.docx.protection.copy")}
        </ActionButton>
      )}
    </span>
  );
}
