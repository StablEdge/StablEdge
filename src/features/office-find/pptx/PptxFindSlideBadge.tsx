/**
 * 缩略图左下角的查找角标：放大镜 + 本页命中数（含备注）；当前命中所在页用实色。
 * 批注角标在右下角，两个互不遮挡。整个缩略图是按钮，角标不接鼠标；读屏文字写明其中几个在备注里。
 */
import { useTranslation } from "react-i18next";
import { Search } from "../../../shared/ui/icons";
import type { PptxFindController } from "./usePptxFind";

const ICON_SIZE = 9;
const BASE_CLASS =
  "pointer-events-none absolute bottom-1 left-1 flex items-center gap-0.5 rounded px-1 text-micro tabular-nums leading-4";
const IDLE_CLASS = "bg-brand-soft text-brand ring-1 ring-brand-border";
const CURRENT_CLASS = "bg-brand text-on-accent";

export function PptxFindSlideBadge({
  find,
  slideIndex,
}: {
  find: PptxFindController;
  slideIndex: number;
}) {
  const { t } = useTranslation("editor");
  if (!find.open) return null;
  const count = find.result.perSlide[slideIndex] ?? 0;
  if (count === 0) return null;
  const inNotes = find.result.perSlideNotes[slideIndex] ?? 0;
  const label = inNotes
    ? t("office.find.slideBadgeWithNotes", { count, notes: inNotes })
    : t("office.find.slideBadge", { count });
  const isCurrent = find.current?.slideIndex === slideIndex;
  return (
    <span
      data-testid="pptx-find-slide-badge"
      aria-label={label}
      className={`${BASE_CLASS} ${isCurrent ? CURRENT_CLASS : IDLE_CLASS}`}
    >
      <Search size={ICON_SIZE} aria-hidden="true" />
      {count}
    </span>
  );
}
