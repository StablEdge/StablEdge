import { useState } from "react";
import { useTranslation } from "react-i18next";
import { Check, Globe, Pencil, Plus, Trash2, X } from "../../../../shared/ui/icons";
import { useTapDataStore } from "../../../../stores/tapDataStore";
import {
  HOME_DEFAULT_SHORTCUT_URL,
  type HomeWebsiteShortcut,
} from "../../../../components/editor/editorHomeConfig";
import {
  pinnedSiteTitle,
  restorePinnedSeedTitles,
} from "../../../../components/editor/pinnedSiteDisplay";
import { AutoGrowTextarea } from "../../../../shared/ui/AutoGrowTextarea";
import { SettingsSection } from "../../ui/SettingsRows";
import { SETTINGS_FIELD_CONTROL_CLASS, SETTINGS_GHOST_BUTTON_CLASS } from "../../ui/settingsStyles";

const ICON_BUTTON_CLASS =
  "shrink-0 rounded-md p-1.5 text-fg-muted transition-colors hover:bg-chat-hover disabled:opacity-40";
/** 网址一行放不下就折行显示全，不截断。 */
const URL_FIELD_CLASS = `w-full break-all font-mono text-caption ${SETTINGS_FIELD_CONTROL_CLASS}`;

function customSiteId(): string {
  return `custom-${Date.now().toString(36)}`;
}

interface SiteDraft {
  id: string;
  title: string;
  url: string;
}

/** 一条常用网站的就地编辑：网址占满一行，名称在下面；Enter 保存，Esc 取消。 */
function SiteEditor({
  draft,
  onChange,
  onSave,
  onCancel,
}: {
  draft: SiteDraft;
  onChange: (draft: SiteDraft) => void;
  onSave: () => void;
  onCancel: () => void;
}) {
  const { t } = useTranslation("settings");
  const cancelOnEscape = (event: { key: string; preventDefault: () => void }) => {
    if (event.key !== "Escape") return;
    event.preventDefault();
    onCancel();
  };
  return (
    <div className="space-y-2 px-4 py-3">
      <AutoGrowTextarea
        singleLine
        autoFocus
        value={draft.url}
        onValueChange={(url) => onChange({ ...draft, url })}
        onSubmit={onSave}
        onKeyDown={cancelOnEscape}
        spellCheck={false}
        aria-label={t("browser.frequentSites.urlLabel")}
        placeholder={HOME_DEFAULT_SHORTCUT_URL}
        className={URL_FIELD_CLASS}
      />
      <div className="flex items-center gap-2">
        <input
          value={draft.title}
          onChange={(e) => onChange({ ...draft, title: e.currentTarget.value })}
          onKeyDown={(e) => {
            if (e.key === "Enter") onSave();
            cancelOnEscape(e);
          }}
          aria-label={t("browser.frequentSites.titlePlaceholder")}
          placeholder={t("browser.frequentSites.titlePlaceholder")}
          className={`min-w-0 flex-1 ${SETTINGS_FIELD_CONTROL_CLASS}`}
        />
        <button type="button" onClick={onCancel} className={SETTINGS_GHOST_BUTTON_CLASS}>
          <X size={14} /> {t("browser.frequentSites.cancel")}
        </button>
        <button
          type="button"
          onClick={onSave}
          disabled={!draft.url.trim()}
          className={SETTINGS_GHOST_BUTTON_CLASS}
        >
          <Check size={14} /> {t("browser.frequentSites.save")}
        </button>
      </div>
    </div>
  );
}

/** 设置页「浏览器」Tab 的常用网站管理：对当前浏览画像的固定网站做增 / 改 / 删。 */
export function BrowserFrequentSitesSection() {
  const { t } = useTranslation("settings");
  const activeProfileId = useTapDataStore((s) => s.activeProfileId);
  const profiles = useTapDataStore((s) => s.profiles);
  const savePinnedSites = useTapDataStore((s) => s.savePinnedSites);
  const activeProfile = profiles.find((p) => p.id === activeProfileId) ?? profiles[0];
  const pinnedSites = activeProfile?.pinnedSites ?? [];

  const [title, setTitle] = useState("");
  const [url, setUrl] = useState("");
  const [editing, setEditing] = useState<SiteDraft | null>(null);

  const addSite = () => {
    const trimmedUrl = url.trim();
    if (!trimmedUrl) return;
    const next: HomeWebsiteShortcut = {
      id: customSiteId(),
      title: title.trim() || trimmedUrl,
      url: trimmedUrl,
    };
    savePinnedSites([...pinnedSites, next]);
    setTitle("");
    setUrl("");
  };

  const startEdit = (site: HomeWebsiteShortcut) =>
    setEditing({ id: site.id, title: pinnedSiteTitle(site, t), url: site.url });

  const saveEdit = () => {
    if (!editing) return;
    const trimmedUrl = editing.url.trim();
    if (!trimmedUrl) return;
    const next = pinnedSites.map((site) =>
      site.id === editing.id
        ? { ...site, title: editing.title.trim() || trimmedUrl, url: trimmedUrl }
        : site,
    );
    // 预置站点没改名时写回预置名，换界面语言后仍按当时的语言显示。
    savePinnedSites(restorePinnedSeedTitles(next, t));
    setEditing(null);
  };

  return (
    <SettingsSection title={t("browser.frequentSites.title")} icon={<Globe size={16} />}>
      {pinnedSites.length === 0 ? (
        <div className="px-4 py-3.5 text-caption text-fg-subtle">
          {t("browser.frequentSites.empty")}
        </div>
      ) : (
        pinnedSites.map((site) =>
          editing?.id === site.id ? (
            <SiteEditor
              key={site.id}
              draft={editing}
              onChange={setEditing}
              onSave={saveEdit}
              onCancel={() => setEditing(null)}
            />
          ) : (
            <div key={site.id} className="flex items-start justify-between gap-4 px-4 py-3">
              <div className="min-w-0 flex-1">
                <div className="break-words text-body font-medium text-fg">
                  {pinnedSiteTitle(site, t)}
                </div>
                <div className="break-all text-caption text-fg-muted">{site.url}</div>
              </div>
              <div className="flex shrink-0 items-center gap-0.5">
                <button
                  type="button"
                  title={t("browser.frequentSites.edit")}
                  aria-label={t("browser.frequentSites.edit")}
                  onClick={() => startEdit(site)}
                  className={`${ICON_BUTTON_CLASS} hover:text-fg-secondary`}
                >
                  <Pencil size={14} />
                </button>
                <button
                  type="button"
                  title={t("browser.frequentSites.remove")}
                  aria-label={t("browser.frequentSites.remove")}
                  onClick={() => savePinnedSites(pinnedSites.filter((s) => s.id !== site.id))}
                  className={`${ICON_BUTTON_CLASS} hover:text-danger`}
                >
                  <Trash2 size={14} />
                </button>
              </div>
            </div>
          ),
        )
      )}
      <div className="space-y-2 px-4 py-3">
        <AutoGrowTextarea
          singleLine
          value={url}
          onValueChange={setUrl}
          onSubmit={addSite}
          spellCheck={false}
          aria-label={t("browser.frequentSites.urlLabel")}
          placeholder={HOME_DEFAULT_SHORTCUT_URL}
          className={URL_FIELD_CLASS}
        />
        <div className="flex items-center gap-2">
          <input
            value={title}
            onChange={(e) => setTitle(e.currentTarget.value)}
            aria-label={t("browser.frequentSites.titlePlaceholder")}
            placeholder={t("browser.frequentSites.titlePlaceholder")}
            className={`min-w-0 flex-1 ${SETTINGS_FIELD_CONTROL_CLASS}`}
          />
          <button
            type="button"
            onClick={addSite}
            disabled={!url.trim()}
            className={SETTINGS_GHOST_BUTTON_CLASS}
          >
            <Plus size={14} /> {t("browser.frequentSites.add")}
          </button>
        </div>
      </div>
    </SettingsSection>
  );
}
