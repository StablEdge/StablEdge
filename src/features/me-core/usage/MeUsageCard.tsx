// @refresh reset —— 用量缓存在 useMeUsageYear 模块里，热更新换掉模块后要整卡重挂，才会重新取数。
import { useEffect, useMemo, useRef, useState, type KeyboardEvent, type RefObject } from "react";
import { useTranslation } from "react-i18next";
import {
  buildUsageYear,
  dateFromDayKey,
  latestUsageCurrency,
  usageLevelCuts,
  usageWeekColumns,
  weekStartOf,
  type MeUsageDay,
} from "./meUsageDays";
import { fallbackUsageCurrency } from "./meUsageFormat";
import { MeUsageDialog } from "./MeUsageDialog";
import { MeUsageFloatingTip } from "./MeUsageFloatingTip";
import { MeUsageGrid } from "./MeUsageGrid";
import { USAGE_TIP_GAP_PX, type UsageTipBox } from "./meUsageTipPlacement";
import { loadMeUsageYear, useMeUsageYear } from "./useMeUsageYear";

const CARD = { size: 8, gap: 2, radius: 2 } as const;
/** 量到宽度之前先按默认侧栏（272px）能放下的周数画。 */
const DEFAULT_WEEKS = 22;
/** 侧栏提示放在卡片右边，离卡片这么远；底边和格子对齐、往下多出一点。 */
const TIP_SIDE_GAP_PX = 12;

type Tip = { day: MeUsageDay; anchor: UsageTipBox };

function useWidth(ref: RefObject<HTMLElement | null>): number {
  const [width, setWidth] = useState(0);
  useEffect(() => {
    const element = ref.current;
    if (!element) return;
    const observer = new ResizeObserver(([entry]) => setWidth(entry.contentRect.width));
    observer.observe(element);
    return () => observer.disconnect();
  }, [ref]);
  return width;
}

/**
 * Me 侧栏左下角的用量卡（P-030 方案 B；P-048 起只在展开时出现，今天的数字在下面的用量框里）：最近 N 周的
 * 热力图（侧栏多宽放几周）。整张卡可点，Enter / Space 也能打开全年弹层。
 * 悬停一格，提示出在卡片右边。
 */
export function MeUsageCard() {
  const { t, i18n } = useTranslation("shell");
  const locale = i18n.language;
  const usage = useMeUsageYear();
  const [open, setOpen] = useState(false);
  const [tip, setTip] = useState<Tip | null>(null);
  const cardRef = useRef<HTMLDivElement>(null);
  const gridBoxRef = useRef<HTMLDivElement>(null);
  const width = useWidth(gridBoxRef);

  const model = useMemo(() => {
    // 「今天」取取数时记下的那天：跨过 0 点后下一次刷新会整年重取并更新 todayKey。
    const days = buildUsageYear(dateFromDayKey(usage.todayKey), usage.groups, usage.retentionDays);
    const weekStart = weekStartOf(locale);
    return {
      days,
      today: days[days.length - 1],
      weekStart,
      cuts: usageLevelCuts(days),
      columns: usageWeekColumns(days, weekStart),
      currency: latestUsageCurrency(days) ?? fallbackUsageCurrency(locale),
    };
  }, [usage.groups, usage.retentionDays, usage.todayKey, locale]);

  const weeks =
    width > 0
      ? Math.max(1, Math.floor((width + CARD.gap) / (CARD.size + CARD.gap)))
      : DEFAULT_WEEKS;
  const recent = model.columns.slice(-weeks);

  const openYear = () => {
    setTip(null);
    if (usage.status === "failed") void loadMeUsageYear();
    setOpen(true);
  };
  const onKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    if (event.key !== "Enter" && event.key !== " ") return;
    event.preventDefault();
    openYear();
  };
  const onHover = (day: MeUsageDay | null, cell: HTMLElement | null) => {
    const card = cardRef.current;
    if (!day || !cell || !card) return setTip(null);
    // 横向以整张卡片为锚（提示不挡今天的金额），纵向以悬停的格子为锚。
    const cardBox = card.getBoundingClientRect();
    const cellBox = cell.getBoundingClientRect();
    const extra = TIP_SIDE_GAP_PX - USAGE_TIP_GAP_PX;
    setTip({
      day,
      anchor: {
        left: cardBox.left - extra,
        right: cardBox.right + extra,
        top: cellBox.top,
        bottom: cellBox.bottom,
      },
    });
  };

  return (
    <>
      <div
        ref={cardRef}
        role="button"
        tabIndex={0}
        aria-haspopup="dialog"
        aria-label={t("meUsage.openYear")}
        onClick={openYear}
        onKeyDown={onKeyDown}
        className="flex cursor-pointer flex-col rounded-xl bg-sidebar-current p-4 transition-colors hover:bg-fg/[0.07] focus-visible:outline focus-visible:outline-2 focus-visible:outline-brand"
        data-testid="me-usage-card"
      >
        <div ref={gridBoxRef}>
          <MeUsageGrid
            columns={recent}
            cuts={model.cuts}
            metrics={CARD}
            activeKey={tip?.day.key ?? null}
            onHover={onHover}
            testId="me-usage-card-grid"
          />
        </div>
      </div>
      {tip ? (
        <MeUsageFloatingTip
          day={tip.day}
          anchor={tip.anchor}
          placement="right"
          fallbackCurrency={model.currency}
        />
      ) : null}
      {open ? (
        <MeUsageDialog
          today={model.today}
          days={model.days}
          models={usage.models}
          columns={model.columns}
          cuts={model.cuts}
          weekStart={model.weekStart}
          fallbackCurrency={model.currency}
          onClose={() => setOpen(false)}
        />
      ) : null}
    </>
  );
}
