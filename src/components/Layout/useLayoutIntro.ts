import { useCallback } from "react";
import { pageTourIdForTab, useIntroStore, useUsageIntroGate } from "../../features/usage-intro";
import type { SidebarTab } from "./layoutPrefs";

/**
 * 主窗口的导览接线：首次导览的门禁、标题栏「帮助」里的「整体导览」「本页导览」，
 * 以及首次导览期间对话区是否换成 Demo 工作区。当前页没有页面导览时 `startPageTour` 为空（菜单置灰）。
 */
export function useLayoutIntro(activeTab: SidebarTab, showChat: () => void) {
  const startUsageGuide = useCallback(() => {
    showChat();
    useIntroStore.getState().replayIntro();
  }, [showChat]);

  const pageTour = pageTourIdForTab(activeTab);
  const startPageTour = useCallback(() => {
    if (pageTour) useIntroStore.getState().startPageTour(pageTour);
  }, [pageTour]);

  useUsageIntroGate({ onEnsureChatTab: showChat });

  // 只有首次导览换 Demo 工作区；页面导览走在真实页面上，对话区保持 keep-alive 不卸载。
  const introActive = useIntroStore((s) => s.active && s.tour.kind === "app");

  return { startUsageGuide, startPageTour: pageTour ? startPageTour : undefined, introActive };
}
