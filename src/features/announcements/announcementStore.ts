import { create } from "zustand";
import { CommandError, invokeCommand } from "../../platform/invoke";
import { CMD } from "../../platform/commands";
import { logger } from "../../platform/log";
import { useUiPreferences } from "../../stores/uiPreferencesStore";
import { getAppVersionInfo } from "../../api/appInfo";
import type { ChangelogEntry } from "../../generated/commands";
import { compareSemver, maxVersion } from "./semver";
import {
  PREF_KEY_ANNOUNCE_FIRST_INSTALL_AT,
  PREF_KEY_ANNOUNCE_FIRST_INSTALL_VERSION,
  PREF_KEY_ANNOUNCE_LAST_SEEN_VERSION,
} from "./constants";
import {
  releaseReadAllWatermark,
  releaseReadWatermark,
  releaseUnreadCount,
} from "./releaseReadRules";

export const ANNOUNCEMENT_STATUS = {
  IDLE: "idle",
  LOADING: "loading",
  READY: "ready",
  ERROR: "error",
} as const;
export type AnnouncementStatus = (typeof ANNOUNCEMENT_STATUS)[keyof typeof ANNOUNCEMENT_STATUS];

interface AnnouncementState {
  /** init 是否已成功跑过一次（幂等守卫）。 */
  initialized: boolean;
  /** 加载状态：消息中心据此显示骨架 / 失败条。失败后可经 `init()` 重试。 */
  status: AnnouncementStatus;
  /** 全部版本说明，按 semver 降序（最新在前）。 */
  entries: ChangelogEntry[];
  /** 已读水位（偏好 `announce.lastSeenVersion`）；未初始化时为 null。 */
  watermark: string | null;
  /** 未读条数（严格高于水位的条目数）。 */
  unreadCount: number;
  /**
   * 启动期初始化：拉版本与版本说明，区分全新安装（基线静默）与老用户（算未读）。
   * 必须在 `useUiPreferences.load()` 完成后调用，否则读到空偏好会误判为全新安装。
   */
  init: () => Promise<void>;
  /** 点开一条版本说明：水位推到 max(水位, 该版本)。 */
  markReleaseRead: (version: string) => void;
  /** 「全部已读」：水位推到最新一条。 */
  markAllReleasesRead: () => void;
}

/** 把版本说明按 semver 降序排列（最新在前）；不修改入参。 */
function sortEntriesDesc(entries: ChangelogEntry[]): ChangelogEntry[] {
  return [...entries].sort((a, b) => compareSemver(b.version, a.version));
}

export const useAnnouncementStore = create<AnnouncementState>((set, get) => {
  function applyWatermark(next: string | null): void {
    const { watermark, entries } = get();
    if (next === null || next === watermark) return;
    useUiPreferences.getState().set(PREF_KEY_ANNOUNCE_LAST_SEEN_VERSION, next);
    set({ watermark: next, unreadCount: releaseUnreadCount(entries, next) });
  }

  return {
    initialized: false,
    status: ANNOUNCEMENT_STATUS.IDLE,
    entries: [],
    watermark: null,
    unreadCount: 0,

    init: async () => {
      const { initialized, status } = get();
      if (initialized || status === ANNOUNCEMENT_STATUS.LOADING) return;
      set({ status: ANNOUNCEMENT_STATUS.LOADING });
      try {
        const [versionInfo, rawEntries] = await Promise.all([
          getAppVersionInfo(),
          invokeCommand<ChangelogEntry[]>(CMD.APP_CHANGELOG),
        ]);
        const entries = sortEntriesDesc(rawEntries);
        const currentVersion = versionInfo.version;
        const prefs = useUiPreferences.getState();
        const firstInstall = prefs.values[PREF_KEY_ANNOUNCE_FIRST_INSTALL_VERSION];

        if (!firstInstall) {
          // 全新安装：把基线推到"当前版本与最新版本说明中的较高者"，确保
          // 即使打包版本与版本说明存在偏差也保持静默（无红点）。
          const baseline = entries.length
            ? maxVersion(currentVersion, entries[0].version)
            : currentVersion;
          prefs.set(PREF_KEY_ANNOUNCE_FIRST_INSTALL_VERSION, currentVersion);
          prefs.set(PREF_KEY_ANNOUNCE_FIRST_INSTALL_AT, new Date().toISOString());
          prefs.set(PREF_KEY_ANNOUNCE_LAST_SEEN_VERSION, baseline);
          set({
            initialized: true,
            status: ANNOUNCEMENT_STATUS.READY,
            entries,
            watermark: baseline,
            unreadCount: 0,
          });
          return;
        }

        // 老用户：高于水位的版本说明计入未读；缺水位时回退首装版本。
        const watermark = prefs.values[PREF_KEY_ANNOUNCE_LAST_SEEN_VERSION] ?? firstInstall;
        set({
          initialized: true,
          status: ANNOUNCEMENT_STATUS.READY,
          entries,
          watermark,
          unreadCount: releaseUnreadCount(entries, watermark),
        });
      } catch (e) {
        if (CommandError.is(e)) {
          logger.error(`加载更新公告失败 [${e.code}] ${e.message}`);
        } else {
          logger.error("加载更新公告失败:", e);
        }
        // 失败不阻断：保持空列表 / 无红点；不置 initialized，消息中心「重试」或下次启动再试。
        set({ status: ANNOUNCEMENT_STATUS.ERROR });
      }
    },

    markReleaseRead: (version) => {
      if (!get().initialized) return;
      applyWatermark(releaseReadWatermark(get().watermark, version));
    },

    markAllReleasesRead: () => {
      if (!get().initialized) return;
      applyWatermark(releaseReadAllWatermark(get().watermark, get().entries));
    },
  };
});
