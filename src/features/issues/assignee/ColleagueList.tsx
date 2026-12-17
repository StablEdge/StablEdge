/**
 * 「同事」展开区：搜索框 + 同事列表。只在选中「同事」时挂载，挂载期间才拉同事目录 / 走后端搜索
 * （`useColleagueRoster`），未搜索时最多列出前若干人，与旧弹出层同一口径。
 * 当前负责的同事已离开企业时，列表上方写明他已离开（他本人由调用方放进 `excludeUuids`）。
 */
import { useMemo, useState } from "react";
import { useTranslation } from "react-i18next";
import type { ColleaguePick } from "../assigneeValue";
import { useColleagueRoster } from "../colleague/useColleagueRoster";
import { ISSUE_I18N_NS } from "../constants";
import {
  ASSIGNEE_PANEL_KEY,
  ASSIGNEE_PANEL_REUSED_KEY,
  ASSIGNEE_PANEL_TEST_ID,
} from "./panelConstants";
import {
  PANEL_ALERT_CLASS,
  PANEL_EMPTY_CLASS,
  PANEL_GROUP_LIST_CLASS,
  PANEL_LEFT_NOTE_CLASS,
  PANEL_LEFT_TAG_CLASS,
  PANEL_NOTE_CLASS,
  PANEL_ROW_CLASS,
  PANEL_SEARCH_CLASS,
  PANEL_THREAD_TITLE_CLASS,
} from "./panelStyles";
import { colleagueOptionId, colleagueOptions, visibleOptions } from "./pickerOptions";

export interface ColleagueListProps {
  selected: ColleaguePick | null;
  excludeUuids: readonly string[];
  /** 已离开企业的当前负责人；没有时不出这一行。 */
  leftColleague?: ColleaguePick | null;
  onSelect: (colleague: ColleaguePick) => void;
}

export function ColleagueList({
  selected,
  excludeUuids,
  leftColleague = null,
  onSelect,
}: ColleagueListProps) {
  const { t } = useTranslation(ISSUE_I18N_NS);
  const [query, setQuery] = useState("");
  const roster = useColleagueRoster(true, query);
  const candidates = useMemo(
    () => roster.items.filter((item) => item.userUuid && !excludeUuids.includes(item.userUuid)),
    [roster.items, excludeUuids],
  );
  const shownIds = useMemo(
    () =>
      new Set(visibleOptions(colleagueOptions(candidates, roster.remote), query).map((o) => o.id)),
    [candidates, roster.remote, query],
  );
  const shown = candidates.filter((item) => shownIds.has(colleagueOptionId(item.userUuid)));
  const label = t(ASSIGNEE_PANEL_KEY.searchColleagues);

  return (
    <div>
      <input
        className={PANEL_SEARCH_CLASS}
        value={query}
        placeholder={label}
        aria-label={label}
        data-testid={ASSIGNEE_PANEL_TEST_ID.colleagueSearch}
        onChange={(event) => setQuery(event.target.value)}
      />
      {leftColleague && (
        <p className={PANEL_LEFT_NOTE_CLASS}>
          <span className={PANEL_THREAD_TITLE_CLASS}>{leftColleague.display}</span>
          <span className={PANEL_LEFT_TAG_CLASS}>{t(ASSIGNEE_PANEL_REUSED_KEY.colleagueLeft)}</span>
        </p>
      )}
      <p className={PANEL_NOTE_CLASS}>{t(ASSIGNEE_PANEL_REUSED_KEY.colleagueNote)}</p>
      {roster.searchFailed && (
        <p role="alert" className={PANEL_ALERT_CLASS}>
          {t(ASSIGNEE_PANEL_REUSED_KEY.colleagueSearchFailed)}
        </p>
      )}
      {shown.length === 0 ? (
        <p className={PANEL_EMPTY_CLASS}>{t(ASSIGNEE_PANEL_REUSED_KEY.colleagueEmpty)}</p>
      ) : (
        <div
          role="listbox"
          aria-label={t(ASSIGNEE_PANEL_REUSED_KEY.colleague)}
          className={PANEL_GROUP_LIST_CLASS}
        >
          {shown.map((item) => (
            <button
              key={item.userUuid}
              type="button"
              role="option"
              aria-selected={item.userUuid === selected?.userUuid}
              className={PANEL_ROW_CLASS}
              onClick={() => onSelect(item)}
            >
              <span className={PANEL_THREAD_TITLE_CLASS}>{item.display}</span>
            </button>
          ))}
        </div>
      )}
    </div>
  );
}
