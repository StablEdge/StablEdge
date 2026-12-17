import { useMemo, useState } from "react";
import { useTranslation } from "react-i18next";
import { AppModal, AppModalBody, AppModalHeader } from "../../../shared/ui/AppModal";
import {
  ME_USAGE_LEVEL_CLASS,
  usageMonthMarks,
  usageWeekdayRow,
  type MeUsageCell,
  type MeUsageDay,
} from "./meUsageDays";
import { usageShortDateText } from "./meUsageFormat";
import { sumUsageMetrics } from "./meUsageMetrics";
import { usageModelsTotal, type MeUsageModel } from "./meUsageModels";
import { MeUsageFloatingTip } from "./MeUsageFloatingTip";
import { MeUsageGrid } from "./MeUsageGrid";
import { MeUsageRangeTabs, MeUsageTable, type MeUsageRange } from "./MeUsageTable";
import type { UsageTipBox } from "./meUsageTipPlacement";

const FULL = { size: 12, gap: 3, radius: 3 } as const;
const STEP = FULL.size + FULL.gap;
const WEEKDAY_COLUMN_PX = 32;
const DIALOG_WIDTH_CLASS = "w-modal-lg";

type Tip = { day: MeUsageDay; anchor: UsageTipBox };

const NO_MODELS: readonly MeUsageModel[] = [];

/**
 * 全年用量弹层（P-030 方案 B；Q-555 用户 12-15 定稿）：头部只有「用量」和 ×；下面是热力图，
 * 再下面一行左边是「今天 / 近一年」切换、右边是图例，最下面是按模型的用量表。
 * 点热力图上某一天，切换里多出那一天（如「12月10日」），表格换成那天的数据；点今天就回到「今天」。
 * 悬停提示在格子正上方，只写当天合计，挂在 body 上不被裁。
 * 月份、星期、周首都按应用当前界面语言（i18n.language）取，不看系统 locale。Esc 和关闭按钮由 AppModal 负责。
 */
export function MeUsageDialog({
  today,
  days,
  models,
  columns,
  cuts,
  weekStart,
  fallbackCurrency,
  onClose,
}: {
  today: MeUsageDay;
  /** 热力图上的 365 天（近一年合计从这里加）。 */
  days: readonly MeUsageDay[];
  /** 每天按模型的用量（近一年按模型累计从这里加）。 */
  models: ReadonlyMap<string, readonly MeUsageModel[]>;
  columns: MeUsageCell[][];
  cuts: number[];
  /** 每周第一天（`Date#getDay`），与 `columns` 排列时用的一致。 */
  weekStart: number;
  fallbackCurrency: string;
  onClose: () => void;
}) {
  const { t, i18n } = useTranslation("shell");
  const { t: ts } = useTranslation("settings");
  const locale = i18n.language;
  const [tip, setTip] = useState<Tip | null>(null);
  const [range, setRange] = useState<MeUsageRange>("today");
  const [picked, setPicked] = useState<MeUsageDay | null>(null);

  const year = useMemo(
    () => ({ total: sumUsageMetrics(days), models: usageModelsTotal(models) }),
    [days, models],
  );
  // 点选的那天按 key 重新取：弹层开着时今天刷新了，表格也跟着变。
  const pickedDay = picked ? (days.find((day) => day.key === picked.key) ?? picked) : null;
  const shownDay = range === "day" && pickedDay ? pickedDay : today;
  const table =
    range === "year" ? year : { total: shownDay, models: models.get(shownDay.key) ?? NO_MODELS };

  const onSelect = (day: MeUsageDay) => {
    if (day.key === today.key) {
      setPicked(null);
      setRange("today");
      return;
    }
    setPicked(day);
    setRange("day");
  };

  const onHover = (day: MeUsageDay | null, cell: HTMLElement | null) => {
    if (!day || !cell) return setTip(null);
    const { left, top, right, bottom } = cell.getBoundingClientRect();
    setTip({ day, anchor: { left, top, right, bottom } });
  };

  return (
    <AppModal
      onClose={onClose}
      variant="form"
      widthClassName={DIALOG_WIDTH_CLASS}
      heightClassName="h-auto"
    >
      <div className="flex min-h-0 flex-1 flex-col" data-testid="me-usage-dialog">
        <AppModalHeader title={t("meUsage.title")} closeLabel={ts("meCore.cfg.close")} />
        <AppModalBody className="flex flex-col gap-4 pt-0">
          <div className="overflow-x-auto" onScroll={() => setTip(null)}>
            <div
              className="grid w-fit gap-2"
              style={{ gridTemplateColumns: `${WEEKDAY_COLUMN_PX}px auto` }}
            >
              <div />
              <div
                className="relative h-4 text-caption text-fg-subtle"
                data-testid="me-usage-months"
              >
                {usageMonthMarks(columns).map(({ col, date }) => (
                  <span
                    key={col}
                    className="absolute top-0 whitespace-nowrap"
                    style={{ left: col * STEP }}
                  >
                    {date.toLocaleDateString(locale, { month: "short" })}
                  </span>
                ))}
              </div>
              <div
                className="grid text-micro text-fg-subtle"
                style={{ gridTemplateRows: `repeat(7, ${FULL.size}px)`, rowGap: FULL.gap }}
                data-testid="me-usage-weekdays"
              >
                {Array.from({ length: 7 }, (_, row) => {
                  const { dow, labeled } = usageWeekdayRow(weekStart, row);
                  // 2026-12-13 是周日：加 dow 天就是那个星期几。
                  const label = new Date(2026, 11, 13 + dow).toLocaleDateString(locale, {
                    weekday: locale.startsWith("zh") ? "narrow" : "short",
                  });
                  return (
                    <span key={row} className="flex items-center leading-none">
                      {labeled ? label : ""}
                    </span>
                  );
                })}
              </div>
              <MeUsageGrid
                columns={columns}
                cuts={cuts}
                metrics={FULL}
                activeKey={tip?.day.key ?? null}
                selectedKey={range === "day" ? (pickedDay?.key ?? null) : null}
                onHover={onHover}
                onSelect={onSelect}
                testId="me-usage-full-grid"
              />
            </div>
          </div>
          <div className="flex items-center justify-between gap-4">
            <MeUsageRangeTabs
              value={range}
              dayLabel={pickedDay ? usageShortDateText(pickedDay.date, locale) : null}
              onChange={setRange}
            />
            <div className="flex items-center gap-1 text-caption text-fg-subtle">
              {t("meUsage.less")}
              {ME_USAGE_LEVEL_CLASS.map((level) => (
                <span
                  key={level}
                  className={`block h-3 w-3 ${level}`}
                  style={{ borderRadius: FULL.radius }}
                />
              ))}
              {t("meUsage.more")}
            </div>
          </div>
          {/* 换范围或换一天时重建表格，滚动回到顶上（合计行在第一行）。 */}
          <MeUsageTable
            key={range === "day" ? `day:${shownDay.key}` : range}
            total={table.total}
            models={table.models}
            fallbackCurrency={fallbackCurrency}
          />
          {tip ? (
            <MeUsageFloatingTip
              day={tip.day}
              anchor={tip.anchor}
              placement="top"
              fallbackCurrency={fallbackCurrency}
            />
          ) : null}
        </AppModalBody>
      </div>
    </AppModal>
  );
}
