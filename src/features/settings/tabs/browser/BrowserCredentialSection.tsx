import { useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import { KeyRound, Plus, Trash2, X } from "../../../../shared/ui/icons";
import { ConfirmModal } from "../../../../components/Layout/projectFiles/ConfirmModal";
import { RingSpinner } from "../../../../shared/ui/RingSpinner";
import { useBrowserCredentialStore } from "../../../../stores/browserCredentialStore";
import { SettingsSection } from "../../ui/SettingsRows";
import {
  SETTINGS_FIELD_CONTROL_CLASS,
  SETTINGS_GHOST_BUTTON_CLASS,
  SETTINGS_PRIMARY_BUTTON_CLASS,
} from "../../ui/settingsStyles";

/**
 * 设置页「浏览器」Tab 的密码保管箱：账号列表（域名 + 用户名，**不展示密码**）
 * + 新增表单。密码只在提交那一刻经 `browser_credential_upsert` 传给宿主
 * 加密落库，前端 state 不保留明文（提交后立即清空表单字段）。
 */
export function BrowserCredentialSection() {
  const { t } = useTranslation("settings");
  const credentials = useBrowserCredentialStore((s) => s.credentials);
  const loading = useBrowserCredentialStore((s) => s.loading);
  const load = useBrowserCredentialStore((s) => s.load);
  const upsert = useBrowserCredentialStore((s) => s.upsert);
  const remove = useBrowserCredentialStore((s) => s.remove);

  const [adding, setAdding] = useState(false);
  const [saving, setSaving] = useState(false);
  const [domain, setDomain] = useState("");
  const [username, setUsername] = useState("");
  const [password, setPassword] = useState("");
  const [pendingRemove, setPendingRemove] = useState<string | null>(null);
  const [removing, setRemoving] = useState(false);

  const confirmRemove = async () => {
    if (!pendingRemove) return;
    setRemoving(true);
    try {
      await remove(pendingRemove);
    } finally {
      setRemoving(false);
      setPendingRemove(null);
    }
  };

  useEffect(() => {
    void load();
  }, [load]);

  const resetForm = () => {
    setAdding(false);
    setDomain("");
    setUsername("");
    setPassword("");
  };

  const handleSave = async () => {
    if (!domain.trim() || !username.trim() || !password) return;
    setSaving(true);
    const saved = await upsert(domain.trim(), username.trim(), password);
    setSaving(false);
    if (saved) resetForm();
  };

  return (
    <SettingsSection
      title={t("browser.vault.title")}
      icon={<KeyRound size={16} />}
      description={t("browser.vault.desc")}
    >
      {loading && credentials.length === 0 ? (
        <div className="flex items-center gap-2 px-4 py-3.5 text-caption text-fg-subtle">
          <RingSpinner size={14} /> {t("browser.vault.loading")}
        </div>
      ) : credentials.length === 0 && !adding ? (
        <div className="px-4 py-3.5 text-caption text-fg-subtle">{t("browser.vault.empty")}</div>
      ) : (
        credentials.map((cred) => (
          <div key={cred.id} className="flex items-center justify-between gap-4 px-4 py-3">
            <div className="min-w-0 flex-1">
              <div className="truncate text-body font-medium text-fg">{cred.domain}</div>
              <div className="truncate text-caption text-fg-muted">{cred.username}</div>
            </div>
            <button
              type="button"
              title={t("browser.vault.remove")}
              aria-label={t("browser.vault.remove")}
              onClick={() => setPendingRemove(cred.id)}
              className="shrink-0 rounded-md p-1.5 text-fg-muted transition-colors hover:bg-chat-hover hover:text-danger"
            >
              <Trash2 size={14} />
            </button>
          </div>
        ))
      )}

      {adding ? (
        <div className="space-y-2 px-4 py-3">
          <input
            autoFocus
            value={domain}
            onChange={(e) => setDomain(e.currentTarget.value)}
            placeholder={t("browser.vault.domainPlaceholder")}
            className={`w-full ${SETTINGS_FIELD_CONTROL_CLASS}`}
          />
          <input
            value={username}
            onChange={(e) => setUsername(e.currentTarget.value)}
            placeholder={t("browser.vault.usernamePlaceholder")}
            className={`w-full ${SETTINGS_FIELD_CONTROL_CLASS}`}
          />
          <input
            type="password"
            value={password}
            onChange={(e) => setPassword(e.currentTarget.value)}
            placeholder={t("browser.vault.passwordPlaceholder")}
            className={`w-full ${SETTINGS_FIELD_CONTROL_CLASS}`}
          />
          <div className="flex justify-end gap-2 pt-1">
            <button type="button" onClick={resetForm} className={SETTINGS_GHOST_BUTTON_CLASS}>
              <X size={14} /> {t("browser.vault.cancel")}
            </button>
            <button
              type="button"
              onClick={() => void handleSave()}
              disabled={saving || !domain.trim() || !username.trim() || !password}
              className={SETTINGS_PRIMARY_BUTTON_CLASS}
            >
              {saving ? <RingSpinner size={14} /> : t("browser.vault.save")}
            </button>
          </div>
        </div>
      ) : (
        <div className="px-4 py-3">
          <button
            type="button"
            onClick={() => setAdding(true)}
            className={SETTINGS_GHOST_BUTTON_CLASS}
          >
            <Plus size={14} /> {t("browser.vault.add")}
          </button>
        </div>
      )}
      {pendingRemove && (
        <ConfirmModal
          title={t("browser.vault.removeConfirm.title")}
          message={t("browser.vault.removeConfirm.message")}
          confirmLabel={t("browser.vault.remove")}
          confirming={removing}
          onConfirm={() => void confirmRemove()}
          onCancel={() => setPendingRemove(null)}
        />
      )}
    </SettingsSection>
  );
}
