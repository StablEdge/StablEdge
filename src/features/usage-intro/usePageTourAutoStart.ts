import { useEffect } from "react";
import { useUiPreferences } from "../../stores/uiPreferencesStore";
import { PAGE_TOUR_START_DELAY_MS, PREF_KEY_USAGE_INTRO_SKIPPED_ALL_AT } from "./constants";
import { isUsageIntroSkippedByEnv } from "./gate";
import { useIntroStore } from "./introStore";
import { pageTourCompletedPrefKey, shouldAutoStartPageTour, type PageTourId } from "./pageTours";

function canAutoStart(page: PageTourId): boolean {
  const prefs = useUiPreferences.getState();
  const intro = useIntroStore.getState();
  return shouldAutoStartPageTour({
    prefsLoaded: prefs.loaded,
    pageCompletedAt: prefs.get(pageTourCompletedPrefKey(page), ""),
    skippedAllAt: prefs.get(PREF_KEY_USAGE_INTRO_SKIPPED_ALL_AT, ""),
    appIntroBusy: intro.active || intro.layoutPromptPending,
    skippedByEnv: isUsageIntroSkippedByEnv(),
  });
}

/**
 * 第一次进入有页面导览的页时自动弹一次。
 *
 * `ready`：这一页的开场动画已经播完（或本来就不用播）；开场在播时先等着，点完开场的按钮再接着弹。
 * 进页后等 {@link PAGE_TOUR_START_DELAY_MS} 让页头和正文挂好，再按当时的页面去掉缺锚点的步骤。
 * 离开这一页时，还没走完的导览直接收起，不记看过。
 */
export function usePageTourAutoStart(page: PageTourId | null, ready: boolean): void {
  const prefsLoaded = useUiPreferences((s) => s.loaded);
  const appIntroBusy = useIntroStore(
    (s) => (s.active && s.tour.kind === "app") || s.layoutPromptPending,
  );

  useEffect(() => {
    if (!page || !ready || !prefsLoaded || appIntroBusy) return undefined;
    if (!canAutoStart(page)) return undefined;
    const timer = window.setTimeout(() => {
      if (canAutoStart(page)) useIntroStore.getState().startPageTour(page);
    }, PAGE_TOUR_START_DELAY_MS);
    return () => window.clearTimeout(timer);
  }, [page, ready, prefsLoaded, appIntroBusy]);

  useEffect(() => {
    if (!page) return undefined;
    return () => useIntroStore.getState().abandonPageTour(page);
  }, [page]);
}
