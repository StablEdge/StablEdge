import { useTranslation } from "react-i18next";
import { Trash2 } from "../../shared/ui/icons";
import {
  ME_DAYS,
  ME_OFF_PEAK_MODE,
  discountValue,
  emptyWindow,
  type MeOffPeakForm,
  type MeOffPeakMode,
  type MePriceCells,
  type MeWindowForm,
} from "./mePricingForm";
import { ME_HINT, ME_ICON_BTN_SM, ME_INPUT, ME_TEXT_BTN } from "./model-config/meConfigStyles";

const SUBHEAD = "text-caption font-semibold text-fg-secondary";
const ROW = "flex flex-wrap items-center gap-2 text-caption text-fg-secondary";
/** ME_INPUT 带 w-full，直接加宽度压不住；外面套一层定宽的 span。 */
const NARROW = "w-20 shrink-0";
const SELECT_BOX = "w-28 shrink-0";
const SMALL_INPUT = `${ME_INPUT} tabular-nums`;

const DAY_PRESET = { ALL: "all", WEEKDAYS: "weekdays", WEEKEND: "weekend", CUSTOM: "custom" };
const sameDays = (a: readonly number[], b: readonly number[]) => a.join() === b.join();

function presetOf(days: number[] | null): string {
  if (!days) return DAY_PRESET.ALL;
  if (sameDays(days, ME_DAYS.WEEKDAYS)) return DAY_PRESET.WEEKDAYS;
  if (sameDays(days, ME_DAYS.WEEKEND)) return DAY_PRESET.WEEKEND;
  return DAY_PRESET.CUSTOM;
}

/** 星期几（1 = 周一 … 7 = 周日）按界面语言写成「周一、周三和周六」「Mon, Wed, & Sat」。2024-01-01 是周一。 */
function weekdayList(days: readonly number[], language: string): string {
  const name = new Intl.DateTimeFormat(language, { weekday: "short", timeZone: "UTC" });
  const names = days.map((day) => name.format(new Date(Date.UTC(2024, 0, day))));
  try {
    return new Intl.ListFormat(language, { type: "conjunction", style: "short" }).format(names);
  } catch {
    return names.join(", ");
  }
}

const DAYS_OF_PRESET: Record<string, number[] | null> = {
  [DAY_PRESET.ALL]: null,
  [DAY_PRESET.WEEKDAYS]: [...ME_DAYS.WEEKDAYS],
  [DAY_PRESET.WEEKEND]: [...ME_DAYS.WEEKEND],
};

/**
 * 谷时段（P-024 ②）：可以有几个时段，每个时段选「每天 / 工作日 / 周末」；时段左闭右开，结束早于开始即跨零点，
 * 结束可以填 24:00（到当天结束，换算见 `meTimeWindows`）。整段按折扣（倍率）或按谷时价算，二选一；分档的模型只能按折扣。
 * DeepSeek 这类「工作日几段高峰、其余空闲」写成：工作日 00:00–09:00、12:00–14:00、18:00–24:00，周末 00:00–24:00。
 */
export function MeOffPeakEditor({
  off,
  tiered,
  renderCells,
  onChange,
}: {
  off: MeOffPeakForm;
  tiered: boolean;
  /** 谷时价那一行的输入格，和档位行同一套（`MePriceEditor` 传进来）。 */
  renderCells: (
    cells: MePriceCells,
    onCells: (patch: Partial<MePriceCells>) => void,
  ) => React.ReactNode;
  /** 传 null 表示去掉谷时段。 */
  onChange: (patch: Partial<MeOffPeakForm> | null) => void;
}) {
  const { t, i18n } = useTranslation("settings");
  const discount = discountValue(off.multiplier, Number(t("meCore.price.discountScale")));
  const setWindow = (index: number, patch: Partial<MeWindowForm>) =>
    onChange({ windows: off.windows.map((w, i) => (i === index ? { ...w, ...patch } : w)) });

  return (
    <div className="flex flex-col gap-2 pt-2" data-testid="me-price-off-peak">
      <div className="flex items-center justify-between">
        <span className={SUBHEAD}>
          {t("meCore.price.offPeak")}
          <span className="ml-2 font-normal text-fg-subtle">{off.timezone}</span>
        </span>
        <button type="button" className={ME_TEXT_BTN} onClick={() => onChange(null)}>
          {t("meCore.price.removeOffPeak")}
        </button>
      </div>
      {off.windows.map((w, index) => {
        const preset = presetOf(w.days);
        return (
          <div key={index} className={ROW}>
            <span className={NARROW}>
              <input
                className={SMALL_INPUT}
                value={w.start}
                onChange={(e) => setWindow(index, { start: e.target.value.trim() })}
                placeholder="00:30"
                aria-label={t("meCore.price.offPeakStart")}
              />
            </span>
            {t("meCore.price.to")}
            <span className={NARROW}>
              <input
                className={SMALL_INPUT}
                value={w.end}
                onChange={(e) => setWindow(index, { end: e.target.value.trim() })}
                placeholder="08:30"
                aria-label={t("meCore.price.offPeakEnd")}
              />
            </span>
            <span className={SELECT_BOX}>
              <select
                className={ME_INPUT}
                value={preset}
                onChange={(e) =>
                  setWindow(index, { days: DAYS_OF_PRESET[e.target.value] ?? w.days })
                }
                aria-label={t("meCore.price.offPeakDays")}
              >
                <option value={DAY_PRESET.ALL}>{t("meCore.price.days.all")}</option>
                <option value={DAY_PRESET.WEEKDAYS}>{t("meCore.price.days.weekdays")}</option>
                <option value={DAY_PRESET.WEEKEND}>{t("meCore.price.days.weekend")}</option>
                {preset === DAY_PRESET.CUSTOM ? (
                  <option value={DAY_PRESET.CUSTOM}>
                    {t("meCore.price.days.custom", {
                      days: weekdayList(w.days ?? [], i18n.language),
                    })}
                  </option>
                ) : null}
              </select>
            </span>
            {off.windows.length > 1 ? (
              <button
                type="button"
                className={ME_ICON_BTN_SM}
                aria-label={t("meCore.price.removeWindow")}
                title={t("meCore.price.removeWindow")}
                onClick={() => onChange({ windows: off.windows.filter((_, i) => i !== index) })}
              >
                <Trash2 size={14} />
              </button>
            ) : null}
          </div>
        );
      })}
      <div>
        <button
          type="button"
          className={ME_TEXT_BTN}
          onClick={() => onChange({ windows: [...off.windows, emptyWindow()] })}
        >
          {t("meCore.price.addWindow")}
        </button>
      </div>
      <div className={ROW}>
        <span className={SELECT_BOX}>
          <select
            className={ME_INPUT}
            value={off.mode}
            onChange={(e) => onChange({ mode: e.target.value as MeOffPeakMode })}
            aria-label={t("meCore.price.offPeakMode")}
          >
            <option value={ME_OFF_PEAK_MODE.DISCOUNT}>{t("meCore.price.modeDiscount")}</option>
            <option value={ME_OFF_PEAK_MODE.PRICE} disabled={tiered}>
              {t("meCore.price.modePrice")}
            </option>
          </select>
        </span>
        {off.mode === ME_OFF_PEAK_MODE.DISCOUNT ? (
          <>
            <span className={NARROW}>
              <input
                className={SMALL_INPUT}
                value={off.multiplier}
                onChange={(e) => onChange({ multiplier: e.target.value })}
                placeholder="0.5"
                inputMode="decimal"
                aria-label={t("meCore.price.multiplier")}
              />
            </span>
            <span className="text-fg-subtle">
              {discount ? t("meCore.price.zhe", { discount }) : t("meCore.price.multiplierHint")}
            </span>
          </>
        ) : null}
      </div>
      {off.mode === ME_OFF_PEAK_MODE.PRICE ? renderCells(off, (patch) => onChange(patch)) : null}
      {tiered ? <span className={ME_HINT}>{t("meCore.price.tieredDiscountOnly")}</span> : null}
    </div>
  );
}
