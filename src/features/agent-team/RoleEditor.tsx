import { useState } from "react";
import { useTranslation } from "react-i18next";
import { Lock, Trash2 } from "../../shared/ui/icons";
import { FIELD_SELECT_CLASS, FIELD_TEXT_INPUT_CLASS } from "../../shared/ui/fieldControlStyles";
import { InlineAlert } from "../../shared/ui/InlineAlert";
import { AppearanceDesigner } from "./AppearanceDesigner";
import {
  LIBRARY_STATUS,
  ROLE_CAPABILITY,
  TEAM_ICON_SIZE,
  TEAM_MICRO_ICON_SIZE,
  TEAM_PRIMARY_BUTTON_CLASS,
  TEAM_SECONDARY_BUTTON_CLASS,
} from "./constants";
import { RoleAvatar } from "./RoleAvatar";
import { useRoleExperience } from "./roleExperience";
import { RoleExperienceTab } from "./RoleExperienceTab";
import { useRoleKnowledge } from "./roleKnowledge";
import { RoleKnowledgeTab } from "./RoleKnowledgeTab";
import { useRoleMemory } from "./roleMemory";
import { RoleMemoryTab } from "./RoleMemoryTab";
import { RoleToolPicker } from "./RoleToolPicker";
import { TeamDialog } from "./TeamDialog";
import { Field } from "./TeamForm";
import { useTeamErrorText } from "./teamErrors";
import { deleteTeamRole, saveTeamRole } from "./teamLibraryPersistence";
import { capabilityTools, useTeamLibraryStore } from "./teamLibraryStore";
import { useTeamModelOptions } from "./teamModels";
import { TransferExportButton } from "./TeamTransferControls";
import { buildRoleExport } from "./teamTransferFormat";
import type { RoleCapability, TeamRole } from "./types";

const CAPABILITIES: RoleCapability[] = [ROLE_CAPABILITY.READONLY, ROLE_CAPABILITY.OPERABLE];
const FOLLOW_MODEL = "";
const EDITOR_TAB = {
  SETTINGS: "settings",
  MEMORY: "memory",
  EXPERIENCE: "experience",
  KNOWLEDGE: "knowledge",
} as const;
type EditorTab = (typeof EDITOR_TAB)[keyof typeof EDITOR_TAB];
const EDITOR_TABS = Object.values(EDITOR_TAB);

/** 角色编辑栏：上半部分可改，下半部分是由能力档位决定、不能改的几层。 */
export function RoleEditorDialog({
  role,
  isNew,
  onClose,
}: {
  role: TeamRole;
  isNew: boolean;
  onClose: () => void;
}) {
  const { t } = useTranslation("pages");
  const policy = useTeamLibraryStore((state) => state.policy);
  const models = useTeamModelOptions();
  const errorText = useTeamErrorText();
  const [draft, setDraft] = useState(role);
  const [blockers, setBlockers] = useState<string[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [tab, setTab] = useState<EditorTab>(EDITOR_TAB.SETTINGS);
  const memory = useRoleMemory(isNew ? null : role.id);
  const experience = useRoleExperience(isNew ? null : role.id);
  const knowledge = useRoleKnowledge(isNew ? null : role.id);
  const counts: Partial<Record<EditorTab, number | null>> = {
    [EDITOR_TAB.MEMORY]: memory.status === LIBRARY_STATUS.READY ? memory.entries.length : null,
    [EDITOR_TAB.EXPERIENCE]:
      experience.status === LIBRARY_STATUS.READY ? experience.entries.length : null,
    [EDITOR_TAB.KNOWLEDGE]: knowledge.listing ? knowledge.listing.files.length : null,
  };
  const patch = (next: Partial<TeamRole>) => setDraft((current) => ({ ...current, ...next }));
  const unlisted = draft.model && !models.some((model) => model.key === draft.model);

  const changeCapability = (capability: RoleCapability) => {
    const allowed = capabilityTools(policy, capability);
    patch({ capability, tools: draft.tools.filter((tool) => allowed.includes(tool)) });
  };
  const run = async (action: () => Promise<boolean>) => {
    setBusy(true);
    setError(null);
    try {
      if (await action()) onClose();
    } catch (failure) {
      setError(errorText(failure));
    } finally {
      setBusy(false);
    }
  };
  const remove = () =>
    run(async () => {
      const blocked = await deleteTeamRole(role.id);
      setBlockers(blocked);
      return blocked.length === 0;
    });
  const save = () =>
    run(async () => {
      await saveTeamRole(draft, isNew);
      return true;
    });

  const footer = (
    <>
      <div className="flex gap-2">
        {!isNew && (
          <button
            type="button"
            disabled={busy}
            onClick={remove}
            className={TEAM_SECONDARY_BUTTON_CLASS}
          >
            <Trash2 size={TEAM_ICON_SIZE} />
            {t("agentTeam.common.delete")}
          </button>
        )}
        <TransferExportButton
          name={draft.name}
          build={() => buildRoleExport(draft)}
          disabled={busy || !draft.name.trim()}
          onError={setError}
        />
      </div>
      <div className="flex gap-2">
        <button type="button" onClick={onClose} className={TEAM_SECONDARY_BUTTON_CLASS}>
          {t("agentTeam.common.cancel")}
        </button>
        <button
          type="button"
          disabled={busy || !draft.name.trim()}
          onClick={save}
          className={TEAM_PRIMARY_BUTTON_CLASS}
        >
          {t("agentTeam.common.save")}
        </button>
      </div>
    </>
  );

  return (
    <TeamDialog
      title={draft.name.trim() || t("agentTeam.roles.new")}
      subtitle={draft.description}
      icon={
        <RoleAvatar
          roleId={draft.id}
          name={draft.name || "?"}
          appearance={draft.appearance}
          size="md"
        />
      }
      closeLabel={t("agentTeam.common.close")}
      onClose={onClose}
      footer={tab === EDITOR_TAB.SETTINGS ? footer : undefined}
    >
      <div role="tablist" className="mb-4 flex gap-1 border-b border-line">
        {EDITOR_TABS.map((item) => {
          const disabled = item !== EDITOR_TAB.SETTINGS && isNew;
          const count = counts[item];
          return (
            <button
              key={item}
              type="button"
              role="tab"
              aria-selected={tab === item}
              disabled={disabled}
              title={
                disabled
                  ? t(
                      item === EDITOR_TAB.MEMORY
                        ? "agentTeam.memory.unsaved"
                        : "agentTeam.roleTab.unsaved",
                    )
                  : undefined
              }
              onClick={() => setTab(item)}
              className={`-mb-px border-b-2 px-3 py-1.5 text-body transition-colors disabled:cursor-not-allowed disabled:opacity-40 ${
                tab === item
                  ? "border-brand-500 font-medium text-fg"
                  : "border-transparent text-fg-muted hover:text-fg"
              }`}
            >
              {t(`agentTeam.roleTab.${item}`)}
              {count != null && <span className="ml-1 text-micro text-fg-subtle">{count}</span>}
            </button>
          );
        })}
      </div>
      {tab === EDITOR_TAB.MEMORY ? (
        <RoleMemoryTab roleName={draft.name} memory={memory} />
      ) : tab === EDITOR_TAB.EXPERIENCE ? (
        <RoleExperienceTab roleName={draft.name} experience={experience} />
      ) : tab === EDITOR_TAB.KNOWLEDGE ? (
        <RoleKnowledgeTab roleName={draft.name} knowledge={knowledge} />
      ) : (
        <div className="space-y-5">
          {blockers.length > 0 && (
            <InlineAlert tone="danger">
              {t("agentTeam.roles.deleteBlocked", { teams: blockers.join(", ") })}
            </InlineAlert>
          )}
          {error && <InlineAlert tone="danger">{error}</InlineAlert>}
          <Field label={t("agentTeam.look.title")} hint={t("agentTeam.look.hint")}>
            <AppearanceDesigner
              value={draft.appearance}
              name={draft.name || "?"}
              onChange={(appearance) => patch({ appearance })}
            />
          </Field>
          <Field label={t("agentTeam.roles.name")}>
            <input
              value={draft.name}
              maxLength={policy?.nameMaxChars}
              onChange={(e) => patch({ name: e.target.value })}
              className={FIELD_TEXT_INPUT_CLASS}
            />
          </Field>
          <Field
            label={t("agentTeam.roles.description")}
            hint={t("agentTeam.roles.descriptionHint")}
          >
            <input
              value={draft.description}
              maxLength={policy?.descriptionMaxChars}
              onChange={(e) => patch({ description: e.target.value })}
              className={FIELD_TEXT_INPUT_CLASS}
            />
          </Field>
          <Field label={t("agentTeam.roles.capability")}>
            <div className="grid grid-cols-2 gap-2">
              {CAPABILITIES.map((capability) => (
                <button
                  key={capability}
                  type="button"
                  onClick={() => changeCapability(capability)}
                  className={`rounded-xl border px-3 py-2.5 text-left transition-colors disabled:cursor-not-allowed ${
                    draft.capability === capability
                      ? "border-brand-500 bg-brand-500/5"
                      : "border-line hover:bg-surface-hover"
                  }`}
                >
                  <span className="block text-body font-medium text-fg">
                    {t(`agentTeam.capability.${capability}`)}
                  </span>
                  <span className="mt-0.5 block text-micro text-fg-muted">
                    {t(`agentTeam.capabilityHint.${capability}`)}
                  </span>
                </button>
              ))}
            </div>
          </Field>
          <Field label={t("agentTeam.roles.model")}>
            <select
              value={draft.model ?? FOLLOW_MODEL}
              onChange={(e) => patch({ model: e.target.value || null })}
              className={`${FIELD_SELECT_CLASS} w-full`}
            >
              <option value={FOLLOW_MODEL}>{t("agentTeam.model.follow")}</option>
              {models.map((model) => (
                <option key={model.key} value={model.key}>
                  {model.label}
                </option>
              ))}
              {unlisted && <option value={draft.model ?? FOLLOW_MODEL}>{draft.model}</option>}
            </select>
          </Field>
          <Field label={t("agentTeam.roles.tools")} hint={t("agentTeam.roles.toolsHint")}>
            <RoleToolPicker
              roleId={draft.id}
              capability={draft.capability}
              tools={draft.tools}
              onChange={(tools) => patch({ tools })}
            />
          </Field>
          <Field label={t("agentTeam.roles.prompt")} hint={t("agentTeam.roles.promptHint")}>
            <textarea
              rows={7}
              value={draft.rolePrompt}
              maxLength={policy?.rolePromptMaxChars}
              onChange={(e) => patch({ rolePrompt: e.target.value })}
              className={`${FIELD_TEXT_INPUT_CLASS} resize-y`}
            />
          </Field>
          <LockedLayers capability={draft.capability} />
        </div>
      )}
    </TeamDialog>
  );
}

function LockedLayers({ capability }: { capability: RoleCapability }) {
  const { t } = useTranslation("pages");
  const layers = [
    { title: t("agentTeam.layer.safety"), text: t("agentTeam.layer.safetyText") },
    {
      title: t("agentTeam.layer.constraint"),
      text: t(`agentTeam.layer.constraintText.${capability}`),
    },
    { title: t("agentTeam.layer.rules"), text: t("agentTeam.layer.rulesText") },
  ];
  return (
    <div className="rounded-xl border border-dashed border-line p-4">
      <p className="mb-3 flex items-center gap-1.5 text-caption text-fg-muted">
        <Lock size={TEAM_MICRO_ICON_SIZE} />
        {t("agentTeam.layer.lockedHint")}
      </p>
      <ol className="space-y-2">
        {layers.map((layer, index) => (
          <li key={layer.title} className="flex gap-3 rounded-lg bg-surface-hover px-3 py-2">
            <span className="mt-0.5 flex h-5 w-5 shrink-0 items-center justify-center rounded-full bg-surface-active text-micro text-fg-muted">
              {index + 1}
            </span>
            <span>
              <span className="block text-caption font-medium text-fg-secondary">
                {layer.title}
              </span>
              <span className="mt-0.5 block text-caption text-fg-muted">{layer.text}</span>
            </span>
          </li>
        ))}
      </ol>
    </div>
  );
}
