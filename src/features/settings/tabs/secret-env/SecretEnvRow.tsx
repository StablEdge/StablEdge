import { useEffect, useState, type ReactNode } from "react";
import { useTranslation } from "react-i18next";
import { ArrowUpRight, Eye, EyeOff, Pencil } from "../../../../shared/ui/icons";
import type { SecretEnvEntry } from "../../../../generated/commands";
import { DangerConfirmDialog } from "../../../../shared/ui/DangerConfirmDialog";
import { SettingsActionButton } from "../../ui/SettingsRows";
import { SETTINGS_DANGER_BUTTON_CLASS, SETTINGS_LINK_BUTTON_CLASS } from "../../ui/settingsStyles";
import { openForgeAccountsSettings } from "../access/forgeAccountNav";

export const SECRET_ENV_INPUT_CLASS =
  "min-w-0 rounded-chat-control bg-chat-field px-2 py-1 font-mono text-caption text-fg outline-none placeholder:text-fg-subtle focus:bg-chat-field-focus";
const REVEAL_HIDE_MS = 30_000;
export const SECRET_ENV_ICON_BUTTON =
  "shrink-0 rounded-md p-1.5 text-fg-muted transition-colors hover:bg-chat-hover hover:text-fg disabled:opacity-40";
/** 与宿主 `cicd::constants::TOKEN_ENV_SOURCE` 对齐：GH_TOKEN / GITLAB_TOKEN 是代码托管账号的预置条目。 */
export const SECRET_ENV_SOURCE_FORGE = "forge";
export const SECRET_ENV_TAG_CLASS =
  "shrink-0 rounded-chat-tag bg-chat-inset px-1.5 text-micro text-fg-muted";

function rowDescription(entry: SecretEnvEntry, t: (key: string) => string): string {
  if (entry.description) return entry.description;
  if (entry.source === SECRET_ENV_SOURCE_FORGE) return t("agent.secretEnv.forgeUnlinked");
  return t("agent.secretEnv.noDescription");
}

/**
 * 设置页的一个密钥变量：状态、查看值（30 秒后自动隐藏）、改值、删除；分组由所在的组标题表示，
 * `groupPicker` 是「移到组」的选择器（代码托管令牌不参与分组，没有它）。
 */
export function SecretEnvRow({
  entry,
  onSave,
  onDelete,
  onReveal,
  groupPicker,
}: {
  entry: SecretEnvEntry;
  onSave: (name: string, value: string, description: string) => Promise<boolean>;
  onDelete: (name: string) => Promise<void>;
  onReveal: (name: string) => Promise<string | null>;
  groupPicker?: ReactNode;
}) {
  const { t } = useTranslation("settings");
  const forge = entry.source === SECRET_ENV_SOURCE_FORGE;
  const [editing, setEditing] = useState(false);
  const [value, setValue] = useState("");
  const [confirming, setConfirming] = useState(false);
  const [deleting, setDeleting] = useState(false);
  const [revealed, setRevealed] = useState<string | null>(null);

  useEffect(() => {
    if (revealed === null) return;
    const timer = window.setTimeout(() => setRevealed(null), REVEAL_HIDE_MS);
    return () => window.clearTimeout(timer);
  }, [revealed]);

  const toggleReveal = async () => {
    if (revealed !== null) {
      setRevealed(null);
      return;
    }
    setRevealed(await onReveal(entry.name));
  };

  const save = async () => {
    if (!value || !(await onSave(entry.name, value, ""))) return;
    setValue("");
    setRevealed(null);
    setEditing(false);
  };

  const confirmDelete = async () => {
    setDeleting(true);
    try {
      await onDelete(entry.name);
    } finally {
      setDeleting(false);
      setConfirming(false);
    }
  };

  return (
    <div className="space-y-2 px-4 py-2.5" data-testid="secret-env-row">
      <div className="flex items-center gap-2">
        <div className="min-w-0 flex-1">
          <div className="flex items-center gap-2">
            <span className="truncate font-mono text-body font-medium text-fg">{entry.name}</span>
            {forge && <span className={SECRET_ENV_TAG_CLASS}>{t("agent.secretEnv.forgeTag")}</span>}
            {!entry.available && !forge && (
              <span className="shrink-0 rounded-chat-tag bg-warning-soft px-1.5 text-micro text-warning">
                {t("agent.secretEnv.unavailable")}
              </span>
            )}
          </div>
          <div className="truncate text-caption text-fg-muted">
            {rowDescription(entry, t)}
            {entry.updatedAtMs > 0 &&
              ` · ${t("agent.secretEnv.updatedAt", { time: new Date(entry.updatedAtMs).toLocaleString() })}`}
          </div>
        </div>
        {!forge && groupPicker}
        {!forge && (
          <button
            type="button"
            title={revealed === null ? t("agent.secretEnv.reveal") : t("agent.secretEnv.hide")}
            aria-label={revealed === null ? t("agent.secretEnv.reveal") : t("agent.secretEnv.hide")}
            disabled={!entry.available}
            onClick={() => void toggleReveal()}
            className={SECRET_ENV_ICON_BUTTON}
          >
            {revealed === null ? <Eye size={14} /> : <EyeOff size={14} />}
          </button>
        )}
        {forge ? (
          // D10：令牌只在「代码托管账号」里管理，这里只给状态和跳转。
          <button
            type="button"
            onClick={openForgeAccountsSettings}
            className={`${SETTINGS_LINK_BUTTON_CLASS} shrink-0`}
          >
            {t("agent.secretEnv.forgeManage")}
            <ArrowUpRight size={13} />
          </button>
        ) : (
          <>
            <button
              type="button"
              title={t("agent.secretEnv.edit")}
              aria-label={t("agent.secretEnv.edit")}
              onClick={() => setEditing((v) => !v)}
              className={SECRET_ENV_ICON_BUTTON}
            >
              <Pencil size={14} />
            </button>
            <button
              type="button"
              onClick={() => setConfirming(true)}
              className={`${SETTINGS_DANGER_BUTTON_CLASS} ml-1`}
            >
              {t("agent.secretEnv.delete")}
            </button>
          </>
        )}
      </div>
      {confirming && (
        <DangerConfirmDialog
          title={t("agent.secretEnv.confirmDeleteTitle")}
          body={t("agent.secretEnv.confirmDeleteBody", { name: entry.name })}
          confirmLabel={t("agent.secretEnv.delete")}
          busy={deleting}
          onConfirm={() => void confirmDelete()}
          onCancel={() => setConfirming(false)}
        />
      )}
      {revealed !== null && (
        <div
          data-testid="secret-env-revealed"
          className="select-all break-all rounded-chat-control bg-chat-inset px-2 py-1 font-mono text-caption text-fg"
        >
          {revealed}
        </div>
      )}
      {editing && !forge && (
        <div className="flex items-center gap-2">
          <input
            type="password"
            autoComplete="off"
            value={value}
            onChange={(e) => setValue(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Enter") void save();
            }}
            aria-label={t("agent.secretEnv.newValue")}
            placeholder={t("agent.secretEnv.newValue")}
            className={`${SECRET_ENV_INPUT_CLASS} flex-1`}
          />
          <SettingsActionButton inline disabled={!value} onClick={() => void save()}>
            {t("agent.secretEnv.save")}
          </SettingsActionButton>
        </div>
      )}
    </div>
  );
}
