/**
 * 「Agent · 已有对话」展开区：搜索框 + 按工作区分组的对话列表（分组规则见 `threadGroups.ts`）。
 * 点对话只改草稿里选中的对话，按「确定」才生效；组头可折叠，组内先列最近几条。
 */
import { ChevronDown, ChevronRight } from "../../../shared/ui/icons";
import { useMemo, useState } from "react";
import { useTranslation } from "react-i18next";
import { ISSUE_I18N_NS } from "../constants";
import { describeCreated } from "../issueTime";
import { issueTimeText } from "../issueTimeText";
import type { PanelWorkspace } from "./assigneePanelLogic";
import {
  ASSIGNEE_PANEL_KEY,
  ASSIGNEE_PANEL_REUSED_KEY,
  ASSIGNEE_PANEL_TEST_ID,
  PANEL_CARET_SIZE,
} from "./panelConstants";
import {
  PANEL_EMPTY_CLASS,
  PANEL_GROUP_COUNT_CLASS,
  PANEL_GROUP_HEAD_CLASS,
  PANEL_GROUP_LIST_CLASS,
  PANEL_GROUP_NAME_CLASS,
  PANEL_GROUP_TAG_CLASS,
  PANEL_MORE_CLASS,
  PANEL_SEARCH_CLASS,
  PANEL_THREAD_LIST_CLASS,
  PANEL_THREAD_ROW_CLASS,
  PANEL_THREAD_TIME_CLASS,
  PANEL_THREAD_TITLE_CLASS,
} from "./panelStyles";
import {
  groupThreads,
  initialExpansion,
  searchGroups,
  visibleRows,
  type PanelThreadSource,
} from "./threadGroups";

export interface ExistingThreadListProps {
  threads: readonly PanelThreadSource[];
  workspaces: readonly PanelWorkspace[];
  currentWorkspaceUuid: string | null;
  excludeThreadIds: readonly string[];
  selectedId: string;
  onSelect: (threadId: string) => void;
}

export function ExistingThreadList({
  threads,
  workspaces,
  currentWorkspaceUuid,
  excludeThreadIds,
  selectedId,
  onSelect,
}: ExistingThreadListProps) {
  const { t } = useTranslation(ISSUE_I18N_NS);
  const [query, setQuery] = useState("");
  // 展开区每次选中「已有对话」才挂载，打开那一刻的时间足够用来写「今天 / 昨天」。
  const [now] = useState(() => Date.now());
  const groups = useMemo(
    () => groupThreads(threads, workspaces, currentWorkspaceUuid, excludeThreadIds),
    [threads, workspaces, currentWorkspaceUuid, excludeThreadIds],
  );
  const [expansion, setExpansion] = useState(() => initialExpansion(groups, selectedId));
  const searching = query.trim().length > 0;
  const shown = useMemo(() => searchGroups(groups, query), [groups, query]);

  const toggle = (key: string) =>
    setExpansion((prev) => {
      const open = prev.open.includes(key)
        ? prev.open.filter((item) => item !== key)
        : [...prev.open, key];
      return { ...prev, open };
    });
  const showAll = (key: string) => setExpansion((prev) => ({ ...prev, full: [...prev.full, key] }));

  return (
    <div>
      <input
        className={PANEL_SEARCH_CLASS}
        value={query}
        placeholder={t(ASSIGNEE_PANEL_REUSED_KEY.searchThreads)}
        aria-label={t(ASSIGNEE_PANEL_REUSED_KEY.searchThreads)}
        data-testid={ASSIGNEE_PANEL_TEST_ID.threadSearch}
        onChange={(event) => setQuery(event.target.value)}
      />
      {shown.length === 0 && (
        <p className={PANEL_EMPTY_CLASS}>
          {t(searching ? ASSIGNEE_PANEL_REUSED_KEY.noMatch : ASSIGNEE_PANEL_KEY.noThreads)}
        </p>
      )}
      <div className={PANEL_GROUP_LIST_CLASS}>
        {shown.map((group) => {
          const name = group.name ?? t(ASSIGNEE_PANEL_KEY.unassignedGroup);
          const open = searching || expansion.open.includes(group.key);
          const { rows, rest } = visibleRows(group, expansion.full.includes(group.key), searching);
          const Caret = open ? ChevronDown : ChevronRight;
          return (
            <div key={group.key}>
              <button
                type="button"
                className={PANEL_GROUP_HEAD_CLASS}
                aria-expanded={open}
                data-testid={ASSIGNEE_PANEL_TEST_ID.group}
                disabled={searching}
                onClick={() => toggle(group.key)}
              >
                <Caret aria-hidden="true" size={PANEL_CARET_SIZE} className="shrink-0" />
                <span className={PANEL_GROUP_NAME_CLASS}>{name}</span>
                {group.current && (
                  <span className={PANEL_GROUP_TAG_CLASS}>
                    {t(ASSIGNEE_PANEL_KEY.currentWorkspace)}
                  </span>
                )}
                <span className={PANEL_GROUP_COUNT_CLASS}>{group.rows.length}</span>
              </button>
              {open && (
                <div role="listbox" aria-label={name} className={PANEL_THREAD_LIST_CLASS}>
                  {rows.map((row) => (
                    <button
                      key={row.id}
                      type="button"
                      role="option"
                      aria-selected={row.id === selectedId}
                      className={PANEL_THREAD_ROW_CLASS}
                      onClick={() => onSelect(row.id)}
                    >
                      <span className={PANEL_THREAD_TITLE_CLASS}>{row.title}</span>
                      <time className={PANEL_THREAD_TIME_CLASS}>
                        {issueTimeText(describeCreated(row.updatedAt, now), t)}
                      </time>
                    </button>
                  ))}
                </div>
              )}
              {open && rest > 0 && (
                <button
                  type="button"
                  className={PANEL_MORE_CLASS}
                  data-testid={ASSIGNEE_PANEL_TEST_ID.more}
                  onClick={() => showAll(group.key)}
                >
                  {t(ASSIGNEE_PANEL_KEY.more, { count: rest })}
                </button>
              )}
            </div>
          );
        })}
      </div>
    </div>
  );
}
