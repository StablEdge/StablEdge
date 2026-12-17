import { AlertTriangle, X } from "../../../shared/ui/icons";
import { useTranslation } from "react-i18next";

import {
  DOCX_SELECTION_BLOCKED_DISMISS_KEY,
  DOCX_SELECTION_BLOCKED_KEY,
  type DocxSelectionBlocked,
} from "./docxSelectionBlocked";

const ICON_SIZE = 12;

interface DocxSelectionNoticeProps {
  blocked: DocxSelectionBlocked;
  onDismiss: () => void;
}

/**
 * 跨段编辑的拦截提示：和修订工具条现有的错误提示同位置、同样式（警示色、超长截断、悬停看全文），
 * 多一个警示图标和 ×。不自动消失。
 */
export function DocxSelectionNotice({ blocked, onDismiss }: DocxSelectionNoticeProps) {
  const { t } = useTranslation("editor");
  const text = t(DOCX_SELECTION_BLOCKED_KEY[blocked.code]);
  return (
    <span
      role="alert"
      data-testid="docx-selection-notice"
      className="inline-flex min-w-0 max-w-96 items-center gap-1 text-micro text-warning"
    >
      <AlertTriangle size={ICON_SIZE} aria-hidden className="shrink-0" />
      <span className="min-w-0 truncate" title={text}>
        {text}
      </span>
      <button
        type="button"
        aria-label={t(DOCX_SELECTION_BLOCKED_DISMISS_KEY)}
        title={t(DOCX_SELECTION_BLOCKED_DISMISS_KEY)}
        onClick={onDismiss}
        className="ml-0.5 inline-flex shrink-0 items-center rounded-sm text-fg-subtle hover:text-fg focus-visible:outline focus-visible:outline-2 focus-visible:outline-focus"
      >
        <X size={ICON_SIZE} aria-hidden />
      </button>
    </span>
  );
}
