import { useState } from "react";
import { useTranslation } from "react-i18next";
import { Trash2 } from "../../shared/ui/icons";
import { formatDate, getLocale } from "../../i18n";
import { InlineAlert } from "../../shared/ui/InlineAlert";
import { LIBRARY_STATUS, TEAM_MICRO_ICON_SIZE } from "./constants";
import { filterRoleExperience, type RoleExperienceState } from "./roleExperience";
import { DeleteConfirm, TabEmpty, TabSearchBar } from "./RoleTabParts";
import { useTeamErrorText } from "./teamErrors";

const DAY_OPTIONS: Intl.DateTimeFormatOptions = { month: "numeric", day: "numeric" };

/** 「经验」页签：只看、搜、删；经验来自验收通过的任务里成员写的心得，派活时自动附上相关的几条。 */
export function RoleExperienceTab({
  roleName,
  experience,
}: {
  roleName: string;
  experience: RoleExperienceState;
}) {
  const { t } = useTranslation("pages");
  const errorText = useTeamErrorText();
  const [query, setQuery] = useState("");
  const [confirmingId, setConfirmingId] = useState<string | null>(null);
  const [deleteError, setDeleteError] = useState<string | null>(null);
  const shown = filterRoleExperience(experience.entries, query);

  const remove = async (experienceId: string) => {
    setDeleteError(null);
    try {
      await experience.remove(experienceId);
      setConfirmingId(null);
    } catch (failure) {
      setDeleteError(errorText(failure));
    }
  };

  if (experience.status === LIBRARY_STATUS.FAILED) {
    return <InlineAlert tone="danger">{errorText(experience.error)}</InlineAlert>;
  }
  if (experience.status === LIBRARY_STATUS.READY && experience.entries.length === 0) {
    return (
      <TabEmpty
        title={t("agentTeam.experience.empty")}
        hint={t("agentTeam.experience.emptyHint")}
      />
    );
  }

  return (
    <div className="space-y-3">
      <p className="rounded-lg bg-surface-hover px-3 py-2 text-caption text-fg-muted">
        {t("agentTeam.experience.hint", { name: roleName })}
      </p>
      <TabSearchBar
        value={query}
        onChange={setQuery}
        label={t("agentTeam.experience.search")}
        count={t("agentTeam.experience.count", {
          count: experience.entries.length,
          max: experience.maxEntries,
        })}
      />
      {deleteError && <InlineAlert tone="danger">{deleteError}</InlineAlert>}
      {query && shown.length === 0 && (
        <p className="py-6 text-center text-caption text-fg-subtle">
          {t("agentTeam.experience.noMatch")}
        </p>
      )}
      <ul className="space-y-2">
        {shown.map((entry) => (
          <li
            key={entry.id}
            className="relative rounded-xl border border-line px-3 py-2.5 hover:bg-surface-hover"
          >
            <p className="pr-6 text-body font-medium text-fg">{entry.title}</p>
            {entry.body && (
              <p className="mt-0.5 whitespace-pre-wrap text-body text-fg-secondary">{entry.body}</p>
            )}
            <p className="mt-1.5 flex flex-wrap items-center gap-1.5 text-micro text-fg-subtle">
              {entry.keywords.map((keyword) => (
                <span key={keyword} className="rounded-full bg-brand-500/10 px-2 text-brand-500">
                  {keyword}
                </span>
              ))}
              <span className="text-success">
                {t("agentTeam.experience.verified", { count: entry.verified })}
              </span>
              <span>
                {entry.hits > 0
                  ? t("agentTeam.experience.used", { count: entry.hits })
                  : t("agentTeam.experience.unused")}
              </span>
              {entry.lastUsedAt !== null && (
                <span>
                  {t("agentTeam.experience.lastUsed", {
                    date: formatDate(new Date(entry.lastUsedAt), getLocale(), DAY_OPTIONS),
                  })}
                </span>
              )}
            </p>
            <button
              type="button"
              onClick={() => setConfirmingId(entry.id)}
              aria-label={t("agentTeam.experience.delete")}
              title={t("agentTeam.experience.delete")}
              className="absolute right-2 top-2 rounded-md p-1 text-fg-subtle hover:bg-surface-active hover:text-danger"
            >
              <Trash2 size={TEAM_MICRO_ICON_SIZE} />
            </button>
            {confirmingId === entry.id && (
              <DeleteConfirm
                text={t("agentTeam.experience.confirm")}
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
