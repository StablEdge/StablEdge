import { useMemo, useState } from "react";
import { useTranslation } from "react-i18next";
import { Check } from "../../shared/ui/icons";
import { InlineAlert } from "../../shared/ui/InlineAlert";
import {
  ROLE_CAPABILITY,
  TEAM_MICRO_ICON_SIZE,
  TEAM_PRIMARY_BUTTON_CLASS,
  TEAM_SECONDARY_BUTTON_CLASS,
} from "./constants";
import { RoleAvatar } from "./RoleAvatar";
import { TeamDialog } from "./TeamDialog";
import { useTeamErrorText } from "./teamErrors";
import { useTeamLibraryStore } from "./teamLibraryStore";
import { addPresetTeams } from "./teamLibraryPersistence";
import { PRESET_TEAMS, presetAppearance, presetRoles, type PresetTeam } from "./teamPresets";

/** 勾选要加的预设团队；库里已有同名团队的置灰，标「已添加」。 */
export function TeamPresetDialog({ onClose }: { onClose: () => void }) {
  const { t } = useTranslation("pages");
  const errorText = useTeamErrorText();
  const teams = useTeamLibraryStore((state) => state.teams);
  const teamNames = useMemo(() => new Set(teams.map((team) => team.name)), [teams]);
  const available = PRESET_TEAMS.filter((preset) => !teamNames.has(preset.name));
  const [picked, setPicked] = useState<Set<string>>(
    () => new Set(available.map((preset) => preset.id)),
  );
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const chosen = available.filter((preset) => picked.has(preset.id));
  const roleCount = chosen.reduce((sum, preset) => sum + presetRoles(preset).length, 0);

  const toggle = (id: string) =>
    setPicked((current) => {
      const next = new Set(current);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });

  const add = async () => {
    setPending(true);
    setError(null);
    try {
      await addPresetTeams(chosen);
      onClose();
    } catch (failure) {
      setError(errorText(failure));
      setPending(false);
    }
  };

  return (
    <TeamDialog
      title={t("agentTeam.presets.title")}
      subtitle={t("agentTeam.presets.subtitle")}
      closeLabel={t("agentTeam.common.close")}
      onClose={onClose}
      footer={
        <>
          <span className="text-caption text-fg-muted">
            {t("agentTeam.presets.summary", { teams: chosen.length, roles: roleCount })}
          </span>
          <span className="flex gap-2">
            <button type="button" onClick={onClose} className={TEAM_SECONDARY_BUTTON_CLASS}>
              {t("agentTeam.common.cancel")}
            </button>
            <button
              type="button"
              disabled={pending || chosen.length === 0}
              onClick={() => void add()}
              className={TEAM_PRIMARY_BUTTON_CLASS}
            >
              {t("agentTeam.presets.add")}
            </button>
          </span>
        </>
      }
    >
      <div className="space-y-2.5">
        {PRESET_TEAMS.map((preset) => (
          <PresetOption
            key={preset.id}
            preset={preset}
            added={teamNames.has(preset.name)}
            checked={picked.has(preset.id)}
            onToggle={() => toggle(preset.id)}
          />
        ))}
        <p className="rounded-lg bg-surface-hover px-3 py-2 text-caption text-fg-muted">
          {t("agentTeam.presets.modelNote")}
        </p>
        {error && <InlineAlert tone="danger">{error}</InlineAlert>}
      </div>
    </TeamDialog>
  );
}

function PresetOption({
  preset,
  added,
  checked,
  onToggle,
}: {
  preset: PresetTeam;
  added: boolean;
  checked: boolean;
  onToggle: () => void;
}) {
  const { t } = useTranslation("pages");
  const on = checked && !added;
  return (
    <button
      type="button"
      role="checkbox"
      aria-checked={on}
      disabled={added}
      onClick={onToggle}
      className={`flex w-full gap-3 rounded-xl border px-3.5 py-3 text-left transition-colors disabled:cursor-not-allowed disabled:opacity-50 ${
        on ? "border-brand-500 bg-brand-500/5" : "border-line hover:bg-surface-hover"
      }`}
    >
      <span
        className={`mt-0.5 flex h-4 w-4 shrink-0 items-center justify-center rounded border ${
          on || added ? "border-brand-500 bg-brand-500 text-on-accent" : "border-line-strong"
        }`}
      >
        {(on || added) && <Check size={TEAM_MICRO_ICON_SIZE} />}
      </span>
      <span className="min-w-0 flex-1">
        <span className="flex items-center gap-2 text-body font-semibold text-fg">
          {preset.name}
          {added && (
            <span className="rounded bg-surface-hover px-1.5 text-micro font-normal text-fg-muted">
              {t("agentTeam.presets.added")}
            </span>
          )}
        </span>
        <span className="mt-0.5 block text-caption text-fg-secondary">{preset.description}</span>
        <span className="mt-2 flex flex-wrap gap-1.5">
          {presetRoles(preset).map((role) => (
            <span
              key={role.key}
              className="inline-flex items-center gap-1 rounded-full border border-line bg-surface py-0.5 pl-0.5 pr-2 text-caption text-fg"
            >
              <RoleAvatar
                roleId={role.key}
                name={role.name}
                size="xs"
                appearance={presetAppearance(role)}
              />
              {role.name}
              {role === preset.lead && (
                <span className="rounded bg-brand-soft px-1 text-micro text-brand">
                  {t("agentTeam.org.lead")}
                </span>
              )}
              {role.capability === ROLE_CAPABILITY.OPERABLE && (
                <span className="text-micro text-warning">
                  {t(`agentTeam.capability.${role.capability}`)}
                </span>
              )}
            </span>
          ))}
        </span>
      </span>
    </button>
  );
}
