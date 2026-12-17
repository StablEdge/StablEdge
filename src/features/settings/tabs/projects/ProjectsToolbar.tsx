import type { ReactNode } from "react";
import { Search } from "../../../../shared/ui/icons";
import {
  FILTER_COUNT_CLASS,
  FILTER_GROUP_CLASS,
  FILTER_OPTION_CLASS,
  FILTER_OPTION_OFF_CLASS,
  FILTER_OPTION_ON_CLASS,
  PROJECT_SEARCH_INPUT_CLASS,
  PROJECT_SEARCH_WRAP_CLASS,
  PROJECT_TOOLS_CLASS,
  SEARCH_ICON_SIZE,
} from "./constants";

export interface FilterOption<T extends string> {
  value: T;
  label: string;
  count: number;
}

/** 列表上方一行：左边搜索框（占满剩余宽度），右边可选的分段筛选。 */
export function ProjectsToolbar({
  query,
  onQueryChange,
  placeholder,
  children,
}: {
  query: string;
  onQueryChange: (value: string) => void;
  placeholder: string;
  children?: ReactNode;
}) {
  return (
    <div className={PROJECT_TOOLS_CLASS}>
      <label className={PROJECT_SEARCH_WRAP_CLASS}>
        <Search size={SEARCH_ICON_SIZE} className="shrink-0" />
        <input
          type="search"
          value={query}
          placeholder={placeholder}
          aria-label={placeholder}
          onChange={(event) => onQueryChange(event.target.value)}
          className={PROJECT_SEARCH_INPUT_CLASS}
        />
      </label>
      {children}
    </div>
  );
}

/** 带计数的分段筛选（全部 / 使用中 / 已归档）。 */
export function FilterSegment<T extends string>({
  value,
  options,
  onChange,
  ariaLabel,
}: {
  value: T;
  options: readonly FilterOption<T>[];
  onChange: (value: T) => void;
  ariaLabel: string;
}) {
  return (
    <div role="radiogroup" aria-label={ariaLabel} className={FILTER_GROUP_CLASS}>
      {options.map((option) => {
        const selected = option.value === value;
        return (
          <button
            key={option.value}
            type="button"
            role="radio"
            aria-checked={selected}
            onClick={() => onChange(option.value)}
            className={`${FILTER_OPTION_CLASS} ${
              selected ? FILTER_OPTION_ON_CLASS : FILTER_OPTION_OFF_CLASS
            }`}
          >
            {option.label}
            <span className={FILTER_COUNT_CLASS}>{option.count}</span>
          </button>
        );
      })}
    </div>
  );
}
