import {
  DEFAULT_HOME_FILE_SHORTCUTS,
  DEFAULT_HOME_TAB_SHORTCUTS,
  DEFAULT_HOME_TAP_CONFIG,
  type HomeFileShortcut,
  type HomeProfileConfig,
  type HomeTabShortcut,
  type HomeTapConfig,
  type HomeWebsiteShortcut,
} from "./editorHomeConfig";
import { DEFAULT_PROFILE_ID, HOME_PROFILE_DEFINITIONS } from "./profileConfig";
import { siteClusterKey } from "./siteCluster";

function isStringRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null;
}

function isWebsiteShortcut(value: unknown): value is HomeWebsiteShortcut {
  if (!isStringRecord(value)) return false;
  if (
    typeof value.id !== "string" ||
    typeof value.title !== "string" ||
    typeof value.url !== "string"
  ) {
    return false;
  }
  return value.icon === undefined || typeof value.icon === "string";
}

function isFileShortcut(value: unknown): value is HomeFileShortcut {
  if (!isStringRecord(value)) return false;
  return (
    typeof value.id === "string" &&
    typeof value.label === "string" &&
    typeof value.fileName === "string" &&
    typeof value.content === "string"
  );
}

function isTabShortcut(value: unknown): value is HomeTabShortcut {
  if (!isStringRecord(value)) return false;
  return (
    typeof value.id === "string" && typeof value.label === "string" && typeof value.url === "string"
  );
}

function readSiteIcons(value: unknown): Record<string, string> {
  if (!isStringRecord(value)) return {};
  const out: Record<string, string> = {};
  for (const [key, icon] of Object.entries(value)) {
    if (typeof icon === "string" && key) out[key] = icon;
  }
  return out;
}

function isProfileConfig(value: unknown): value is HomeProfileConfig {
  if (!isStringRecord(value)) return false;
  if (typeof value.id !== "string") return false;
  if (!Array.isArray(value.pinnedSites) || !Array.isArray(value.hiddenSiteKeys)) return false;
  if (typeof value.mixGlobalStats !== "boolean") return false;
  return (
    value.pinnedSites.every(isWebsiteShortcut) &&
    value.hiddenSiteKeys.every((k): k is string => typeof k === "string")
  );
}

function mergeLegacyWebsitesIntoProfiles(
  profiles: HomeProfileConfig[],
  legacyWebsites: HomeWebsiteShortcut[],
): HomeProfileConfig[] {
  if (legacyWebsites.length === 0) return profiles;
  const targetId = DEFAULT_PROFILE_ID;
  return profiles.map((p) => {
    if (p.id !== targetId) return p;
    const existingKeys = new Set(
      p.pinnedSites.map((s) => siteClusterKey(s.url)).filter((k): k is string => Boolean(k)),
    );
    const toAdd = legacyWebsites.filter((s) => {
      const key = siteClusterKey(s.url);
      return key && !existingKeys.has(key);
    });
    if (toAdd.length === 0) return p;
    return { ...p, pinnedSites: [...toAdd, ...p.pinnedSites] };
  });
}

function ensureAllProfiles(profiles: HomeProfileConfig[]): HomeProfileConfig[] {
  const byId = new Map(profiles.map((p) => [p.id, p]));
  for (const def of HOME_PROFILE_DEFINITIONS) {
    if (!byId.has(def.id)) {
      byId.set(def.id, {
        id: def.id,
        pinnedSites: def.seedSites,
        hiddenSiteKeys: [],
        mixGlobalStats: def.mixGlobalStats,
      });
    }
  }
  return HOME_PROFILE_DEFINITIONS.map((def) => byId.get(def.id)!);
}

/** 从 tap.db 的 JSON 快照读取主页配置，损坏字段逐项回退默认值。 */
export function readHomeTapConfig(raw: string | null | undefined): HomeTapConfig {
  if (!raw) return DEFAULT_HOME_TAP_CONFIG;
  try {
    const parsed: unknown = JSON.parse(raw);
    if (!isStringRecord(parsed)) return DEFAULT_HOME_TAP_CONFIG;

    const fileShortcuts = Array.isArray(parsed.fileShortcuts)
      ? parsed.fileShortcuts.filter(isFileShortcut)
      : DEFAULT_HOME_FILE_SHORTCUTS;
    const tabShortcuts = Array.isArray(parsed.tabShortcuts)
      ? parsed.tabShortcuts.filter(isTabShortcut)
      : DEFAULT_HOME_TAB_SHORTCUTS;

    const legacyWebsites = Array.isArray(parsed.websites)
      ? parsed.websites.filter(isWebsiteShortcut)
      : [];

    let profiles: HomeProfileConfig[];
    if (Array.isArray(parsed.profiles) && parsed.profiles.every(isProfileConfig)) {
      profiles = ensureAllProfiles(parsed.profiles);
    } else {
      profiles = ensureAllProfiles(DEFAULT_HOME_TAP_CONFIG.profiles);
      profiles = mergeLegacyWebsitesIntoProfiles(profiles, legacyWebsites);
    }

    const activeProfileId =
      typeof parsed.activeProfileId === "string" &&
      profiles.some((p) => p.id === parsed.activeProfileId)
        ? parsed.activeProfileId
        : DEFAULT_PROFILE_ID;

    const profileRegistered =
      typeof parsed.profileRegistered === "boolean" ? parsed.profileRegistered : true;
    const siteIcons = readSiteIcons(parsed.siteIcons);

    return { activeProfileId, profileRegistered, siteIcons, profiles, fileShortcuts, tabShortcuts };
  } catch {
    return DEFAULT_HOME_TAP_CONFIG;
  }
}
