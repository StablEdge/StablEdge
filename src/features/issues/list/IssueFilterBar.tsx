/**
 * 待办页顶部的搜索与筛选（v3 第二节：「搜索任务」+「筛选」）。搜索平时只是放大镜，点开才展开横条；
 * 匹配标题、来源、负责人；
 * 「筛选」弹出层里按来源 / 状态组 / 负责人单选，任一项生效时出现「清空」和匹配件数。
 * 「已结束」页签里换成结论 / 方向 / 对方 / 来源（待办历史 F1，`HistoryFilterSections`）。
 * 只管筛选状态，过滤本身在 `issueFilter`（纯函数），由 `useIssueListPage` 在分组前套上。
 */
import { ListFilter } from "../../../shared/ui/icons";
import { useState } from "react";
import { useTranslation } from "react-i18next";
import { PageCount, PageFilterChips, type PageOption } from "../../../shared/ui/PageHeader";
import { PageSearchToggle } from "../../../shared/ui/PageSearchToggle";
import { DropdownShell } from "../../../shared/ui/overlay/DropdownShell";
import { ISSUE_I18N_NS } from "../constants";
import {
  ISSUE_LIST_GROUPS,
  ISSUE_LIST_I18N_PREFIX,
  VIEW_GROUPS,
  type IssueListView,
} from "./constants";
import {
  ASSIGNEE_FILTER_KEYS,
  FILTER_ALL,
  FILTER_BUTTON_ACTIVE_CLASS,
  FILTER_BUTTON_CLASS,
  FILTER_CLEAR_CLASS,
  FILTER_ICON_SIZE,
  FILTER_PANEL_CLASS,
  FILTER_POPOVER_OFFSET,
  FILTER_SECTION_TITLE_CLASS,
  ISSUE_FILTER_QUERY_MAX_CHARS,
  SOURCE_TAG_KEYS,
  type FilterAll,
} from "./filterConstants";
import type { PeerCount } from "./historyFacets";
import { HistoryFilterSections } from "./HistoryFilterSections";
import { EMPTY_ISSUE_FILTER, isFilterActive, type IssueFilterState } from "./issueFilter";

const P = ISSUE_LIST_I18N_PREFIX;

export interface IssueFilterBarProps {
  value: IssueFilterState;
  onChange: (next: IssueFilterState) => void;
  /** 当前视图：状态筛选只列这一视图里有的组。 */
  view: IssueListView;
  /** 筛选后还剩几行（生效时显示）。 */
  matched: number;
  /** 「已结束」里出现过的对方和条数（对方那一段）。 */
  peers?: readonly PeerCount[];
}

/**
 * 有几项结构化筛选在生效（按钮上的数字；关键词不算）。传进来的是按视图收拢过的状态，
 * 用不上的维度已经是「全部」，直接全数即可。
 */
function activeFacetCount(value: IssueFilterState): number {
  const chosen = [
    value.source,
    value.group,
    value.assignee,
    value.outcome,
    value.direction,
    value.due,
  ].filter((facet) => facet !== FILTER_ALL).length;
  return chosen + (value.peer === null ? 0 : 1);
}

const NO_PEERS: readonly PeerCount[] = [];

export function IssueFilterBar({
  value,
  onChange,
  view,
  matched,
  peers = NO_PEERS,
}: IssueFilterBarProps) {
  const { t } = useTranslation(ISSUE_I18N_NS);
  const [open, setOpen] = useState(false);
  const facets = activeFacetCount(value);
  const active = isFilterActive(value);
  const all: PageOption<FilterAll> = { id: FILTER_ALL, label: t(`${P}.filter.all`) };
  const groups = ISSUE_LIST_GROUPS.filter((key) => VIEW_GROUPS[view].includes(key));
  const set = (patch: Partial<IssueFilterState>) => onChange({ ...value, ...patch });
  const ended = view === "done";

  return (
    <div className="flex min-w-0 flex-1 items-center gap-2" data-testid="issue-filter-bar">
      <PageSearchToggle
        value={value.query}
        maxLength={ISSUE_FILTER_QUERY_MAX_CHARS}
        label={t(`${P}.filter.search`)}
        closeLabel={t(`${P}.filter.searchClose`)}
        onChange={(query) => set({ query })}
      />
      <DropdownShell
        open={open}
        onOpenChange={setOpen}
        role="dialog"
        offset={FILTER_POPOVER_OFFSET}
        className={FILTER_PANEL_CLASS}
        floatingProps={{ "aria-label": t(`${P}.filter.open`) }}
        trigger={({ ref, getReferenceProps }) => (
          <button
            {...getReferenceProps()}
            ref={ref}
            type="button"
            aria-expanded={open}
            data-testid="issue-filter-button"
            className={`${FILTER_BUTTON_CLASS} ${facets > 0 ? FILTER_BUTTON_ACTIVE_CLASS : ""}`}
          >
            <ListFilter size={FILTER_ICON_SIZE} aria-hidden />
            {facets > 0 ? t(`${P}.filter.openCount`, { count: facets }) : t(`${P}.filter.open`)}
          </button>
        )}
      >
        {ended && <HistoryFilterSections value={value} set={set} all={all} peers={peers} />}
        <section>
          <h4 className={FILTER_SECTION_TITLE_CLASS}>{t(`${P}.filter.source`)}</h4>
          <PageFilterChips
            label={t(`${P}.filter.source`)}
            variant="panel"
            items={[all, ...SOURCE_TAG_KEYS.map((id) => ({ id, label: t(`${P}.source.${id}`) }))]}
            value={value.source}
            onChange={(source) => set({ source })}
          />
        </section>
        {!ended && (
          <>
            <section>
              <h4 className={FILTER_SECTION_TITLE_CLASS}>{t(`${P}.filter.group`)}</h4>
              <PageFilterChips
                label={t(`${P}.filter.group`)}
                variant="panel"
                items={[all, ...groups.map((id) => ({ id, label: t(`${P}.group.${id}`) }))]}
                value={value.group}
                onChange={(group) => set({ group })}
              />
            </section>
            <section>
              <h4 className={FILTER_SECTION_TITLE_CLASS}>{t(`${P}.filter.assignee.title`)}</h4>
              <PageFilterChips
                label={t(`${P}.filter.assignee.title`)}
                variant="panel"
                items={[
                  all,
                  ...ASSIGNEE_FILTER_KEYS.map((id) => ({
                    id,
                    label: t(`${P}.filter.assignee.${id}`),
                  })),
                ]}
                value={value.assignee}
                onChange={(assignee) => set({ assignee })}
              />
            </section>
          </>
        )}
      </DropdownShell>
      {active && (
        <>
          <button
            type="button"
            className={FILTER_CLEAR_CLASS}
            onClick={() => onChange(EMPTY_ISSUE_FILTER)}
          >
            {t(`${P}.filter.clear`)}
          </button>
          <PageCount>
            <span data-testid="issue-filter-matched">
              {matched > 0
                ? t(`${P}.filter.matched`, { count: matched })
                : t(`${P}.filter.noMatch`)}
            </span>
          </PageCount>
        </>
      )}
    </div>
  );
}
