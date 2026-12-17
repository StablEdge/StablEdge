import { useTranslation } from "react-i18next";
import { MessageSquare } from "../../shared/ui/icons";
import { ARCHIVED_TAG_CLASS } from "../workspace-archive/constants";
import type { GroupedSearchItem } from "./searchGrouping";
import { HighlightedText } from "./HighlightedText";
import { formatDate, getLocale } from "../../i18n";

interface SearchResultItemProps {
  item: GroupedSearchItem;
  query: string;
  onSelect: (item: GroupedSearchItem) => void;
}

export function SearchResultItem({ item, query, onSelect }: SearchResultItemProps) {
  const { t } = useTranslation("workspace");
  const updatedAtText = formatDate(new Date(item.updatedAt), getLocale());

  return (
    <button
      type="button"
      className="group flex w-full flex-col gap-0.5 rounded-lg px-2 py-1.5 text-left transition-colors hover:bg-surface-hover"
      onClick={() => onSelect(item)}
    >
      <div className="flex min-w-0 items-center gap-2">
        <MessageSquare size={14} className="shrink-0 text-sidebar group-hover:text-sidebar-hover" />
        <HighlightedText
          text={item.title}
          query={query}
          className="min-w-0 flex-1 truncate text-body text-sidebar group-hover:text-sidebar-hover"
        />
        {item.archived && (
          <span data-testid="search-result-archived" className={ARCHIVED_TAG_CLASS}>
            {t("search.archivedTag")}
          </span>
        )}
        <span className="shrink-0 text-micro text-fg-subtle">{updatedAtText}</span>
      </div>
      {item.snippet ? (
        <HighlightedText
          text={item.snippet}
          query={query}
          className="line-clamp-2 pl-6 text-caption leading-relaxed text-fg-muted"
        />
      ) : null}
    </button>
  );
}
