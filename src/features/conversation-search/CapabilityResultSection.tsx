import type { ReactNode } from "react";
import { useTranslation } from "react-i18next";
import { ChevronRight } from "../../shared/ui/icons";
import type { CapabilityHit } from "./capabilitySearch";
import { HighlightedText } from "./HighlightedText";

interface CapabilityResultSectionProps {
  title: string;
  icon: ReactNode;
  hits: CapabilityHit[];
  query: string;
  /** 只露出前几条（「全部」栏）；不传则全量列出。 */
  limit?: number;
  /** 被截断时显示「查看全部」，跳到对应分栏。 */
  onViewAll?: () => void;
  onSelect: (hit: CapabilityHit) => void;
}

export function CapabilityResultSection({
  title,
  icon,
  hits,
  query,
  limit,
  onViewAll,
  onSelect,
}: CapabilityResultSectionProps) {
  const { t } = useTranslation("workspace");
  const visible = limit === undefined ? hits : hits.slice(0, limit);
  const truncated = visible.length < hits.length;

  return (
    <section className="mb-2">
      <div className="flex min-w-0 items-center gap-1.5 px-2 py-1.5 text-caption font-medium text-sidebar">
        <span className="truncate">{title}</span>
        <span className="shrink-0 text-micro text-fg-subtle">
          ({hits.length}
          {t("search.resultCountSuffix")})
        </span>
        {truncated && onViewAll ? (
          <button
            type="button"
            className="ml-auto flex shrink-0 items-center gap-0.5 rounded px-1.5 py-0.5 text-micro text-fg-muted hover:bg-surface-hover hover:text-fg-secondary"
            onClick={onViewAll}
          >
            {t("search.viewAll")}
            <ChevronRight size={12} />
          </button>
        ) : null}
      </div>
      <div className="ml-1 space-y-0.5 border-l border-line pl-1">
        {visible.map((hit) => (
          <button
            key={hit.key}
            type="button"
            className="group flex w-full min-w-0 items-center gap-2 rounded-lg px-2 py-1.5 text-left transition-colors hover:bg-surface-hover"
            onClick={() => onSelect(hit)}
          >
            <span className="shrink-0 text-sidebar group-hover:text-sidebar-hover">{icon}</span>
            <HighlightedText
              text={hit.title}
              query={query}
              className="min-w-0 max-w-[60%] shrink-0 truncate text-body text-sidebar group-hover:text-sidebar-hover"
            />
            {hit.subtitle ? (
              <HighlightedText
                text={hit.subtitle}
                query={query}
                className="min-w-0 flex-1 truncate text-caption text-fg-muted"
              />
            ) : null}
          </button>
        ))}
      </div>
    </section>
  );
}
