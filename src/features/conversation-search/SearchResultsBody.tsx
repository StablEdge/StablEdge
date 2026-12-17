import { useTranslation } from "react-i18next";
import { Puzzle, Settings, Sparkles } from "../../shared/ui/icons";
import type { CapabilityHit } from "./capabilitySearch";
import { CapabilityResultSection } from "./CapabilityResultSection";
import { CAPABILITY_PREVIEW_MAX, SEARCH_CATEGORY, type SearchCategory } from "./constants";
import type { GroupedSearchItem, GroupedSearchProject } from "./searchGrouping";
import { SearchResultGroup } from "./SearchResultGroup";
import type { CapabilitySearchResult } from "./useCapabilitySearch";

const ICON_SIZE = 14;

interface ConversationResults {
  loading: boolean;
  error: boolean;
  groups: GroupedSearchProject[];
}

interface SearchResultsBodyProps {
  category: SearchCategory;
  query: string;
  conversations: ConversationResults;
  capabilities: CapabilitySearchResult;
  onCategoryChange: (category: SearchCategory) => void;
  onSelectConversation: (item: GroupedSearchItem) => void;
  onSelectCapability: (hit: CapabilityHit) => void;
}

function StatusLine({ text }: { text: string }) {
  return <p className="px-2 py-3 text-body text-fg-muted">{text}</p>;
}

/**
 * 搜索弹窗的结果区：单栏只列该栏；「全部」先列对话，再叠设置 / 插件 / 技能各自的前几条。
 * 空查询时「全部」只给最近对话——三个能力清单整页摊开没有意义，想浏览就进对应分栏。
 */
export function SearchResultsBody({
  category,
  query,
  conversations,
  capabilities,
  onCategoryChange,
  onSelectConversation,
  onSelectCapability,
}: SearchResultsBodyProps) {
  const { t } = useTranslation("workspace");
  const isAll = category === SEARCH_CATEGORY.ALL;
  const searching = query.trim().length > 0;

  const sections = [
    {
      category: SEARCH_CATEGORY.SETTINGS,
      icon: <Settings size={ICON_SIZE} />,
      hits: capabilities.settings,
    },
    {
      category: SEARCH_CATEGORY.PLUGINS,
      icon: <Puzzle size={ICON_SIZE} />,
      hits: capabilities.plugins,
    },
    {
      category: SEARCH_CATEGORY.SKILLS,
      icon: <Sparkles size={ICON_SIZE} />,
      hits: capabilities.skills,
    },
  ] as const;

  if (!isAll && category !== SEARCH_CATEGORY.CONVERSATIONS) {
    const section = sections.find((item) => item.category === category);
    if (!section) return null;
    if (section.hits.length === 0) {
      return (
        <StatusLine text={capabilities.loading ? t("search.loading") : t("search.emptyCategory")} />
      );
    }
    return (
      <CapabilityResultSection
        title={t(`search.category.${category}`)}
        icon={section.icon}
        hits={section.hits}
        query={query}
        onSelect={onSelectCapability}
      />
    );
  }

  const conversationBlock = conversations.loading ? (
    <StatusLine text={t("search.loading")} />
  ) : conversations.error ? (
    <StatusLine text={t("search.error")} />
  ) : (
    conversations.groups.map((group) => (
      <SearchResultGroup
        key={group.key}
        group={group}
        query={query}
        onSelect={onSelectConversation}
      />
    ))
  );

  if (!isAll) {
    if (!conversations.loading && !conversations.error && conversations.groups.length === 0) {
      return <StatusLine text={t("search.empty")} />;
    }
    return <>{conversationBlock}</>;
  }

  const capabilitySections = searching ? sections.filter((item) => item.hits.length > 0) : [];
  const nothing =
    !conversations.loading &&
    !conversations.error &&
    conversations.groups.length === 0 &&
    capabilitySections.length === 0 &&
    !capabilities.loading;

  return (
    <>
      {capabilitySections.map((section) => (
        <CapabilityResultSection
          key={section.category}
          title={t(`search.category.${section.category}`)}
          icon={section.icon}
          hits={section.hits}
          query={query}
          limit={CAPABILITY_PREVIEW_MAX}
          onViewAll={() => onCategoryChange(section.category)}
          onSelect={onSelectCapability}
        />
      ))}
      {conversationBlock}
      {nothing ? <StatusLine text={t("search.emptyAll")} /> : null}
    </>
  );
}
