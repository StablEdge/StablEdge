import { useEffect, useMemo, useState } from "react";
import { useTranslation } from "react-i18next";
import { Clock, Pin, TrendingUp } from "../../shared/ui/icons";
import { useBrowserHistoryStore } from "../../stores/browserHistoryStore";
import { activeProfileBoostDomains, useTapDataStore } from "../../stores/tapDataStore";
import { buildAddressSuggestions } from "./addressSuggestions";
import { localizePinnedSites } from "./pinnedSiteDisplay";
import { DropdownShell } from "../../shared/ui/overlay";
import { CHAT_DROPDOWN_PANEL } from "../Chat/dropdownStyles";

const SUGGESTION_LIMIT = 8;

export function AddressSuggestionList({
  query,
  open,
  onPick,
  onOpenChange,
}: {
  query: string;
  open: boolean;
  onPick: (url: string) => void;
  onOpenChange?: (open: boolean) => void;
}) {
  const { t } = useTranslation("editor");
  const entries = useBrowserHistoryStore((s) => s.entries);
  const stats = useBrowserHistoryStore((s) => s.stats);
  const load = useBrowserHistoryStore((s) => s.load);
  const recordTyped = useBrowserHistoryStore((s) => s.recordTyped);
  const activeProfileId = useTapDataStore((s) => s.activeProfileId);
  const getActiveProfile = useTapDataStore((s) => s.getActiveProfile);
  const [dismissed, setDismissed] = useState(false);

  useEffect(() => {
    void load();
  }, [load]);

  useEffect(() => {
    if (!open) {
      setDismissed(false);
      return undefined;
    }
    onOpenChange?.(true);
    return () => onOpenChange?.(false);
  }, [onOpenChange, open]);

  const profile = getActiveProfile();
  const suggestions = useMemo(
    () =>
      buildAddressSuggestions({
        query: query.trim(),
        pinnedSites: localizePinnedSites(profile.pinnedSites, t),
        stats,
        entries,
        boostDomains: activeProfileBoostDomains(activeProfileId),
        limit: SUGGESTION_LIMIT,
      }),
    [activeProfileId, entries, profile.pinnedSites, query, stats, t],
  );

  const overlayOpen = open && !dismissed && suggestions.length > 0;

  return (
    <DropdownShell
      open={overlayOpen}
      onOpenChange={(nextOpen) => {
        if (!nextOpen) {
          setDismissed(true);
          onOpenChange?.(false);
        }
      }}
      placement="bottom-start"
      offset={4}
      matchTriggerWidth
      className={`z-[10002] max-h-[min(26rem,var(--overlay-available-height))] overflow-y-auto ${CHAT_DROPDOWN_PANEL}`}
      trigger={({ ref }) => (
        <span
          ref={ref}
          aria-hidden
          className="pointer-events-none absolute inset-x-0 bottom-0 h-0"
        />
      )}
      floatingProps={{
        "data-browser-address-suggestions": "true",
        onMouseDown: (event) => event.preventDefault(),
      }}
    >
      {suggestions.map((item) => (
        <button
          key={item.siteKey}
          type="button"
          onClick={() => {
            recordTyped(item.url, item.title);
            onPick(item.url);
          }}
          title={item.url}
          className="flex w-full items-center gap-3 px-3 py-2.5 text-left transition-colors hover:bg-surface-hover"
        >
          {item.source === "pinned" ? (
            <Pin size={14} className="shrink-0 text-brand-500" />
          ) : item.source === "stats" ? (
            <TrendingUp size={14} className="shrink-0 text-brand-500" />
          ) : (
            <Clock size={14} className="shrink-0 text-fg-muted" />
          )}
          <span className="min-w-0 flex-1">
            <span className="block truncate text-body font-medium text-fg">{item.title}</span>
            <span className="block truncate text-micro text-fg-muted">{item.url}</span>
          </span>
          {item.visitCount ? (
            <span className="shrink-0 rounded-full bg-surface-elevated px-2 py-0.5 text-micro text-fg-muted">
              {item.visitCount}
            </span>
          ) : null}
        </button>
      ))}
    </DropdownShell>
  );
}
