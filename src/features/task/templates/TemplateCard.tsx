/**
 * 模板卡片：名称 / 说明 / 「不消耗 token」与「本机执行」提示。
 */
import { Bell, CalendarClock, LineChart, type LucideIcon } from "../../../shared/ui/icons";
import { useTranslation } from "react-i18next";
import { ToneTag } from "../../../shared/ui/ToneTag";
import { TEMPLATE_CARD_ICON_SIZE } from "./uiConstants";
import type { TaskTemplate } from "./types";

const TEMPLATE_ICONS: Readonly<Record<string, LucideIcon>> = {
  "daily-reminder": Bell,
  "monthly-bill-reminder": CalendarClock,
  "price-monitor": LineChart,
};

export function TemplateCard({
  template,
  onSelect,
}: {
  template: TaskTemplate;
  onSelect: () => void;
}) {
  const { t } = useTranslation("tasks");
  const Icon = TEMPLATE_ICONS[template.id] ?? Bell;
  return (
    <button
      type="button"
      onClick={onSelect}
      className="flex flex-col gap-2 rounded-xl border border-line bg-surface-elevated p-4 text-left
                 transition-colors hover:bg-surface-hover"
    >
      <div className="flex items-center gap-2">
        <Icon size={TEMPLATE_CARD_ICON_SIZE} className="shrink-0 text-fg-secondary" />
        <span className="truncate text-body font-medium text-fg">{t(template.nameKey)}</span>
      </div>
      <p className="text-caption text-fg-muted">{t(template.descriptionKey)}</p>
      <div className="mt-auto flex flex-wrap gap-1.5">
        <ToneTag tone="success">{t("template.noToken")}</ToneTag>
        <ToneTag tone="neutral">{t("template.localOnlyTag")}</ToneTag>
      </div>
    </button>
  );
}
