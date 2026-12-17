import { useTranslation } from "react-i18next";
import { ISSUE_I18N_NS } from "../constants";
import { customMinDate } from "./allowlistTerm";
import { ALLOWLIST_TERM_CHOICE, ALLOWLIST_TERM_DAYS, type AllowlistTermChoice } from "./constants";
import {
  ALLOWLIST_KEY,
  ALLOWLIST_TERM_DATE_CLASS,
  ALLOWLIST_TERM_DATE_ROW_CLASS,
  ALLOWLIST_TERM_RADIO_CHECKED_CLASS,
  ALLOWLIST_TERM_RADIO_CLASS,
  ALLOWLIST_TERMS_CLASS,
  ALLOWLIST_TERMS_LABEL_CLASS,
  ALLOWLIST_TEST_ID,
} from "./uiConstants";

export interface AllowlistTermRadiosProps {
  value: AllowlistTermChoice;
  onChange: (value: AllowlistTermChoice) => void;
  /** 自己选的到期日（日期框的值，YYYY-MM-DD）；没填为空串。 */
  customDate: string;
  onCustomDateChange: (value: string) => void;
  disabled?: boolean;
  /** 当前时间，测试可固定；默认取渲染时的时间。 */
  now?: number;
}

const CHOICES: readonly AllowlistTermChoice[] = [
  ALLOWLIST_TERM_CHOICE.forever,
  ...ALLOWLIST_TERM_DAYS,
  ALLOWLIST_TERM_CHOICE.custom,
];

/**
 * 白名单期限的单选：不限期、若干天、自己选日期，选了自己选日期时下面多一行日期框。只管选，
 * 不提交：选定的值换成到期时刻用 `termChoiceExpiresAt`，由调用方的「加入白名单」按钮提交。
 * 与 `AllowlistTermList`（点一项就定下来）是同一组期限的两种用法。
 */
export function AllowlistTermRadios({
  value,
  onChange,
  customDate,
  onCustomDateChange,
  disabled = false,
  now,
}: AllowlistTermRadiosProps) {
  const { t } = useTranslation(ISSUE_I18N_NS);
  const groupLabel = t(ALLOWLIST_KEY.termGroup);
  const labelOf = (choice: AllowlistTermChoice) => {
    if (choice === ALLOWLIST_TERM_CHOICE.forever) return t(ALLOWLIST_KEY.termForever);
    if (choice === ALLOWLIST_TERM_CHOICE.custom) return t(ALLOWLIST_KEY.termCustom);
    return t(ALLOWLIST_KEY.termDays, { count: choice });
  };

  return (
    <>
      <div role="radiogroup" aria-label={groupLabel} className={ALLOWLIST_TERMS_CLASS}>
        <span className={ALLOWLIST_TERMS_LABEL_CLASS}>{groupLabel}</span>
        {CHOICES.map((choice) => (
          <button
            key={choice}
            type="button"
            role="radio"
            aria-checked={choice === value}
            disabled={disabled}
            data-testid={ALLOWLIST_TEST_ID.term}
            className={
              choice === value ? ALLOWLIST_TERM_RADIO_CHECKED_CLASS : ALLOWLIST_TERM_RADIO_CLASS
            }
            onClick={() => onChange(choice)}
          >
            {labelOf(choice)}
          </button>
        ))}
      </div>
      {value === ALLOWLIST_TERM_CHOICE.custom && (
        <div className={ALLOWLIST_TERM_DATE_ROW_CLASS}>
          <input
            type="date"
            className={ALLOWLIST_TERM_DATE_CLASS}
            aria-label={t(ALLOWLIST_KEY.termCustomDate)}
            data-testid={ALLOWLIST_TEST_ID.termDate}
            min={customMinDate(now ?? Date.now())}
            value={customDate}
            disabled={disabled}
            onChange={(event) => onCustomDateChange(event.target.value)}
          />
          <span>{t(ALLOWLIST_KEY.termCustomHint)}</span>
        </div>
      )}
    </>
  );
}
