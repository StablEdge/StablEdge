import { Fragment, type CSSProperties, type ReactNode } from "react";
import { useTranslation } from "react-i18next";
import { Trash2 } from "../../shared/ui/icons";
import { ME_CURRENCIES } from "./meModelAttrs";
import { MeOffPeakEditor } from "./MeOffPeakEditor";
import {
  emptyTier,
  hasCache1hPrice,
  newOffPeak,
  type MeOffPeakForm,
  type MePriceCells,
  type MePricingError,
  type MePricingForm,
  type MeTierForm,
} from "./mePricingForm";
import { ME_DOT_TONE, MeStatusDot } from "./MeStatusDot";
import { ME_HINT, ME_ICON_BTN_SM, ME_INPUT, ME_TEXT_BTN } from "./model-config/meConfigStyles";

const HEAD = "flex min-w-0 items-center gap-2 text-caption text-fg-secondary";
type CellKey = keyof MePriceCells;
const CELL_KEYS: readonly CellKey[] = ["input", "output", "cacheRead", "cacheCreation"];
const CELL_KEYS_1H: readonly CellKey[] = [...CELL_KEYS, "cacheCreation1h"];
const CELL_LABEL: Record<CellKey, string> = {
  input: "meCore.attr.inputPrice",
  output: "meCore.attr.outputPrice",
  cacheRead: "meCore.attr.cacheReadPrice",
  cacheCreation: "meCore.price.cacheCreation",
  cacheCreation1h: "meCore.price.cacheCreation1h",
};
/** 表头用短名（五列时全名会被截断）；输入框的 aria-label 仍用全名。 */
const CELL_HEAD: Record<CellKey, string> = {
  ...CELL_LABEL,
  cacheRead: "meCore.price.col.cacheRead",
  cacheCreation: "meCore.price.col.cacheCreation",
  cacheCreation1h: "meCore.price.col.cacheCreation1h",
};
/** 有 1 小时那列时，原来的写入价列改叫「缓存写入 5 分钟」。 */
const CELL_HEAD_1H: Record<CellKey, string> = {
  ...CELL_HEAD,
  cacheCreation: "meCore.price.col.cacheCreation5m",
};

/**
 * 价格块（P-024 ② / Q-422）：一档时就是一行；「按上下文长度分档」后每档一行，前面是「≤ 上限」，最后一档空着即「以上」。
 * 缓存命中价、缓存写入价一直显示；连接允许 1 小时缓存（或已存了 1h 价）时多一列「缓存写入 1 小时」。
 * 「加谷时段」后多一行时段 + 折扣或谷时价。顶层价格不单独改，保存时从第一档抄（`pricingOfForm`）。
 */
export function MePriceEditor({
  form,
  onChange,
  error,
  cache1h,
  actions,
}: {
  form: MePricingForm;
  onChange: (form: MePricingForm) => void;
  /** 校验不过的第一条；没改价格时传 null。 */
  error: MePricingError | null;
  /** 这个模型的连接允许 1 小时缓存（目录能力 `prompt_cache_ttls` 里有 "1h"）。 */
  cache1h: boolean;
  /** 按钮行最后追加的按钮（「改回服务商价格」）。 */
  actions?: ReactNode;
}) {
  const { t } = useTranslation("settings");
  const tiered = form.tiers.length > 1;
  const with1h = cache1h || hasCache1hPrice(form);
  const keys = with1h ? CELL_KEYS_1H : CELL_KEYS;
  const heads = with1h ? CELL_HEAD_1H : CELL_HEAD;
  const grid: CSSProperties = {
    gridTemplateColumns: `${tiered ? "7rem " : ""}repeat(${keys.length}, minmax(0, 1fr))${tiered ? " 1.75rem" : ""}`,
  };
  const setTier = (index: number, patch: Partial<MeTierForm>) =>
    onChange({
      ...form,
      tiers: form.tiers.map((tier, i) => (i === index ? { ...tier, ...patch } : tier)),
    });
  const setOff = (patch: Partial<MeOffPeakForm>) =>
    form.offPeak && onChange({ ...form, offPeak: { ...form.offPeak, ...patch } });

  return (
    <div className="flex flex-col gap-2">
      <div className="grid items-center gap-2" style={grid}>
        {tiered ? <span className={HEAD}>{t("meCore.price.tierMax")}</span> : null}
        {keys.map((key) => (
          <span key={key} className={HEAD}>
            <span className="truncate" title={t(CELL_LABEL[key])}>
              {t(heads[key])}
            </span>
          </span>
        ))}
        {tiered ? <span /> : null}
        {form.tiers.map((tier, index) => (
          <Fragment key={index}>
            {tiered ? (
              <span className="flex items-center gap-1 text-caption text-fg-subtle">
                ≤
                <input
                  className={`${ME_INPUT} min-w-0 tabular-nums`}
                  value={tier.max}
                  onChange={(e) => setTier(index, { max: e.target.value })}
                  placeholder={t(
                    index === form.tiers.length - 1
                      ? "meCore.price.tierAbove"
                      : "meCore.price.tierMaxPlaceholder",
                  )}
                  aria-label={`${t("meCore.price.tierMax")} · ${t("meCore.price.tierN", { n: index + 1 })}`}
                />
              </span>
            ) : null}
            <Cells
              keys={keys}
              cells={tier}
              suffix={tiered ? t("meCore.price.tierN", { n: index + 1 }) : null}
              onChange={(patch) => setTier(index, patch)}
            />
            {tiered ? (
              <button
                type="button"
                className={ME_ICON_BTN_SM}
                aria-label={t("meCore.price.removeTier")}
                title={t("meCore.price.removeTier")}
                onClick={() =>
                  onChange({ ...form, tiers: form.tiers.filter((_, i) => i !== index) })
                }
              >
                <Trash2 size={14} />
              </button>
            ) : null}
          </Fragment>
        ))}
      </div>
      <span className={ME_HINT}>{t("meCore.attr.priceHint")}</span>
      <div className="flex flex-wrap gap-4">
        <button
          type="button"
          className={ME_TEXT_BTN}
          onClick={() => onChange({ ...form, tiers: [...form.tiers, emptyTier()] })}
        >
          {t(tiered ? "meCore.price.addTier" : "meCore.price.startTiers")}
        </button>
        {form.offPeak ? null : (
          <button
            type="button"
            className={ME_TEXT_BTN}
            onClick={() => onChange({ ...form, offPeak: newOffPeak() })}
          >
            {t("meCore.price.addOffPeak")}
          </button>
        )}
        {actions}
      </div>
      {form.offPeak ? (
        <MeOffPeakEditor
          off={form.offPeak}
          tiered={tiered}
          renderCells={(cells, onCells) => (
            <div
              className="grid items-center gap-2"
              style={{ gridTemplateColumns: `repeat(${keys.length}, minmax(0, 1fr))` }}
            >
              <Cells
                keys={keys}
                cells={cells}
                suffix={t("meCore.price.offPeak")}
                onChange={onCells}
              />
            </div>
          )}
          onChange={(patch) => (patch ? setOff(patch) : onChange({ ...form, offPeak: null }))}
        />
      ) : null}
      {error ? (
        <MeStatusDot tone={ME_DOT_TONE.ERROR} role="alert">
          {t(`meCore.price.error.${error.code}`, { n: error.tier ?? 1 })}
        </MeStatusDot>
      ) : null}
    </div>
  );
}

/** 币种：放在「价格」块标题行右边（`MeModelDetailPage`）。 */
export function MeCurrencySelect({
  value,
  onChange,
}: {
  value: string;
  onChange: (currency: string) => void;
}) {
  const { t } = useTranslation("settings");
  return (
    <select
      className={`${ME_INPUT} w-auto`}
      value={value}
      onChange={(e) => onChange(e.target.value)}
      aria-label={t("meCore.attr.currency")}
      title={t("meCore.attr.currency")}
      data-testid="me-model-attr-currency"
    >
      {ME_CURRENCIES.map((code) => (
        <option key={code} value={code}>
          {t(`meCore.attr.currencyName.${code}`)}
        </option>
      ))}
    </select>
  );
}

function Cells({
  keys,
  cells,
  suffix,
  onChange,
}: {
  keys: readonly CellKey[];
  cells: MePriceCells;
  suffix: string | null;
  onChange: (patch: Partial<MePriceCells>) => void;
}) {
  const { t } = useTranslation("settings");
  return keys.map((key) => (
    <input
      key={key}
      className={`${ME_INPUT} min-w-0 tabular-nums`}
      value={cells[key]}
      onChange={(e) => onChange({ [key]: e.target.value })}
      placeholder={t("meCore.attr.missing")}
      inputMode="decimal"
      aria-label={suffix ? `${t(CELL_LABEL[key])} · ${suffix}` : t(CELL_LABEL[key])}
    />
  ));
}
