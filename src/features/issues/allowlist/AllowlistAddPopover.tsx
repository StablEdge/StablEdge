import { useEffect, useMemo, useRef, useState, type KeyboardEvent } from "react";
import { ArrowLeft, Plus } from "../../../shared/ui/icons";
import { useTranslation } from "react-i18next";
import { DropdownShell } from "../../../shared/ui/overlay";
import {
  PICKER_ALERT_CLASS,
  PICKER_EMPTY_CLASS,
  PICKER_OPTION_CLASS,
  PICKER_PANEL_CLASS,
  PICKER_SEARCH_CLASS,
} from "../assignee/constants";
import type { ColleaguePick } from "../assigneeValue";
import { useColleagueRoster } from "../colleague/useColleagueRoster";
import { ISSUE_I18N_NS } from "../constants";
import { allowlistCandidates } from "./allowlistTerm";
import { AllowlistTermList } from "./AllowlistTermList";
import {
  ALLOWLIST_ADD_CLASS,
  ALLOWLIST_CLOSE_KEY,
  ALLOWLIST_ICON_BUTTON_CLASS,
  ALLOWLIST_ICON_SIZE,
  ALLOWLIST_KEY,
  ALLOWLIST_PANEL_TITLE_CLASS,
  ALLOWLIST_POPOVER_OFFSET,
  ALLOWLIST_TEST_ID,
} from "./uiConstants";

export interface AllowlistAddPopoverProps {
  /** 已在名单里的人（归一后的标识，含已到期、已离开企业的）：不再列出。 */
  listed: ReadonlySet<string>;
  disabled?: boolean;
  /** 选好人和期限：`expiresAt` 为到期时刻（毫秒），`null` 表示不限期。 */
  onAdd: (colleague: ColleaguePick, expiresAt: number | null) => void;
  /** 当前时间，测试可固定。 */
  now?: number;
}

const CANDIDATE_CLASS = `${PICKER_OPTION_CLASS} w-full text-left hover:bg-surface-hover hover:text-fg`;

/**
 * 设置页白名单的「添加同事」：先搜索选人，再选期限，选完期限就加入。同事来自负责人弹出层用的
 * 那份名册（第一页 + 按关键词走后端搜索）。Esc 只关面板，不连带关外层弹窗。
 */
export function AllowlistAddPopover({
  listed,
  disabled = false,
  onAdd,
  now,
}: AllowlistAddPopoverProps) {
  const { t } = useTranslation(ISSUE_I18N_NS);
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState("");
  const [picked, setPicked] = useState<ColleaguePick | null>(null);
  const searchRef = useRef<HTMLInputElement>(null);
  const roster = useColleagueRoster(open, query);
  const candidates = useMemo(
    () => allowlistCandidates(roster.items, listed, query, roster.remote),
    [roster.items, roster.remote, listed, query],
  );
  const label = t(ALLOWLIST_KEY.add);
  const searchLabel = t(ALLOWLIST_KEY.search);

  const changeOpen = (next: boolean) => {
    setOpen(next);
    if (!next) return;
    setQuery("");
    setPicked(null);
  };

  useEffect(() => {
    if (open && !picked) searchRef.current?.focus();
  }, [open, picked]);

  const onKeyDown = (event: KeyboardEvent) => {
    if (event.key !== ALLOWLIST_CLOSE_KEY) return;
    event.preventDefault();
    event.stopPropagation();
    setOpen(false);
  };

  return (
    <DropdownShell
      open={open}
      onOpenChange={changeOpen}
      role="dialog"
      offset={ALLOWLIST_POPOVER_OFFSET}
      className={PICKER_PANEL_CLASS}
      floatingProps={{ onKeyDown, "aria-label": label }}
      trigger={({ ref, getReferenceProps }) => (
        <button
          {...getReferenceProps({ onKeyDown: (event: KeyboardEvent) => open && onKeyDown(event) })}
          ref={ref}
          type="button"
          disabled={disabled}
          aria-expanded={open}
          data-testid={ALLOWLIST_TEST_ID.add}
          className={ALLOWLIST_ADD_CLASS}
        >
          <Plus size={ALLOWLIST_ICON_SIZE} aria-hidden />
          <span>{label}</span>
        </button>
      )}
    >
      {picked ? (
        <>
          <div className={ALLOWLIST_PANEL_TITLE_CLASS}>
            <button
              type="button"
              className={ALLOWLIST_ICON_BUTTON_CLASS}
              aria-label={t(ALLOWLIST_KEY.back)}
              onClick={() => setPicked(null)}
            >
              <ArrowLeft size={ALLOWLIST_ICON_SIZE} aria-hidden />
            </button>
            <span className="min-w-0 truncate">
              {t(ALLOWLIST_KEY.pickTerm, { name: picked.display })}
            </span>
          </div>
          <AllowlistTermList
            now={now}
            onPick={(expiresAt) => {
              onAdd(picked, expiresAt);
              setOpen(false);
            }}
          />
        </>
      ) : (
        <>
          <input
            ref={searchRef}
            className={PICKER_SEARCH_CLASS}
            value={query}
            placeholder={searchLabel}
            aria-label={searchLabel}
            onChange={(event) => setQuery(event.target.value)}
          />
          {roster.searchFailed && (
            <p role="alert" className={PICKER_ALERT_CLASS}>
              {t(ALLOWLIST_KEY.searchFailed)}
            </p>
          )}
          {candidates.length === 0 && (
            <p className={PICKER_EMPTY_CLASS}>{t(ALLOWLIST_KEY.noCandidate)}</p>
          )}
          {candidates.map((colleague) => (
            <button
              key={colleague.userUuid}
              type="button"
              className={CANDIDATE_CLASS}
              data-testid={ALLOWLIST_TEST_ID.candidate}
              onClick={() => setPicked(colleague)}
            >
              <span className="min-w-0 truncate">{colleague.display}</span>
            </button>
          ))}
        </>
      )}
    </DropdownShell>
  );
}
