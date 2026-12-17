import { useState } from "react";
import { useTranslation } from "react-i18next";
import { Trash2 } from "../../shared/ui/icons";
import { formatDate, getLocale } from "../../i18n";
import { InlineAlert } from "../../shared/ui/InlineAlert";
import { LIBRARY_STATUS, TEAM_MICRO_ICON_SIZE } from "./constants";
import { filterRoleMemory, type RoleMemoryState } from "./roleMemory";
import { DeleteConfirm, TabEmpty, TabSearchBar } from "./RoleTabParts";
import { useTeamErrorText } from "./teamErrors";

const DAY_OPTIONS: Intl.DateTimeFormatOptions = { month: "numeric", day: "numeric" };

/** 「记忆」页签：只看、搜、删；记忆由角色在工作中自己写入，跟着角色在所有办公室通用。 */
export function RoleMemoryTab({ roleName, memory }: { roleName: string; memory: RoleMemoryState }) {
  const { t } = useTranslation("pages");
  const errorText = useTeamErrorText();
  const [query, setQuery] = useState("");
  const [confirmingId, setConfirmingId] = useState<string | null>(null);
  const [deleteError, setDeleteError] = useState<string | null>(null);
  const shown = filterRoleMemory(memory.entries, query);

  const remove = async (memoryId: string) => {
    setDeleteError(null);
    try {
      await memory.remove(memoryId);
      setConfirmingId(null);
    } catch (failure) {
      setDeleteError(errorText(failure));
    }
  };

  if (memory.status === LIBRARY_STATUS.FAILED) {
    return <InlineAlert tone="danger">{errorText(memory.error)}</InlineAlert>;
  }
  if (memory.status === LIBRARY_STATUS.READY && memory.entries.length === 0) {
    return <TabEmpty title={t("agentTeam.memory.empty")} hint={t("agentTeam.memory.emptyHint")} />;
  }

  return (
    <div className="space-y-3">
      <p className="rounded-lg bg-surface-hover px-3 py-2 text-caption text-fg-muted">
        {t("agentTeam.memory.hint", { name: roleName })}
      </p>
      <TabSearchBar
        value={query}
        onChange={setQuery}
        label={t("agentTeam.memory.search")}
        count={t("agentTeam.memory.count", {
          count: memory.entries.length,
          max: memory.maxEntries,
        })}
      />
      {deleteError && <InlineAlert tone="danger">{deleteError}</InlineAlert>}
      {query && shown.length === 0 && (
        <p className="py-6 text-center text-caption text-fg-subtle">
          {t("agentTeam.memory.noMatch")}
        </p>
      )}
      <ul className="space-y-2">
        {shown.map((entry) => (
          <li
            key={entry.id}
            className="relative rounded-xl border border-line px-3 py-2.5 hover:bg-surface-hover"
          >
            <p className="whitespace-pre-wrap pr-6 text-body text-fg-secondary">{entry.text}</p>
            <p className="mt-1.5 flex flex-wrap items-center gap-1.5 text-micro text-fg-subtle">
              {entry.tags.map((tag) => (
                <span key={tag} className="rounded-full bg-brand-500/10 px-2 text-brand-500">
                  {tag}
                </span>
              ))}
              <span>{formatDate(new Date(entry.createdAt), getLocale(), DAY_OPTIONS)}</span>
              {entry.revision > 1 && (
                <span>{t("agentTeam.memory.edited", { count: entry.revision - 1 })}</span>
              )}
            </p>
            <button
              type="button"
              onClick={() => setConfirmingId(entry.id)}
              aria-label={t("agentTeam.memory.delete")}
              title={t("agentTeam.memory.delete")}
              className="absolute right-2 top-2 rounded-md p-1 text-fg-subtle hover:bg-surface-active hover:text-danger"
            >
              <Trash2 size={TEAM_MICRO_ICON_SIZE} />
            </button>
            {confirmingId === entry.id && (
              <DeleteConfirm
                text={t("agentTeam.memory.confirm")}
                onCancel={() => setConfirmingId(null)}
                onConfirm={() => void remove(entry.id)}
              />
            )}
          </li>
        ))}
      </ul>
    </div>
  );
}
