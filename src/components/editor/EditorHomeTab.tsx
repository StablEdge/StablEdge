import { useEffect, useMemo, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { useBrowserHistoryStore } from "../../stores/browserHistoryStore";
import { activeProfileBoostDomains, useTapDataStore } from "../../stores/tapDataStore";
import { useEditorStore } from "../../stores/editorStore";
import { useNewFileDialogStore } from "../../stores/newFileDialogStore";
import { useUiPreferences } from "../../stores/uiPreferencesStore";
import { resolveAddressBarUrl } from "../../stores/editorTabs";
import { fetchBrowserFavicon } from "../../stores/browserTabManager";
import { BrandMark } from "./BrandMark";
import { AddressSection, HomeActionSection, WebsiteSection } from "./EditorHomeSections";
import { ProfileBadge } from "./ProfileBadge";
import {
  BROWSER_NEW_TAB_URL,
  DEFAULT_SEARCH_ENGINE_ID,
  PREF_KEY_BROWSER_SEARCH_ENGINE,
  type SearchEngineId,
} from "./constants";
import { HOME_WEBSITE_CARD_MAX } from "./editorHomeConfig";
import { localizePinnedSites, restorePinnedSeedTitles } from "./pinnedSiteDisplay";
import { rankHomeWebsites } from "./siteRanking";
import { siteClusterKey } from "./siteCluster";

type EditableListKind = "websites";

/** 系统级编辑工作区主页。 */
export function EditorHomeTab() {
  const { t } = useTranslation("editor");
  const activeProfileId = useTapDataStore((s) => s.activeProfileId);
  const profiles = useTapDataStore((s) => s.profiles);
  const siteIcons = useTapDataStore((s) => s.siteIcons);
  const captureFavicon = useTapDataStore((s) => s.captureFavicon);
  const visitStats = useBrowserHistoryStore((s) => s.stats);
  const loadTapData = useTapDataStore((s) => s.load);
  const ensureFavicons = useTapDataStore((s) => s.ensureFavicons);
  const savePinnedSites = useTapDataStore((s) => s.savePinnedSites);
  const hideSiteKey = useTapDataStore((s) => s.hideSiteKey);
  const pinSiteToProfile = useTapDataStore((s) => s.pinSiteToProfile);
  const openBrowserTab = useEditorStore((s) => s.openBrowserTab);
  const openNewFileDialog = useNewFileDialogStore((s) => s.openDialog);
  const setPref = useUiPreferences((s) => s.set);
  const searchEngineId =
    (useUiPreferences((s) => s.values[PREF_KEY_BROWSER_SEARCH_ENGINE]) as SearchEngineId) ??
    DEFAULT_SEARCH_ENGINE_ID;

  const activeProfile = profiles.find((p) => p.id === activeProfileId) ?? profiles[0]!;
  const pinnedSites = activeProfile.pinnedSites;
  const pinnedSiteKeys = useMemo(
    () =>
      new Set(pinnedSites.map((s) => siteClusterKey(s.url)).filter((k): k is string => Boolean(k))),
    [pinnedSites],
  );

  const [editing, setEditing] = useState<Record<EditableListKind, boolean>>({ websites: false });
  const [urlInput, setUrlInput] = useState("");
  const [feedback, setFeedback] = useState<string | null>(null);
  const fetchingIconUrlsRef = useRef(new Set<string>());

  const rankedWebsites = useMemo(
    () =>
      rankHomeWebsites({
        pinnedSites,
        stats: visitStats,
        hiddenSiteKeys: activeProfile.hiddenSiteKeys,
        boostDomains: activeProfileBoostDomains(activeProfileId),
        mixGlobalStats: activeProfile.mixGlobalStats,
        siteIcons,
        max: HOME_WEBSITE_CARD_MAX,
      }),
    [
      activeProfile.hiddenSiteKeys,
      activeProfile.mixGlobalStats,
      activeProfileId,
      pinnedSites,
      siteIcons,
      visitStats,
    ],
  );

  const displayedWebsites = useMemo(
    () => localizePinnedSites(editing.websites ? pinnedSites : rankedWebsites, t),
    [editing.websites, pinnedSites, rankedWebsites, t],
  );

  useEffect(() => {
    void loadTapData().then(() => ensureFavicons());
  }, [loadTapData, ensureFavicons]);

  useEffect(() => {
    const missing = displayedWebsites.filter(
      (site) =>
        !site.icon && /^https?:\/\//i.test(site.url) && !fetchingIconUrlsRef.current.has(site.url),
    );
    if (missing.length === 0) return;
    let cancelled = false;
    for (const site of missing) fetchingIconUrlsRef.current.add(site.url);
    void Promise.all(
      missing.map(async (site) => [site.url, await fetchBrowserFavicon(site.url)] as const),
    )
      .then((results) => {
        if (cancelled) return;
        for (const [url, icon] of results) {
          if (icon) {
            captureFavicon(url, icon);
          }
        }
      })
      .finally(() => {
        for (const site of missing) fetchingIconUrlsRef.current.delete(site.url);
      });
    return () => {
      cancelled = true;
    };
  }, [captureFavicon, displayedWebsites]);

  const openUrl = (rawUrl: string) => {
    // 不是合法 URL 时不再直接报错：按所选搜索引擎当关键词搜索兜底，只有真正
    // 空输入才会拿到 `null`（此时维持原有的 invalidUrl 提示）。
    const resolved = resolveAddressBarUrl(rawUrl, searchEngineId);
    if (!resolved) {
      setFeedback(t("home.invalidUrl"));
      return;
    }
    setFeedback(null);
    openBrowserTab({ url: resolved, forceNew: true });
  };

  return (
    <div className="sd-pane-scroll relative h-full overflow-y-auto bg-surface-app px-6 py-8 text-fg">
      {/* `@container`：本页会被拆分到很窄的编辑分栏，下面网格区块按这个容器的
          实际渲染宽度切列数（`@sm:`/`@lg:` 等容器断点），而不是整个窗口视口的
          宽度——避免分栏很窄但窗口本身仍是宽屏时，网格照样按宽屏断点挤出一堆
          挨在一起看不清的卡片（见 docs 里记录的 tailwind.config.ts 插件注释）。 */}
      <div className="relative mx-auto flex w-full max-w-5xl flex-col gap-8 @container">
        <header className="flex w-full flex-wrap items-center justify-between gap-x-5 gap-y-3 border-b border-line pb-5">
          <div className="flex min-w-0 items-center gap-3">
            <span className="flex h-10 w-10 shrink-0 items-center justify-center rounded-lg border border-line bg-surface-elevated text-brand-500">
              <BrandMark size={20} />
            </span>
            <div className="min-w-0">
              <h2 className="truncate text-subtitle font-semibold leading-tight text-fg">
                {t("home.heading")}
              </h2>
              <p className="mt-1 truncate text-caption text-fg-muted">{t("home.hint")}</p>
            </div>
          </div>
          <ProfileBadge profileId={activeProfileId} />
        </header>

        <AddressSection
          value={urlInput}
          feedback={feedback}
          searchEngineId={searchEngineId}
          onChange={setUrlInput}
          onOpen={openUrl}
          onSearchEngineChange={(engine) => setPref(PREF_KEY_BROWSER_SEARCH_ENGINE, engine)}
        />

        <WebsiteSection
          websites={displayedWebsites}
          pinnedSiteKeys={pinnedSiteKeys}
          editing={editing.websites}
          onToggleEdit={() => setEditing((s) => ({ ...s, websites: !s.websites }))}
          onSave={(next) => savePinnedSites(restorePinnedSeedTitles(next, t))}
          onOpen={openUrl}
          onHide={(site) => {
            const key = siteClusterKey(site.url);
            if (key) hideSiteKey(key);
          }}
          onPin={(site, allProfiles) =>
            pinSiteToProfile(restorePinnedSeedTitles([site], t)[0] ?? site, allProfiles)
          }
        />

        <HomeActionSection
          onCreateFile={openNewFileDialog}
          onOpenBlankTab={() => openBrowserTab({ url: BROWSER_NEW_TAB_URL, forceNew: true })}
        />
      </div>
    </div>
  );
}
