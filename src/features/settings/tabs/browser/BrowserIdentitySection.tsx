import { useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import { AlertTriangle, Fingerprint, Pencil, Plus, Trash2, X } from "../../../../shared/ui/icons";
import { ConfirmModal } from "../../../../components/Layout/projectFiles/ConfirmModal";
import { RingSpinner } from "../../../../shared/ui/RingSpinner";
import { useBrowserIdentityStore } from "../../../../stores/browserIdentityStore";
import { CMD } from "../../../../platform/commands";
import { invokeCmd } from "../../../../platform/invoke";
import {
  BROWSER_IDENTITY_COLOR_TAGS,
  BROWSER_IDENTITY_NAME_MAX_LENGTH,
  browserIdentityDisplayName,
  DEFAULT_BROWSER_IDENTITY_ID,
} from "../../../../components/editor/browserIdentityConstants";
import { SettingsSection } from "../../ui/SettingsRows";
import {
  SETTINGS_FIELD_CONTROL_CLASS,
  SETTINGS_GHOST_BUTTON_CLASS,
  SETTINGS_INLINE_ACTION_BUTTON_CLASS,
  SETTINGS_PRIMARY_BUTTON_CLASS,
} from "../../ui/settingsStyles";

const ROW_ICON_BUTTON =
  "rounded-md p-1.5 text-fg-muted transition-colors hover:bg-chat-hover hover:text-fg";

/**
 * 设置页「浏览器」Tab 的身份管理：多身份（Cookie 隔离）增 / 改名 / 删。
 *
 * 默认身份（`DEFAULT_BROWSER_IDENTITY_ID`）由宿主隐式提供、不可改名删除，
 * Profile 固定落在当前账号容器中。旧共享 Profile 必须由用户显式决定去向。
 */
export function BrowserIdentitySection() {
  const { t } = useTranslation("settings");
  const identities = useBrowserIdentityStore((s) => s.identities);
  const loading = useBrowserIdentityStore((s) => s.loading);
  const load = useBrowserIdentityStore((s) => s.load);
  const createIdentity = useBrowserIdentityStore((s) => s.create);
  const renameIdentity = useBrowserIdentityStore((s) => s.rename);
  const removeIdentity = useBrowserIdentityStore((s) => s.remove);
  const legacyProfile = useBrowserIdentityStore((s) => s.legacyProfile);
  const loadLegacyProfile = useBrowserIdentityStore((s) => s.loadLegacyProfile);
  const chooseLegacyProfile = useBrowserIdentityStore((s) => s.chooseLegacyProfile);

  const [newName, setNewName] = useState("");
  const [creating, setCreating] = useState(false);
  const [editingId, setEditingId] = useState<string | null>(null);
  const [editingName, setEditingName] = useState("");
  const [choosingLegacy, setChoosingLegacy] = useState(false);
  const [pendingDelete, setPendingDelete] = useState<{ id: string; name: string } | null>(null);
  const [deleting, setDeleting] = useState(false);

  const confirmDelete = async () => {
    if (!pendingDelete) return;
    setDeleting(true);
    try {
      await removeIdentity(pendingDelete.id);
    } finally {
      setDeleting(false);
      setPendingDelete(null);
    }
  };

  useEffect(() => {
    void load(t("browser.identities.defaultName"));
    void loadLegacyProfile();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const chooseLegacy = async (
    choice: "keep_legacy" | "copy_to_current_account" | "clear_and_create",
  ) => {
    setChoosingLegacy(true);
    try {
      await chooseLegacyProfile(choice);
    } finally {
      setChoosingLegacy(false);
    }
  };

  const handleCreate = async () => {
    const name = newName.trim().slice(0, BROWSER_IDENTITY_NAME_MAX_LENGTH);
    if (!name) return;
    setCreating(true);
    const colorTag =
      BROWSER_IDENTITY_COLOR_TAGS[identities.length % BROWSER_IDENTITY_COLOR_TAGS.length];
    const created = await createIdentity(name, colorTag);
    setCreating(false);
    if (created) setNewName("");
  };

  const startRename = (id: string, currentName: string) => {
    setEditingId(id);
    setEditingName(currentName);
  };

  const confirmRename = async () => {
    if (!editingId) return;
    const name = editingName.trim().slice(0, BROWSER_IDENTITY_NAME_MAX_LENGTH);
    if (name) await renameIdentity(editingId, name);
    setEditingId(null);
  };

  return (
    <SettingsSection
      title={t("browser.identities.title")}
      icon={<Fingerprint size={16} />}
      description={t("browser.identities.desc")}
    >
      {/* D6：退役块 0.4.5 保留逻辑只改样式；最早 0.5.0 改为一次性引导，不再常驻设置页。 */}
      {legacyProfile?.decisionRequired && (
        <div className="px-4 py-3">
          <p className="flex items-start gap-2 text-caption text-fg-muted">
            <AlertTriangle size={14} className="mt-0.5 shrink-0 text-warning" />
            <span>{t("browser.identities.legacyPrompt")}</span>
          </p>
          <div className="mt-3 flex flex-wrap gap-2">
            <button
              type="button"
              disabled={choosingLegacy}
              onClick={() => void chooseLegacy("keep_legacy")}
              className={SETTINGS_INLINE_ACTION_BUTTON_CLASS}
            >
              {t("browser.identities.keepLegacy")}
            </button>
            <button
              type="button"
              disabled={choosingLegacy}
              onClick={() => void chooseLegacy("copy_to_current_account")}
              className={SETTINGS_INLINE_ACTION_BUTTON_CLASS}
            >
              {t("browser.identities.copyLegacy")}
            </button>
            <button
              type="button"
              disabled={choosingLegacy}
              onClick={() => void chooseLegacy("clear_and_create")}
              className={SETTINGS_INLINE_ACTION_BUTTON_CLASS}
            >
              {t("browser.identities.clearLegacy")}
            </button>
          </div>
        </div>
      )}
      {legacyProfile?.restartRequired && (
        <div className="flex items-center justify-between gap-3 px-4 py-3 text-caption text-fg-muted">
          <span>{t("browser.identities.restartForCopy")}</span>
          <button
            type="button"
            onClick={() => void invokeCmd(CMD.APP_RELAUNCH)}
            className={SETTINGS_PRIMARY_BUTTON_CLASS}
          >
            {t("browser.identities.restartNow")}
          </button>
        </div>
      )}
      {loading && identities.length === 0 ? (
        <div className="flex items-center gap-2 px-4 py-3.5 text-caption text-fg-subtle">
          <RingSpinner size={14} /> {t("browser.identities.loading")}
        </div>
      ) : (
        identities.map((identity) => {
          const isDefault = identity.id === DEFAULT_BROWSER_IDENTITY_ID;
          const isEditing = editingId === identity.id;
          return (
            <div key={identity.id} className="flex items-center justify-between gap-4 px-4 py-3">
              <div className="flex min-w-0 flex-1 items-center gap-2.5">
                <span
                  className="h-2.5 w-2.5 shrink-0 rounded-full"
                  style={{ backgroundColor: identity.colorTag }}
                />
                {isEditing ? (
                  <input
                    autoFocus
                    value={editingName}
                    maxLength={BROWSER_IDENTITY_NAME_MAX_LENGTH}
                    onChange={(e) => setEditingName(e.currentTarget.value)}
                    onKeyDown={(e) => {
                      if (e.key === "Enter") void confirmRename();
                      if (e.key === "Escape") setEditingId(null);
                    }}
                    className={`max-w-[12rem] ${SETTINGS_FIELD_CONTROL_CLASS}`}
                  />
                ) : (
                  <span className="truncate text-body font-medium text-fg">
                    {browserIdentityDisplayName(identity, t("browser.identities.defaultName"))}
                  </span>
                )}
                {isDefault ? (
                  <span className="shrink-0 rounded-chat-tag bg-chat-inset px-1.5 py-0.5 text-micro text-fg-muted">
                    {t("browser.identities.defaultBadge")}
                  </span>
                ) : null}
              </div>
              <div className="flex shrink-0 items-center gap-1">
                {isEditing ? (
                  <button
                    type="button"
                    title={t("browser.identities.cancel")}
                    aria-label={t("browser.identities.cancel")}
                    onClick={() => setEditingId(null)}
                    className={ROW_ICON_BUTTON}
                  >
                    <X size={14} />
                  </button>
                ) : !isDefault ? (
                  <button
                    type="button"
                    title={t("browser.identities.rename")}
                    aria-label={t("browser.identities.rename")}
                    onClick={() => startRename(identity.id, identity.name)}
                    className={ROW_ICON_BUTTON}
                  >
                    <Pencil size={14} />
                  </button>
                ) : null}
                {!isDefault ? (
                  <button
                    type="button"
                    title={t("browser.identities.delete")}
                    aria-label={t("browser.identities.delete")}
                    onClick={() => setPendingDelete({ id: identity.id, name: identity.name })}
                    className="rounded-md p-1.5 text-fg-muted transition-colors hover:bg-chat-hover hover:text-danger"
                  >
                    <Trash2 size={14} />
                  </button>
                ) : null}
              </div>
            </div>
          );
        })
      )}
      <div className="flex items-center gap-2 px-4 py-3">
        <input
          value={newName}
          onChange={(e) => setNewName(e.currentTarget.value)}
          onKeyDown={(e) => {
            if (e.key === "Enter") void handleCreate();
          }}
          maxLength={BROWSER_IDENTITY_NAME_MAX_LENGTH}
          placeholder={t("browser.identities.newPlaceholder")}
          className={`flex-1 ${SETTINGS_FIELD_CONTROL_CLASS}`}
        />
        <button
          type="button"
          onClick={() => void handleCreate()}
          disabled={creating || !newName.trim()}
          className={SETTINGS_GHOST_BUTTON_CLASS}
        >
          {creating ? <RingSpinner size={14} /> : <Plus size={14} />}
          {t("browser.identities.add")}
        </button>
      </div>
      {pendingDelete && (
        <ConfirmModal
          title={t("browser.identities.deleteConfirm.title", { name: pendingDelete.name })}
          message={t("browser.identities.deleteConfirm.message")}
          confirmLabel={t("browser.identities.delete")}
          confirming={deleting}
          onConfirm={() => void confirmDelete()}
          onCancel={() => setPendingDelete(null)}
        />
      )}
    </SettingsSection>
  );
}
