import { useEffect, useMemo, useState } from "react";
import { useTranslation } from "react-i18next";
import { Search } from "../../shared/ui/icons";
import { useChatStore } from "../../stores/chatStore";
import { THREAD_SWITCH_REASON } from "../../stores/chatActions/threadSwitchLog";
import { useWorkspaceStore } from "../../stores/workspaceStore";
import { AppModal, AppModalBody, AppModalHeader } from "../../shared/ui/AppModal";
import { useConversationFindStore } from "../conversation-find/conversationFindStore";
import type { CapabilityHit } from "./capabilitySearch";
import { useConversationSearchStore } from "./conversationSearchStore";
import { FilterDropdown, type FilterOption } from "./FilterDropdown";
import { formatShortcut } from "../../i18n/modKey";
import {
  ALL_PROJECTS_FILTER_KEY,
  CONVERSATION_SEARCH_SHORTCUT,
  GLOBAL_GROUP_KEY,
  SEARCH_CATEGORY,
  SEARCH_TIME_FILTER,
  type SearchCategory,
  type SearchTimeFilter,
} from "./constants";
import { openCapabilityHit } from "./openCapabilityHit";
import { SearchCategoryTabs } from "./SearchCategoryTabs";
import type { GroupedSearchItem } from "./searchGrouping";
import { SearchResultsBody } from "./SearchResultsBody";
import { useCapabilitySearch } from "./useCapabilitySearch";
import { useConversationSearch } from "./useConversationSearch";

interface ConversationSearchModalProps {
  onAfterSelect?: () => void;
}

const EMPTY_WORKSPACES: NonNullable<
  ReturnType<typeof useWorkspaceStore.getState>["state"]
>["workspaces"] = [];

export function ConversationSearchModal({ onAfterSelect }: ConversationSearchModalProps) {
  const { t } = useTranslation("workspace");
  const isOpen = useConversationSearchStore((s) => s.isOpen);
  const close = useConversationSearchStore((s) => s.close);
  const switchThread = useChatStore((s) => s.switchThread);
  const requestReveal = useConversationFindStore((s) => s.requestReveal);
  const workspaces = useWorkspaceStore((s) => s.state?.workspaces ?? EMPTY_WORKSPACES);
  const [query, setQuery] = useState("");
  const [projectKey, setProjectKey] = useState(ALL_PROJECTS_FILTER_KEY);
  const [timeFilter, setTimeFilter] = useState<SearchTimeFilter>(SEARCH_TIME_FILTER.ALL);
  const [category, setCategory] = useState<SearchCategory>(SEARCH_CATEGORY.ALL);
  const filters = useMemo(() => ({ projectKey, timeFilter }), [projectKey, timeFilter]);
  const { loading, groups, error } = useConversationSearch(query, filters);
  const capabilities = useCapabilitySearch(isOpen, query);
  const showConversationFilters =
    category === SEARCH_CATEGORY.ALL || category === SEARCH_CATEGORY.CONVERSATIONS;

  const timeOptions = useMemo<FilterOption[]>(
    () => [
      { key: SEARCH_TIME_FILTER.ALL, label: t("search.timeAll") },
      { key: SEARCH_TIME_FILTER.TODAY, label: t("search.timeToday") },
      { key: SEARCH_TIME_FILTER.WEEK, label: t("search.timeWeek") },
      { key: SEARCH_TIME_FILTER.MONTH, label: t("search.timeMonth") },
    ],
    [t],
  );

  useEffect(() => {
    if (!isOpen) {
      setQuery("");
      setProjectKey(ALL_PROJECTS_FILTER_KEY);
      setTimeFilter(SEARCH_TIME_FILTER.ALL);
      setCategory(SEARCH_CATEGORY.ALL);
    }
  }, [isOpen]);

  const projectOptions = useMemo<FilterOption[]>(
    () => [
      { key: ALL_PROJECTS_FILTER_KEY, label: t("search.allProjects") },
      { key: GLOBAL_GROUP_KEY, label: t("search.globalGroup") },
      ...workspaces.map((workspace) => ({ key: workspace.uuid, label: workspace.name })),
    ],
    [t, workspaces],
  );

  if (!isOpen) return null;

  const selectConversation = (item: GroupedSearchItem) => {
    if (item.segmentId) requestReveal(item.threadId, item.segmentId);
    switchThread(item.threadId, THREAD_SWITCH_REASON.SEARCH);
    onAfterSelect?.();
    close();
  };
  const selectCapability = (hit: CapabilityHit) => {
    openCapabilityHit(hit);
    close();
  };
  const conversationCount = groups.reduce((sum, group) => sum + group.items.length, 0);

  return (
    <AppModal
      variant="workspace"
      widthClassName="w-[720px]"
      heightClassName="h-[78vh]"
      onClose={close}
    >
      <AppModalHeader
        icon={<Search size={18} />}
        closeLabel={t("sidebar.closeAria")}
        title={
          <div className="flex items-center justify-between gap-3">
            <span>{t("search.title")}</span>
            <span className="rounded-md border border-line bg-surface-elevated px-1.5 py-0.5 text-caption text-fg-muted">
              {formatShortcut(CONVERSATION_SEARCH_SHORTCUT)}
            </span>
          </div>
        }
      >
        <div className="relative mt-3">
          <Search
            size={14}
            className="pointer-events-none absolute left-2.5 top-1/2 -translate-y-1/2 text-fg-muted"
          />
          <input
            autoFocus
            value={query}
            onChange={(event) => setQuery(event.target.value)}
            placeholder={t("search.placeholder")}
            className="w-full rounded-lg border border-line bg-surface py-2 pl-8 pr-3 text-body text-fg-secondary outline-none transition-colors placeholder:text-fg-subtle focus:border-brand-500 focus:ring-1 focus:ring-brand-500"
          />
        </div>
        <div className="mt-3">
          <SearchCategoryTabs
            value={category}
            counts={{
              [SEARCH_CATEGORY.CONVERSATIONS]: loading || error ? undefined : conversationCount,
              [SEARCH_CATEGORY.SETTINGS]: capabilities.settings.length,
              [SEARCH_CATEGORY.PLUGINS]: capabilities.loading
                ? undefined
                : capabilities.plugins.length,
              [SEARCH_CATEGORY.SKILLS]: capabilities.loading
                ? undefined
                : capabilities.skills.length,
            }}
            onChange={setCategory}
          />
        </div>
        <div className={showConversationFilters ? "mt-3 grid grid-cols-2 gap-2" : "hidden"}>
          <FilterDropdown
            label={t("search.filterProject")}
            value={projectKey}
            options={projectOptions}
            onChange={setProjectKey}
          />
          <FilterDropdown
            label={t("search.filterTime")}
            value={timeFilter}
            options={timeOptions}
            onChange={(key) => setTimeFilter(key as SearchTimeFilter)}
          />
        </div>
      </AppModalHeader>
      <AppModalBody padded={false} className="px-3 py-3">
        <SearchResultsBody
          category={category}
          query={query}
          conversations={{ loading, error, groups }}
          capabilities={capabilities}
          onCategoryChange={setCategory}
          onSelectConversation={selectConversation}
          onSelectCapability={selectCapability}
        />
      </AppModalBody>
    </AppModal>
  );
}
