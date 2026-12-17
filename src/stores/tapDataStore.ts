import { create } from "zustand";
import { captureAccountScopeToken } from "../platform/accountScope";
import { invokeCmd } from "../platform/invoke";
import { CMD } from "../platform/commands";
import { logger } from "../platform/log";
import {
  DEFAULT_HOME_TAP_CONFIG,
  type HomeFileShortcut,
  type HomeProfileConfig,
  type HomeTabShortcut,
  type HomeTapConfig,
  type HomeWebsiteShortcut,
} from "../components/editor/editorHomeConfig";
import { readHomeTapConfig } from "../components/editor/editorHomeParsing";
import { profileDefinition } from "../components/editor/profileConfig";
import { sameSiteCluster, siteClusterKey } from "../components/editor/siteCluster";
import { fetchBrowserFavicon } from "./browserTabManager";

interface TapDataState extends HomeTapConfig {
  loaded: boolean;
  load: () => Promise<void>;
  /** 首次安装登记画像，登记后不可再改。 */
  registerProfile: (profileId: string) => void;
  savePinnedSites: (pinnedSites: HomeWebsiteShortcut[]) => void;
  saveFileShortcuts: (fileShortcuts: HomeFileShortcut[]) => void;
  saveTabShortcuts: (tabShortcuts: HomeTabShortcut[]) => void;
  hideSiteKey: (siteKey: string) => void;
  pinSiteToProfile: (site: HomeWebsiteShortcut, allProfiles?: boolean) => void;
  getActiveProfile: () => HomeProfileConfig;
  ensureFavicons: () => Promise<void>;
  captureFavicon: (url: string, icon: string | null) => void;
}

function persist(config: HomeTapConfig): void {
  const scopeToken = captureAccountScopeToken();
  if (!scopeToken) return;
  invokeCmd(CMD.TAP_CONFIG_SAVE, { configJson: JSON.stringify(config), scopeToken }).catch((e) =>
    logger.error(`保存 tap 配置失败: ${String(e)}`),
  );
}

function snapshot(state: TapDataState): HomeTapConfig {
  return {
    activeProfileId: state.activeProfileId,
    profileRegistered: state.profileRegistered,
    siteIcons: state.siteIcons,
    profiles: state.profiles,
    fileShortcuts: state.fileShortcuts,
    tabShortcuts: state.tabShortcuts,
  };
}

function updateActiveProfile(
  profiles: HomeProfileConfig[],
  activeProfileId: string,
  patch: (profile: HomeProfileConfig) => HomeProfileConfig,
): HomeProfileConfig[] {
  return profiles.map((p) => (p.id === activeProfileId ? patch(p) : p));
}

export const useTapDataStore = create<TapDataState>()((set, get) => ({
  ...DEFAULT_HOME_TAP_CONFIG,
  loaded: false,

  load: async () => {
    if (get().loaded) return;
    set({ loaded: true });
    try {
      const raw = await invokeCmd(CMD.TAP_CONFIG_GET);
      set(readHomeTapConfig(raw));
    } catch (e) {
      logger.error(`加载 tap 配置失败: ${String(e)}`);
    }
  },

  getActiveProfile: () => {
    const { activeProfileId, profiles } = get();
    return profiles.find((p) => p.id === activeProfileId) ?? profiles[0]!;
  },

  registerProfile: (profileId) => {
    if (get().profileRegistered) {
      logger.warn(`浏览画像已登记，忽略重复登记: ${profileId}`);
      return;
    }
    if (!get().profiles.some((p) => p.id === profileId)) return;
    const next = { ...get(), activeProfileId: profileId, profileRegistered: true };
    set({ activeProfileId: profileId, profileRegistered: true });
    persist(snapshot(next));
  },

  savePinnedSites: (pinnedSites) => {
    const { activeProfileId, profiles } = get();
    const siteIcons = get().siteIcons;
    const nextProfiles = updateActiveProfile(profiles, activeProfileId, (p) => ({
      ...p,
      pinnedSites: pinnedSites.map((site) => {
        const key = siteClusterKey(site.url);
        return site.icon || !key || !siteIcons[key] ? site : { ...site, icon: siteIcons[key] };
      }),
    }));
    set({ profiles: nextProfiles });
    persist({ ...snapshot(get()), profiles: nextProfiles });
  },

  saveFileShortcuts: (fileShortcuts) => {
    set({ fileShortcuts });
    persist({ ...snapshot(get()), fileShortcuts });
  },

  saveTabShortcuts: (tabShortcuts) => {
    set({ tabShortcuts });
    persist({ ...snapshot(get()), tabShortcuts });
  },

  hideSiteKey: (siteKey) => {
    const { activeProfileId, profiles } = get();
    const nextProfiles = updateActiveProfile(profiles, activeProfileId, (p) => ({
      ...p,
      hiddenSiteKeys: p.hiddenSiteKeys.includes(siteKey)
        ? p.hiddenSiteKeys
        : [...p.hiddenSiteKeys, siteKey],
    }));
    set({ profiles: nextProfiles });
    persist({ ...snapshot(get()), profiles: nextProfiles });
  },

  pinSiteToProfile: (site, allProfiles = false) => {
    const { activeProfileId, profiles, siteIcons } = get();
    const targetIds = allProfiles ? profiles.map((p) => p.id) : [activeProfileId];
    const key = siteClusterKey(site.url);
    const siteWithIcon =
      site.icon || !key || !siteIcons[key] ? site : { ...site, icon: siteIcons[key] };
    const nextProfiles = profiles.map((p) => {
      if (!targetIds.includes(p.id)) return p;
      const exists = p.pinnedSites.some((s) => sameSiteCluster(s.url, site.url));
      if (exists) return p;
      return { ...p, pinnedSites: [...p.pinnedSites, siteWithIcon] };
    });
    set({ profiles: nextProfiles });
    persist({ ...snapshot(get()), profiles: nextProfiles });
  },

  ensureFavicons: async () => {
    const profile = get().getActiveProfile();
    const missing = profile.pinnedSites.filter((w) => !w.icon && /^https?:/i.test(w.url));
    if (missing.length === 0) return;
    const fetched = await Promise.all(
      missing.map(async (w) => ({
        id: w.id,
        key: siteClusterKey(w.url),
        icon: await fetchBrowserFavicon(w.url),
      })),
    );
    const iconById = new Map<string, string>();
    const iconByKey: Record<string, string> = {};
    for (const row of fetched) {
      if (!row.icon) continue;
      iconById.set(row.id, row.icon);
      if (row.key) iconByKey[row.key] = row.icon;
    }
    if (iconById.size === 0) return;
    const siteIcons = { ...get().siteIcons, ...iconByKey };
    const nextPinned = profile.pinnedSites.map((w) =>
      iconById.has(w.id) ? { ...w, icon: iconById.get(w.id)! } : w,
    );
    const { activeProfileId, profiles } = get();
    const nextProfiles = updateActiveProfile(profiles, activeProfileId, (p) => ({
      ...p,
      pinnedSites: nextPinned,
    }));
    set({ profiles: nextProfiles, siteIcons });
    persist({ ...snapshot(get()), profiles: nextProfiles, siteIcons });
  },

  captureFavicon: (url, icon) => {
    if (!icon) return;
    const key = siteClusterKey(url);
    if (!key) return;
    const { profiles, siteIcons } = get();
    const nextSiteIcons = siteIcons[key] === icon ? siteIcons : { ...siteIcons, [key]: icon };
    let profilesChanged = false;
    const nextProfiles = profiles.map((p) => {
      let profileChanged = false;
      const nextPinned = p.pinnedSites.map((w) => {
        if (sameSiteCluster(w.url, url) && w.icon !== icon) {
          profileChanged = true;
          return { ...w, icon };
        }
        return w;
      });
      if (!profileChanged) return p;
      profilesChanged = true;
      return { ...p, pinnedSites: nextPinned };
    });
    if (!profilesChanged && nextSiteIcons === siteIcons) return;
    set({ profiles: nextProfiles, siteIcons: nextSiteIcons });
    persist({ ...snapshot(get()), profiles: nextProfiles, siteIcons: nextSiteIcons });
  },
}));

export function activeProfileBoostDomains(activeProfileId: string): string[] {
  return profileDefinition(activeProfileId)?.boostDomains ?? [];
}

/** 已完成安装但 tap 尚未登记画像时（升级缝隙），用当前画像自动锁定。 */
export async function ensureProfileRegisteredForExistingUser(): Promise<void> {
  const store = useTapDataStore.getState();
  await store.load();
  if (store.profileRegistered) return;
  store.registerProfile(store.activeProfileId);
}
