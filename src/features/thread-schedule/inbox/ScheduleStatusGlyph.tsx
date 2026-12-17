/** 定时列表首列的状态图标：生效中 / 已暂停 / 已取消，悬停出状态名，读屏读隐藏文字。 */
import { CircleDot, CirclePause, CircleSlash, type LucideIcon } from "../../../shared/ui/icons";
import { useTranslation } from "react-i18next";
import { SCHEDULE_I18N_NS, SCHEDULE_STATUS } from "./constants";
import { STATUS_GLYPH_SIZE } from "./listLayout";

const GLYPH: Readonly<Record<string, { icon: LucideIcon; className: string }>> = {
  [SCHEDULE_STATUS.ACTIVE]: { icon: CircleDot, className: "text-success" },
  [SCHEDULE_STATUS.PAUSED]: { icon: CirclePause, className: "text-warning" },
  [SCHEDULE_STATUS.CANCELLED]: { icon: CircleSlash, className: "text-fg-subtle" },
};
const FALLBACK = GLYPH[SCHEDULE_STATUS.CANCELLED];

export function ScheduleStatusGlyph({ status }: { status: string }) {
  const { t } = useTranslation(SCHEDULE_I18N_NS);
  const { icon: Icon, className } = GLYPH[status] ?? FALLBACK;
  const label = t(`threadSchedule.status.${status}`, { defaultValue: status });
  return (
    <span title={label} className="inline-flex">
      <Icon size={STATUS_GLYPH_SIZE} aria-hidden className={className} />
      <span className="sr-only">{label}</span>
    </span>
  );
}
