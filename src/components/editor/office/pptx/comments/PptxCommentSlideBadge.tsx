import { MessageSquare } from "../../../../../shared/ui/icons";
import { useTranslation } from "react-i18next";

import { usePptxComments } from "./pptxCommentsHook";

const ICON_SIZE = 10;
const BADGE_CLASS =
  "pointer-events-none absolute bottom-1 right-1 flex items-center gap-0.5 rounded bg-surface-overlay px-1 text-micro text-fg-muted shadow-sm";

/** 缩略图右下角的批注角标：气泡图标 + 未解决的批注串数；没有就不画。父元素需 relative。 */
export function PptxCommentSlideBadge({ slideIndex }: { slideIndex: number }) {
  const { t } = useTranslation("editor");
  const ctx = usePptxComments();
  const count = (ctx?.threadsBySlide[slideIndex] ?? []).filter((thread) => !thread.resolved).length;
  if (!ctx || count === 0) return null;
  return (
    <span className={BADGE_CLASS} aria-label={t("office.pptx.comments.badgeLabel", { count })}>
      <MessageSquare size={ICON_SIZE} aria-hidden />
      {count}
    </span>
  );
}
