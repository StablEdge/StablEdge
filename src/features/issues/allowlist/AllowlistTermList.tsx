import { useTranslation } from "react-i18next";
import { PICKER_OPTION_CLASS, PICKER_SEARCH_CLASS } from "../assignee/constants";
import { ISSUE_I18N_NS } from "../constants";
import { expiresAfterDays } from "./allowlistLogic";
import { customExpiresAt, customMinDate } from "./allowlistTerm";
import { ALLOWLIST_TERM_DAYS } from "./constants";
import { ALLOWLIST_CUSTOM_LABEL_CLASS, ALLOWLIST_KEY } from "./uiConstants";

export interface AllowlistTermListProps {
  /** 选定期限：到期时刻（毫秒），`null` 表示不限期。 */
  onPick: (expiresAt: number | null) => void;
  disabled?: boolean;
  /** 当前时间，测试可固定；默认取渲染时的时间。 */
  now?: number;
}

const TERM_BUTTON_CLASS = `${PICKER_OPTION_CLASS} w-full text-left hover:bg-surface-hover hover:text-fg disabled:cursor-not-allowed disabled:opacity-40`;

/**
 * 白名单期限的几个选项：不限期、若干天、自己选日期。点一项就定下来，没有另外的「确定」。
 * 加入和续期共用；放在哪个弹出层里由调用方决定。
 */
export function AllowlistTermList({ onPick, disabled = false, now }: AllowlistTermListProps) {
  const { t } = useTranslation(ISSUE_I18N_NS);
  const current = now ?? Date.now();

  return (
    <div role="group" aria-label={t(ALLOWLIST_KEY.termGroup)}>
      <button
        type="button"
        className={TERM_BUTTON_CLASS}
        disabled={disabled}
        onClick={() => onPick(null)}
      >
        {t(ALLOWLIST_KEY.termForever)}
      </button>
      {ALLOWLIST_TERM_DAYS.map((days) => (
        <button
          key={days}
          type="button"
          className={TERM_BUTTON_CLASS}
          disabled={disabled}
          onClick={() => onPick(expiresAfterDays(days, current))}
        >
          {t(ALLOWLIST_KEY.termDays, { count: days })}
        </button>
      ))}
      <label className={ALLOWLIST_CUSTOM_LABEL_CLASS}>
        {t(ALLOWLIST_KEY.termCustom)}
        <input
          type="date"
          className={`${PICKER_SEARCH_CLASS} mt-1`}
          min={customMinDate(current)}
          disabled={disabled}
          onChange={(event) => {
            const expiresAt = customExpiresAt(event.target.value, current);
            if (expiresAt !== null) onPick(expiresAt);
          }}
        />
      </label>
    </div>
  );
}
