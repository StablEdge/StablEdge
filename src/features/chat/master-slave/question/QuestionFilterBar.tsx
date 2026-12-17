import { useTranslation } from "react-i18next";
import {
  QUESTION_FILTER,
  QUESTION_FILTER_CHIP_ACTIVE_CLASS,
  QUESTION_FILTER_CHIP_CLASS,
  QUESTION_FILTER_CHIP_IDLE_CLASS,
  QUESTION_FILTER_COUNT_BAD_CLASS,
  QUESTION_FILTER_COUNT_CLASS,
  QUESTION_FILTER_ROW_CLASS,
  QUESTION_FILTERS,
  type QuestionFilter,
} from "./constants";

export interface QuestionFilterBarProps {
  value: QuestionFilter;
  counts: Readonly<Record<QuestionFilter, number>>;
  onChange: (next: QuestionFilter) => void;
}

/**
 * 问题状态筛选：单行、放不下时横向滚动（不显示滚动条）。
 * 名称与计数在同一个不折行的按钮里，抽屉再窄也不会拆成两行叠在一起。
 */
export function QuestionFilterBar({ value, counts, onChange }: QuestionFilterBarProps) {
  const { t } = useTranslation("chat");
  return (
    <div
      className={QUESTION_FILTER_ROW_CLASS}
      role="tablist"
      aria-label={t("masterSlave.question.filter.aria")}
      data-testid="question-filter-bar"
    >
      {QUESTION_FILTERS.map((key) => {
        const active = key === value;
        const bad = key === QUESTION_FILTER.FAILED && counts[key] > 0;
        return (
          <button
            key={key}
            type="button"
            role="tab"
            aria-selected={active}
            data-filter={key}
            className={`${QUESTION_FILTER_CHIP_CLASS} ${
              active ? QUESTION_FILTER_CHIP_ACTIVE_CLASS : QUESTION_FILTER_CHIP_IDLE_CLASS
            }`}
            onClick={(event) => {
              event.currentTarget.scrollIntoView?.({ block: "nearest", inline: "nearest" });
              onChange(key);
            }}
          >
            <span>{t(`masterSlave.question.filter.${key}`)}</span>
            <span className={bad ? QUESTION_FILTER_COUNT_BAD_CLASS : QUESTION_FILTER_COUNT_CLASS}>
              {counts[key]}
            </span>
          </button>
        );
      })}
    </div>
  );
}
