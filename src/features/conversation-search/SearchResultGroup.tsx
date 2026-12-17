import { useMemo, useState } from "react";
import { useTranslation } from "react-i18next";
import { ChevronDown } from "../../shared/ui/icons";
import { INITIAL_PER_GROUP, LOAD_MORE_STEP } from "./constants";
import type { GroupedSearchItem, GroupedSearchProject } from "./searchGrouping";
import { SearchResultItem } from "./SearchResultItem";

interface SearchResultGroupProps {
  group: GroupedSearchProject;
  query: string;
  onSelect: (item: GroupedSearchItem) => void;
}

export function SearchResultGroup({ group, query, onSelect }: SearchResultGroupProps) {
  const { t } = useTranslation("workspace");
  const [expandedCount, setExpandedCount] = useState(INITIAL_PER_GROUP);
  const visibleItems = useMemo(
    () => group.items.slice(0, expandedCount),
    [expandedCount, group.items],
  );
  const hasMore = visibleItems.length < group.items.length;

  return (
    <section className="rounded-lg border border-transparent">
      <div className="flex min-w-0 items-center gap-1.5 rounded-lg px-2 py-1.5 text-caption font-medium text-sidebar">
        <ChevronDown size={14} className="shrink-0" />
        <span className="truncate">{group.name}</span>
        <span className="shrink-0 text-micro text-fg-subtle">
          ({group.items.length}
          {t("search.resultCountSuffix")})
        </span>
      </div>
      <div className="ml-1 space-y-0.5 border-l border-line pl-1">
        {visibleItems.map((item) => (
          <SearchResultItem key={item.threadId} item={item} query={query} onSelect={onSelect} />
        ))}
      </div>
      {hasMore ? (
        <button
          type="button"
          className="ml-2 mt-0.5 flex w-[calc(100%-0.5rem)] items-center justify-center gap-1 rounded-lg px-3 py-1.5 text-caption text-sidebar transition-colors hover:bg-surface-hover hover:text-sidebar-hover"
          onClick={() => setExpandedCount((count) => count + LOAD_MORE_STEP)}
        >
          {t("search.loadMore")}
          <ChevronDown size={14} />
        </button>
      ) : null}
    </section>
  );
}
