/**
 * 「已结束」页签的筛选弹层（待办历史 F1，界面稿 2 ①～③）：结论、方向、对方三段，替换掉状态组与负责人
 *（已结束的任务只有一组，负责人也没意义）。来源那段仍由 `IssueFilterBar` 画在后面。
 * 结论和列表顶上的 chips 是同一个状态；对方列出「已结束」里出现过的人和条数，可以搜。
 */
import { useState } from "react";
import { useTranslation } from "react-i18next";
import { PageFilterChips, type PageOption } from "../../../shared/ui/PageHeader";
import { ISSUE_I18N_NS } from "../constants";
import { FILTER_SECTION_TITLE_CLASS, type FilterAll } from "./filterConstants";
import {
  DIRECTION_FILTER_KEYS,
  HISTORY_FACET_KEY,
  HISTORY_FACET_TEST_ID,
  OUTCOME_FILTER_KEYS,
  PEER_COUNT_CLASS,
  PEER_EMPTY_CLASS,
  PEER_LIST_CLASS,
  PEER_ROW_ACTIVE_CLASS,
  PEER_ROW_CLASS,
  PEER_SEARCH_CLASS,
  RECORD_FILTER_KEYS,
  UNKNOWN_PEER,
  type DirectionFilterKey,
  type OutcomeFilterKey,
  type RecordFilterKey,
} from "./historyFacetConstants";
import type { PeerCount } from "./historyFacets";
import type { IssueFilterState } from "./issueFilter";

export interface HistoryFilterSectionsProps {
  value: IssueFilterState;
  set: (patch: Partial<IssueFilterState>) => void;
  /** 「全部」选项（已翻译）。 */
  all: PageOption<FilterAll>;
  peers: readonly PeerCount[];
}

function PeerSection({
  value,
  set,
  peers,
}: Pick<HistoryFilterSectionsProps, "value" | "set" | "peers">) {
  const { t } = useTranslation(ISSUE_I18N_NS);
  const [query, setQuery] = useState("");
  const needle = query.trim().toLocaleLowerCase();
  const nameOf = (name: string) =>
    name === UNKNOWN_PEER ? t(HISTORY_FACET_KEY.peerUnknown) : name;
  const shown = peers.filter((peer) => nameOf(peer.name).toLocaleLowerCase().includes(needle));
  return (
    <section>
      <h4 className={FILTER_SECTION_TITLE_CLASS}>{t(HISTORY_FACET_KEY.peerTitle)}</h4>
      <input
        type="search"
        value={query}
        onChange={(event) => setQuery(event.target.value)}
        placeholder={t(HISTORY_FACET_KEY.peerSearch)}
        aria-label={t(HISTORY_FACET_KEY.peerSearch)}
        className={PEER_SEARCH_CLASS}
      />
      <div role="group" data-testid={HISTORY_FACET_TEST_ID.peerList} className={PEER_LIST_CLASS}>
        {shown.length === 0 && <p className={PEER_EMPTY_CLASS}>{t(HISTORY_FACET_KEY.peerEmpty)}</p>}
        {shown.map((peer) => {
          const active = value.peer === peer.name;
          return (
            <button
              key={peer.name}
              type="button"
              aria-pressed={active}
              onClick={() => set({ peer: active ? null : peer.name })}
              className={`${PEER_ROW_CLASS} ${active ? PEER_ROW_ACTIVE_CLASS : ""}`}
            >
              <span className="min-w-0 truncate">{nameOf(peer.name)}</span>
              <span className={PEER_COUNT_CLASS}>{peer.count}</span>
            </button>
          );
        })}
      </div>
    </section>
  );
}

export function HistoryFilterSections({ value, set, all, peers }: HistoryFilterSectionsProps) {
  const { t } = useTranslation(ISSUE_I18N_NS);
  return (
    <>
      <section>
        <h4 className={FILTER_SECTION_TITLE_CLASS}>{t(HISTORY_FACET_KEY.outcomeTitle)}</h4>
        <PageFilterChips<OutcomeFilterKey | RecordFilterKey | FilterAll>
          label={t(HISTORY_FACET_KEY.outcomeTitle)}
          variant="panel"
          items={[
            all,
            ...OUTCOME_FILTER_KEYS.map((id) => ({ id, label: t(HISTORY_FACET_KEY.outcome(id)) })),
            ...RECORD_FILTER_KEYS.map((id) => ({ id, label: t(HISTORY_FACET_KEY.record(id)) })),
          ]}
          value={value.outcome}
          onChange={(outcome) => set({ outcome })}
        />
      </section>
      <section>
        <h4 className={FILTER_SECTION_TITLE_CLASS}>{t(HISTORY_FACET_KEY.directionTitle)}</h4>
        <PageFilterChips<DirectionFilterKey | FilterAll>
          label={t(HISTORY_FACET_KEY.directionTitle)}
          variant="panel"
          items={[
            all,
            ...DIRECTION_FILTER_KEYS.map((id) => ({
              id,
              label: t(HISTORY_FACET_KEY.direction(id)),
            })),
          ]}
          value={value.direction}
          onChange={(direction) => set({ direction })}
        />
      </section>
      <PeerSection value={value} set={set} peers={peers} />
    </>
  );
}
