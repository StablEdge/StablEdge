import { useState } from "react";
import { useTranslation } from "react-i18next";
import { Pencil, Ungroup } from "../../../../shared/ui/icons";
import type { SecretEnvEntry } from "../../../../generated/commands";
import {
  SECRET_ENV_GROUP_MAX,
  SECRET_ENV_GROUP_NAME_MAX_CHARS,
} from "../../../../generated/secretEnvProtocol";
import {
  foldGroupName,
  groupEntries,
  groupWouldOverflow,
  type SecretEnvGroupView,
} from "../../../../entities/secretEnv/groups";
import { SettingsActionButton } from "../../ui/SettingsRows";
import {
  SECRET_ENV_ICON_BUTTON,
  SECRET_ENV_INPUT_CLASS,
  SECRET_ENV_TAG_CLASS,
  SecretEnvRow,
} from "./SecretEnvRow";

/** 「新建组」选项的值：组名不含控制字符，不会与真实组名撞上。 */
const NEW_GROUP = "\u0000new";
const SELECT_CLASS =
  "max-w-36 shrink-0 rounded-chat-control bg-chat-field px-1.5 py-1 text-caption text-fg-secondary outline-none";

export interface SecretEnvGroupActions {
  onSave: (name: string, value: string, description: string) => Promise<boolean>;
  onDelete: (name: string) => Promise<void>;
  onReveal: (name: string) => Promise<string | null>;
  onRename: (groupId: string, name: string) => Promise<boolean>;
  /** `group` 为组名（不存在就新建），`null` 移到未分组。 */
  onMove: (names: string[], group: string | null) => Promise<void>;
  onDissolve: (groupId: string) => Promise<void>;
}

/** 「移到组」：放不下的组置灰（宿主另有 SECRET_ENV_GROUP_FULL 兜底），也可新建组。 */
function GroupPicker({
  entry,
  entries,
  groups,
  onMove,
}: {
  entry: SecretEnvEntry;
  entries: SecretEnvEntry[];
  groups: SecretEnvGroupView[];
  onMove: SecretEnvGroupActions["onMove"];
}) {
  const { t } = useTranslation("settings");
  const [creating, setCreating] = useState(false);
  const [draft, setDraft] = useState("");
  const current = foldGroupName(entry.group ?? "");

  if (creating) {
    const submit = () => {
      setCreating(false);
      if (draft.trim()) void onMove([entry.name], draft.trim());
      setDraft("");
    };
    return (
      <input
        autoFocus
        value={draft}
        maxLength={SECRET_ENV_GROUP_NAME_MAX_CHARS}
        onChange={(e) => setDraft(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === "Enter") submit();
          if (e.key === "Escape") setCreating(false);
        }}
        onBlur={submit}
        aria-label={t("agent.secretEnv.groupNamePlaceholder")}
        placeholder={t("agent.secretEnv.groupNamePlaceholder")}
        className={`${SECRET_ENV_INPUT_CLASS} w-36 font-sans`}
      />
    );
  }
  return (
    <select
      value={entry.group ?? ""}
      onChange={(e) => {
        if (e.target.value === NEW_GROUP) setCreating(true);
        else void onMove([entry.name], e.target.value || null);
      }}
      aria-label={t("agent.secretEnv.groupMove", { name: entry.name })}
      className={SELECT_CLASS}
    >
      <option value="">{t("agent.secretEnv.groupUngrouped")}</option>
      {groups.map((group) => {
        const mine = foldGroupName(group.name) === current;
        const full = !mine && groupWouldOverflow(entries, group.name, [entry.name]);
        return (
          <option key={group.name} value={group.name} disabled={full}>
            {full ? t("agent.secretEnv.groupFullOption", { name: group.name }) : group.name}
          </option>
        );
      })}
      <option value={NEW_GROUP}>{t("agent.secretEnv.groupNew")}</option>
    </select>
  );
}

function GroupHeader({
  group,
  onRename,
  onDissolve,
}: {
  group: SecretEnvGroupView;
  onRename: SecretEnvGroupActions["onRename"];
  onDissolve: SecretEnvGroupActions["onDissolve"];
}) {
  const { t } = useTranslation("settings");
  const [renaming, setRenaming] = useState(false);
  const [name, setName] = useState(group.name);
  const rename = async () => {
    const next = name.trim();
    if (next && next !== group.name && !(await onRename(group.id, next))) return;
    setRenaming(false);
  };

  return (
    <div
      className="flex items-center gap-2 bg-chat-inset px-4 py-1.5"
      data-testid="secret-env-group"
    >
      {renaming ? (
        <>
          <input
            autoFocus
            value={name}
            maxLength={SECRET_ENV_GROUP_NAME_MAX_CHARS}
            onChange={(e) => setName(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Enter") void rename();
              if (e.key === "Escape") setRenaming(false);
            }}
            aria-label={t("agent.secretEnv.groupNamePlaceholder")}
            className={`${SECRET_ENV_INPUT_CLASS} flex-1 font-sans`}
          />
          <SettingsActionButton inline disabled={!name.trim()} onClick={() => void rename()}>
            {t("agent.secretEnv.save")}
          </SettingsActionButton>
        </>
      ) : (
        <span className="min-w-0 flex-1 truncate text-caption font-medium text-fg-secondary">
          {group.name}
        </span>
      )}
      <span className={SECRET_ENV_TAG_CLASS}>
        {t("agent.secretEnv.groupCount", {
          count: group.entries.length,
          max: SECRET_ENV_GROUP_MAX,
        })}
      </span>
      {!renaming && (
        <button
          type="button"
          title={t("agent.secretEnv.groupRename")}
          aria-label={t("agent.secretEnv.groupRename")}
          onClick={() => {
            setName(group.name);
            setRenaming(true);
          }}
          className={SECRET_ENV_ICON_BUTTON}
        >
          <Pencil size={14} />
        </button>
      )}
      <button
        type="button"
        title={t("agent.secretEnv.groupDissolveHint")}
        aria-label={t("agent.secretEnv.groupDissolve")}
        onClick={() => void onDissolve(group.id)}
        className={SECRET_ENV_ICON_BUTTON}
      >
        <Ungroup size={14} />
      </button>
    </div>
  );
}

/** 设置页的密钥变量列表（Q-84）：命名组在前（组标题可改名 / 解散），组外变量列在「未分组」。 */
export function SecretEnvGroupList({
  entries,
  actions,
}: {
  entries: SecretEnvEntry[];
  actions: SecretEnvGroupActions;
}) {
  const { t } = useTranslation("settings");
  const { groups, ungrouped } = groupEntries(entries);
  const row = (entry: SecretEnvEntry) => (
    <SecretEnvRow
      key={entry.name}
      entry={entry}
      onSave={actions.onSave}
      onDelete={actions.onDelete}
      onReveal={actions.onReveal}
      groupPicker={
        <GroupPicker entry={entry} entries={entries} groups={groups} onMove={actions.onMove} />
      }
    />
  );

  return (
    <>
      {groups.map((group) => (
        <div key={group.id || group.name}>
          <GroupHeader group={group} onRename={actions.onRename} onDissolve={actions.onDissolve} />
          {group.entries.map(row)}
        </div>
      ))}
      {groups.length > 0 && ungrouped.length > 0 && (
        <div className="px-4 py-1.5 text-caption text-fg-muted">
          {t("agent.secretEnv.groupUngrouped")}
        </div>
      )}
      {ungrouped.map(row)}
    </>
  );
}
