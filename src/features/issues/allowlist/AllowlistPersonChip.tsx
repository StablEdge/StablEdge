import { useState, type KeyboardEvent } from "react";
import { X } from "../../../shared/ui/icons";
import { useTranslation } from "react-i18next";
import type { DispatchAllowlistEntry } from "../../../generated/commands";
import { DropdownShell } from "../../../shared/ui/overlay";
import { ISSUE_I18N_NS } from "../constants";
import { remainingTerm } from "./allowlistTerm";
import { AllowlistTermList } from "./AllowlistTermList";
import { remainingTermText } from "./allowlistText";
import { ALLOWLIST_REMAINING } from "./constants";
import {
  ALLOWLIST_AVATAR_CLASS,
  ALLOWLIST_CLOSE_KEY,
  ALLOWLIST_ICON_BUTTON_CLASS,
  ALLOWLIST_ICON_SIZE,
  ALLOWLIST_KEY,
  ALLOWLIST_PERSON_CLASS,
  ALLOWLIST_POPOVER_OFFSET,
  ALLOWLIST_REMAINING_CLASS,
  ALLOWLIST_RENEW_CLASS,
  ALLOWLIST_RENEW_PANEL_CLASS,
  ALLOWLIST_TEST_ID,
} from "./uiConstants";

export interface AllowlistPersonChipProps {
  entry: DispatchAllowlistEntry;
  /** 有加入、续期或移出正在进行：按钮都禁用。 */
  busy: boolean;
  /** 续期：`expiresAt` 为新的到期时刻（毫秒），`null` 表示不限期。 */
  onRenew: (expiresAt: number | null) => void;
  onRemove: () => void;
  /** 当前时间，测试可固定。 */
  now?: number;
}

/**
 * 白名单里的一个人：头像首字、姓名、还剩多久、移出。已到期的多一个「续期」，点开选新期限；
 * 已离开企业的只能移出（续期也不会生效）。
 */
export function AllowlistPersonChip({
  entry,
  busy,
  onRenew,
  onRemove,
  now,
}: AllowlistPersonChipProps) {
  const { t } = useTranslation(ISSUE_I18N_NS);
  const [renewing, setRenewing] = useState(false);
  const term = remainingTerm(entry, now ?? Date.now());
  const name = entry.name.trim() || entry.userUuid;
  const lapsed =
    term.kind === ALLOWLIST_REMAINING.expired || term.kind === ALLOWLIST_REMAINING.gone;
  const renewLabel = t(ALLOWLIST_KEY.renewFor, { name });
  const removeLabel = t(ALLOWLIST_KEY.removeFor, { name });

  const onKeyDown = (event: KeyboardEvent) => {
    if (event.key !== ALLOWLIST_CLOSE_KEY) return;
    event.preventDefault();
    event.stopPropagation();
    setRenewing(false);
  };

  return (
    <span className={ALLOWLIST_PERSON_CLASS} data-testid={ALLOWLIST_TEST_ID.person}>
      <span className={ALLOWLIST_AVATAR_CLASS} aria-hidden>
        {Array.from(name)[0]}
      </span>
      <span className={`min-w-0 truncate ${lapsed ? "text-fg-muted" : ""}`}>{name}</span>
      <span className={ALLOWLIST_REMAINING_CLASS}>{remainingTermText(term, t)}</span>
      {term.kind === ALLOWLIST_REMAINING.expired && (
        <DropdownShell
          open={renewing}
          onOpenChange={setRenewing}
          role="dialog"
          offset={ALLOWLIST_POPOVER_OFFSET}
          className={ALLOWLIST_RENEW_PANEL_CLASS}
          floatingProps={{ onKeyDown, "aria-label": renewLabel }}
          trigger={({ ref, getReferenceProps }) => (
            <button
              {...getReferenceProps({
                onKeyDown: (event: KeyboardEvent) => renewing && onKeyDown(event),
              })}
              ref={ref}
              type="button"
              disabled={busy}
              aria-expanded={renewing}
              aria-label={renewLabel}
              className={ALLOWLIST_RENEW_CLASS}
            >
              {t(ALLOWLIST_KEY.renew)}
            </button>
          )}
        >
          <AllowlistTermList
            now={now}
            onPick={(expiresAt) => {
              setRenewing(false);
              onRenew(expiresAt);
            }}
          />
        </DropdownShell>
      )}
      <button
        type="button"
        className={ALLOWLIST_ICON_BUTTON_CLASS}
        disabled={busy}
        title={removeLabel}
        aria-label={removeLabel}
        onClick={onRemove}
      >
        <X size={ALLOWLIST_ICON_SIZE} aria-hidden />
      </button>
    </span>
  );
}
