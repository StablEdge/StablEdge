import { useTranslation } from "react-i18next";
import { SEARCH_CATEGORY, visibleSearchCategories, type SearchCategory } from "./constants";

const TAB_BASE = "flex items-center gap-1 rounded-md px-2.5 py-1 text-caption transition-colors";
const TAB_ACTIVE = `${TAB_BASE} bg-surface-active text-fg shadow-sm`;
const TAB_IDLE = `${TAB_BASE} text-fg-muted hover:bg-surface-hover hover:text-fg-secondary`;

interface SearchCategoryTabsProps {
  value: SearchCategory;
  /** 各分栏命中数；「全部」与还在加载的栏不显示数字。 */
  counts: Partial<Record<SearchCategory, number>>;
  onChange: (category: SearchCategory) => void;
}

export function SearchCategoryTabs({ value, counts, onChange }: SearchCategoryTabsProps) {
  const { t } = useTranslation("workspace");

  return (
    <div role="tablist" className="flex w-fit gap-1 rounded-lg bg-surface-elevated p-1">
      {visibleSearchCategories().map((category) => {
        const count = category === SEARCH_CATEGORY.ALL ? undefined : counts[category];
        return (
          <button
            key={category}
            type="button"
            role="tab"
            aria-selected={value === category}
            className={value === category ? TAB_ACTIVE : TAB_IDLE}
            onClick={() => onChange(category)}
          >
            {t(`search.category.${category}`)}
            {count !== undefined ? (
              <span className="text-micro text-fg-subtle">{count}</span>
            ) : null}
          </button>
        );
      })}
    </div>
  );
}
