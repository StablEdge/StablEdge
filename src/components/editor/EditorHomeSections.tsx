import { useState } from "react";
import { useTranslation } from "react-i18next";
import { ChevronDown, EyeOff, Pin, Plus, Search, Trash2 } from "../../shared/ui/icons";
import {
  CHAT_DROPDOWN_OPTION,
  CHAT_DROPDOWN_OPTION_HOVER,
  CHAT_DROPDOWN_OPTION_SELECTED,
  CHAT_DROPDOWN_PANEL,
} from "../Chat/dropdownStyles";
import { DropdownShell } from "../../shared/ui/overlay/DropdownShell";
import { AddressSuggestionList } from "./AddressSuggestionList";
import { Field, FaviconImage } from "./EditorHomePrimitives";
import { SEARCH_ENGINES, type SearchEngineId } from "./constants";
import { searchEngineIconSvg, searchEngineLabel } from "./searchEngineDisplay";
import {
  HOME_CUSTOM_ITEM_ID_PREFIX,
  HOME_DEFAULT_SHORTCUT_URL,
  type HomeWebsiteShortcut,
} from "./editorHomeConfig";
import { siteClusterKey } from "./siteCluster";

export { HomeActionSection } from "./EditorHomeActionSection";

function customId(): string {
  return `${HOME_CUSTOM_ITEM_ID_PREFIX}-${Date.now().toString(36)}`;
}

function SearchEngineLogo({ id }: { id: SearchEngineId }) {
  return (
    <span
      aria-hidden
      className="h-5 w-5 shrink-0 object-contain"
      dangerouslySetInnerHTML={{ __html: searchEngineIconSvg(id) }}
    />
  );
}

export function AddressSection({
  value,
  feedback,
  searchEngineId,
  onChange,
  onOpen,
  onSearchEngineChange,
}: {
  value: string;
  feedback: string | null;
  searchEngineId: SearchEngineId;
  onChange: (value: string) => void;
  onOpen: (url: string) => void;
  onSearchEngineChange: (value: SearchEngineId) => void;
}) {
  const { t } = useTranslation("editor");
  const [suggestionsOpen, setSuggestionsOpen] = useState(false);
  const [engineOpen, setEngineOpen] = useState(false);
  const selectedEngine =
    SEARCH_ENGINES.find((engine) => engine.id === searchEngineId) ?? SEARCH_ENGINES[0]!;

  return (
    <section className="relative z-20 mx-auto w-full max-w-3xl">
      <form
        className="relative flex items-center rounded-xl border border-line-strong bg-surface shadow-sm transition-[border-color,box-shadow] focus-within:border-brand-500/60 focus-within:ring-4 focus-within:ring-brand-500/10"
        onSubmit={(e) => {
          e.preventDefault();
          onOpen(value);
        }}
      >
        <DropdownShell
          open={engineOpen}
          onOpenChange={setEngineOpen}
          offset={4}
          className={`z-[10003] max-h-60 overflow-y-auto ${CHAT_DROPDOWN_PANEL}`}
          trigger={({ ref, getReferenceProps }) => (
            <button
              {...getReferenceProps()}
              ref={ref}
              type="button"
              aria-haspopup="listbox"
              aria-expanded={engineOpen}
              title={searchEngineLabel(selectedEngine, t)}
              onMouseDown={(e) => e.preventDefault()}
              className="absolute left-1.5 z-10 flex h-9 items-center gap-1 rounded-lg px-2 text-fg-muted transition-colors hover:bg-surface-hover hover:text-fg"
            >
              <SearchEngineLogo id={selectedEngine.id} />
              <ChevronDown
                size={12}
                className={`transition-transform ${engineOpen ? "rotate-180" : ""}`}
              />
            </button>
          )}
        >
          {SEARCH_ENGINES.map((engine) => {
            const active = engine.id === selectedEngine.id;
            return (
              <button
                key={engine.id}
                type="button"
                role="option"
                aria-selected={active}
                onMouseDown={(e) => e.preventDefault()}
                onClick={() => {
                  onSearchEngineChange(engine.id);
                  setEngineOpen(false);
                }}
                className={`${CHAT_DROPDOWN_OPTION} ${
                  active ? CHAT_DROPDOWN_OPTION_SELECTED : CHAT_DROPDOWN_OPTION_HOVER
                }`}
              >
                <SearchEngineLogo id={engine.id} />
                <span className="truncate">{searchEngineLabel(engine, t)}</span>
              </button>
            );
          })}
        </DropdownShell>
        <input
          value={value}
          onChange={(e) => onChange(e.currentTarget.value)}
          onFocus={() => setSuggestionsOpen(true)}
          onBlur={() => setSuggestionsOpen(false)}
          placeholder={t("home.addressPlaceholder")}
          className="h-12 w-full rounded-xl bg-transparent pl-14 pr-14 text-body text-fg outline-none placeholder:text-fg-subtle"
        />
        <button
          type="submit"
          title={t("home.openUrl")}
          aria-label={t("home.openUrl")}
          className="absolute right-1.5 flex h-9 w-9 items-center justify-center rounded-lg bg-brand-500 text-on-accent transition-colors hover:bg-brand-600 active:bg-brand-700"
        >
          <Search size={17} strokeWidth={2.2} />
        </button>
        <AddressSuggestionList
          query={value}
          open={suggestionsOpen}
          onPick={(url) => {
            onChange(url);
            setSuggestionsOpen(false);
            onOpen(url);
          }}
        />
      </form>
      {feedback ? <p className="mt-2 text-center text-caption text-warning">{feedback}</p> : null}
    </section>
  );
}

export function WebsiteSection({
  websites,
  pinnedSiteKeys,
  editing,
  onToggleEdit,
  onSave,
  onOpen,
  onHide,
  onPin,
}: {
  websites: HomeWebsiteShortcut[];
  pinnedSiteKeys: ReadonlySet<string>;
  editing: boolean;
  onToggleEdit: () => void;
  onSave: (next: HomeWebsiteShortcut[]) => void;
  onOpen: (url: string) => void;
  onHide: (site: HomeWebsiteShortcut) => void;
  onPin: (site: HomeWebsiteShortcut, allProfiles: boolean) => void;
}) {
  const { t } = useTranslation("editor");
  return (
    <section className="w-full rounded-xl border border-line bg-surface p-5 shadow-sm">
      <div className="mb-5 flex items-start justify-between gap-4">
        <div className="min-w-0">
          <h3 className="text-body font-semibold text-fg">{t("home.websitesTitle")}</h3>
          <p className="mt-1 text-micro text-fg-muted">{t("home.websitesDesc")}</p>
        </div>
        <button
          type="button"
          onClick={onToggleEdit}
          className="shrink-0 rounded-lg border border-line px-3 py-1.5 text-caption font-medium text-fg-secondary transition-colors hover:bg-surface-hover hover:text-fg"
        >
          {editing ? t("home.done") : t("home.edit")}
        </button>
      </div>
      {editing ? (
        <div className="grid gap-4 @sm:grid-cols-2 @lg:grid-cols-4">
          {websites.map((site) => (
            <div
              key={site.id}
              className="relative flex flex-col justify-between rounded-lg border border-line bg-surface-elevated p-3"
            >
              <div className="flex flex-col gap-2">
                <Field
                  label={t("home.titleField")}
                  value={site.title}
                  onChange={(title) =>
                    onSave(websites.map((x) => (x.id === site.id ? { ...x, title } : x)))
                  }
                />
                <Field
                  label={t("home.urlField")}
                  value={site.url}
                  onChange={(url) =>
                    onSave(websites.map((x) => (x.id === site.id ? { ...x, url } : x)))
                  }
                />
                <button
                  type="button"
                  onClick={() => onSave(websites.filter((x) => x.id !== site.id))}
                  className="mt-1 flex items-center gap-1 self-start rounded-md px-2 py-1 text-body text-danger transition-colors hover:bg-danger-soft"
                >
                  <Trash2 size={13} /> {t("home.delete")}
                </button>
              </div>
            </div>
          ))}
        </div>
      ) : (
        <div className="flex flex-wrap justify-center gap-x-4 gap-y-3">
          {websites.map((site) => {
            const siteKey = siteClusterKey(site.url);
            const isPinned = siteKey ? pinnedSiteKeys.has(siteKey) : false;
            return (
              <div key={site.id} className="group relative w-[4.5rem] text-center">
                {!isPinned ? (
                  <div className="absolute -right-2 -top-2 z-10 flex gap-1 opacity-0 transition-opacity group-hover:opacity-100 focus-within:opacity-100">
                    <button
                      type="button"
                      title={t("home.pinToProfile")}
                      onClick={() => onPin(site, false)}
                      className="rounded-full border border-line bg-surface-elevated p-1 text-fg-muted shadow-sm hover:text-brand-500"
                    >
                      <Pin size={11} />
                    </button>
                    <button
                      type="button"
                      title={t("home.hideSuggestion")}
                      onClick={() => onHide(site)}
                      className="rounded-full border border-line bg-surface-elevated p-1 text-fg-muted shadow-sm hover:text-brand"
                    >
                      <EyeOff size={11} />
                    </button>
                  </div>
                ) : null}
                <button
                  type="button"
                  onClick={() => onOpen(site.url)}
                  title={`${site.title}\n${site.url}`}
                  className="flex w-full flex-col items-center gap-2 rounded-lg p-1.5 transition-colors hover:bg-surface-hover"
                >
                  {/* 固定浅色图标底板，与主流浏览器新标签页快捷入口一致。 */}
                  <span className="flex h-10 w-10 shrink-0 items-center justify-center overflow-hidden rounded-lg border border-line bg-icon-plate p-2">
                    <FaviconImage src={site.icon} size={24} />
                  </span>
                  <span className="block w-full truncate text-micro text-fg-secondary">
                    {site.title}
                  </span>
                </button>
              </div>
            );
          })}
          <button
            type="button"
            onClick={onToggleEdit}
            title={t("home.addWebsite")}
            className="flex w-[4.5rem] flex-col items-center gap-2 rounded-lg p-1.5 text-center transition-colors hover:bg-surface-hover"
          >
            <span className="flex h-10 w-10 items-center justify-center rounded-lg border border-line bg-surface-elevated text-fg-muted">
              <Plus size={18} />
            </span>
            <span className="block w-full truncate text-micro text-fg-secondary">
              {t("home.addWebsite")}
            </span>
          </button>
        </div>
      )}
      {editing ? (
        <button
          type="button"
          onClick={() =>
            onSave([
              ...websites,
              {
                id: customId(),
                title: t("home.addWebsite"),
                url: HOME_DEFAULT_SHORTCUT_URL,
              },
            ])
          }
          className="mt-3 flex items-center gap-1 rounded-md px-2 py-1 text-body text-info transition-colors hover:bg-info-soft"
        >
          <Plus size={14} /> {t("home.addWebsite")}
        </button>
      ) : null}
    </section>
  );
}
